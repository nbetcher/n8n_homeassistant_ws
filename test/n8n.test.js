// Runs the built nodes inside n8n's own execution contexts against a fake Home Assistant:
// npm run build && npm test
const assert = require('node:assert');
const { describe, it } = require('node:test');

const { FakeHomeAssistant } = require('../test-support/fakeHomeAssistant');
const { executeNode } = require('../test-support/n8n');

const NODES = '../dist/nodes/HomeAssistantWS/';
const { HomeAssistantWs } = require(NODES + 'HomeAssistantWs.node');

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
