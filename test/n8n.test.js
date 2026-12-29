// Runs the built nodes inside n8n's own execution contexts against a fake Home Assistant:
// npm run build && npm test
const assert = require('node:assert');
const { describe, it } = require('node:test');

const { FakeHomeAssistant } = require('../test-support/fakeHomeAssistant');
const { callEditorMethod, executeNode, startTriggerNode } = require('../test-support/n8n');

const NODES = '../dist/nodes/HomeAssistantWS/';
const { HomeAssistantWs } = require(NODES + 'HomeAssistantWs.node');
const { HomeAssistantWsTrigger } = require(NODES + 'HomeAssistantWsTrigger.node');
const { triggerId } = require(NODES + 'model/Trigger');

function inN8n(name, test) {
	it(name, { timeout: 20000 }, async () => {
		const ha = await FakeHomeAssistant.start();
		try {
			await test(ha);
		} finally {
			await ha.down().catch(() => {});
		}
	});
}

const byId = (value) => ({ __rl: true, mode: 'name', value });

/** A field of the service field mapper, as the editor stores it in the parameter. */
const mapperField = (id, type) => ({
	id,
	displayName: id,
	type,
	required: false,
	display: true,
	defaultMatch: true,
	canBeUsedToMatch: true,
});

function serviceCall(fields, schema) {
	return {
		resource: 'serviceAction',
		operation: 'execute',
		serviceDomainId: byId('light'),
		serviceId: byId('turn_on'),
		serviceAttributeFields: {
			mappingMode: 'defineBelow',
			value: fields,
			matchingColumns: [],
			schema,
			attemptToConvertTypes: false,
			convertFieldsToString: false,
		},
		additionalFields: {},
	};
}

describe('in n8n: service actions', { concurrency: true }, () => {
	inN8n('a list typed into a list field is sent as a list', async (ha) => {
		// The editor stores what is typed into an array field as text.
		const parameters = serviceCall({ entity_id: 'light.desk', rgb_color: '[255, 0, 0]' }, [
			mapperField('entity_id', 'string'),
			mapperField('rgb_color', 'array'),
		]);

		await executeNode(HomeAssistantWs, parameters, { ha });

		assert.deepStrictEqual(ha.received.call_service.service_data, {
			entity_id: 'light.desk',
			rgb_color: [255, 0, 0],
		});
	});

	inN8n('a number field fed text by an expression is sent as a number', async (ha) => {
		const parameters = serviceCall({ entity_id: 'light.desk', brightness: '={{ "128" }}' }, [
			mapperField('entity_id', 'string'),
			mapperField('brightness', 'number'),
		]);

		await executeNode(HomeAssistantWs, parameters, { ha });

		assert.strictEqual(ha.received.call_service.service_data.brightness, 128);
	});
});

describe('in n8n: service actions keep what expressions supply', { concurrency: true }, () => {
	inN8n('a list from an expression in a text-typed field is sent as a list', async (ha) => {
		const parameters = serviceCall(
			{ entity_id: '={{ ["light.desk", "light.shelf"] }}', data: '={{ { level: 3 } }}' },
			[mapperField('entity_id', 'string'), mapperField('data', 'string')],
		);

		await executeNode(HomeAssistantWs, parameters, { ha });

		assert.deepStrictEqual(ha.received.call_service.service_data, {
			entity_id: ['light.desk', 'light.shelf'],
			data: { level: 3 },
		});
	});
});

const BUTTON = { platform: 'device', domain: 'button', device_id: 'device', type: 'pressed' };
const TEMPERATURE = {
	platform: 'device',
	domain: 'sensor',
	device_id: 'device',
	entity_id: 'registry-id-of-the-sensor',
	type: 'temperature',
};
const SENSOR_SETTINGS = [
	{ name: 'above', optional: true, type: 'float', description: { suffix: '°C' } },
	{ name: 'below', optional: true, type: 'float', description: { suffix: '°C' } },
	{ name: 'for', optional: true, type: 'positive_time_period_dict' },
];

/** A device with a button and a temperature sensor. Like Home Assistant, the sensor trigger needs a threshold. */
function withSensorDevice(ha) {
	ha.results['device_automation/trigger/list'] = [BUTTON, TEMPERATURE];
	ha.answer = (type, { trigger }) => {
		if (type === 'device_automation/trigger/capabilities') {
			return trigger.domain === 'sensor' ? { extra_fields: SENSOR_SETTINGS } : {};
		}
	};
	ha.refuseWhen = (type, { trigger }) =>
		type === 'subscribe_trigger' &&
		trigger.some(
			(one) => one.domain === 'sensor' && one.above === undefined && one.below === undefined,
		);
}

function deviceTrigger(triggers, settings, schema = []) {
	return {
		resource: 'trigger',
		deviceId: 'device',
		triggerId: triggers.map(triggerId),
		triggerSettings: {
			mappingMode: 'defineBelow',
			value: settings,
			matchingColumns: [],
			schema,
			attemptToConvertTypes: false,
			convertFieldsToString: false,
		},
	};
}

describe('in n8n: device triggers that take settings', { concurrency: true }, () => {
	inN8n('a sensor trigger is subscribed with its threshold', async (ha) => {
		withSensorDevice(ha);
		const parameters = deviceTrigger([TEMPERATURE], { above: '25' }, [
			mapperField('above', 'number'),
		]);

		const run = await startTriggerNode(HomeAssistantWsTrigger, parameters, { ha });
		await run.stop();

		assert.deepStrictEqual(ha.received.subscribe_trigger.trigger, [{ ...TEMPERATURE, above: 25 }]);
	});

	inN8n('a setting goes only to the triggers that take it', async (ha) => {
		withSensorDevice(ha);
		const parameters = deviceTrigger([BUTTON, TEMPERATURE], { below: 5 }, [
			mapperField('below', 'number'),
		]);

		const run = await startTriggerNode(HomeAssistantWsTrigger, parameters, { ha });
		await run.stop();

		assert.deepStrictEqual(ha.received.subscribe_trigger.trigger, [
			BUTTON,
			{ ...TEMPERATURE, below: 5 },
		]);
	});

	inN8n('a refused trigger that takes settings says which', async (ha) => {
		withSensorDevice(ha);
		const parameters = deviceTrigger([TEMPERATURE], null);

		await assert.rejects(
			startTriggerNode(HomeAssistantWsTrigger, parameters, { ha }),
			/Refused.*takes settings \(above, below, for\).*Trigger Settings/s,
		);
	});

	inN8n('a setting that no selected trigger takes is an error', async (ha) => {
		withSensorDevice(ha);
		const parameters = deviceTrigger([BUTTON], { above: 3 }, [mapperField('above', 'number')]);

		await assert.rejects(
			startTriggerNode(HomeAssistantWsTrigger, parameters, { ha }),
			/No selected device trigger takes the setting: above/,
		);
		assert.strictEqual(ha.counts.subscribe_trigger, undefined);
	});

	inN8n('the editor offers the settings of the selected triggers', async (ha) => {
		withSensorDevice(ha);
		const parameters = deviceTrigger([BUTTON, TEMPERATURE], null);

		const { fields } = await callEditorMethod(
			HomeAssistantWsTrigger,
			'resourceMapping',
			'getTriggerSettingColumns',
			parameters,
			{ ha },
		);

		assert.deepStrictEqual(
			fields.map(({ id, displayName, type, required }) => ({ id, displayName, type, required })),
			[
				{ id: 'above', displayName: 'Above (°C)', type: 'number', required: false },
				{ id: 'below', displayName: 'Below (°C)', type: 'number', required: false },
				{ id: 'for', displayName: 'For', type: 'object', required: false },
			],
		);
	});

	inN8n('the editor says so when the selected triggers take no settings', async (ha) => {
		withSensorDevice(ha);

		const result = await callEditorMethod(
			HomeAssistantWsTrigger,
			'resourceMapping',
			'getTriggerSettingColumns',
			deviceTrigger([BUTTON], null),
			{ ha },
		);

		assert.deepStrictEqual(result.fields, []);
		assert.match(result.emptyFieldsNotice, /take no settings/);
	});
});

describe('in n8n: the credential', { concurrency: true }, () => {
	const listAreas = { resource: 'area', operation: 'list' };
	const withApiKey = (ha, apiKey) => async () => ({ ...(await ha.credentials()), apiKey });

	inN8n('an API key pasted with blanks or a line break around it is accepted', async (ha) => {
		ha.expectedToken = 'token';

		await executeNode(HomeAssistantWs, listAreas, { ha, credentials: withApiKey(ha, ' token\n') });

		assert.strictEqual(ha.counts['config/area_registry/list'], 1);
	});

	for (const [name, apiKey] of [
		['a missing', undefined],
		['an empty', ''],
		['a blank', '  '],
	]) {
		inN8n(`${name} API key is refused without trying it on Home Assistant`, async (ha) => {
			await assert.rejects(
				executeNode(HomeAssistantWs, listAreas, { ha, credentials: withApiKey(ha, apiKey) }),
				/API Key is required/,
			);
			// Every rejected login counts toward a ban of this address.
			assert.strictEqual(ha.attempts, 0);
		});
	}
});
