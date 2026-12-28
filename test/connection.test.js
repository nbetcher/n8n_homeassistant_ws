// Runs the built nodes against fake Home Assistant servers: npm run build && npm test
const assert = require('node:assert');
const { describe, it } = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');
const { WebSocketServer } = require('ws');

const NODES = '../dist/nodes/HomeAssistantWS/';
const { timing } = require(NODES + 'SocketConnection');
const { HomeAssistantWs } = require(NODES + 'HomeAssistantWs.node');
const { HomeAssistantWsTrigger } = require(NODES + 'HomeAssistantWsTrigger.node');
const { HomeAssistantWsGenericTrigger } = require(NODES + 'HomeAssistantWsGenericTrigger.node');
const { credentialTest } = require(NODES + 'cred');
const { Trigger } = require(NODES + 'model/Trigger');
const { getMappingColumns } = require(NODES + 'serviceMapping');

Object.assign(timing, {
	handshake: 1000,
	ready: 2000,
	settle: 100,
	subscribe: 500,
	pingInterval: 500,
	pong: 300,
});

const BUTTON_JSON = { platform: 'device', domain: 'button', device_id: 'device', type: 'pressed' };
const BUTTON = Trigger.fromJSON(BUTTON_JSON);

const logger = { debug() {}, info() {}, warn() {}, error() {} };

async function eventually(condition, message, timeout = 8000) {
	const end = Date.now() + timeout;
	while (!condition()) {
		assert.ok(Date.now() < end, 'timed out: ' + message);
		await sleep(20);
	}
}

class FakeHomeAssistant {
	static async start() {
		const ha = new FakeHomeAssistant();
		await ha.up();
		return ha;
	}

	clients = new Set();
	connections = 0;
	running = true;
	rejectToken = false;
	upgradeStatus = 101;
	attempts = 0;
	/** Commands to ignore, refuse or drop the connection on. */
	ignore = new Set();
	refuse = new Set();
	drop = new Set();
	port = 0;

	async up() {
		this.server = new WebSocketServer({
			port: this.port,
			host: '127.0.0.1',
			verifyClient: (_info, done) => {
				this.attempts++;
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
			const reply = (message) => client.send(JSON.stringify({ id, ...message }));
			if (client.silent || this.ignore.has(type)) return;
			if (this.drop.has(type)) return client.terminate();
			if (type === 'auth') {
				if (!this.rejectToken) return reply({ type: 'auth_ok' });
				reply({ type: 'auth_invalid', message: 'Invalid access token' });
				return client.close();
			}
			if (type === 'ping') return reply({ type: 'pong' });
			if (this.refuse.has(type)) {
				return reply({ type: 'result', success: false, error: { code: 'no', message: 'Refused' } });
			}
			if (type === 'subscribe_events') client.subscriptions.push([params.event_type, id]);
			if (type === 'subscribe_trigger') client.subscriptions.push(['trigger', id]);
			const results = {
				get_config: { state: this.running ? 'RUNNING' : 'STARTING', components: [] },
				get_states: [],
				get_services: {},
				call_service: { context: { id: 'done' } },
				'device_automation/trigger/list': [BUTTON_JSON],
			};
			reply({ type: 'result', success: true, result: results[type] ?? null });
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
		protocol: 'ws',
		host: `127.0.0.1:${this.port}`,
		apiKey: 'token',
		reconnectDelay: 1,
		requestTimeout: 1,
	});
}

async function runTrigger(ha, { mode = 'trigger', Node = HomeAssistantWsTrigger, resource = 'state', params } = {}) {
	const run = { events: 0, errors: [] };
	const parameters = {
		resource,
		entityId: 'sensor.reader',
		deviceId: 'device',
		triggerId: [BUTTON.getId()],
		type: 'subscribe_events',
		hasParameters: true,
		specifyBody: 'json',
		jsonBody: '{"event_type":"state_changed"}',
		...params,
	};
	const { closeFunction } = await new Node().trigger.call({
		getNodeParameter: (name) => parameters[name],
		getCredentials: ha.credentials,
		getMode: () => mode,
		getNode: () => ({ name: 'Trigger', type: 'test', typeVersion: 1, parameters: {} }),
		helpers: { returnJsonArray: (items) => items },
		logger,
		emit: () => run.events++,
		emitError: (error) => run.errors.push(error.message),
	});
	run.stop = closeFunction;
	return run;
}

/** Every event must start the workflow exactly once: 0 means dead, 2 means a duplicate listener. */
async function assertReceivesEventsOnce(ha, run) {
	await eventually(() => ha.subscribed, 'subscription');
	await sleep(100);
	run.events = 0;
	ha.fire('state_changed', { entity_id: 'sensor.reader' });
	ha.fire('state_changed', { entity_id: 'sensor.reader' });
	ha.fire('state_changed', { entity_id: 'sensor.other' });
	await sleep(200);
	assert.strictEqual(run.events, 2);
	assert.strictEqual(ha.clients.size, 1);
}

function callService(ha) {
	const parameters = {
		resource: 'serviceAction',
		operation: 'execute',
		serviceDomainId: 'lock',
		serviceId: 'unlock',
		serviceAttributeFields: { value: { entity_id: 'lock.door' } },
		additionalFields: {},
	};
	return new HomeAssistantWs().execute.call({
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name) => parameters[name],
		getCredentials: ha.credentials,
		helpers: {
			returnJsonArray: (items) => [].concat(items).map((json) => ({ json })),
			constructExecutionMetaData: (items) => items,
		},
		logger,
	});
}

function scenario(name, test) {
	it(name, { timeout: 20000 }, async () => {
		const ha = await FakeHomeAssistant.start();
		let run;
		try {
			await test(ha, async (options) => (run = await runTrigger(ha, options)));
		} finally {
			await run?.stop();
			await ha.down().catch(() => {});
		}
	});
}

describe('triggers', { concurrency: true }, () => {
	scenario('ignore a subscription refusal in flight at shutdown', async (ha, start) => {
		const run = await start();
		ha.refuse.add('subscribe_events');
		ha.server.once('connection', (client) => {
			// Stop after the server sends its refusal but before the client can receive it.
			client.on('message', (data) => {
				if (JSON.parse(data).type === 'subscribe_events') void run.stop();
			});
		});
		ha.dropClients();
		await eventually(() => ha.connections === 2 && ha.clients.size === 0, 'shutdown');
		assert.deepStrictEqual(run.errors, []);
	});

	scenario('fail activation when the upgrade requires authorization', async (ha, start) => {
		ha.upgradeStatus = 401;
		await assert.rejects(start(), /HTTP 401/);
	});

	scenario('stop retrying when access is forbidden on reconnect', async (ha, start) => {
		const run = await start();
		ha.upgradeStatus = 403;
		ha.dropClients();
		await eventually(() => run.errors.length, 'forbidden upgrade', 3000);
		assert.match(run.errors[0], /HTTP 403/);
		await sleep(1200);
		assert.strictEqual(ha.attempts, 2);
	});

	scenario('recover after a temporary upgrade failure', async (ha, start) => {
		ha.upgradeStatus = 503;
		const run = await start();
		ha.upgradeStatus = 101;
		await assertReceivesEventsOnce(ha, run);
	});

	scenario('reject invalid generic settings while offline', async (ha, start) => {
		await ha.down();
		const generic = (params) => start({ Node: HomeAssistantWsGenericTrigger, params });
		await assert.rejects(generic({ type: '' }), /Type is required/);
		await assert.rejects(generic({ jsonBody: '{' }), /JSON/);
	});

	scenario('receive the events of their entity', async (ha, start) => {
		await assertReceivesEventsOnce(ha, await start());
	});

	scenario('recover when Home Assistant takes longer to start than we wait', async (ha, start) => {
		const run = await start();
		ha.running = false;
		ha.dropClients();
		await eventually(() => ha.connections >= 3, 'second reconnect');
		ha.running = true;
		await assertReceivesEventsOnce(ha, run);
	});

	scenario('recover as soon as Home Assistant reports that it has started', async (ha, start) => {
		const run = await start();
		ha.running = false;
		ha.dropClients();
		await eventually(() => ha.connections === 2, 'reconnect');
		await sleep(300);
		ha.running = true;
		ha.fire('homeassistant_started');
		await assertReceivesEventsOnce(ha, run);
		assert.strictEqual(ha.connections, 2);
	});

	scenario('recover after more than 10 failed attempts', async (ha, start) => {
		const run = await start();
		await ha.down();
		await sleep(11500);
		await ha.up();
		await assertReceivesEventsOnce(ha, run);
	});

	scenario('recover when the connection drops repeatedly', async (ha, start) => {
		const run = await start();
		for (let i = 0; i < 6; i++) {
			ha.dropClients();
			await sleep(200 * i);
		}
		await assertReceivesEventsOnce(ha, run);
	});

	scenario('replace a connection that went silent', async (ha, start) => {
		const run = await start();
		ha.clients.forEach((client) => (client.silent = true));
		await eventually(() => ha.connections === 2, 'reconnect');
		await assertReceivesEventsOnce(ha, run);
		await sleep(1500);
		await assertReceivesEventsOnce(ha, run);
		assert.strictEqual(ha.connections, 2);
	});

	scenario('recover when Home Assistant does not answer after connecting', async (ha, start) => {
		const run = await start();
		ha.ignore.add('get_config');
		ha.dropClients();
		await eventually(() => ha.connections >= 3, 'second reconnect');
		ha.ignore.clear();
		await assertReceivesEventsOnce(ha, run);
	});

	scenario('recover when Home Assistant does not confirm the subscription', async (ha, start) => {
		const run = await start();
		ha.ignore.add('subscribe_events');
		ha.dropClients();
		await eventually(() => ha.connections >= 3, 'second reconnect');
		ha.ignore.clear();
		await assertReceivesEventsOnce(ha, run);
	});

	scenario('activate while Home Assistant is down, and connect once it is up', async (ha, start) => {
		await ha.down();
		const run = await start();
		await ha.up();
		await assertReceivesEventsOnce(ha, run);
		assert.deepStrictEqual(run.errors, []);
	});

	scenario('activate while Home Assistant is starting', async (ha, start) => {
		ha.running = false;
		const run = await start();
		ha.running = true;
		await assertReceivesEventsOnce(ha, run);
	});

	scenario('stay stopped when stopped between attempts', async (ha, start) => {
		const run = await start();
		await ha.down();
		await sleep(300);
		await run.stop();
		await ha.up();
		await sleep(2500);
		assert.strictEqual(ha.connections, 1);
	});

	scenario('stay stopped when stopped during an attempt', async (ha, start) => {
		const run = await start();
		ha.running = false;
		ha.dropClients();
		await eventually(() => ha.connections === 2, 'reconnect');
		await run.stop();
		ha.running = true;
		await sleep(2500);
		assert.strictEqual(ha.connections, 2);
		assert.strictEqual(ha.clients.size, 0);
	});

	scenario('stop and report it when the API key is revoked', async (ha, start) => {
		const run = await start();
		ha.rejectToken = true;
		ha.dropClients();
		await eventually(() => run.errors.length, 'error');
		await sleep(2500);
		assert.strictEqual(run.errors.length, 1);
		assert.match(run.errors[0], /rejected the API key/);
		assert.strictEqual(ha.connections, 2);
	});

	scenario('fail to activate with a wrong API key', async (ha, start) => {
		ha.rejectToken = true;
		await assert.rejects(start(), /rejected the API key/);
		await sleep(1500);
		assert.strictEqual(ha.connections, 1);
	});

	scenario('fail to activate when the subscription is refused', async (ha, start) => {
		ha.refuse.add('subscribe_events');
		await assert.rejects(start(), /Refused/);
		await eventually(() => ha.clients.size === 0, 'close');
	});

	scenario('stop and report it when the subscription is refused later', async (ha, start) => {
		const run = await start();
		ha.refuse.add('subscribe_events');
		ha.dropClients();
		await eventually(() => run.errors.length, 'error');
		await sleep(1500);
		assert.deepStrictEqual(run.errors, ['Refused']);
		assert.strictEqual(ha.clients.size, 0);
	});

	scenario('show connection problems when tested in the editor', async (ha, start) => {
		await ha.down();
		await assert.rejects(start({ mode: 'manual' }), /refused the connection/);
	});

	scenario('recover when the triggers of a device cannot be listed', async (ha, start) => {
		const run = await start({ resource: 'trigger' });
		ha.ignore.add('device_automation/trigger/list');
		ha.dropClients();
		await eventually(() => ha.connections >= 3, 'second reconnect');
		ha.ignore.clear();
		await eventually(
			() => [...ha.clients].some((client) => client.subscriptions.length),
			'subscription',
		);
		await sleep(100);
		ha.fire('trigger');
		await sleep(200);
		assert.strictEqual(run.events, 1);
	});

	scenario('work the same for generic subscriptions', async (ha, start) => {
		const run = await start({ Node: HomeAssistantWsGenericTrigger });
		ha.dropClients();
		await eventually(() => ha.connections === 2 && ha.subscribed, 'reconnect');
		await sleep(100);
		ha.fire('state_changed');
		await sleep(200);
		assert.strictEqual(run.events, 1);
	});
});

describe('actions', { concurrency: true }, () => {
	const assertClosed = (ha) => eventually(() => ha.clients.size === 0, 'close', 1000);

	scenario('return the result and close the connection', async (ha) => {
		const result = await callService(ha);
		assert.match(JSON.stringify(result), /done/);
		await assertClosed(ha);
	});

	scenario('fail when the connection drops, without repeating the action', async (ha) => {
		ha.drop.add('call_service');
		await assert.rejects(callService(ha), /was lost/);
		await sleep(1500);
		assert.strictEqual(ha.connections, 1);
	});

	scenario('fail when Home Assistant does not answer', async (ha) => {
		ha.ignore.add('call_service');
		await assert.rejects(callService(ha), /did not answer "call_service" within 1 s/);
		await assertClosed(ha);
	});

	scenario('close the connection when Home Assistant returns an error', async (ha) => {
		ha.refuse.add('call_service');
		await assert.rejects(callService(ha), { message: 'Refused', code: 'no' });
		await assertClosed(ha);
	});

	scenario('fail when Home Assistant is down', async (ha) => {
		await ha.down();
		await assert.rejects(callService(ha), /The connection to Home Assistant failed/);
	});
});

describe('editor helpers', { concurrency: true }, () => {
	scenario('testing the credential closes the connection', async (ha) => {
		const result = await credentialTest.homeAssistantWsApiTest.call({ logger }, { data: await ha.credentials() });
		assert.strictEqual(result.status, 'OK');
		await eventually(() => ha.clients.size === 0, 'close', 1000);
	});

	scenario('loading the fields of a service closes the connection', async (ha) => {
		await getMappingColumns.call({
			getNodeParameter: () => 'lock',
			getCredentials: ha.credentials,
			logger,
		});
		await eventually(() => ha.clients.size === 0, 'close', 1000);
	});
});
