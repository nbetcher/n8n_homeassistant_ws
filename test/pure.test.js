// Pure functions and node descriptions, tested without a server: npm run build && npm test
const assert = require('node:assert');
const { execSync } = require('node:child_process');
const path = require('node:path');
const { describe, it } = require('node:test');

const NODES = '../dist/nodes/HomeAssistantWS/';
const { websocketUrl } = require(NODES + 'Session');
const { withTimeZone } = require(NODES + 'operations/LogbookOperations');
const { readGenericCommand } = require(NODES + 'operations/GenericProperties');
const { fieldType } = require(NODES + 'serviceMapping');

const ROOT = path.join(__dirname, '..');
const packageJson = require('../package.json');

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
		assert.throws(() => websocketUrl('ws', ''), /Host is required/);
		assert.throws(() => websocketUrl('ftp', 'host:1'), /ws or wss/);
	});

	it('refuse a host that carries more than a host, port and path, without repeating it', () => {
		for (const host of [
			'user:secret@host:1',
			'host:1?token=secret',
			'host:1#secret',
			'se cret:1',
		]) {
			assert.throws(
				() => websocketUrl('ws', host),
				(error) => {
					assert.doesNotMatch(error.message, /secret|se cret/, 'the message repeats the host');
					assert.match(error.message, /Host/);
					return true;
				},
			);
		}
		assert.throws(() => websocketUrl('ws', 'user:secret@host:1'), /user name, password/);
	});

	it('leave a time that does not exist for Home Assistant to refuse', () => {
		for (const time of [
			'2026-02-30T00:00:00',
			'2026-13-01',
			'2026-01-01T25:61',
			'2026-01-01T10:00:61',
		]) {
			assert.strictEqual(withTimeZone(time, 'America/Phoenix'), time);
		}
		// A leap day exists.
		assert.strictEqual(withTimeZone('2028-02-29', 'America/Phoenix'), '2028-02-29T07:00:00.000Z');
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
			command({
				type: 'x',
				hasParameters: true,
				specifyParameters: 'json',
				jsonParameters: '{"a":1}',
			}),
			{ type: 'x', params: { a: 1 } },
		);
		assert.throws(
			() =>
				command({
					type: 'x',
					hasParameters: true,
					specifyParameters: 'json',
					jsonParameters: '{"id":1}',
				}),
			/reserved/,
		);
		assert.throws(
			() =>
				command({
					type: 'x',
					hasParameters: true,
					specifyParameters: 'json',
					jsonParameters: '[1]',
				}),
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
			NODES + 'Session',
		);
		const field = (name) =>
			new HomeAssistantWsApi().properties.find((property) => property.name === name).default;
		assert.strictEqual(DEFAULT_RECONNECT_DELAY_SECONDS, 5);
		assert.strictEqual(DEFAULT_REQUEST_TIMEOUT_SECONDS, 30);
		assert.strictEqual(field('reconnectDelay'), DEFAULT_RECONNECT_DELAY_SECONDS);
		assert.strictEqual(field('requestTimeout'), DEFAULT_REQUEST_TIMEOUT_SECONDS);
	});

	it('the credential offers to ignore SSL issues, for wss only and off by default', () => {
		const { HomeAssistantWsApi } = require('../dist/credentials/HomeAssistantWsApi.credentials');
		const field = new HomeAssistantWsApi().properties.find(
			(property) => property.name === 'allowUnauthorizedCerts',
		);
		assert.strictEqual(field.type, 'boolean');
		assert.strictEqual(field.default, false);
		assert.deepStrictEqual(field.displayOptions, { show: { protocol: ['wss'] } });
	});

	it('a parameter only refers to parameters that exist, and a locator offers a list and an ID', () => {
		for (const name of [
			'HomeAssistantWs',
			'HomeAssistantWsTrigger',
			'HomeAssistantWsGeneric',
			'HomeAssistantWsGenericTrigger',
		]) {
			const { description } = new (require(`${NODES}${name}.node`)[name])();
			const names = new Set(description.properties.map((property) => property.name));
			const referred = [...(description.subtitle ?? '').matchAll(/\$parameter\["(\w+)"\]/g)].map(
				(match) => match[1],
			);
			const visit = (property) => {
				referred.push(...Object.keys(property.displayOptions?.show ?? {}));
				referred.push(...(property.typeOptions?.loadOptionsDependsOn ?? []));
				if (property.type === 'resourceLocator') {
					const modes = property.modes.map((mode) => mode.name);
					assert.deepStrictEqual(modes, ['list', 'id'], property.name);
				}
				property.options?.filter((option) => option.type).forEach(visit);
			};
			description.properties.forEach(visit);
			for (const reference of referred) {
				const root = reference.split('.')[0];
				assert.ok(names.has(root), `${name} refers to ${reference}`);
			}
		}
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

	it('parameters the node cannot run without are marked required', () => {
		const properties = (name) =>
			new (require(NODES + name + '.node')[name])().description.properties;
		const required = (name, parameter, shown = {}) =>
			properties(name).find(
				(property) =>
					property.name === parameter &&
					Object.entries(shown).every(([key, value]) =>
						property.displayOptions?.show?.[key]?.includes(value),
					),
			).required;
		assert.strictEqual(required('HomeAssistantWs', 'startTime', { resource: 'logbook' }), true);
		assert.strictEqual(required('HomeAssistantWs', 'serviceId'), true);
		assert.strictEqual(
			required('HomeAssistantWs', 'serviceDomainId', { operation: 'execute' }),
			true,
		);
		// When listing, the domain is a filter that may be left empty.
		assert.ok(!required('HomeAssistantWs', 'serviceDomainId', { operation: 'list' }));
		assert.strictEqual(required('HomeAssistantWsGeneric', 'type'), true);
		assert.strictEqual(required('HomeAssistantWsGenericTrigger', 'type'), true);
		assert.strictEqual(required('HomeAssistantWsTrigger', 'deviceId'), true);
		assert.strictEqual(required('HomeAssistantWsTrigger', 'triggerId'), true);
	});

	it('lists filled from Home Assistant accept a value that is not in them', () => {
		// Otherwise the editor flags an ID from an expression, and an entity that is left empty on purpose.
		const loaded = [];
		const collect = (properties) => {
			for (const property of properties ?? []) {
				if (property.typeOptions?.loadOptionsMethod) loaded.push(property);
				collect(property.options?.filter((option) => option.type));
			}
		};
		for (const name of ['HomeAssistantWs', 'HomeAssistantWsTrigger']) {
			collect(new (require(NODES + name + '.node')[name])().description.properties);
		}
		assert.ok(loaded.length >= 5);
		for (const property of loaded) {
			assert.strictEqual(property.typeOptions.allowArbitraryValues, true, property.name);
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

describe('service fields', () => {
	it('a field without a selector is text', () => {
		assert.deepStrictEqual(fieldType(null), { type: 'string' });
		assert.deepStrictEqual(fieldType(undefined), { type: 'string' });
		assert.deepStrictEqual(fieldType({}), { type: 'string' });
	});
});

describe('the package', () => {
	it('ships what n8n loads and no build cache', () => {
		const [{ files }] = JSON.parse(
			// Through a shell: on Windows npm is a script, which execFile does not find.
			execSync('npm pack --dry-run --json --ignore-scripts', { cwd: ROOT, encoding: 'utf8' }),
		);
		const paths = files.map((file) => file.path);
		for (const loaded of [...packageJson.n8n.nodes, ...packageJson.n8n.credentials]) {
			assert.ok(paths.includes(loaded), `${loaded} is missing`);
		}
		assert.ok(
			paths.includes('dist/nodes/HomeAssistantWS/homeAssistantWs.svg'),
			'the icon is missing',
		);
		assert.deepStrictEqual(
			paths.filter((file) => /tsbuildinfo|^test|^nodes\/|^credentials\//.test(file)),
			[],
		);
	});

	it('builds with declared tools only', () => {
		// npx fetches a tool that is not installed, at whatever version is current.
		for (const [name, script] of Object.entries(packageJson.scripts)) {
			assert.doesNotMatch(script, /\bnpx\b/, `the ${name} script uses npx`);
		}
	});
});

describe('the credential', () => {
	it('has an icon, and the file is where the built credential points', () => {
		const fs = require('node:fs');
		const path = require('node:path');
		const { HomeAssistantWsApi } = require('../dist/credentials/HomeAssistantWsApi.credentials');
		const { icon } = new HomeAssistantWsApi();
		assert.match(String(icon), /^file:.+\.svg$/);
		const file = path.join(__dirname, '../dist/credentials', icon.slice('file:'.length));
		assert.ok(fs.existsSync(file), `${file} does not exist`);
	});
});

describe('per-item output', () => {
	const { perItem } = require(NODES + 'utils');
	const context = {
		continueOnFail: () => false,
		getNode: () => ({ name: 'Node', type: 'test', typeVersion: 1, parameters: {} }),
		helpers: {
			constructExecutionMetaData: (data, { itemData }) =>
				data.map((item) => ({ ...item, pairedItem: itemData })),
		},
	};

	it('links every result to its input item', async () => {
		const [output] = await perItem(context, [{}, {}], async (i) => [{ item: i }, { again: i }]);
		assert.deepStrictEqual(output, [
			{ json: { item: 0 }, pairedItem: { item: 0 } },
			{ json: { again: 0 }, pairedItem: { item: 0 } },
			{ json: { item: 1 }, pairedItem: { item: 1 } },
			{ json: { again: 1 }, pairedItem: { item: 1 } },
		]);
	});

	it('gives each item its own objects when the operation returns the same ones for all', async () => {
		const shared = [{ name: 'Kitchen', nested: { floor: 1 } }];
		const [output] = await perItem(context, [{}, {}, {}], async () => shared);
		assert.deepStrictEqual(output[2].json, shared[0]);
		assert.notStrictEqual(output[0].json, output[1].json);
		assert.notStrictEqual(output[1].json, output[2].json);
		assert.notStrictEqual(output[1].json.nested, output[2].json.nested);
		assert.notStrictEqual(output[0].json.nested, output[1].json.nested);
	});
});

describe('trigger IDs', () => {
	const { selectTriggers, triggerId } = require(NODES + 'model/Trigger');
	const listed = {
		device_id: 'remote',
		domain: 'zha',
		type: 'pressed',
		subtype: 'button_1',
	};

	it('name the device, the domain, the entity, the type and the subtype', () => {
		assert.strictEqual(triggerId(listed), 'remote/zha/pressed/button_1');
		assert.strictEqual(
			triggerId({
				device_id: 'd',
				domain: 'sensor',
				entity_id: 'e',
				type: 'temperature',
			}),
			'd/sensor/e/temperature',
		);
	});

	it('an ID of both formats selects a trigger once, and only an unknown one is missing', () => {
		const { triggers, missing } = selectTriggers(
			[listed],
			['remote/pressed/button_1', 'remote/zha/pressed/button_1', 'remote/pressed/button_9'],
		);
		assert.deepStrictEqual(triggers, [listed]);
		assert.deepStrictEqual(missing, ['remote/pressed/button_9']);
	});

	it('an ID that is the new one of a trigger does not also select another by its old one', () => {
		// The entity of the second trigger is called like the domain of the first.
		const other = {
			device_id: 'remote',
			domain: 'x',
			entity_id: 'zha',
			type: 'pressed',
			subtype: 'button_1',
		};
		assert.deepStrictEqual(
			selectTriggers([listed, other], 'remote/zha/pressed/button_1').triggers,
			[listed],
		);
	});
});
