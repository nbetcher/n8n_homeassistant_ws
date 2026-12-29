import { Logger } from 'n8n-workflow';

import { AccessError, ConfigurationError, ConnectionError } from './errors';
import { CommandChannel, HomeAssistant } from './HomeAssistant';
import { SocketConnection } from './SocketConnection';
import { DEFAULT_TIMING, Timing } from './timing';

export const DEFAULT_RECONNECT_DELAY_SECONDS = 5;
export const DEFAULT_REQUEST_TIMEOUT_SECONDS = 30;

/** What a session is made from. Text is trimmed and numbers get their defaults when the session is created. */
export interface SessionSettings {
	/** ws or wss. Credentials saved before the setting existed have none, and mean ws. */
	protocol?: string;
	host: string;
	apiKey: string;
	/** Whether to accept a certificate that cannot be verified, such as a self-signed one. */
	allowUnauthorizedCerts?: boolean;
	/** Whether a lost connection is replaced by a new one, until the session is closed. */
	restore: boolean;
	/** Seconds between attempts to connect again. */
	reconnectDelaySeconds?: number;
	/** Seconds to wait for the result of a command. */
	requestTimeoutSeconds?: number;
}

/** Subscribes to something with the commands of one connection. */
export type Subscribe = (assistant: HomeAssistant) => Promise<void>;

/** Node.js runs a timer with a longer delay after 1 ms instead. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** Credentials saved before a setting existed do not have it, and n8n does not enforce its minimum. */
function toMilliseconds(seconds: number | undefined, defaultSeconds: number): number {
	return Math.min(MAX_TIMER_DELAY_MS, Math.max(1, Number(seconds) || defaultSeconds) * 1000);
}

/** Builds the address to connect to, and refuses settings that can never work. */
export function websocketUrl(protocol: string | undefined, host: string): string {
	// Credentials saved before the protocol could be chosen always used ws.
	const scheme =
		String(protocol ?? '')
			.trim()
			.toLowerCase() || 'ws';
	if (scheme !== 'ws' && scheme !== 'wss') {
		throw new ConfigurationError(`Protocol must be ws or wss, not "${scheme}".`);
	}
	const address = String(host ?? '')
		.trim()
		.replace(/\/+$/, '')
		.replace(/\/api\/websocket$/i, '');
	if (!address) {
		throw new ConfigurationError('Host is required.');
	}
	const pastedScheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(address);
	if (pastedScheme) {
		throw new ConfigurationError(
			`Host must not include a scheme such as "${pastedScheme[0]}". Enter the host name and port, and choose the protocol separately.`,
		);
	}
	// None of these messages repeats the host: a password or token typed into it would end up in
	// execution data and error workflows.
	let url: URL;
	try {
		url = new URL(`${scheme}://${address}/api/websocket`);
	} catch {
		throw new ConfigurationError('Host is not a valid host name and port.');
	}
	if (url.username || url.password || url.search || url.hash) {
		throw new ConfigurationError(
			'Host must not include a user name, password, query or fragment. Enter the host name and port only.',
		);
	}
	return url.href;
}

/**
 * A session with Home Assistant: one connection, or a row of them, one after the other, when lost
 * connections are restored. It decides when to connect again and when to give up, and it is the
 * only place that subscribes again after a reconnect.
 *
 * Connecting starts when the session is created. It ends when the session is closed, when access is
 * refused, or, without restoring, with its one connection.
 */
export class Session {
	/** The commands of Home Assistant, over whichever connection is the current one. */
	readonly assistant: HomeAssistant;

	private connection: SocketConnection;
	private readonly url: string;
	private readonly accessToken: string;
	private readonly requestTimeoutMs: number;
	/** The last problem a warning was written for, so that it is not repeated on every attempt. */
	private reportedProblem?: string;
	private reconnectTimer?: NodeJS.Timeout;
	private closed = false;
	private subscribe?: Subscribe;
	private onFailure?: (error: Error) => void;
	/** The connection whose outcome keepSubscribed() itself reports. */
	private firstSubscribed?: SocketConnection;

	/** Throws a ConfigurationError when the host or protocol cannot be used, or there is no API key. */
	constructor(
		private readonly settings: SessionSettings,
		private readonly logger: Logger,
		private readonly timing: Timing = DEFAULT_TIMING,
	) {
		this.url = websocketUrl(settings.protocol, settings.host);
		// A key is usually pasted, and often with a line break. Trying a missing one would be a failed
		// login, and Home Assistant can ban an address for those.
		this.accessToken = String(settings.apiKey ?? '').trim();
		if (!this.accessToken) {
			throw new ConfigurationError('API Key is required.');
		}
		this.requestTimeoutMs = toMilliseconds(
			settings.requestTimeoutSeconds,
			DEFAULT_REQUEST_TIMEOUT_SECONDS,
		);
		this.connection = this.connect();
		this.assistant = new HomeAssistant(this.channel(() => this.connection));
	}

	/** Settles when the attempt to connect that is under way does. */
	connected(): Promise<void> {
		return this.connection.ready;
	}

	/**
	 * Subscribes on the current connection and again on every later one, until the session is closed.
	 *
	 * The promise settles with the first attempt. After that, a failure that trying again cannot fix
	 * ends the session and goes to onFailure, once: refused access, or a subscription that failed for
	 * another reason than a lost connection. A lost connection is never reported. It is restored.
	 */
	keepSubscribed(subscribe: Subscribe, onFailure: (error: Error) => void): Promise<void> {
		if (this.subscribe) {
			throw new Error('A session keeps one subscription');
		}
		this.subscribe = subscribe;
		this.onFailure = onFailure;
		this.firstSubscribed = this.connection;
		return this.subscribeOn(this.connection, subscribe);
	}

	close(): void {
		this.closed = true;
		clearTimeout(this.reconnectTimer);
		this.connection.close();
	}

	private connect(): SocketConnection {
		const connection = new SocketConnection(this.url, this.accessToken, this.logger, {
			allowUnauthorizedCerts: this.settings.allowUnauthorizedCerts,
			timing: this.timing,
		});
		connection.ready.then(
			() => this.onReady(),
			() => {},
		);
		void connection.closed.then((reason) => this.onClosed(connection, reason));
		if (this.subscribe) {
			// Its failures are handled where the subscription is made.
			this.subscribeOn(connection, this.subscribe).catch(() => {});
		}
		return connection;
	}

	/** Settles once the connection is ready and the subscription is made on it. */
	private subscribeOn(connection: SocketConnection, subscribe: Subscribe): Promise<void> {
		// The subscription uses this connection only. A newer one makes its own.
		const assistant = new HomeAssistant(this.channel(() => connection));
		const subscribed = connection.ready.then(() => subscribe(assistant));
		subscribed.catch((error) => {
			if (error instanceof ConnectionError) {
				// Without a subscription the connection looks healthy but never receives an event.
				connection.fail(error);
			} else {
				this.giveUp(connection, error);
			}
		});
		return subscribed;
	}

	private onReady(): void {
		if (this.reportedProblem !== undefined) {
			this.logger.info('The connection to Home Assistant is restored');
			this.reportedProblem = undefined;
		}
	}

	private onClosed(connection: SocketConnection, reason: Error): void {
		if (this.closed || !this.settings.restore) {
			return;
		}
		// A connection ends for one of two reasons (see SocketConnection.fail): refused access stops, everything else is retried.
		if (reason instanceof AccessError) {
			// Repeating this could make Home Assistant ban our address
			this.giveUp(connection, reason);
			return;
		}
		const delay = toMilliseconds(
			this.settings.reconnectDelaySeconds,
			DEFAULT_RECONNECT_DELAY_SECONDS,
		);
		// An outage of a day is thousands of attempts. Warn about each problem once, not on every attempt.
		if (reason.message !== this.reportedProblem) {
			this.reportedProblem = reason.message;
			this.logger.warn(`${reason.message}. Reconnecting every ${delay / 1000} s until it works`);
		} else {
			this.logger.debug(`${reason.message}. Reconnecting in ${delay / 1000} s`);
		}
		this.reconnectTimer = setTimeout(() => {
			this.connection = this.connect();
		}, delay);
	}

	/** Ends the session because of a failure on one of its connections that trying again cannot fix. */
	private giveUp(connection: SocketConnection, error: Error): void {
		if (this.closed) {
			return;
		}
		this.close();
		if (error instanceof AccessError) {
			this.logger.error(error.message);
		}
		// The caller of keepSubscribed() already has the outcome of the first attempt.
		if (connection !== this.firstSubscribed) {
			this.onFailure?.(error);
		}
	}

	/** Commands wait until the connection they go to is ready. */
	private channel(connection: () => SocketConnection): CommandChannel {
		return {
			request: async (type, params = {}) => {
				const target = connection();
				await target.ready;
				return target.request(type, params, this.requestTimeoutMs);
			},
			subscribe: async (type, params, onEvent) => {
				const target = connection();
				await target.ready;
				await target.subscribe(type, params, onEvent);
			},
			send: async (type, params = {}) => {
				const target = connection();
				await target.ready;
				target.send(type, params);
			},
		};
	}
}
