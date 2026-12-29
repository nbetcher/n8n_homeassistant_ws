// Pure functions and node descriptions, tested without a server: npm run build && npm test
const assert = require('node:assert');
const { describe, it } = require('node:test');

const NODES = '../dist/nodes/HomeAssistantWS/';
const { websocketUrl } = require(NODES + 'HomeAssistant');
const { withTimeZone } = require(NODES + 'operations/LogbookOperations');
const { readGenericCommand } = require(NODES + 'operations/GenericProperties');
const { fieldType } = require(NODES + 'serviceMapping');

const context = { getNode: () => ({ name: 'Pure', type: 'test', typeVersion: 1, parameters: {} }) };
const command = (parameters) => readGenericCommand(context, (name) => parameters[name]);

describe('pure functions', () => {
	it('build the WebSocket address', () => {
		assert.strictEqual(
			websocketUrl('wss', 'ha.example:8123'),
			'wss://ha.example:8123/api/websocket',
		);
		assert.strictEqual(websocketUrl(undefined, ' host:1/ '), 'ws://host:1/api/websocket');
		assert.strictEqual(websocketUrl('WS', 'host:1/api/websocket'), 'ws://host:1/api/websocket');
		assert.strictEqual(websocketUrl('ws', 'host:1/ha'), 'ws://host:1/ha/api/websocket');
		assert.throws(() => websocketUrl('ws', 'http://host:1'), /scheme/);
		assert.throws(() => websocketUrl('ws', 'user:secret@host:1'), /not a valid host/);
		assert.throws(() => websocketUrl('ws', ''), /Host is required/);
		assert.throws(() => websocketUrl('ftp', 'host:1'), /ws or wss/);
	});

	it('read a zoneless time in the time zone of the workflow', () => {
		assert.strictEqual(
			withTimeZone('2026-03-08 01:30', 'America/Phoenix'),
			'2026-03-08T08:30:00.000Z',
		);
		assert.strictEqual(
			withTimeZone('2026-07-01T12:00:00', 'Europe/Berlin'),
			'2026-07-01T10:00:00.000Z',
		);
		assert.strictEqual(
			withTimeZone('2026-07-01T12:00:00Z', 'Europe/Berlin'),
			'2026-07-01T12:00:00Z',
		);
		assert.strictEqual(
			withTimeZone(new Date('2026-01-01T00:00:00Z'), 'UTC'),
			'2026-01-01T00:00:00.000Z',
		);
		assert.strictEqual(withTimeZone('', 'UTC'), '');
		assert.strictEqual(withTimeZone(null, 'UTC'), null);
	});

	it('read a generic command', () => {
		assert.deepStrictEqual(command({ type: ' ping ' }), { type: 'ping', params: {} });
		assert.deepStrictEqual(
			command({ type: 'x', hasParameters: true, specifyBody: 'json', jsonBody: '{"a":1}' }),
			{ type: 'x', params: { a: 1 } },
		);
		assert.throws(
			() => command({ type: 'x', hasParameters: true, specifyBody: 'json', jsonBody: '{"id":1}' }),
			/reserved/,
		);
		assert.throws(
			() => command({ type: 'x', hasParameters: true, specifyBody: 'json', jsonBody: '[1]' }),
			/must be an object/,
		);
		assert.throws(() => command({ type: '  ' }), /Type is required/);
	});

	it('map Home Assistant selectors to n8n field types', () => {
		assert.deepStrictEqual(fieldType({ number: {} }), { type: 'number' });
		assert.deepStrictEqual(fieldType({ entity: {} }), { type: 'string' });
		assert.deepStrictEqual(fieldType(), { type: 'string' });
		assert.deepStrictEqual(fieldType({ select: { options: ['a'], multiple: true } }), {
			type: 'array',
		});
		assert.deepStrictEqual(fieldType({ select: { options: ['a'], custom_value: true } }), {
			type: 'string',
		});
		assert.deepStrictEqual(fieldType({ select: { options: ['a', { value: 'b', label: 'B' }] } }), {
			type: 'options',
			options: [
				{ name: 'a', value: 'a' },
				{ name: 'B', value: 'b' },
			],
		});
	});
});

describe('node descriptions', () => {
	it('credential defaults equal the client defaults', () => {
		const { HomeAssistantWsApi } = require('../dist/credentials/HomeAssistantWsApi.credentials');
		const { DEFAULT_RECONNECT_DELAY_SECONDS, DEFAULT_REQUEST_TIMEOUT_SECONDS } = require(
			NODES + 'HomeAssistant',
		);
		const field = (name) =>
			new HomeAssistantWsApi().properties.find((property) => property.name === name).default;
		assert.strictEqual(DEFAULT_RECONNECT_DELAY_SECONDS, 5);
		assert.strictEqual(DEFAULT_REQUEST_TIMEOUT_SECONDS, 30);
		assert.strictEqual(field('reconnectDelay'), DEFAULT_RECONNECT_DELAY_SECONDS);
		assert.strictEqual(field('requestTimeout'), DEFAULT_REQUEST_TIMEOUT_SECONDS);
	});

	it('every editor method a parameter names is registered, and no other', () => {
		const nodes = [
			'HomeAssistantWs',
			'HomeAssistantWsTrigger',
			'HomeAssistantWsGeneric',
			'HomeAssistantWsGenericTrigger',
		];
		const collect = (properties, found) => {
			for (const property of properties ?? []) {
				const options = property.typeOptions ?? {};
				if (options.loadOptionsMethod) found.loadOptions.add(options.loadOptionsMethod);
				if (options.searchListMethod) found.listSearch.add(options.searchListMethod);
				if (options.resourceMapper?.resourceMapperMethod)
					found.resourceMapping.add(options.resourceMapper.resourceMapperMethod);
				collect(property.options, found); // collections and fixed collections
				collect(property.values, found);
				collect(property.modes, found); // resource locators
			}
			return found;
		};
		for (const name of nodes) {
			const node = new (require(`${NODES}${name}.node`)[name])();
			const named = collect(node.description.properties, {
				loadOptions: new Set(),
				listSearch: new Set(),
				resourceMapping: new Set(),
			});
			for (const kind of Object.keys(named)) {
				assert.deepStrictEqual(
					Object.keys(node.methods[kind] ?? {}).sort(),
					[...named[kind]].sort(),
					`${name} ${kind}`,
				);
			}
		}
	});

	it('the service field mapper offers no automatic mapping', () => {
		const { HomeAssistantWs } = require(NODES + 'HomeAssistantWs.node');
		const mapper = new HomeAssistantWs().description.properties.find(
			(property) => property.name === 'serviceAttributeFields',
		);
		assert.strictEqual(mapper.typeOptions.resourceMapper.supportAutoMap, false);
	});
});
