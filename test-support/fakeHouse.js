// A fake Home Assistant with a small house in it: two areas, a remote with a button and a temperature
// sensor, a light, and a state that has no registry entry. Any API key is accepted.
const { FakeHomeAssistant } = require('./fakeHomeAssistant');

const BUTTON = { platform: 'device', domain: 'button', device_id: 'remote', type: 'pressed' };
const TEMPERATURE = {
	platform: 'device',
	domain: 'sensor',
	device_id: 'remote',
	entity_id: 'registry-id-of-the-temperature',
	type: 'temperature',
};

const HOUSE = {
	'config/area_registry/list': [
		{ area_id: 'kitchen', name: 'Kitchen' },
		{ area_id: 'living_room', name: 'Living Room' },
	],
	'config/device_registry/list': [
		{ id: 'remote', name: 'Remote', area_id: 'living_room', manufacturer: 'Fake', model: 'One' },
	],
	'config/entity_registry/list': [
		{ id: 'registry-id-of-the-desk', entity_id: 'light.desk', name: 'Desk', area_id: 'kitchen' },
		{
			id: 'registry-id-of-the-temperature',
			entity_id: 'sensor.reader',
			original_name: 'Reader',
			device_id: 'remote',
		},
	],
	get_states: [
		{ entity_id: 'light.desk', state: 'off', attributes: { friendly_name: 'Desk' } },
		{ entity_id: 'sensor.reader', state: '21.5', attributes: { unit_of_measurement: '°C' } },
		{
			entity_id: 'sensor.template_only',
			state: '1',
			attributes: { friendly_name: 'Template Only' },
		},
	],
	get_services: {
		light: {
			turn_on: {
				name: 'Turn on',
				target: { entity: [{ domain: ['light'] }] },
				fields: {
					brightness: { selector: { number: { min: 0, max: 255 } } },
					rgb_color: { selector: { color_rgb: {} } },
					advanced_fields: { fields: { hs_color: { selector: { object: {} } } } },
				},
			},
		},
	},
	'device_automation/trigger/list': [BUTTON, TEMPERATURE],
	'logbook/get_events': [{ when: 1767225600, name: 'Desk', state: 'on', entity_id: 'light.desk' }],
};

/** Starts the fake house. Every command it receives is passed to onCommand. */
async function startFakeHouse({ port = 0, onCommand = () => {} } = {}) {
	const ha = await FakeHomeAssistant.start({ port, results: HOUSE, onCommand });
	/** While true the remote has no triggers, as after a restart during which its integration is late. */
	ha.remoteIsLate = false;
	ha.answer = (type, { trigger }) => {
		if (type === 'device_automation/trigger/list' && ha.remoteIsLate) {
			return [];
		}
		if (type === 'device_automation/trigger/capabilities' && trigger?.domain === 'sensor') {
			return {
				extra_fields: [
					{ name: 'above', optional: true, type: 'float' },
					{ name: 'below', optional: true, type: 'float' },
					{ name: 'for', optional: true, type: 'positive_time_period_dict' },
				],
			};
		}
		return undefined;
	};
	// Like Home Assistant, a sensor trigger needs a threshold.
	ha.refuseWhen = (type, { trigger }) =>
		type === 'subscribe_trigger' &&
		[trigger]
			.flat()
			.some(
				(one) => one?.domain === 'sensor' && one.above === undefined && one.below === undefined,
			);
	/** One state change of each of two sensors, and one firing of every subscribed device trigger. */
	ha.fireSamples = () => {
		for (const entity_id of ['sensor.reader', 'sensor.other']) {
			ha.fire('state_changed', { entity_id, new_state: { state: String(20 + Math.random()) } });
		}
		ha.fire('trigger', { description: 'the remote did something' });
	};
	return ha;
}

module.exports = { BUTTON, TEMPERATURE, startFakeHouse };
