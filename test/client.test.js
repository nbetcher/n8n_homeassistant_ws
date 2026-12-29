// The parts below the nodes, each on its own: the error classes, the commands over a stand-in
// channel, one connection with its own timing, and a session that keeps a subscription alive.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { setTimeout: sleep } = require('node:timers/promises');

const {
	BUTTON_JSON,
	eventually,
	FakeHomeAssistant,
	logger,
} = require('../test-support/fakeHomeAssistant');

const NODES = '../dist/nodes/HomeAssistantWS/';
const errors = require(NODES + 'errors');
const { HomeAssistant } = require(NODES + 'HomeAssistant');
const { Session } = require(NODES + 'Session');
const { SocketConnection } = require(NODES + 'SocketConnection');
const { DEFAULT_TIMING } = require(NODES + 'timing');

const { AccessError, CommandError, ConfigurationError, ConnectionError } = errors;

/** Short limits, handed to one connection or session. The defaults stay as they are. */
const QUICK = {
	...DEFAULT_TIMING,
	handshakeMs: 1000,
	readyMs: 2000,
	startPollMs: 50,
	settleMs: 100,
	subscribeMs: 500,
	pingIntervalMs: 500,
	pongMs: 300,
};

/** Stands in for a connection: answers from a table and remembers what was asked. */
function channelWith(answers = {}) {
	const channel = {
		requests: [],
		subscriptions: [],
		sent: [],
		async request(type, params) {
			channel.requests.push({ type, params });
			const answer = answers[type];
			if (answer instanceof Error) throw answer;
			return typeof answer === 'function' ? answer(params) : answer;
		},
		async subscribe(type, params, onEvent) {
			if (answers[type] instanceof Error) throw answers[type];
			channel.subscriptions.push({ type, params, onEvent });
		},
		async send(type, params) {
			channel.sent.push({ type, params });
		},
	};
	return channel;
}

function sessionWith(ha, settings = {}) {
	return new Session(
		{
			host: `127.0.0.1:${ha.port}`,
			apiKey: 'token',
			restore: true,
			reconnectDelaySeconds: 1,
			...settings,
		},
		logger,
		QUICK,
	);
}

describe('errors', () => {
	it('each error carries the name of its class', () => {
		for (const name of ['AccessError', 'CommandError', 'ConfigurationError', 'ConnectionError']) {
			const error = new errors[name]('went wrong');
			assert.strictEqual(error.name, name);
			assert.strictEqual(error.message, 'went wrong');
			assert.ok(error instanceof Error);
		}
	});

	it('a command error keeps the code of Home Assistant', () => {
		assert.strictEqual(new CommandError('Refused', 'not_found').code, 'not_found');
	});
});

describe('commands over a stand-in channel', () => {
	it('a list is asked for by its command and returned as it came', async () => {
		const channel = channelWith({ 'config/area_registry/list': [{ area_id: 'kitchen' }] });
		assert.deepStrictEqual(await new HomeAssistant(channel).getAreas(), [{ area_id: 'kitchen' }]);
		assert.deepStrictEqual(channel.requests, [
			{ type: 'config/area_registry/list', params: undefined },
		]);
	});

	it('an answer that is no list counts as an empty one', async () => {
		const assistant = new HomeAssistant(channelWith({ 'config/device_registry/list': null }));
		assert.deepStrictEqual(await assistant.getDevices(), []);
	});

	it('a service call asks for the response only when told to', async () => {
		const channel = channelWith();
		const assistant = new HomeAssistant(channel);
		await assistant.callService({ domain: 'light', service: 'turn_on', serviceData: { a: 1 } });
		await assistant.callService({
			domain: 'light',
			service: 'turn_on',
			serviceData: {},
			returnResponse: false,
		});
		assert.deepStrictEqual(
			channel.requests.map((request) => request.params),
			[
				{ domain: 'light', service: 'turn_on', service_data: { a: 1 } },
				{ domain: 'light', service: 'turn_on', service_data: {}, return_response: false },
			],
		);
	});

	it('the services of a domain carry their ID and domain', async () => {
		const assistant = new HomeAssistant(
			channelWith({
				get_services: { light: { turn_on: { name: 'Turn on' } }, switch: { toggle: {} } },
			}),
		);
		assert.deepStrictEqual(await assistant.getServiceActions(' light '), [
			{ name: 'Turn on', id: 'turn_on', domain: 'light' },
		]);
		assert.deepStrictEqual(await assistant.getServiceDomains(), ['light', 'switch']);
	});

	it('device triggers are subscribed to in one command', async () => {
		const channel = channelWith({ 'device_automation/trigger/list': [BUTTON_JSON] });
		const { triggerId } = require(NODES + 'model/Trigger');
		const onEvent = () => {};
		await new HomeAssistant(channel).subscribeDeviceTriggers(
			{ deviceId: 'device', triggerIds: [triggerId(BUTTON_JSON)] },
			onEvent,
		);
		assert.deepStrictEqual(channel.subscriptions, [
			{ type: 'subscribe_trigger', params: { trigger: [BUTTON_JSON] }, onEvent },
		]);
	});

	it('a device trigger that is missing is a configuration error, and nothing is subscribed', async () => {
		const channel = channelWith({ 'device_automation/trigger/list': [] });
		await assert.rejects(
			new HomeAssistant(channel).subscribeDeviceTriggers(
				{ deviceId: 'device', triggerIds: ['gone'] },
				() => {},
			),
			(error) => error instanceof ConfigurationError && /not found/.test(error.message),
		);
		assert.deepStrictEqual(channel.subscriptions, []);
	});

	it('a command without a result is only sent', async () => {
		const channel = channelWith();
		await new HomeAssistant(channel).sendWithoutResult('fire_event', { event_type: 'x' });
		assert.deepStrictEqual(channel.sent, [{ type: 'fire_event', params: { event_type: 'x' } }]);
		assert.deepStrictEqual(channel.requests, []);
	});
});

describe('one connection', () => {
	it('takes its own timing and leaves the defaults alone', async () => {
		const ha = await FakeHomeAssistant.start();
		ha.ignore.add('auth');
		const connection = new SocketConnection(
			`ws://127.0.0.1:${ha.port}/api/websocket`,
			'token',
			logger,
			{
				timing: { ...DEFAULT_TIMING, readyMs: 150 },
			},
		);
		try {
			const started = Date.now();
			await assert.rejects(
				connection.ready,
				(error) => error instanceof ConnectionError && /did not become ready/.test(error.message),
			);
			assert.ok(Date.now() - started < 2000);
			assert.strictEqual(DEFAULT_TIMING.readyMs, 45000);
		} finally {
			connection.close();
			await ha.down();
		}
	});

	it('a request names its time limit in seconds when it runs out', async () => {
		const ha = await FakeHomeAssistant.start();
		const connection = new SocketConnection(
			`ws://127.0.0.1:${ha.port}/api/websocket`,
			'token',
			logger,
			{
				timing: QUICK,
			},
		);
		try {
			await connection.ready;
			ha.ignore.add('get_states');
			await assert.rejects(connection.request('get_states', {}, 200), {
				message: 'Home Assistant did not answer "get_states" within 0.2 s',
			});
		} finally {
			connection.close();
			await ha.down();
		}
	});
});

describe('a session that keeps a subscription', () => {
	it('subscribes on the first connection and again on every later one', async () => {
		const ha = await FakeHomeAssistant.start();
		const session = sessionWith(ha);
		const failures = [];
		try {
			await session.keepSubscribed(
				(assistant) => assistant.subscribeEvents('state_changed', () => {}),
				(error) => failures.push(error),
			);
			assert.strictEqual(ha.counts.subscribe_events, 1);
			ha.dropClients();
			await eventually(() => ha.counts.subscribe_events === 2, 'a second subscription');
			assert.deepStrictEqual(failures, []);
		} finally {
			session.close();
			await ha.down();
		}
	});

	it('a first subscription that Home Assistant refuses rejects, and is not reported a second time', async () => {
		const ha = await FakeHomeAssistant.start();
		ha.refuse.add('subscribe_events');
		const session = sessionWith(ha);
		const failures = [];
		try {
			await assert.rejects(
				session.keepSubscribed(
					(assistant) => assistant.subscribeEvents('state_changed', () => {}),
					(error) => failures.push(error),
				),
				(error) => error instanceof CommandError,
			);
			await sleep(1300);
			assert.deepStrictEqual(failures, []);
			assert.strictEqual(ha.connections, 1, 'it gave up and did not connect again');
		} finally {
			session.close();
			await ha.down();
		}
	});

	it('a later subscription that Home Assistant refuses is reported once, and ends the session', async () => {
		const ha = await FakeHomeAssistant.start();
		const session = sessionWith(ha);
		const failures = [];
		try {
			await session.keepSubscribed(
				(assistant) => assistant.subscribeEvents('state_changed', () => {}),
				(error) => failures.push(error),
			);
			ha.refuse.add('subscribe_events');
			ha.dropClients();
			await eventually(() => failures.length === 1, 'the failure to be reported');
			assert.ok(failures[0] instanceof CommandError);
			await sleep(1300);
			assert.strictEqual(failures.length, 1);
			assert.strictEqual(ha.connections, 2, 'it gave up and did not connect again');
		} finally {
			session.close();
			await ha.down();
		}
	});

	it('a later connection that is refused access is reported once', async () => {
		const ha = await FakeHomeAssistant.start();
		const session = sessionWith(ha);
		const failures = [];
		try {
			await session.keepSubscribed(
				(assistant) => assistant.subscribeEvents('state_changed', () => {}),
				(error) => failures.push(error),
			);
			ha.rejectToken = true;
			ha.dropClients();
			await eventually(() => failures.length === 1, 'the failure to be reported');
			assert.ok(failures[0] instanceof AccessError);
			await sleep(1300);
			assert.strictEqual(failures.length, 1);
		} finally {
			session.close();
			await ha.down();
		}
	});

	it('a subscription that gets no confirmation drops the connection, so that the next one tries again', async () => {
		const ha = await FakeHomeAssistant.start();
		const session = sessionWith(ha);
		const failures = [];
		try {
			ha.ignore.add('subscribe_events');
			await assert.rejects(
				session.keepSubscribed(
					(assistant) => assistant.subscribeEvents('state_changed', () => {}),
					(error) => failures.push(error),
				),
				(error) => error instanceof ConnectionError,
			);
			ha.ignore.delete('subscribe_events');
			await eventually(() => ha.connections === 2, 'a second connection');
			await eventually(() => ha.counts.subscribe_events === 2, 'a second subscription');
			assert.deepStrictEqual(failures, []);
		} finally {
			session.close();
			await ha.down();
		}
	});

	it('a subscription that is still under way when its connection is lost does not land on the next one', async () => {
		const ha = await FakeHomeAssistant.start();
		const session = sessionWith(ha);
		let release;
		const held = new Promise((resolve) => (release = resolve));
		let attempts = 0;
		try {
			const first = session.keepSubscribed(
				async (assistant) => {
					attempts++;
					await held;
					await assistant.subscribeEvents('state_changed', () => {});
				},
				() => {},
			);
			first.catch(() => {});
			await eventually(() => attempts === 1, 'the first attempt');
			ha.dropClients();
			await eventually(() => attempts === 2, 'the attempt on the second connection');
			release();
			await assert.rejects(first, (error) => error instanceof ConnectionError);
			await eventually(() => ha.counts.subscribe_events >= 1, 'a subscription');
			await sleep(200);
			assert.strictEqual(ha.counts.subscribe_events, 1);
		} finally {
			session.close();
			await ha.down();
		}
	});

	it('a session that does not restore connections ends with its one connection', async () => {
		const ha = await FakeHomeAssistant.start();
		const session = sessionWith(ha, { restore: false });
		try {
			await session.connected();
			assert.deepStrictEqual(await session.assistant.getAreas(), []);
			ha.dropClients();
			await sleep(1300);
			assert.strictEqual(ha.connections, 1);
			await assert.rejects(
				session.assistant.getAreas(),
				(error) => error instanceof ConnectionError,
			);
		} finally {
			session.close();
			await ha.down();
		}
	});
});
