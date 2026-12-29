import { Logger } from 'n8n-workflow';
import { WebSocket } from 'ws';

import { AccessError, CertificateError, CommandError, ConnectionError } from './errors';
import { DEFAULT_TIMING, Timing } from './timing';

/** The codes Node.js gives a TLS connection it refuses because of the certificate of the server. */
const CERTIFICATE_PROBLEMS = new Set([
	'CERT_HAS_EXPIRED',
	'CERT_NOT_YET_VALID',
	'DEPTH_ZERO_SELF_SIGNED_CERT',
	'ERR_TLS_CERT_ALTNAME_INVALID',
	'SELF_SIGNED_CERT_IN_CHAIN',
	'UNABLE_TO_GET_ISSUER_CERT',
	'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
	'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

/** What a socket that failed to connect, or broke, is reported as. */
export function socketFailure(error: Error & { code?: string }): ConnectionError {
	if (error.code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
		// Not verifying would hide that this may be another server.
		return new CertificateError(
			`The certificate of Home Assistant is for another host: ${error.message}. Check the Host in the credential`,
		);
	}
	if (CERTIFICATE_PROBLEMS.has(error.code ?? '')) {
		return new CertificateError(
			`The certificate of Home Assistant was not accepted: ${error.message}. To connect anyway, turn on Ignore SSL Issues in the credential`,
		);
	}
	return new ConnectionError(`The connection to Home Assistant failed: ${error.message}`);
}

/** Receives what a subscription sends: mostly an object, sometimes a list or a plain value. */
type EventHandler = (event: unknown) => void;

/** A message of Home Assistant, as far as this connection reads it. */
interface IncomingMessage {
	type: string;
	id: number;
	/** With auth_invalid. */
	message?: string;
	/** With an event. */
	event?: unknown;
	/** With a result. */
	success?: boolean;
	result?: unknown;
	error?: { code?: string; message?: string } | null;
}

interface PendingRequest {
	resolve: (result: unknown) => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
}

export interface SocketConnectionOptions {
	/** Whether to accept a certificate that cannot be verified, such as a self-signed one. */
	allowUnauthorizedCerts?: boolean;
	timing?: Timing;
}

/**
 * One websocket to Home Assistant, from opening to closing. It is never reused: a reconnect creates a
 * new one, so nothing that belongs to an old connection can affect the new one.
 */
export class SocketConnection {
	/** Settles once Home Assistant can be used, or the connection failed before that. */
	readonly ready: Promise<void>;

	/** Resolves with the reason, a ConnectionError or an AccessError, once the connection is gone. Never rejects. */
	readonly closed: Promise<Error>;

	private readonly ws: WebSocket;
	private readonly pending = new Map<number, PendingRequest>();
	private readonly subscriptions = new Map<number, EventHandler>();
	private readonly readyTimer: NodeJS.Timeout;
	/** The pause between two looks at the state of Home Assistant, or the wait after it has started. */
	private waitTimer?: NodeJS.Timeout;
	private pingTimer?: NodeJS.Timeout;
	private nextId = 1;
	private failure?: Error;
	private resolveReady!: () => void;
	private readonly timing: Timing;

	constructor(
		url: string,
		private readonly accessToken: string,
		private readonly logger: Logger,
		options: SocketConnectionOptions = {},
	) {
		this.timing = options.timing ?? DEFAULT_TIMING;
		this.logger.debug(`connection to ${url}`);
		// The API key is sent in a message, so redirect header stripping cannot protect it.
		this.ws = new WebSocket(url, {
			followRedirects: false,
			handshakeTimeout: this.timing.handshakeMs,
			// Left out otherwise, so that what Node.js is told about certificates still applies.
			...(options.allowUnauthorizedCerts === true ? { rejectUnauthorized: false } : {}),
		});

		this.closed = new Promise((resolve) => {
			this.ws.on('close', (code: number, reason: Buffer) => {
				this.logger.debug(`WebSocket closed with code ${code}, reason: ${reason.toString()}`);
				resolve(this.cleanUp(code));
			});
		});
		this.ready = new Promise((resolve, reject) => {
			this.resolveReady = resolve;
			void this.closed.then(reject);
		});
		// Callers handle this when they use the connection. Nobody may be using it when it fails.
		this.ready.catch(() => {});

		// Handling this event makes us responsible for aborting the failed handshake.
		this.ws.on('unexpected-response', (_request, { statusCode }) => {
			const message = `Home Assistant WebSocket upgrade failed (HTTP ${statusCode})`;
			if (statusCode && statusCode >= 300 && statusCode < 400) {
				this.fail(
					new AccessError(
						`${message}. Redirects are disabled. Configure the final WebSocket host and protocol.`,
					),
				);
				return;
			}
			this.fail(
				statusCode === 401 || statusCode === 403
					? new AccessError(message)
					: new ConnectionError(message),
			);
		});

		// 'close' always follows 'error'.
		this.ws.on('error', (error: Error) => {
			this.failure ??= socketFailure(error);
		});
		this.ws.on('message', (data) => this.onMessage(data.toString()));

		this.readyTimer = setTimeout(
			() => this.fail(new ConnectionError('Home Assistant did not become ready in time')),
			this.timing.readyMs,
		);
	}

	/** Sends a command and waits for its result, for as long as the limit allows. */
	request(type: string, params: object, timeoutMs: number): Promise<unknown> {
		return this.exchange(type, params, timeoutMs);
	}

	/** Resolves once Home Assistant confirms the subscription. Its events go to the handler from then on. */
	async subscribe(type: string, params: object, onEvent: EventHandler): Promise<void> {
		await this.exchange(type, params, this.timing.subscribeMs, onEvent);
	}

	/** Sends a command without waiting for its result. */
	send(type: string, params: object): void {
		this.write(type, params);
	}

	private exchange(
		type: string,
		params: object,
		timeoutMs: number,
		onEvent?: EventHandler,
	): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const id = this.write(type, params);
			const timer = setTimeout(() => {
				this.pending.delete(id);
				this.subscriptions.delete(id);
				reject(
					new ConnectionError(
						`Home Assistant did not answer "${type}" within ${timeoutMs / 1000} s`,
					),
				);
			}, timeoutMs);
			this.pending.set(id, { resolve, reject, timer });
			if (onEvent) {
				this.subscriptions.set(id, onEvent);
			}
		});
	}

	/** Returns the ID the command was sent with. */
	private write(type: string, params: object): number {
		if (this.ws.readyState !== WebSocket.OPEN) {
			throw this.failure ?? new ConnectionError('The connection to Home Assistant is closed');
		}
		const id = this.nextId++;
		this.logger.debug(`send ${id} ${type}`);
		this.ws.send(JSON.stringify({ ...params, type, id }));
		return id;
	}

	/**
	 * Drops the connection because of an error. This decides how a connection ended: refused access is an
	 * AccessError, and anything else, whatever went wrong, is a ConnectionError. The message of a refused
	 * command says so and includes the code of Home Assistant.
	 */
	fail(error: Error): void {
		if (error instanceof ConnectionError || error instanceof AccessError) {
			this.failure ??= error;
		} else if (error instanceof CommandError) {
			const code = error.code ? ` (code ${error.code})` : '';
			this.failure ??= new ConnectionError(
				`Home Assistant refused a command: ${error.message}${code}`,
			);
		} else {
			this.failure ??= new ConnectionError(error?.message ?? String(error));
		}
		this.ws.terminate();
	}

	close(): void {
		this.failure ??= new ConnectionError('The connection to Home Assistant was closed');
		this.subscriptions.clear();
		clearInterval(this.pingTimer);
		if (this.ws.readyState === WebSocket.OPEN) {
			this.ws.close();
		} else {
			this.ws.terminate();
		}
	}

	private cleanUp(code: number): Error {
		const reason =
			this.failure ??
			new ConnectionError(`The connection to Home Assistant was lost (code ${code})`);
		clearTimeout(this.readyTimer);
		clearTimeout(this.waitTimer);
		clearInterval(this.pingTimer);
		this.subscriptions.clear();
		for (const { reject, timer } of this.pending.values()) {
			clearTimeout(timer);
			reject(reason);
		}
		this.pending.clear();
		return reason;
	}

	private onMessage(text: string): void {
		let message: IncomingMessage;
		try {
			message = JSON.parse(text);
		} catch {
			this.fail(new ConnectionError('Home Assistant sent an unreadable message'));
			return;
		}

		if (typeof message?.type !== 'string') {
			this.fail(new ConnectionError('Home Assistant sent a message without a valid type'));
			return;
		}

		switch (message.type) {
			case 'auth_required':
				this.ws.send(JSON.stringify({ type: 'auth', access_token: this.accessToken }));
				break;
			case 'auth_ok':
				this.waitUntilRunning().then(
					() => this.onReady(),
					(error) => this.fail(error),
				);
				break;
			case 'auth_invalid':
				this.fail(new AccessError(`Home Assistant rejected the API key: ${message.message}`));
				break;
			case 'event':
				// Most events are an object. Some subscriptions send a list, and a plain value is possible.
				if (message.event !== null && message.event !== undefined) {
					this.dispatch(message.id, message.event);
				}
				break;
			case 'result':
			case 'pong':
				this.onResult(message);
				break;
		}
	}

	/** A handler that throws must not take the connection, or the process, down with it. */
	private dispatch(id: number, event: unknown): void {
		try {
			this.subscriptions.get(id)?.(event);
		} catch (error) {
			this.logger.error(`Handling a Home Assistant event failed: ${error?.message ?? error}`);
		}
	}

	private onResult(message: IncomingMessage): void {
		const request = this.pending.get(message.id);
		if (!request) {
			return;
		}
		this.pending.delete(message.id);
		clearTimeout(request.timer);
		if (message.success === false) {
			this.subscriptions.delete(message.id);
			const { code, message: text } = message.error ?? {};
			request.reject(new CommandError(text ?? 'Unknown Home Assistant error', code));
		} else {
			request.resolve(message.result);
		}
	}

	/**
	 * Home Assistant accepts connections before it has finished starting.
	 *
	 * Its state is asked for again and again. Home Assistant also announces the start with an event,
	 * but it lets only an administrator subscribe to that one.
	 */
	private async waitUntilRunning(): Promise<void> {
		if (await this.isRunning()) {
			return;
		}
		this.logger.info('Home Assistant is still starting, waiting for it');
		do {
			await new Promise<void>((resolve) => {
				this.waitTimer = setTimeout(resolve, this.timing.startPollMs);
			});
		} while (!(await this.isRunning()));
		// Home Assistant has started in time. The wait that follows must not count against the limit.
		clearTimeout(this.readyTimer);
		await new Promise<void>((resolve) => {
			this.waitTimer = setTimeout(resolve, this.timing.settleMs);
		});
	}

	private async isRunning(): Promise<boolean> {
		const config = (await this.request('get_config', {}, this.timing.readyMs)) as {
			state?: unknown;
		} | null;
		return String(config?.state).trim().toUpperCase() === 'RUNNING';
	}

	private onReady(): void {
		if (this.ws.readyState !== WebSocket.OPEN) {
			return;
		}
		clearTimeout(this.readyTimer);
		this.pingTimer = setInterval(() => {
			this.ping().catch((error) => this.fail(error));
		}, this.timing.pingIntervalMs);
		this.resolveReady();
	}

	private async ping(): Promise<void> {
		await this.request('ping', {}, this.timing.pongMs);
	}
}
