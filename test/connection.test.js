// Runs the built nodes against fake Home Assistant servers: npm run build && npm test
const assert = require('node:assert');
const { describe, it } = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');
const { WebSocketServer } = require('ws');

const NODES = '../dist/nodes/HomeAssistantWS/';
const { timing } = require(NODES + 'SocketConnection');
const { HomeAssistantWs } = require(NODES + 'HomeAssistantWs.node');
const { HomeAssistantWsGeneric } = require(NODES + 'HomeAssistantWsGeneric.node');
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
	results = {};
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
				echo: params,
				call_service: { context: { id: 'done' } },
				'config/category_registry/list': [{ scope: params.scope }],
				'device_automation/trigger/list': [BUTTON_JSON],
				...this.results,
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
	return execute(ha, [{
		resource: 'serviceAction',
		operation: 'execute',
		serviceDomainId: 'lock',
		serviceId: 'unlock',
		serviceAttributeFields: { value: { entity_id: 'lock.door' } },
		additionalFields: {},
	}]);
}

function execute(ha, parameters, Node = HomeAssistantWs) {
	return new Node().execute.call({
		getInputData: () => parameters.map(() => ({ json: {} })),
		getNode: () => ({ name: 'Action', type: 'test', typeVersion: 1, parameters: {} }),
		getNodeParameter: (name, index, fallback) => parameters[index][name] ?? fallback,
		getCredentials: ha.credentials,
		helpers: {
			returnJsonArray: (items) => [].concat(items).map((json) => ({ json })),
			constructExecutionMetaData: (items, { itemData }) =>
				items.map((item) => ({ ...item, pairedItem: itemData })),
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
	scenario('do not follow a redirect to another WebSocket server', async (ha, start) => {
		const other = await FakeHomeAssistant.start();
		try {
			ha.redirect = `ws://127.0.0.1:${other.port}/api/websocket`;
			await assert.rejects(start(), /Redirects are disabled/);
			assert.strictEqual(other.attempts, 0);
		} finally {
			await other.down();
		}
	});

	scenario('ignore malformed state events and reconnect after an invalid envelope', async (ha, start) => {
		const run = await start();
		const [client] = ha.clients;
		const [, id] = client.subscriptions[0];
		client.send(JSON.stringify({ type: 'event', id, event: {} }));
		client.send(JSON.stringify({ type: 'event', id, event: null }));
		client.send('null');
		await eventually(() => ha.connections === 2 && ha.subscribed, 'resubscription');
		assert.strictEqual(run.events, 0);
		await assertReceivesEventsOnce(ha, run);
	});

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
		for (const jsonBody of ['null', '[]', 'false']) {
			await assert.rejects(generic({ jsonBody }), /must be an object/);
		}
		await assert.rejects(generic({ jsonBody: '{"id":7}' }), /"id" is reserved/);
		await assert.rejects(generic({
			specifyBody: 'keypair',
			'bodyParameters.parameters': [{ name: 'type', value: 'call_service' }],
		}), /"type" is reserved/);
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

	scenario('put all generic results on one output with the original input indexes', async (ha) => {
		ha.results = { readings: [{ value: 1 }, { value: 2 }], count: 0, empty: null };
		const output = await execute(ha, [
			{ type: 'readings' },
			{ type: 'get_states' },
			{ type: 'count' },
			{ type: 'empty' },
			{ type: 'echo', hasParameters: true, specifyBody: 'json', jsonBody: { value: 3 } },
			{ type: 'echo', response: false },
		], HomeAssistantWsGeneric);
		assert.deepStrictEqual(output, [[
			{ json: { value: 1 }, pairedItem: { item: 0 } },
			{ json: { value: 2 }, pairedItem: { item: 0 } },
			{ json: { result: 0 }, pairedItem: { item: 2 } },
			{ json: { result: null }, pairedItem: { item: 3 } },
			{ json: { value: 3 }, pairedItem: { item: 4 } },
		]]);
		await assertClosed(ha);
	});

	scenario('evaluate service domains and category scopes for each item', async (ha) => {
		ha.results.get_services = { light: { turn_on: {} }, switch: { turn_off: {} } };
		const [services] = await execute(ha, ['light', 'switch'].map((serviceDomainId) => ({
			resource: 'serviceAction', operation: 'list', serviceDomainId,
		})));
		assert.deepStrictEqual(services.map((item) => item.json.domain), ['light', 'switch']);
		const [categories] = await execute(ha, ['automation', 'script'].map((categoryScope) => ({
			resource: 'category', operation: 'list', categoryScope,
		})));
		assert.deepStrictEqual(categories.map((item) => item.json.scope), ['automation', 'script']);
	});

	scenario('share state data without mixing area, domain or resolution settings', async (ha) => {
		ha.results['config/device_registry/list'] = [{ id: 'dev', area_id: 'kitchen' }];
		ha.results['config/entity_registry/list'] = [
			{ entity_id: 'light.bulb', device_id: 'dev' },
			{ entity_id: 'sensor.temp', device_id: 'dev', area_id: 'hall' },
			{ entity_id: 'sensor_extra.temp', device_id: 'dev', area_id: 'hall' },
		];
		ha.results.get_states = ha.results['config/entity_registry/list'].map(({ entity_id }) => ({ entity_id }));
		const list = (resource, area, domain = '', resolve = false) => ({
			resource, operation: 'list',
			'additionalFields.areaId': area,
			'additionalFields.entityType': domain,
			'additionalFields.resolveEntities': resolve,
		});
		const [states] = await execute(ha, [
			list('state', 'kitchen'),
			list('state', 'hall', 'sensor', true),
			list('state', 'light'),
		]);
		assert.deepStrictEqual(states.map(({ json }) => json.entity_id), ['light.bulb', 'sensor.temp']);
		assert.ok(!('entity' in states[0].json));
		assert.strictEqual(states[1].json.entity.area_id, 'hall');
		const [entities] = await execute(ha, [list('entity', 'kitchen')]);
		assert.deepStrictEqual(entities.map(({ json }) => json.entity_id), ['light.bulb']);
	});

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
	scenario('load selectorless fields and nested service sections', async (ha) => {
		ha.results.get_services = { script: { demo: { fields: {
			message: { name: 'Message' },
			options: { fields: { volume: { selector: { number: {} } } } },
		} } } };
		const { fields } = await getMappingColumns.call({
			getNodeParameter: (name) => name === 'serviceDomainId' ? 'script' : 'demo',
			getCredentials: ha.credentials,
			logger,
		});
		assert.deepStrictEqual(fields.map(({ id, type }) => [id, type]), [
			['message', 'string'], ['volume', 'number'],
		]);
	});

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
