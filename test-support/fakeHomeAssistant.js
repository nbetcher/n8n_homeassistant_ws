// Shared by the test files: a fake Home Assistant WebSocket server and small helpers.
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { WebSocketServer } = require('ws');

const BUTTON_JSON = { platform: 'device', domain: 'button', device_id: 'device', type: 'pressed' };

const logger = { debug() {}, info() {}, warn() {}, error() {} };

async function eventually(condition, message, timeout = 8000) {
	const end = Date.now() + timeout;
	while (!condition()) {
		assert.ok(Date.now() < end, 'timed out: ' + message);
		await sleep(20);
	}
}

class FakeHomeAssistant {
	static async start(settings = {}) {
		const ha = Object.assign(new FakeHomeAssistant(), settings);
		await ha.up();
		return ha;
	}

	clients = new Set();
	connections = 0;
	running = true;
	rejectToken = false;
	/** The only API key that is accepted. Any key is, while this is undefined. */
	expectedToken = undefined;
	upgradeStatus = 101;
	attempts = 0;
	results = {};
	/** Commands to ignore, refuse or drop the connection on. */
	ignore = new Set();
	refuse = new Set();
	drop = new Set();
	/** The parameters of the last command of each type. */
	received = {};
	/** The last command received, with its ID. */
	lastCommand = undefined;
	/** How many commands of each type were received. */
	counts = {};
	/** Refuses the commands this returns true for. */
	refuseWhen = () => false;
	/** The error a refused command is answered with. */
	refusal = { code: 'no', message: 'Refused' };
	/** Answers a command from its parameters. Returning undefined leaves it to the fixed results. */
	answer = () => undefined;
	/** Called with every command received, the login included. */
	onCommand = () => {};
	/** Milliseconds to wait before answering. */
	latency = 0;
	port = 0;

	/** A key and certificate make the server speak TLS, as Home Assistant does behind HTTPS. */
	tls = undefined;

	async up() {
		// With TLS the WebSocket server sits on an HTTPS server, which is the one that listens.
		this.https = this.tls && https.createServer(this.tls).listen(this.port, '127.0.0.1');
		this.server = new WebSocketServer({
			...(this.https ? { server: this.https } : { port: this.port, host: '127.0.0.1' }),
			verifyClient: (_info, done) => {
				this.attempts++;
				if (this.redirect) return done(false, 302, 'Found', { Location: this.redirect });
				done(this.upgradeStatus === 101, this.upgradeStatus);
			},
		});
		await new Promise((resolve) => this.server.once('listening', resolve));
		this.port = this.server.address().port;
		this.server.on('connection', (client) => this.accept(client));
	}

	async down() {
		this.dropClients();
		await new Promise((resolve) => this.server.close(resolve));
		if (this.https) {
			this.https.closeAllConnections();
			await new Promise((resolve) => this.https.close(resolve));
		}
	}

	dropClients() {
		this.clients.forEach((client) => client.terminate());
	}

	accept(client) {
		this.connections++;
		this.clients.add(client);
		client.subscriptions = [];
		client.on('close', () => this.clients.delete(client));
		client.send('{"type":"auth_required"}');
		client.on('message', (data) => {
			const { type, id, ...params } = JSON.parse(data);
			const send = (message) => client.send(JSON.stringify({ id, ...message }));
			const reply = (message) =>
				this.latency ? setTimeout(send, this.latency, message) : send(message);
			this.received[type] = params;
			this.lastCommand = { type, id, params };
			this.onCommand({ type, ...params });
			this.counts[type] = (this.counts[type] ?? 0) + 1;
			if (client.silent || this.ignore.has(type)) return;
			if (this.drop.has(type)) return client.terminate();
			if (type === 'auth') {
				const accepted =
					!this.rejectToken &&
					(this.expectedToken === undefined || params.access_token === this.expectedToken);
				if (accepted) return reply({ type: 'auth_ok' });
				reply({ type: 'auth_invalid', message: 'Invalid access token' });
				return client.close();
			}
			if (type === 'ping') return reply({ type: 'pong' });
			if (this.refuse.has(type) || this.refuseWhen(type, params)) {
				return reply({ type: 'result', success: false, error: this.refusal });
			}
			if (type === 'subscribe_events') client.subscriptions.push([params.event_type, id]);
			if (type === 'subscribe_trigger') client.subscriptions.push(['trigger', id]);
			const results = {
				get_config: { state: this.running ? 'RUNNING' : 'STARTING', components: [] },
				get_states: [],
				get_services: {},
				echo: params,
				call_service: { context: { id: 'done' } },
				'config/category_registry/list': [{ scope: params.scope }],
				'device_automation/trigger/list': [BUTTON_JSON],
				...this.results,
			};
			reply({
				type: 'result',
				success: true,
				result: this.answer(type, params) ?? results[type] ?? null,
			});
		});
	}

	fire(eventType, data = {}) {
		for (const client of this.clients) {
			for (const [type, id] of client.subscriptions) {
				if (type === eventType) {
					client.send(JSON.stringify({ id, type: 'event', event: { data } }));
				}
			}
		}
	}

	get subscribed() {
		return [...this.clients].some((client) =>
			client.subscriptions.some(([type]) => type === 'state_changed'),
		);
	}

	credentials = async () => ({
		protocol: this.tls ? 'wss' : 'ws',
		host: `127.0.0.1:${this.port}`,
		apiKey: 'token',
		reconnectDelay: 1,
		requestTimeout: 1,
	});
}

/**
 * A key and a certificate that no certificate authority has signed, for 127.0.0.1. Made once per
 * process, with the openssl command. Undefined where that command is missing.
 */
let selfSigned;
function selfSignedCertificate() {
	if (selfSigned === undefined) {
		const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-ha-tls-'));
		const key = path.join(folder, 'key.pem');
		const cert = path.join(folder, 'cert.pem');
		try {
			execFileSync(
				'openssl',
				[
					...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
					...['-keyout', key, '-out', cert],
					...['-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
				],
				{ stdio: 'ignore' },
			);
			selfSigned = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
		} catch (error) {
			if (error.code !== 'ENOENT') {
				throw error;
			}
			selfSigned = null;
		} finally {
			fs.rmSync(folder, { recursive: true, force: true });
		}
	}
	return selfSigned ?? undefined;
}

module.exports = { BUTTON_JSON, FakeHomeAssistant, eventually, logger, selfSignedCertificate };
