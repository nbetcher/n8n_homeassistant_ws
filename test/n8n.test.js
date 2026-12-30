// Runs the built nodes inside n8n's own execution contexts against a fake Home Assistant:
// npm run build && npm test
const assert = require('node:assert');
const { setTimeout: sleep } = require('node:timers/promises');
const { describe, it } = require('node:test');

const {
	FakeHomeAssistant,
	eventually,
	selfSignedCertificate,
} = require('../test-support/fakeHomeAssistant');
const { callEditorMethod, executeNode, startTriggerNode } = require('../test-support/n8n');

const NODES = '../dist/nodes/HomeAssistantWS/';
const { HomeAssistantWs } = require(NODES + 'HomeAssistantWs.node');
const { HomeAssistantWsTrigger } = require(NODES + 'HomeAssistantWsTrigger.node');
const { HomeAssistantWsGenericTrigger } = require(NODES + 'HomeAssistantWsGenericTrigger.node');
const { triggerId } = require(NODES + 'model/Trigger');

function inN8n(name, test, settings) {
	it(name, { timeout: 20000 }, async () => {
		const ha = await FakeHomeAssistant.start(settings);
		try {
			await test(ha);
		} finally {
			await ha.down().catch(() => {});
		}
	});
}

/**
 * Like assert.rejects, for a trigger. A trigger that starts although it should not is stopped first:
 * left running, it would keep the test process alive and hide the failure behind a hang.
 */
async function assertDoesNotStart(starting, expected) {
	let run;
	try {
		run = await starting;
	} catch (error) {
		assert.throws(() => {
			throw error;
		}, expected);
		return;
	}
	await run.stop();
	assert.fail('The trigger started');
}

const byId = (value) => ({ __rl: true, mode: 'id', value });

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
		event: 'trigger',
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

		await assertDoesNotStart(
			startTriggerNode(HomeAssistantWsTrigger, parameters, { ha }),
			/Refused.*takes settings that are not set \(above, below, for\).*Trigger Settings/s,
		);
	});

	inN8n('a setting that no selected trigger takes is an error', async (ha) => {
		withSensorDevice(ha);
		const parameters = deviceTrigger([BUTTON], { above: 3 }, [mapperField('above', 'number')]);

		await assertDoesNotStart(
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

const SERVICES = {
	light: { turn_on: { name: 'Turn on', fields: {}, target: {} } },
	switch: { turn_on: { name: 'Turn on', fields: {} } },
};

describe('in n8n: IDs with blanks around them', { concurrency: true }, () => {
	inN8n('a service domain with a blank after it lists the services of that domain', async (ha) => {
		ha.results.get_services = SERVICES;
		const parameters = {
			resource: 'serviceAction',
			operation: 'list',
			serviceDomainId: byId('light '),
		};

		const output = await executeNode(HomeAssistantWs, parameters, { ha });

		assert.deepStrictEqual(
			output.map(({ json }) => `${json.domain}.${json.id}`),
			['light.turn_on'],
		);
	});

	inN8n('the fields of a service are found when its IDs have blanks around them', async (ha) => {
		ha.results.get_services = SERVICES;
		const parameters = {
			resource: 'serviceAction',
			operation: 'execute',
			serviceDomainId: byId(' light'),
			serviceId: byId('turn_on '),
		};

		const { fields } = await callEditorMethod(
			HomeAssistantWs,
			'resourceMapping',
			'getMappingColumns',
			parameters,
			{ ha },
		);

		assert.ok(fields.some((field) => field.id === 'entity_id'));
	});

	inN8n('a category scope is sent without the blanks around it', async (ha) => {
		const parameters = { resource: 'category', operation: 'list', categoryScope: ' automation ' };

		await executeNode(HomeAssistantWs, parameters, { ha });

		assert.deepStrictEqual(ha.received['config/category_registry/list'], { scope: 'automation' });
	});

	inN8n('a state trigger matches its entity when the ID has blanks around it', async (ha) => {
		const run = await startTriggerNode(
			HomeAssistantWsTrigger,
			{ event: 'state', entityId: ' sensor.reader ' },
			{ ha },
		);
		try {
			await eventually(() => ha.subscribed, 'subscription');
			ha.fire('state_changed', { entity_id: 'sensor.reader' });
			ha.fire('state_changed', { entity_id: 'sensor.other' });
			await eventually(() => run.emitted.length > 0, 'the event');
			assert.strictEqual(run.emitted.length, 1);
		} finally {
			await run.stop();
		}
	});

	inN8n('a device trigger is found when its ID has blanks around it', async (ha) => {
		const parameters = {
			event: 'trigger',
			deviceId: ' device ',
			triggerId: [` ${triggerId(BUTTON)} `],
		};

		const run = await startTriggerNode(HomeAssistantWsTrigger, parameters, { ha });
		await run.stop();

		assert.deepStrictEqual(ha.received['device_automation/trigger/list'], { device_id: 'device' });
		assert.strictEqual(ha.counts.subscribe_trigger, 1);
	});
});

describe('in n8n: triggers of one device that differ only by domain', { concurrency: true }, () => {
	const LOCK = { ...BUTTON, domain: 'lock' };
	const start = (ha, id) =>
		startTriggerNode(
			HomeAssistantWsTrigger,
			{ event: 'trigger', deviceId: 'device', triggerId: [id] },
			{ ha },
		);

	inN8n('have IDs of their own, and only the selected one is subscribed to', async (ha) => {
		ha.results['device_automation/trigger/list'] = [BUTTON, LOCK];
		const options = await callEditorMethod(
			HomeAssistantWsTrigger,
			'loadOptions',
			'loadTriggerOptions',
			{ event: 'trigger', deviceId: 'device' },
			{ ha },
		);
		assert.strictEqual(new Set(options.map((option) => option.value)).size, 2);

		const run = await start(ha, triggerId(LOCK));
		await run.stop();
		assert.deepStrictEqual(ha.received.subscribe_trigger.trigger, [LOCK]);
	});

	inN8n('an ID saved without the domain selects what it always did', async (ha) => {
		ha.results['device_automation/trigger/list'] = [BUTTON, LOCK];
		const run = await start(ha, 'device/pressed');
		await run.stop();
		assert.deepStrictEqual(ha.received.subscribe_trigger.trigger, [BUTTON, LOCK]);
	});
});

describe('in n8n: blank and single values', { concurrency: true }, () => {
	inN8n('a target field that was added and cleared is not sent', async (ha) => {
		const parameters = serviceCall({ entity_id: '', area_id: 'kitchen', message: '' }, [
			mapperField('entity_id', 'string'),
			mapperField('area_id', 'string'),
			mapperField('message', 'string'),
		]);

		await executeNode(HomeAssistantWs, parameters, { ha });

		// A blank target means no such target. A blank in any other field is a value.
		assert.deepStrictEqual(ha.received.call_service.service_data, {
			area_id: 'kitchen',
			message: '',
		});
	});

	inN8n('a single logbook ID from an expression is sent as a list', async (ha) => {
		const parameters = {
			resource: 'logbook',
			operation: 'read',
			startTime: '2026-01-01T00:00:00Z',
			additionalFields: {
				entityIds: '={{ "sensor.reader" }}',
				deviceIds: '={{ "one, two" }}',
			},
		};

		await executeNode(HomeAssistantWs, parameters, { ha });

		assert.deepStrictEqual(ha.received['logbook/get_events'].entity_ids, ['sensor.reader']);
		assert.deepStrictEqual(ha.received['logbook/get_events'].device_ids, ['one', 'two']);
	});
});

describe('in n8n: requests per execution', { concurrency: true }, () => {
	inN8n(
		'listing services asks Home Assistant once, however many input items there are',
		async (ha) => {
			ha.results.get_services = SERVICES;
			const parameters = {
				resource: 'serviceAction',
				operation: 'list',
				serviceDomainId: {
					__rl: true,
					mode: 'id',
					value: '={{ $json.domain }}',
				},
			};
			const items = [
				{ json: { domain: 'light' } },
				{ json: { domain: 'switch' } },
				{ json: { domain: '' } },
			];

			const output = await executeNode(HomeAssistantWs, parameters, { ha, items });

			assert.strictEqual(ha.counts.get_services, 1);
			assert.deepStrictEqual(
				output.map(({ json, pairedItem }) => `${pairedItem.item}: ${json.domain}.${json.id}`),
				['0: light.turn_on', '1: switch.turn_on', '2: light.turn_on', '2: switch.turn_on'],
			);
			// Items must not share objects.
			assert.notStrictEqual(output[0].json, output[2].json);
		},
	);
});

describe('in n8n: events that are not one object', { concurrency: true }, () => {
	async function received(ha, event) {
		const run = await startTriggerNode(
			HomeAssistantWsGenericTrigger,
			{ type: 'config_entries/subscribe' },
			{ ha },
		);
		try {
			await eventually(() => ha.counts['config_entries/subscribe'] === 1, 'subscription');
			const [client] = ha.clients;
			const { id } = ha.lastCommand;
			client.send(JSON.stringify({ type: 'event', id, event }));
			await eventually(() => run.emitted.length > 0, 'the event');
			return run.emitted.map(({ json }) => json);
		} finally {
			await run.stop();
		}
	}

	inN8n('a list event becomes one item for each entry', async (ha) => {
		const entries = [
			{ type: null, entry: { entry_id: 'a' } },
			{ type: 'added', entry: { entry_id: 'b' } },
		];

		assert.deepStrictEqual(await received(ha, entries), entries);
	});

	inN8n('an event that is a plain value is put under result', async (ha) => {
		assert.deepStrictEqual(await received(ha, 5), [{ result: 5 }]);
	});
});

describe('in n8n: entity lists', { concurrency: true }, () => {
	inN8n('an entity that is not in the registry is offered from its state', async (ha) => {
		ha.results['config/entity_registry/list'] = [{ entity_id: 'light.desk', name: 'Desk' }];
		ha.results['config/device_registry/list'] = [];
		ha.results.get_states = [
			{ entity_id: 'light.desk', attributes: { friendly_name: 'Desk lamp' } },
			{ entity_id: 'sensor.template_only', attributes: { friendly_name: 'Template Only' } },
			{ entity_id: 'sun.sun', attributes: {} },
		];

		const options = await callEditorMethod(
			HomeAssistantWsTrigger,
			'loadOptions',
			'loadEntityOptions',
			{ event: 'state' },
			{ ha },
		);

		assert.deepStrictEqual(
			options.map(({ name, value }) => [name, value]),
			[
				['Desk', 'light.desk'],
				['Template Only', 'sensor.template_only'],
				['sun.sun', 'sun.sun'],
			],
		);
	});
});

describe('in n8n: review of the first batch', { concurrency: true }, () => {
	inN8n('a number field whose expression gives nothing is left out, not sent as 0', async (ha) => {
		const parameters = serviceCall(
			{
				entity_id: 'light.desk',
				brightness: '={{ $json.missing ?? "" }}',
				transition: '={{ " " }}',
			},
			[
				mapperField('entity_id', 'string'),
				mapperField('brightness', 'number'),
				mapperField('transition', 'number'),
			],
		);

		await executeNode(HomeAssistantWs, parameters, { ha });

		assert.deepStrictEqual(ha.received.call_service.service_data, { entity_id: 'light.desk' });
	});

	inN8n(
		'a trigger setting whose expression gives nothing is left out, not sent as 0',
		async (ha) => {
			withSensorDevice(ha);
			const parameters = deviceTrigger([TEMPERATURE], { above: '={{ "" }}', below: 5 }, [
				mapperField('above', 'number'),
				mapperField('below', 'number'),
			]);

			const run = await startTriggerNode(HomeAssistantWsTrigger, parameters, { ha });
			await run.stop();

			assert.deepStrictEqual(ha.received.subscribe_trigger.trigger, [{ ...TEMPERATURE, below: 5 }]);
		},
	);

	inN8n(
		'a list or object typed into a field that takes any structure is sent as one',
		async (ha) => {
			ha.results.get_services = {
				light: {
					turn_on: {
						target: {},
						fields: {
							hs_color: { selector: { object: {} } },
							advanced_fields: { fields: { xy_color: { selector: { object: {} } } } },
							effect: { selector: { text: {} } },
						},
					},
				},
			};
			const parameters = serviceCall(
				{ hs_color: '[300, 70]', xy_color: ' {"x": 0.3} ', effect: '[not a list' },
				[
					mapperField('hs_color', 'string'),
					mapperField('xy_color', 'string'),
					mapperField('effect', 'string'),
				],
			);

			await executeNode(HomeAssistantWs, parameters, { ha });

			assert.deepStrictEqual(ha.received.call_service.service_data, {
				hs_color: [300, 70],
				xy_color: { x: 0.3 },
				effect: '[not a list',
			});
		},
	);

	inN8n('text that looks like a list stays text in a field that takes text', async (ha) => {
		ha.results.get_services = {
			mqtt: { publish: { fields: { payload: { selector: { template: {} } } } } },
		};
		const parameters = {
			...serviceCall({ payload: '{"state": "on"}' }, [mapperField('payload', 'string')]),
			serviceDomainId: byId('mqtt'),
			serviceId: byId('publish'),
		};

		await executeNode(HomeAssistantWs, parameters, { ha });

		assert.deepStrictEqual(ha.received.call_service.service_data, { payload: '{"state": "on"}' });
	});

	inN8n(
		'a service call with nothing that looks like a list asks for no service description',
		async (ha) => {
			await executeNode(
				HomeAssistantWs,
				serviceCall({ entity_id: 'light.desk' }, [mapperField('entity_id', 'string')]),
				{ ha },
			);

			assert.strictEqual(ha.counts.get_services, undefined);
		},
	);

	inN8n(
		'a device trigger refused for lack of rights says so, and not that it needs settings',
		async (ha) => {
			withSensorDevice(ha);
			ha.refuseWhen = (type) => type === 'subscribe_trigger';
			ha.refusal = { code: 'unauthorized', message: 'Unauthorized' };
			const parameters = deviceTrigger([TEMPERATURE], { above: 3 }, [
				mapperField('above', 'number'),
			]);

			await assert.rejects(
				startTriggerNode(HomeAssistantWsTrigger, parameters, { ha }),
				(error) => {
					assert.match(error.message, /Unauthorized.*administrator/s);
					assert.doesNotMatch(error.message, /Trigger Settings/);
					return true;
				},
			);
		},
	);

	inN8n('a refused trigger is only told about the settings it was not given', async (ha) => {
		withSensorDevice(ha);
		ha.refuseWhen = (type) => type === 'subscribe_trigger';
		const parameters = deviceTrigger([TEMPERATURE], { above: 3, below: 9, for: { minutes: 1 } }, [
			mapperField('above', 'number'),
			mapperField('below', 'number'),
			mapperField('for', 'object'),
		]);

		await assertDoesNotStart(
			startTriggerNode(HomeAssistantWsTrigger, parameters, { ha }),
			(error) => {
				assert.match(error.message, /Refused/);
				assert.doesNotMatch(error.message, /Trigger Settings/);
				return true;
			},
		);
	});

	inN8n('an empty list event starts no execution', async (ha) => {
		const run = await startTriggerNode(
			HomeAssistantWsGenericTrigger,
			{ type: 'config_entries/subscribe' },
			{ ha },
		);
		try {
			await eventually(() => ha.counts['config_entries/subscribe'] === 1, 'subscription');
			const [client] = ha.clients;
			const { id } = ha.lastCommand;
			client.send(JSON.stringify({ type: 'event', id, event: [] }));
			client.send(JSON.stringify({ type: 'event', id, event: { last: true } }));
			await eventually(() => run.emitted.length > 0, 'the second event');
			assert.strictEqual(run.emits, 1);
		} finally {
			await run.stop();
		}
	});
});

// Needs the openssl command to make a certificate. Without it these tests are skipped.
const certificate = selfSignedCertificate();
const withCertificate = certificate
	? {}
	: { skip: 'the openssl command is needed to make a test certificate' };

describe('in n8n: a certificate that cannot be verified', withCertificate, () => {
	const listAreas = { resource: 'area', operation: 'list' };
	const behindHttps = { tls: certificate };

	inN8n(
		'is refused when the setting holds the text "true" and not a switched-on toggle',
		async (ha) => {
			const credentials = async () => ({
				...(await ha.credentials()),
				allowUnauthorizedCerts: 'true',
			});
			await assert.rejects(executeNode(HomeAssistantWs, listAreas, { ha, credentials }));
			assert.strictEqual(ha.connections, 0);
		},
		behindHttps,
	);

	inN8n(
		'is accepted when Node.js itself is told not to verify certificates',
		async (ha) => {
			const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
			process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
			try {
				await executeNode(HomeAssistantWs, listAreas, { ha });
			} finally {
				if (before === undefined) {
					delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
				} else {
					process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
				}
			}
			assert.strictEqual(ha.counts['config/area_registry/list'], 1);
		},
		behindHttps,
	);

	inN8n(
		'stops a trigger from being activated, and it does not keep trying',
		async (ha) => {
			await assertDoesNotStart(
				startTriggerNode(
					HomeAssistantWsTrigger,
					{ event: 'state', entityId: 'sensor.reader' },
					{ ha },
				),
				(error) => {
					assert.match(`${error.message} ${error.description}`, /certificate.*Ignore SSL Issues/s);
					return true;
				},
			);
			const attempts = ha.attempts;
			await sleep(2500);
			assert.strictEqual(ha.attempts, attempts);
		},
		behindHttps,
	);

	inN8n(
		'is refused, and the error says which setting accepts it',
		async (ha) => {
			await assert.rejects(executeNode(HomeAssistantWs, listAreas, { ha }), (error) => {
				assert.match(`${error.message} ${error.description}`, /certificate.*Ignore SSL Issues/s);
				return true;
			});
			assert.strictEqual(ha.connections, 0);
		},
		behindHttps,
	);

	inN8n(
		'is accepted when the credential says to ignore SSL issues',
		async (ha) => {
			const credentials = async () => ({
				...(await ha.credentials()),
				allowUnauthorizedCerts: true,
			});

			await executeNode(HomeAssistantWs, listAreas, { ha, credentials });

			assert.strictEqual(ha.counts['config/area_registry/list'], 1);
		},
		behindHttps,
	);
});
