// Runs the built nodes against fake Home Assistant servers: npm run build && npm test
const assert = require('node:assert');
const { describe, it } = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');
const { NodeOperationError } = require('n8n-workflow');
const { WebSocketServer } = require('ws');

const NODES = '../dist/nodes/HomeAssistantWS/';
const { timing } = require(NODES + 'SocketConnection');
const { SocketConnection } = require(NODES + 'SocketConnection');
const { HomeAssistantWs } = require(NODES + 'HomeAssistantWs.node');
const { HomeAssistantWsGeneric } = require(NODES + 'HomeAssistantWsGeneric.node');
const { HomeAssistantWsTrigger } = require(NODES + 'HomeAssistantWsTrigger.node');
const { HomeAssistantWsGenericTrigger } = require(NODES + 'HomeAssistantWsGenericTrigger.node');
const { credentialTest } = require(NODES + 'cred');
const { triggerId } = require(NODES + 'model/Trigger');
const { getMappingColumns } = require(NODES + 'serviceMapping');
const editorMethods = require(NODES + 'loadOptions');

Object.assign(timing, {
	handshake: 1000,
	ready: 2000,
	settle: 100,
	subscribe: 500,
	pingInterval: 500,
	pong: 300,
});

const BUTTON_JSON = { platform: 'device', domain: 'button', device_id: 'device', type: 'pressed' };
const BUTTON_ID = triggerId(BUTTON_JSON);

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
	/** The parameters of the last command of each type. */
	received = {};
	/** How many commands of each type were received. */
	counts = {};
	/** Refuses the commands this returns true for. */
	refuseWhen = () => false;
	/** Milliseconds to wait before answering. */
	latency = 0;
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
			const send = (message) => client.send(JSON.stringify({ id, ...message }));
			const reply = (message) =>
				this.latency ? setTimeout(send, this.latency, message) : send(message);
			this.received[type] = params;
			this.counts[type] = (this.counts[type] ?? 0) + 1;
			if (client.silent || this.ignore.has(type)) return;
			if (this.drop.has(type)) return client.terminate();
			if (type === 'auth') {
				if (!this.rejectToken) return reply({ type: 'auth_ok' });
				reply({ type: 'auth_invalid', message: 'Invalid access token' });
				return client.close();
			}
			if (type === 'ping') return reply({ type: 'pong' });
			if (this.refuse.has(type) || this.refuseWhen(type, params)) {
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

async function runTrigger(
	ha,
	{
		mode = 'trigger',
		Node = HomeAssistantWsTrigger,
		resource = 'state',
		params,
		emit,
		log = logger,
		credentials = ha.credentials,
	} = {},
) {
	const run = { events: 0, errors: [] };
	const parameters = {
		resource,
		entityId: 'sensor.reader',
		deviceId: 'device',
		triggerId: [BUTTON_ID],
		type: 'subscribe_events',
		hasParameters: true,
		specifyBody: 'json',
		jsonBody: '{"event_type":"state_changed"}',
		...params,
	};
	const { closeFunction } = await new Node().trigger.call({
		getNodeParameter: (name) => parameters[name],
		getCredentials: credentials,
		getMode: () => mode,
		getNode: () => ({ name: 'Trigger', type: 'test', typeVersion: 1, parameters: {} }),
		helpers: { returnJsonArray: (items) => items },
		logger: log,
		emit: (data) => {
			run.events++;
			emit?.(data);
		},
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
	return execute(ha, [
		{
			resource: 'serviceAction',
			operation: 'execute',
			serviceDomainId: 'lock',
			serviceId: 'unlock',
			serviceAttributeFields: { value: { entity_id: 'lock.door' } },
			additionalFields: {},
		},
	]);
}

/** Like n8n: an object that has a json property is taken to be an item already. */
function returnJsonArray(data) {
	return []
		.concat(data)
		.map((entry) => (entry?.json ? { ...entry, json: entry.json } : { json: entry }));
}

function execute(ha, parameters, Node = HomeAssistantWs, context = {}) {
	return new Node().execute.call({
		getInputData: () => parameters.map(() => ({ json: {} })),
		getNode: () => ({ name: 'Action', type: 'test', typeVersion: 1, parameters: {} }),
		getNodeParameter: (name, index, fallback, options) => {
			const value = parameters[index][name] ?? fallback;
			// n8n unwraps a resource locator ({ mode, value }) only when the node asks for it.
			const isLocator =
				value !== null && typeof value === 'object' && 'mode' in value && 'value' in value;
			return options?.extractValue && isLocator ? value.value : value;
		},
		getCredentials: ha.credentials,
		helpers: {
			returnJsonArray,
			constructExecutionMetaData: (items, { itemData }) =>
				items.map((item) => ({ ...item, pairedItem: itemData })),
		},
		continueOnFail: () => false,
		getTimezone: () => 'America/Phoenix',
		logger,
		...context,
	});
}

/** What the editor calls to fill a dropdown. */
function loadOptions(ha, method, parameters = {}, filter = undefined) {
	return editorMethods[method].call(
		{
			getNodeParameter: (name, fallback) => parameters[name] ?? fallback,
			getNode: () => ({ name: 'Editor', type: 'test', typeVersion: 1, parameters: {} }),
			getCredentials: ha.credentials,
			logger,
		},
		filter,
	);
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

	scenario(
		'ignore malformed state events and reconnect after an invalid envelope',
		async (ha, start) => {
			const run = await start();
			const [client] = ha.clients;
			const [, id] = client.subscriptions[0];
			client.send(JSON.stringify({ type: 'event', id, event: {} }));
			client.send(JSON.stringify({ type: 'event', id, event: null }));
			client.send('null');
			await eventually(() => ha.connections === 2 && ha.subscribed, 'resubscription');
			assert.strictEqual(run.events, 0);
			await assertReceivesEventsOnce(ha, run);
		},
	);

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
		await assert.rejects(
			generic({
				specifyBody: 'keypair',
				'bodyParameters.parameters': [{ name: 'type', value: 'call_service' }],
			}),
			/"type" is reserved/,
		);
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

	scenario(
		'activate while Home Assistant is down, and connect once it is up',
		async (ha, start) => {
			await ha.down();
			const run = await start();
			await ha.up();
			await assertReceivesEventsOnce(ha, run);
			assert.deepStrictEqual(run.errors, []);
		},
	);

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
		const output = await execute(
			ha,
			[
				{ type: 'readings' },
				{ type: 'get_states' },
				{ type: 'count' },
				{ type: 'empty' },
				{ type: 'echo', hasParameters: true, specifyBody: 'json', jsonBody: { value: 3 } },
				{ type: 'echo', response: false },
			],
			HomeAssistantWsGeneric,
		);
		assert.deepStrictEqual(output, [
			[
				{ json: { value: 1 }, pairedItem: { item: 0 } },
				{ json: { value: 2 }, pairedItem: { item: 0 } },
				{ json: { result: 0 }, pairedItem: { item: 2 } },
				{ json: { result: null }, pairedItem: { item: 3 } },
				{ json: { value: 3 }, pairedItem: { item: 4 } },
			],
		]);
		await assertClosed(ha);
	});

	scenario('evaluate service domains and category scopes for each item', async (ha) => {
		ha.results.get_services = { light: { turn_on: {} }, switch: { turn_off: {} } };
		const [services] = await execute(
			ha,
			['light', 'switch'].map((serviceDomainId) => ({
				resource: 'serviceAction',
				operation: 'list',
				serviceDomainId,
			})),
		);
		assert.deepStrictEqual(
			services.map((item) => item.json.domain),
			['light', 'switch'],
		);
		const [categories] = await execute(
			ha,
			['automation', 'script'].map((categoryScope) => ({
				resource: 'category',
				operation: 'list',
				categoryScope,
			})),
		);
		assert.deepStrictEqual(
			categories.map((item) => item.json.scope),
			['automation', 'script'],
		);
	});

	scenario('share state data without mixing area, domain or resolution settings', async (ha) => {
		ha.results['config/device_registry/list'] = [{ id: 'dev', area_id: 'kitchen' }];
		ha.results['config/entity_registry/list'] = [
			{ entity_id: 'light.bulb', device_id: 'dev' },
			{ entity_id: 'sensor.temp', device_id: 'dev', area_id: 'hall' },
			{ entity_id: 'sensor_extra.temp', device_id: 'dev', area_id: 'hall' },
		];
		ha.results.get_states = ha.results['config/entity_registry/list'].map(({ entity_id }) => ({
			entity_id,
		}));
		const list = (resource, area, domain = '', resolve = false) => ({
			resource,
			operation: 'list',
			'additionalFields.areaId': area,
			'additionalFields.entityType': domain,
			'additionalFields.resolveEntities': resolve,
		});
		const [states] = await execute(ha, [
			list('state', 'kitchen'),
			list('state', 'hall', 'sensor', true),
			list('state', 'light'),
		]);
		assert.deepStrictEqual(
			states.map(({ json }) => json.entity_id),
			['light.bulb', 'sensor.temp'],
		);
		assert.ok(!('entity' in states[0].json));
		assert.strictEqual(states[1].json.entity.area_id, 'hall');
		const [entities] = await execute(ha, [list('entity', 'kitchen')]);
		assert.deepStrictEqual(
			entities.map(({ json }) => json.entity_id),
			['light.bulb'],
		);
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
		await assert.rejects(callService(ha), {
			message: 'Refused',
			description: 'Home Assistant error code: no',
		});
		await assertClosed(ha);
	});

	scenario('fail when Home Assistant is down', async (ha) => {
		await ha.down();
		await assert.rejects(callService(ha), {
			message: /refused the connection/,
			description: /The connection to Home Assistant failed/,
		});
	});
});

describe('editor helpers', { concurrency: true }, () => {
	scenario('load selectorless fields and nested service sections', async (ha) => {
		ha.results.get_services = {
			script: {
				demo: {
					fields: {
						message: { name: 'Message' },
						options: { fields: { volume: { selector: { number: {} } } } },
					},
				},
			},
		};
		const { fields } = await getMappingColumns.call({
			getNodeParameter: (name) => (name === 'serviceDomainId' ? 'script' : 'demo'),
			getNode: () => ({ name: 'Editor', type: 'test', typeVersion: 1, parameters: {} }),
			getCredentials: ha.credentials,
			logger,
		});
		assert.deepStrictEqual(
			fields.map(({ id, type }) => [id, type]),
			[
				['message', 'string'],
				['volume', 'number'],
			],
		);
	});

	scenario('testing the credential closes the connection', async (ha) => {
		const result = await credentialTest.homeAssistantWsApiTest.call(
			{ logger },
			{ data: await ha.credentials() },
		);
		assert.strictEqual(result.status, 'OK');
		await eventually(() => ha.clients.size === 0, 'close', 1000);
	});

	scenario('loading the fields of a service closes the connection', async (ha) => {
		await getMappingColumns.call({
			getNodeParameter: () => 'lock',
			getNode: () => ({ name: 'Editor', type: 'test', typeVersion: 1, parameters: {} }),
			getCredentials: ha.credentials,
			logger,
		});
		await eventually(() => ha.clients.size === 0, 'close', 1000);
	});
});

describe('review: triggers', { concurrency: true }, () => {
	scenario('reject a host that includes a scheme, without connecting', async (ha, start) => {
		const credentials = async () => ({
			...(await ha.credentials()),
			host: `http://127.0.0.1:${ha.port}`,
		});
		await assert.rejects(start({ credentials }), /scheme/);
		await sleep(1200);
		assert.strictEqual(ha.attempts, 0);
	});

	scenario(
		'accept a host with a trailing slash and a credential without protocol',
		async (ha, start) => {
			const credentials = async () => ({
				...(await ha.credentials()),
				host: ` 127.0.0.1:${ha.port}/ `,
				protocol: undefined,
			});
			await assertReceivesEventsOnce(ha, await start({ credentials }));
		},
	);

	scenario('subscribe device triggers with every key Home Assistant listed', async (ha, start) => {
		ha.results['device_automation/trigger/list'] = [
			{ ...BUTTON_JSON, command_class: 91, property: 'scene' },
		];
		await start({ resource: 'trigger' });
		assert.deepStrictEqual(ha.received.subscribe_trigger.trigger, [
			{ ...BUTTON_JSON, command_class: 91, property: 'scene' },
		]);
	});

	scenario('match a single trigger ID given as text exactly', async (ha, start) => {
		ha.results['device_automation/trigger/list'] = [
			BUTTON_JSON,
			{ ...BUTTON_JSON, subtype: 'button_1' },
		];
		await start({ resource: 'trigger', params: { triggerId: 'device/pressed/button_1' } });
		assert.deepStrictEqual(
			ha.received.subscribe_trigger.trigger.map((trigger) => trigger.subtype),
			['button_1'],
		);
	});

	scenario('keep the connection when handling an event fails', async (ha, start) => {
		let fail = true;
		const errors = [];
		const run = await start({
			log: { ...logger, error: (message) => errors.push(message) },
			emit: () => {
				if (fail) throw new Error('workflow is gone');
			},
		});
		ha.fire('state_changed', { entity_id: 'sensor.reader' });
		await eventually(() => errors.length, 'logged error');
		assert.match(errors[0], /workflow is gone/);
		fail = false;
		await assertReceivesEventsOnce(ha, run);
		assert.strictEqual(ha.connections, 1);
	});

	scenario('warn once while Home Assistant stays down', async (ha, start) => {
		const warnings = [];
		const run = await start({ log: { ...logger, warn: (message) => warnings.push(message) } });
		await ha.down();
		await sleep(3600);
		assert.ok(warnings.length <= 2, `${warnings.length} warnings: ${warnings.join(' | ')}`);
		await ha.up();
		await assertReceivesEventsOnce(ha, run);
	});

	scenario('skip blank parameter rows of a generic subscription', async (ha, start) => {
		await start({
			Node: HomeAssistantWsGenericTrigger,
			params: {
				type: ' subscribe_events ',
				specifyBody: 'keypair',
				'bodyParameters.parameters': [
					{ name: '', value: '' },
					{ name: ' event_type ', value: 'state_changed' },
				],
			},
		});
		assert.deepStrictEqual(ha.received.subscribe_events, { event_type: 'state_changed' });
	});

	scenario(
		'keep trying when Home Assistant refuses a command while connecting',
		async (ha, start) => {
			ha.refuse.add('get_config');
			const run = await start();
			assert.deepStrictEqual(run.errors, []);
			ha.refuse.delete('get_config');
			await assertReceivesEventsOnce(ha, run);
		},
	);

	scenario(
		'name a selected device trigger that Home Assistant no longer lists',
		async (ha, start) => {
			ha.results['device_automation/trigger/list'] = [BUTTON_JSON];
			await assert.rejects(
				start({
					resource: 'trigger',
					params: { triggerId: [BUTTON_ID, 'device/pressed/button_9'] },
				}),
				/Device trigger not found on device "device": device\/pressed\/button_9/,
			);
			assert.strictEqual(ha.received.subscribe_trigger, undefined);
		},
	);

	scenario('say so when no device trigger is selected', async (ha, start) => {
		await assert.rejects(
			start({ resource: 'trigger', params: { triggerId: [] } }),
			/No device trigger is selected/,
		);
	});

	scenario(
		'stop with the reason when a device trigger is gone after a restart',
		async (ha, start) => {
			const run = await start({ resource: 'trigger' });
			ha.results['device_automation/trigger/list'] = [];
			ha.dropClients();
			await eventually(() => run.errors.length > 0, 'reported error');
			assert.match(run.errors[0], /Device trigger not found on device "device": device\/pressed/);
			await eventually(() => ha.clients.size === 0, 'close');
		},
	);

	scenario('refuse a resource the trigger does not know', async (ha, start) => {
		await assert.rejects(start({ resource: 'nonsense' }), /Unknown resource: nonsense/);
	});
});

describe('review: timing', () => {
	scenario(
		'stay connected when Home Assistant finishes starting shortly before the limit',
		async (ha, start) => {
			const settle = timing.settle;
			const run = await start();
			ha.running = false;
			ha.dropClients();
			await eventually(() => ha.connections === 2, 'reconnect');
			try {
				timing.settle = 800;
				await sleep(1500);
				ha.running = true;
				ha.fire('homeassistant_started');
				await sleep(1000);
			} finally {
				timing.settle = settle;
			}
			await assertReceivesEventsOnce(ha, run);
			assert.strictEqual(ha.connections, 2);
		},
	);

	scenario('drop the handler of a subscription that timed out', async (ha) => {
		const pingInterval = timing.pingInterval;
		timing.pingInterval = 60000;
		const connection = new SocketConnection(
			`ws://127.0.0.1:${ha.port}/api/websocket`,
			'token',
			logger,
		);
		try {
			await connection.ready;
			ha.latency = timing.subscribe + 300;
			let events = 0;
			await assert.rejects(
				connection.subscribe('subscribe_events', { event_type: 'late' }, () => events++),
				/did not answer/,
			);
			await sleep(400); // the late confirmation has arrived by now
			ha.latency = 0;
			ha.fire('late');
			await sleep(100);
			assert.strictEqual(events, 0);
		} finally {
			timing.pingInterval = pingInterval;
			connection.close();
		}
	});
});

describe('review: actions', { concurrency: true }, () => {
	const serviceCall = (fields, more = {}) => ({
		resource: 'serviceAction',
		operation: 'execute',
		serviceDomainId: 'light',
		serviceId: 'turn_on',
		serviceAttributeFields: { value: fields },
		additionalFields: {},
		...more,
	});

	scenario('wait as long as a very large request timeout asks for', async (ha) => {
		ha.latency = 50;
		const credentials = async () => ({ ...(await ha.credentials()), requestTimeout: 99999999 });
		const result = await execute(ha, [serviceCall({ entity_id: 'light.bulb' })], HomeAssistantWs, {
			getCredentials: credentials,
		});
		assert.match(JSON.stringify(result), /done/);
	});

	scenario(
		'continue with the other items when one fails and the node is set to continue',
		async (ha) => {
			ha.refuseWhen = (type, params) =>
				type === 'call_service' && params.service_data.entity_id === 'light.broken';
			const calls = [
				serviceCall({ entity_id: 'light.broken' }),
				serviceCall({ entity_id: 'light.bulb' }),
			];
			const output = await execute(ha, calls, HomeAssistantWs, { continueOnFail: () => true });
			assert.deepStrictEqual(output, [
				[
					{ json: { error: 'Refused', code: 'no' }, pairedItem: { item: 0 } },
					{ json: { context: { id: 'done' } }, pairedItem: { item: 1 } },
				],
			]);
			await assert.rejects(execute(ha, calls.reverse()), (error) => {
				assert.strictEqual(error.message, 'Refused');
				assert.strictEqual(error.context.itemIndex, 1);
				assert.match(error.description, /no/);
				return true;
			});
			const generic = [
				{
					type: 'call_service',
					hasParameters: true,
					specifyBody: 'json',
					jsonBody: { service_data: { entity_id: 'light.broken' } },
				},
				{ type: 'echo' },
			];
			const [items] = await execute(ha, generic, HomeAssistantWsGeneric, {
				continueOnFail: () => true,
			});
			assert.deepStrictEqual(
				items.map((item) => item.pairedItem.item),
				[0, 1],
			);
			assert.deepStrictEqual(items[0].json, { error: 'Refused', code: 'no' });
		},
	);

	scenario('pass a result with a json key through unchanged', async (ha) => {
		ha.results = { custom: { json: { a: 1 }, other: 2 } };
		const [[item]] = await execute(ha, [{ type: 'custom' }], HomeAssistantWsGeneric);
		assert.deepStrictEqual(item, { json: { json: { a: 1 }, other: 2 }, pairedItem: { item: 0 } });
	});

	scenario('skip blank parameter rows and trim names', async (ha) => {
		const [[item]] = await execute(
			ha,
			[
				{
					type: ' echo ',
					hasParameters: true,
					specifyBody: 'keypair',
					'bodyParameters.parameters': [
						{ name: '', value: '' },
						{ name: ' a ', value: '1' },
						{ name: '  ', value: 'x' },
					],
				},
			],
			HomeAssistantWsGeneric,
		);
		assert.deepStrictEqual(item.json, { a: '1' });
	});

	scenario('give every input item its own copy of shared data', async (ha) => {
		ha.results['config/area_registry/list'] = [
			{ area_id: 'kitchen', name: 'Kitchen', labels: ['a'] },
		];
		ha.results.get_states = [{ entity_id: 'light.bulb', attributes: { tags: ['x'] } }];
		const two = (resource) =>
			execute(ha, [
				{ resource, operation: 'list' },
				{ resource, operation: 'list' },
			]);
		const [areas] = await two('area');
		assert.strictEqual(JSON.stringify(areas[0].json), JSON.stringify(areas[1].json));
		assert.notStrictEqual(areas[0].json, areas[1].json);
		assert.notStrictEqual(areas[0].json.labels, areas[1].json.labels);
		const [states] = await two('state');
		assert.strictEqual(JSON.stringify(states[0].json), JSON.stringify(states[1].json));
		assert.notStrictEqual(states[0].json.attributes, states[1].json.attributes);
	});

	scenario('keep registry fields this package does not know', async (ha) => {
		ha.results['config/device_registry/list'] = [{ id: 'dev', area_id: null, future_field: 1 }];
		ha.results['config/entity_registry/list'] = [
			{ entity_id: 'light.bulb', device_id: 'dev', future_field: 2 },
		];
		ha.results['config/area_registry/list'] = [{ area_id: 'kitchen', future_field: 3 }];
		ha.results.get_config = {
			state: 'RUNNING',
			components: [],
			future_field: 4,
			unit_system: { length: 'km', future_unit: 'x' },
		};
		const first = async (resource, operation = 'list') =>
			(await execute(ha, [{ resource, operation }]))[0][0].json;
		assert.strictEqual((await first('device')).future_field, 1);
		assert.strictEqual((await first('device')).area_id, null);
		assert.strictEqual((await first('entity')).future_field, 2);
		assert.strictEqual((await first('entity')).entity_type, 'light');
		assert.strictEqual((await first('area')).future_field, 3);
		assert.strictEqual((await first('config', 'get')).future_field, 4);
		assert.strictEqual((await first('config', 'get')).unit_system.future_unit, 'x');
	});

	scenario('output what Home Assistant sent, not defaults', async (ha) => {
		ha.results['config/device_registry/list'] = [{ id: 'dev', area_id: null, manufacturer: null }];
		ha.results['config/entity_registry/list'] = [
			{ entity_id: 'light.bulb', device_id: 'dev', area_id: null },
			{ entity_id: 'light.lamp', device_id: 'dev' },
			{ entity_id: 'sensor.orphan', device_id: null },
		];
		ha.results['config/area_registry/list'] = [{ area_id: 'kitchen', icon: null }];
		ha.results.get_states = [{ entity_id: 'light.bulb', state: 'on', attributes: null }];
		const list = async (resource) =>
			(await execute(ha, [{ resource, operation: 'list' }]))[0].map((item) => item.json);
		const [device] = await list('device');
		assert.deepStrictEqual(device, { id: 'dev', area_id: null, manufacturer: null });
		const [bulb, lamp, orphan] = await list('entity');
		assert.deepStrictEqual(bulb, {
			entity_id: 'light.bulb',
			device_id: 'dev',
			area_id: null,
			entity_type: 'light',
			entity_name_id: 'bulb',
			device,
		});
		assert.notStrictEqual(bulb.device, lamp.device);
		assert.deepStrictEqual(orphan, {
			entity_id: 'sensor.orphan',
			device_id: null,
			entity_type: 'sensor',
			entity_name_id: 'orphan',
		});
		assert.deepStrictEqual(await list('area'), [{ area_id: 'kitchen', icon: null }]);
		assert.deepStrictEqual(await list('state'), [
			{ entity_id: 'light.bulb', state: 'on', attributes: null },
		]);
	});

	scenario('survive registry rows without the fields the code reads', async (ha) => {
		ha.results['config/device_registry/list'] = [{ id: null }];
		ha.results['config/entity_registry/list'] = [{ entity_id: null, device_id: null }, {}];
		const [items] = await execute(ha, [{ resource: 'entity', operation: 'list' }]);
		assert.deepStrictEqual(
			items.map((item) => item.json.entity_type),
			['', ''],
		);
		assert.strictEqual('device' in items[0].json, false);
		await loadOptions(ha, 'load_entity_options');
	});

	scenario('resolve only states whose entity is in the registry', async (ha) => {
		ha.results['config/device_registry/list'] = [];
		ha.results['config/entity_registry/list'] = [{ platform: 'ghost' }, { entity_id: 'light.a' }];
		ha.results.get_states = [
			{ state: 'x' },
			{ entity_id: 'light.unknown' },
			{ entity_id: 'light.a' },
		];
		const [items] = await execute(ha, [
			{ resource: 'state', operation: 'list', 'additionalFields.resolveEntities': true },
		]);
		const [nameless, unknown, known] = items.map((item) => item.json);
		assert.strictEqual('entity' in nameless, false);
		assert.strictEqual('entity' in unknown, false);
		assert.strictEqual(known.entity.entity_id, 'light.a');
	});

	scenario('accept an entity type written with a trailing dot or spaces', async (ha) => {
		ha.results['config/device_registry/list'] = [];
		ha.results['config/entity_registry/list'] = [
			{ entity_id: 'sensor.temp' },
			{ entity_id: 'sensor_extra.temp' },
		];
		ha.results.get_states = [{ entity_id: 'sensor.temp' }, { entity_id: 'sensor_extra.temp' }];
		for (const resource of ['state', 'entity']) {
			const [items] = await execute(ha, [
				{ resource, operation: 'list', 'additionalFields.entityType': ' sensor. ' },
			]);
			assert.deepStrictEqual(
				items.map(({ json }) => json.entity_id),
				['sensor.temp'],
				resource,
			);
		}
	});

	scenario('send logbook times with the time zone of the workflow', async (ha) => {
		ha.results['logbook/get_events'] = [];
		const read = async (startTime, endTime, timezone = 'America/Phoenix') => {
			await execute(
				ha,
				[
					{
						resource: 'logbook',
						operation: 'read',
						startTime,
						'additionalFields.endTime': endTime,
					},
				],
				HomeAssistantWs,
				{ getTimezone: () => timezone },
			);
			return ha.received['logbook/get_events'];
		};
		assert.deepStrictEqual(await read('2026-12-28T08:00:00', '2026-12-28 09:30:00'), {
			start_time: '2026-12-28T15:00:00.000Z',
			end_time: '2026-12-28T16:30:00.000Z',
		});
		assert.deepStrictEqual(await read('2026-07-01T10:00:00', null, 'Europe/Berlin'), {
			start_time: '2026-07-01T08:00:00.000Z',
		});
		assert.deepStrictEqual(await read('2026-12-28', null, 'Europe/Berlin'), {
			start_time: '2026-12-27T23:00:00.000Z',
		});
		assert.deepStrictEqual(await read('2026-12-28T08:00:00-07:00'), {
			start_time: '2026-12-28T08:00:00-07:00',
		});
		assert.deepStrictEqual(await read('2026-12-28T08:00:00Z'), {
			start_time: '2026-12-28T08:00:00Z',
		});
		assert.deepStrictEqual(await read(new Date('2026-12-28T08:00:00Z')), {
			start_time: '2026-12-28T08:00:00.000Z',
		});
		await assert.rejects(read(''), /Start Time is required/);
	});

	scenario('target several areas and leave out unset fields', async (ha) => {
		await execute(ha, [
			serviceCall({ area_id: 'kitchen, hall', device_id: 'dev', brightness: null, message: '' }),
		]);
		assert.deepStrictEqual(ha.received.call_service.service_data, {
			area_id: ['kitchen', 'hall'],
			device_id: 'dev',
			message: '',
		});
		await assert.rejects(execute(ha, [serviceCall({}, { serviceId: '' })]), /Service is required/);
	});

	scenario('refuse an unknown resource or operation', async (ha) => {
		await assert.rejects(execute(ha, [{ resource: 'nothing' }]), /nothing/);
		await assert.rejects(
			execute(ha, [{ resource: 'logbook', operation: 'nothing', startTime: '2026-12-28' }]),
			/nothing/,
		);
	});
});

describe('review: editor helpers', { concurrency: true }, () => {
	const test = (credentials) =>
		credentialTest.homeAssistantWsApiTest.call({ logger }, { data: credentials });

	scenario('a failed credential test returns the reason', async (ha) => {
		const good = await ha.credentials();
		assert.strictEqual((await test({ ...good, protocol: undefined })).status, 'OK');
		assert.deepStrictEqual(await test({ ...good, host: `https://127.0.0.1:${ha.port}` }), {
			status: 'Error',
			message:
				'Host must not include a scheme such as "https://". Enter the host name and port, and choose the protocol separately.',
		});
		ha.rejectToken = true;
		const rejected = await test(good);
		assert.strictEqual(rejected.status, 'Error');
		assert.match(rejected.message, /rejected the API key/);
		await ha.down();
		const down = await test(good);
		assert.strictEqual(down.status, 'Error');
		assert.match(down.message, /connection to Home Assistant failed/);
	});

	scenario('map service fields to types that accept what Home Assistant expects', async (ha) => {
		ha.results.get_services = {
			light: {
				turn_on: {
					target: { entity: [{ domain: ['light'] }] },
					fields: {
						rgb_color: { selector: { color_rgb: {} } },
						hs_color: { selector: { object: {} } },
						kelvin: { selector: { color_temp: {} } },
						flash: {
							selector: { select: { options: [{ label: 'Long', value: 'long' }, 'short'] } },
						},
						tags: { selector: { select: { multiple: true, options: ['a', 'b'] } } },
						effect: { selector: { select: { custom_value: true, options: ['rainbow'] } } },
						nothing: { selector: { select: {} } },
						player: { selector: { entity: {} } },
						wait: { selector: { duration: {} } },
						on: { selector: { boolean: {} } },
					},
				},
			},
		};
		const { fields } = await getMappingColumns.call({
			getNodeParameter: (name) => (name === 'serviceDomainId' ? 'light' : 'turn_on'),
			getNode: () => ({ name: 'Editor', type: 'test', typeVersion: 1, parameters: {} }),
			getCredentials: ha.credentials,
			logger,
		});
		assert.deepStrictEqual(
			fields.map(({ id, type, required }) => [id, type, required]),
			[
				['entity_id', 'string', false],
				['device_id', 'string', false],
				['area_id', 'string', false],
				['floor_id', 'string', false],
				['label_id', 'string', false],
				['rgb_color', 'array', false],
				['hs_color', 'string', false],
				['kelvin', 'number', false],
				['flash', 'options', false],
				['tags', 'array', false],
				['effect', 'string', false],
				['nothing', 'string', false],
				['player', 'string', false],
				['wait', 'string', false],
				['on', 'boolean', false],
			],
		);
		assert.deepStrictEqual(fields.find(({ id }) => id === 'flash').options, [
			{ name: 'Long', value: 'long' },
			{ name: 'short', value: 'short' },
		]);
	});

	scenario('offer the domains of existing entities as entity types', async (ha) => {
		ha.results.get_config = { state: 'RUNNING', components: ['mqtt', 'met.weather'] };
		ha.results.get_states = [{ entity_id: 'sun.sun' }, { entity_id: 'light.bulb' }];
		ha.results['config/entity_registry/list'] = [
			{ entity_id: 'light.bulb' },
			{ entity_id: 'sensor.disabled' },
		];
		ha.results['config/device_registry/list'] = [];
		const { results } = await loadOptions(ha, 'search_entity_type_options');
		assert.deepStrictEqual(
			results,
			['light', 'sensor', 'sun'].map((domain) => ({ name: domain, value: domain })),
		);
	});

	scenario('name every dropdown entry', async (ha) => {
		ha.results.get_services = { script: { blink: { fields: {} }, named: { name: 'Named' } } };
		ha.results['config/device_registry/list'] = [
			{
				id: 'dev',
				name: 'Factory name',
				name_by_user: 'My lamp',
				manufacturer: 'Acme',
				model: 'L1',
			},
			{ id: 'bare' },
		];
		ha.results['config/entity_registry/list'] = [
			{ id: 'reg1', entity_id: 'light.lamp', device_id: 'dev' },
			{ id: 'reg2', entity_id: 'sensor.lonely' },
			{ id: 'reg3', entity_id: 'binary_sensor.door', device_id: 'dev', name: 'Door' },
		];
		ha.results['config/area_registry/list'] = [{ area_id: 'kitchen', name: '' }];
		ha.results['device_automation/trigger/list'] = [
			{ ...BUTTON_JSON, type: 'turned_on', entity_id: 'reg1' },
			{ ...BUTTON_JSON, type: 'turned_on', entity_id: 'reg3' },
		];

		assert.deepStrictEqual(await loadOptions(ha, 'load_service_options'), []);
		assert.deepStrictEqual(
			await loadOptions(ha, 'load_service_options', { serviceDomainId: 'script' }),
			[
				{ name: 'blink', value: 'blink', description: '' },
				{ name: 'Named', value: 'named', description: '' },
			],
		);
		assert.deepStrictEqual(await loadOptions(ha, 'load_device_options'), [
			{ name: 'My lamp', value: 'dev', description: 'Acme L1' },
			{ name: 'bare', value: 'bare', description: '' },
		]);
		assert.deepStrictEqual(await loadOptions(ha, 'load_entity_options'), [
			{ name: 'My lamp', value: 'light.lamp', description: 'light.lamp' },
			{ name: 'sensor.lonely', value: 'sensor.lonely', description: 'sensor.lonely' },
			{ name: 'Door', value: 'binary_sensor.door', description: 'My lamp: binary_sensor.door' },
		]);
		assert.deepStrictEqual(await loadOptions(ha, 'load_area_options'), [
			{ name: 'kitchen', value: 'kitchen' },
		]);
		assert.deepStrictEqual(
			(await loadOptions(ha, 'load_trigger_options', { deviceId: 'dev' })).map(
				(option) => option.name,
			),
			['turned_on (light.lamp)', 'turned_on (Door)'],
		);
	});

	scenario(
		'fill and search the dropdowns when registry rows lack the fields the code reads',
		async (ha) => {
			ha.results['config/device_registry/list'] = [{ id: null }, { id: 'dev', name: 'Lamp' }];
			ha.results['config/entity_registry/list'] = [
				{ entity_id: null },
				{ entity_id: 'light.lamp', name: 'Lamp' },
			];
			ha.results['config/area_registry/list'] = [{ area_id: null }, { area_id: 'lamp' }];
			ha.results['device_automation/trigger/list'] = [
				BUTTON_JSON,
				{ ...BUTTON_JSON, entity_id: 'light.lamp' },
			];
			for (const kind of ['entity', 'device', 'area']) {
				assert.strictEqual((await loadOptions(ha, `load_${kind}_options`))[0].name, '', kind);
				const { results } = await loadOptions(ha, `search_${kind}_options`, {}, 'lamp');
				assert.strictEqual(results.length, 1, kind);
			}
			ha.results['config/entity_registry/list'] = [{ entity_id: 'light.lamp', name: 'Lamp' }];
			const names = (await loadOptions(ha, 'load_trigger_options', { deviceId: 'device' })).map(
				(option) => option.name,
			);
			assert.deepStrictEqual(names, ['pressed', 'pressed (Lamp)']);
		},
	);
});

describe('fixes: harness', { concurrency: true }, () => {
	scenario('read resource locator values the way n8n hands them over', async (ha) => {
		const pick = (value) => ({ __rl: true, mode: 'list', value });
		ha.results['config/device_registry/list'] = [
			{ id: 'a', area_id: 'kitchen' },
			{ id: 'b', area_id: 'hall' },
		];
		ha.results['config/entity_registry/list'] = [
			{ entity_id: 'light.a', device_id: 'a' },
			{ entity_id: 'sensor.b', device_id: 'b' },
		];
		ha.results.get_states = [{ entity_id: 'light.a' }, { entity_id: 'sensor.b' }];
		const ids = async (parameters, key) =>
			(await execute(ha, [parameters]))[0].map((item) => item.json[key]);
		const list = (resource, field, value) => ({
			resource,
			operation: 'list',
			[`additionalFields.${field}`]: pick(value),
		});
		assert.deepStrictEqual(await ids(list('device', 'areaId', 'kitchen'), 'id'), ['a']);
		assert.deepStrictEqual(await ids(list('entity', 'areaId', 'hall'), 'entity_id'), ['sensor.b']);
		assert.deepStrictEqual(await ids(list('entity', 'entityType', 'light'), 'entity_id'), [
			'light.a',
		]);
		assert.deepStrictEqual(await ids(list('entity', 'deviceId', 'b'), 'entity_id'), ['sensor.b']);
		assert.deepStrictEqual(await ids(list('state', 'entityId', 'sensor.b'), 'entity_id'), [
			'sensor.b',
		]);
		assert.deepStrictEqual(await ids(list('state', 'entityType', 'light'), 'entity_id'), [
			'light.a',
		]);
		assert.deepStrictEqual(await ids(list('state', 'areaId', 'kitchen'), 'entity_id'), ['light.a']);
		await execute(ha, [
			{
				resource: 'serviceAction',
				operation: 'execute',
				serviceDomainId: pick('light'),
				serviceId: pick('turn_on'),
				serviceAttributeFields: { value: {} },
				additionalFields: {},
			},
		]);
		assert.strictEqual(ha.received.call_service.domain, 'light');
		assert.strictEqual(ha.received.call_service.service, 'turn_on');
	});
});

describe('fixes: client', { concurrency: true }, () => {
	scenario('editor dropdowns give up after the request timeout of the credential', async (ha) => {
		ha.ignore.add('config/area_registry/list');
		const waited = Promise.race([
			loadOptions(ha, 'load_area_options'),
			sleep(3000).then(() => {
				throw new Error('still waiting after 3 s');
			}),
		]);
		await assert.rejects(waited, /did not answer "config\/area_registry\/list" within 1 s/);
		await eventually(() => ha.clients.size === 0, 'close', 1000);
	});

	scenario(
		'action nodes report an unusable host as a node error, without connecting',
		async (ha) => {
			const credentials = async () => ({
				...(await ha.credentials()),
				host: `http://127.0.0.1:${ha.port}`,
			});
			for (const [Node, parameters] of [
				[HomeAssistantWs, { resource: 'area', operation: 'list' }],
				[HomeAssistantWsGeneric, { type: 'echo' }],
			]) {
				await assert.rejects(
					execute(ha, [parameters], Node, { getCredentials: credentials }),
					(error) => {
						assert.ok(error instanceof NodeOperationError);
						assert.match(error.message, /scheme/);
						return true;
					},
				);
			}
			assert.strictEqual(ha.attempts, 0);
		},
	);

	scenario(
		'a credential saved before the timing settings existed still reconnects',
		async (ha, start) => {
			const credentials = async () => ({
				...(await ha.credentials()),
				protocol: undefined,
				reconnectDelay: undefined,
				requestTimeout: undefined,
			});
			const run = await start({ credentials });
			ha.dropClients();
			await eventually(() => ha.connections === 2, 'second connection');
			await assertReceivesEventsOnce(ha, run);
		},
	);

	scenario(
		'a command refused while connecting is named, with the code of Home Assistant',
		async (ha) => {
			ha.refuse.add('get_config');
			await assert.rejects(
				execute(ha, [{ resource: 'area', operation: 'list' }]),
				/Home Assistant refused a command: Refused \(code no\)/,
			);
		},
	);
});

describe('fixes: operations', { concurrency: true }, () => {
	scenario('ask Home Assistant once however many input items there are', async (ha) => {
		ha.results['config/device_registry/list'] = [
			{ id: 'a', area_id: 'kitchen' },
			{ id: 'b', area_id: 'hall' },
		];
		ha.results['config/entity_registry/list'] = [
			{ entity_id: 'light.a', device_id: 'a' },
			{ entity_id: 'sensor.b', device_id: 'b' },
		];
		const three = (item) => execute(ha, [item, item, item]);
		await three({ resource: 'device', operation: 'list' });
		assert.strictEqual(ha.counts['config/device_registry/list'], 1);
		ha.counts = {};
		const [entities] = await three({
			resource: 'entity',
			operation: 'list',
			'additionalFields.entityType': 'light',
		});
		assert.strictEqual(ha.counts['config/device_registry/list'], 1);
		assert.strictEqual(ha.counts['config/entity_registry/list'], 1);
		assert.deepStrictEqual(
			entities.map((item) => item.json.entity_id),
			['light.a', 'light.a', 'light.a'],
		);
		assert.notStrictEqual(entities[0].json, entities[1].json);
		ha.counts = {};
		await three({ resource: 'config', operation: 'get' });
		assert.strictEqual(ha.counts.get_config, 2); // one while connecting, one for all three items
	});

	scenario(
		'with Continue On Fail, one failed fetch gives every item the same error',
		async (ha) => {
			ha.refuse.add('config/device_registry/list');
			const item = { resource: 'device', operation: 'list' };
			const output = await execute(ha, [item, item, item], HomeAssistantWs, {
				continueOnFail: () => true,
			});
			assert.deepStrictEqual(output, [
				[
					{ json: { error: 'Refused', code: 'no' }, pairedItem: { item: 0 } },
					{ json: { error: 'Refused', code: 'no' }, pairedItem: { item: 1 } },
					{ json: { error: 'Refused', code: 'no' }, pairedItem: { item: 2 } },
				],
			]);
			assert.strictEqual(ha.counts['config/device_registry/list'], 1);
		},
	);

	scenario('filter each input item by its own settings', async (ha) => {
		ha.results['config/device_registry/list'] = [
			{ id: 'a', area_id: 'kitchen' },
			{ id: 'b', area_id: 'hall' },
		];
		const item = (area) => ({
			resource: 'device',
			operation: 'list',
			'additionalFields.areaId': area,
		});
		const [devices] = await execute(ha, [item('kitchen'), item('hall'), item(' ')]);
		assert.deepStrictEqual(
			devices.map(({ json, pairedItem }) => [json.id, pairedItem.item]),
			[
				['a', 0],
				['b', 1],
				['a', 2],
				['b', 2],
			],
		);
	});

	scenario('logbook and service calls reach Home Assistant unchanged', async (ha) => {
		ha.results['logbook/get_events'] = [];
		await execute(ha, [
			{
				resource: 'logbook',
				operation: 'read',
				startTime: '2026-01-01T00:00:00Z',
				'additionalFields.endTime': '2026-01-02T00:00:00Z',
				'additionalFields.entityIds': ['light.a'],
			},
		]);
		assert.deepStrictEqual(ha.received['logbook/get_events'], {
			start_time: '2026-01-01T00:00:00Z',
			end_time: '2026-01-02T00:00:00Z',
			entity_ids: ['light.a'],
		});
		await callService(ha);
		assert.deepStrictEqual(ha.received.call_service, {
			domain: 'lock',
			service: 'unlock',
			service_data: { entity_id: 'lock.door' },
		});
		const withOption = (response) =>
			execute(ha, [
				{
					resource: 'serviceAction',
					operation: 'execute',
					serviceDomainId: 'lock',
					serviceId: 'unlock',
					serviceAttributeFields: { value: {} },
					additionalFields: { response },
				},
			]);
		await withOption(false);
		assert.strictEqual(ha.received.call_service.return_response, false);
		await withOption(true);
		assert.strictEqual(ha.received.call_service.return_response, true);
	});

	scenario('a routine connection logs nothing above debug', async (ha) => {
		ha.results['config/area_registry/list'] = [];
		const info = [];
		const warn = [];
		const error = [];
		await execute(ha, [{ resource: 'area', operation: 'list' }], HomeAssistantWs, {
			logger: {
				...logger,
				info: (message) => info.push(message),
				warn: (message) => warn.push(message),
				error: (message) => error.push(message),
			},
		});
		await eventually(() => ha.clients.size === 0, 'close', 1000);
		assert.deepStrictEqual(info, []);
		assert.deepStrictEqual(warn, []);
		assert.deepStrictEqual(error, []);
	});

	scenario('refuse a blank category scope', async (ha) => {
		await assert.rejects(
			execute(ha, [{ resource: 'category', operation: 'list', categoryScope: ' ' }]),
			/Category Scope is required/,
		);
	});
});
