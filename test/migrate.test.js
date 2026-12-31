// The script that moves saved workflows from the upstream package to this one.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '../scripts/migrate-workflows.js');
const { migrateWorkflow } = require(SCRIPT);

const OLD = 'n8n-nodes-homeassistantws';
const NEW = 'n8n-nodes-ha-websockets';

function workflow(...types) {
	return {
		id: 'w1',
		name: 'Lights',
		nodes: types.map((type, index) => ({
			id: String(index),
			name: `Node ${index}`,
			type,
			typeVersion: 1,
			position: [0, 0],
			parameters: { note: 'kept' },
			credentials: { homeAssistantWsApi: { id: 'c1', name: 'Home' } },
		})),
		connections: {},
	};
}

function run(...args) {
	return execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

function folderWith(files) {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-test-'));
	for (const [name, content] of Object.entries(files)) {
		fs.writeFileSync(
			path.join(folder, name),
			typeof content === 'string' ? content : JSON.stringify(content),
		);
	}
	return folder;
}

const read = (folder, name) => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));

describe('migrating a workflow', () => {
	it('moves every node of the upstream package to this one, and nothing else', () => {
		const before = workflow(
			`${OLD}.homeAssistantWs`,
			`${OLD}.homeAssistantWsTrigger`,
			`${OLD}.homeAssistantWsGeneric`,
			`${OLD}.homeAssistantWsGenericTrigger`,
			`${OLD}.homeAssistantWsTool`,
			'n8n-nodes-base.homeAssistant',
			`${OLD}extra.homeAssistantWs`,
		);
		const original = structuredClone(before);

		const { workflow: after, changes } = migrateWorkflow(before);

		assert.deepStrictEqual(
			after.nodes.map((node) => node.type),
			[
				`${NEW}.homeAssistantWs`,
				`${NEW}.homeAssistantWsTrigger`,
				`${NEW}.homeAssistantWsGeneric`,
				`${NEW}.homeAssistantWsGenericTrigger`,
				`${NEW}.homeAssistantWsTool`,
				'n8n-nodes-base.homeAssistant',
				`${OLD}extra.homeAssistantWs`,
			],
		);
		assert.strictEqual(changes.length, 5);
		assert.match(changes[0], /Node 0/);
		assert.deepStrictEqual(before, original, 'the input is not changed');
		for (const [index, node] of after.nodes.entries()) {
			assert.deepStrictEqual(
				{ ...node, type: undefined },
				{ ...original.nodes[index], type: undefined },
			);
		}
	});

	/** What the parameters of one node become. The node is of the upstream package unless told otherwise. */
	function migrated(node, parameters, from = OLD) {
		const before = workflow(`${from}.${node}`);
		before.nodes[0].parameters = parameters;
		const { workflow: after, changes } = migrateWorkflow(before);
		return { parameters: after.nodes[0].parameters, changes };
	}

	it('the event of the trigger node is no longer stored as its resource', () => {
		const parameters = {
			resource: 'trigger',
			deviceId: 'd',
			triggerId: ['d/pressed'],
		};
		assert.deepStrictEqual(migrated('homeAssistantWsTrigger', parameters).parameters, {
			event: 'trigger',
			deviceId: 'd',
			triggerId: ['d/pressed'],
		});
		// The action node does have a resource.
		const action = { resource: 'area', operation: 'list' };
		assert.deepStrictEqual(migrated('homeAssistantWs', action).parameters, action);
	});

	it('the parameters of both generic nodes get their new names', () => {
		for (const node of [
			'homeAssistantWsGeneric',
			'homeAssistantWsGenericTrigger',
			'homeAssistantWsGenericTool',
		]) {
			const fields = {
				parameters: [{ name: 'jsonBody', value: 'specifyBody' }],
			};
			assert.deepStrictEqual(
				migrated(node, {
					type: 'x',
					hasParameters: true,
					specifyBody: 'json',
					bodyParameters: fields,
					jsonBody: '{"jsonBody":1}',
				}).parameters,
				{
					type: 'x',
					hasParameters: true,
					specifyParameters: 'json',
					commandParameters: fields,
					jsonParameters: '{"jsonBody":1}',
				},
				node,
			);
		}
	});

	it('a value picked by ID is stored as picked by ID, wherever it is', () => {
		const by = (mode) => ({ __rl: true, mode, value: 'x' });
		assert.deepStrictEqual(
			migrated('homeAssistantWs', {
				serviceDomainId: by('name'),
				additionalFields: { areaId: by('name'), deviceId: by('list') },
				serviceAttributeFields: {
					mappingMode: 'defineBelow',
					value: { data: by('name') },
				},
			}).parameters,
			{
				serviceDomainId: by('id'),
				additionalFields: { areaId: by('id'), deviceId: by('list') },
				serviceAttributeFields: {
					mappingMode: 'defineBelow',
					value: { data: by('name') },
				},
			},
		);
	});

	it('a node that already has the new package name but the old parameters is finished', () => {
		const { parameters, changes } = migrated('homeAssistantWsTrigger', { resource: 'state' }, NEW);
		assert.deepStrictEqual(parameters, { event: 'state' });
		assert.strictEqual(changes.length, 1);
	});

	it('a parameter that has both names keeps the new one', () => {
		assert.deepStrictEqual(
			migrated('homeAssistantWsTrigger', { resource: 'state', event: 'trigger' }, NEW).parameters,
			{ resource: 'state', event: 'trigger' },
		);
	});

	it('nodes of other packages keep their parameters', () => {
		const parameters = {
			specifyBody: 'json',
			jsonBody: '{}',
			resource: 'x',
			id: { __rl: true, mode: 'name', value: 'x' },
		};
		assert.deepStrictEqual(
			migrated('httpRequest', parameters, 'n8n-nodes-base').parameters,
			parameters,
		);
	});

	it('points out an expression that reads a renamed parameter, and leaves it', () => {
		const before = workflow(`${OLD}.homeAssistantWsTrigger`, 'n8n-nodes-base.set');
		before.nodes[1].parameters = {
			value: "={{ $('Node 0').params.resource }}",
		};
		const { workflow: after, notes } = migrateWorkflow(before);
		assert.deepStrictEqual(after.nodes[1].parameters, before.nodes[1].parameters);
		assert.strictEqual(notes.length, 1);
		assert.match(notes[0], /"Node 1".*resource/);

		before.nodes[1].parameters = { value: '={{ $json.resource }}' };
		assert.deepStrictEqual(migrateWorkflow(before).notes, []);

		// The action node still has a resource of its own. The generic node has new names.
		const own = workflow(`${OLD}.homeAssistantWs`, `${OLD}.homeAssistantWsGeneric`);
		own.nodes[0].parameters = { value: '={{ $parameter.resource }}' };
		own.nodes[1].parameters = { value: '={{ $rawParameter["jsonBody"] }}' };
		assert.deepStrictEqual(
			migrateWorkflow(own).notes.map((note) => /"(Node \d)"/.exec(note)[1]),
			['Node 1'],
		);
	});

	it('points out a workflow of the upstream package inside a parameter', () => {
		const before = workflow('n8n-nodes-base.executeWorkflow');
		before.nodes[0].parameters = {
			workflowJson: JSON.stringify(workflow(`${OLD}.homeAssistantWs`)),
		};
		const { notes } = migrateWorkflow(before);
		assert.strictEqual(notes.length, 1);
		assert.match(notes[0], /"Node 0".*n8n-nodes-homeassistantws/);
	});

	it('finds nothing to do in a workflow that is already migrated', () => {
		const migrated = migrateWorkflow(workflow(`${OLD}.homeAssistantWs`)).workflow;
		const { workflow: again, changes } = migrateWorkflow(migrated);
		assert.deepStrictEqual(changes, []);
		assert.deepStrictEqual(again, migrated);
	});
});

describe('the migration command', () => {
	it('only reports by default, and names the file and the node', () => {
		const folder = folderWith({ 'a.json': workflow(`${OLD}.homeAssistantWs`) });
		const output = run(folder);
		assert.match(output, /a\.json/);
		assert.match(output, /Node 0/);
		assert.match(output, /--write/);
		assert.strictEqual(read(folder, 'a.json').nodes[0].type, `${OLD}.homeAssistantWs`);
		assert.deepStrictEqual(fs.readdirSync(folder), ['a.json']);
	});

	it('with --write changes the files and keeps a copy of each one it changed', () => {
		const untouched = workflow('n8n-nodes-base.set');
		const folder = folderWith({
			'a.json': workflow(`${OLD}.homeAssistantWs`),
			'b.json': untouched,
		});
		run(folder, '--write');
		assert.strictEqual(read(folder, 'a.json').nodes[0].type, `${NEW}.homeAssistantWs`);
		assert.strictEqual(read(folder, 'a.json.bak').nodes[0].type, `${OLD}.homeAssistantWs`);
		assert.deepStrictEqual(read(folder, 'b.json'), untouched);
		assert.deepStrictEqual(fs.readdirSync(folder).sort(), ['a.json', 'a.json.bak', 'b.json']);

		assert.match(run(folder, '--write'), /Nothing to change/);
		assert.strictEqual(read(folder, 'a.json.bak').nodes[0].type, `${OLD}.homeAssistantWs`);
	});

	it('with --write names the commands that bring back what changed, and publish what was active', () => {
		const active = {
			...workflow(`${OLD}.homeAssistantWs`),
			id: 'on',
			active: true,
		};
		const inactive = {
			...workflow(`${OLD}.homeAssistantWs`),
			id: 'off',
			active: false,
		};
		const unchanged = {
			...workflow('n8n-nodes-base.set'),
			id: 'other',
			active: true,
		};
		const folder = folderWith({
			'a.json': active,
			'b.json': inactive,
			'c.json': unchanged,
		});
		assert.doesNotMatch(run(folder), /n8n import/);

		const commands = run(folder, '--write')
			.split('\n')
			.map((line) => line.trim())
			.filter((line) => line.startsWith('n8n '));

		assert.deepStrictEqual(commands, [
			`n8n import:workflow --input="${path.join(folder, 'a.json')}"`,
			`n8n import:workflow --input="${path.join(folder, 'b.json')}"`,
			'n8n publish:workflow --id=on',
		]);
	});

	/** The n8n commands in the output, without the folder. */
	const commandsIn = (output, folder) =>
		output
			.split('\n')
			.map((line) => line.trim().replace(folder + path.sep, ''))
			.filter((line) => line.startsWith('n8n '));

	it('names every active workflow of a changed file, since n8n deactivates them all', () => {
		const list = [
			{ ...workflow(`${OLD}.homeAssistantWs`), id: 'changed', active: true },
			{ ...workflow('n8n-nodes-base.set'), id: 'unchanged', active: true },
		];
		const folder = folderWith({ 'all.json': list });
		assert.deepStrictEqual(commandsIn(run(folder, '--write'), folder), [
			'n8n import:workflow --input="all.json"',
			'n8n publish:workflow --id=changed',
			'n8n publish:workflow --id=unchanged',
		]);
	});

	/** A workflow that is active in version v1, with edits on top of it that were not published. */
	const draft = (type) => ({
		...workflow(type),
		active: true,
		versionId: 'v2',
		activeVersionId: 'v1',
	});
	/** The version that is live, as "export:workflow --version=v1" writes it. */
	const live = (type) => ({ ...draft(type), versionId: 'v1' });
	const HA = `${OLD}.homeAssistantWs`;
	const OTHER = 'n8n-nodes-base.set';

	it('asks for the live version of a workflow with edits that were not published', () => {
		const folder = folderWith({ 'a.json': draft(HA) });
		const asked = 'n8n export:workflow --id=w1 --version=v1 --output="w1.live.json"';
		assert.deepStrictEqual(commandsIn(run(folder), folder), [asked]);

		const output = run(folder, '--write');
		assert.deepStrictEqual(commandsIn(output, folder), [
			asked,
			'n8n import:workflow --input="a.json"',
		]);
		assert.match(output, /"Lights".*edits that were not published/);
	});

	it('asks for the live version too when the edited one has nothing to change', () => {
		const folder = folderWith({ 'a.json': draft(OTHER) });
		const output = run(folder);
		assert.match(output, /Nothing to change/);
		assert.match(output, /export:workflow --id=w1 --version=v1/);
	});

	it('does not ask for the live version of a workflow that is not active', () => {
		const folder = folderWith({ 'a.json': { ...draft(HA), active: false } });
		assert.doesNotMatch(run(folder, '--write'), /export:workflow/);
	});

	it('imports the live version after the edited one, and publishes it', () => {
		// "z" sorts the edited version last, so the order cannot come from the names.
		const folder = folderWith({ 'z.json': draft(HA), 'w1.live.json': live(HA) });
		const expected = [
			'n8n import:workflow --input="z.json"',
			'n8n import:workflow --input="w1.live.json"',
			'n8n publish:workflow --id=w1',
		];
		assert.deepStrictEqual(commandsIn(run(folder, '--write'), folder), expected);
		assert.deepStrictEqual(commandsIn(run(folder, '--write'), folder), expected);
	});

	it('publishes the live version that was exported after the import, when n8n had deactivated it', () => {
		const folder = folderWith({
			'a.json': draft(HA),
			'w1.live.json': { ...live(HA), active: false, activeVersionId: null },
		});
		assert.strictEqual(
			commandsIn(run(folder, '--write'), folder).at(-1),
			'n8n publish:workflow --id=w1',
		);
	});

	it('publishes the live version as it was when that has nothing to change', () => {
		const folder = folderWith({ 'a.json': draft(HA), 'w1.live.json': live(OTHER) });
		assert.deepStrictEqual(commandsIn(run(folder, '--write'), folder), [
			'n8n import:workflow --input="a.json"',
			'n8n publish:workflow --id=w1 --versionId=v1',
		]);
	});

	it('leaves a workflow alone when neither its live nor its edited version needs a change', () => {
		const folder = folderWith({ 'a.json': draft(OTHER), 'w1.live.json': live(OTHER) });
		assert.deepStrictEqual(commandsIn(run(folder, '--write'), folder), []);
	});

	it('says that n8n has to know the new nodes before the commands are run', () => {
		const folder = folderWith({ 'a.json': workflow(HA) });
		const output = run(folder, '--write');
		assert.match(output, /install n8n-nodes-ha-websockets[^]*restart[^]*n8n import:workflow/i);
	});

	it('names the commands again on a second run', () => {
		const folder = folderWith({
			'a.json': { ...workflow(`${OLD}.homeAssistantWs`), active: true },
			'b.json': workflow('n8n-nodes-base.set'),
		});
		const first = commandsIn(run(folder, '--write'), folder);
		assert.strictEqual(first.length, 2);
		const second = run(folder, '--write');
		assert.match(second, /Nothing to change/);
		assert.deepStrictEqual(commandsIn(second, folder), first);
	});

	it('never replaces a copy that is there already', () => {
		const folder = folderWith({ 'a.json': workflow(`${OLD}.homeAssistantWs`) });
		fs.writeFileSync(path.join(folder, 'a.json.bak'), 'of an earlier export');
		run(folder, '--write');
		assert.strictEqual(
			fs.readFileSync(path.join(folder, 'a.json.bak'), 'utf8'),
			'of an earlier export',
		);
		assert.strictEqual(read(folder, 'a.json.bak.1').nodes[0].type, `${OLD}.homeAssistantWs`);
	});

	it('goes on after a file it cannot read, says so, and fails', () => {
		const folder = folderWith({ 'a.json': workflow(`${OLD}.homeAssistantWs`) });
		fs.mkdirSync(path.join(folder, 'b.json'));
		const missing = path.join(folder, 'missing.json');
		assert.throws(
			() =>
				execFileSync(process.execPath, [SCRIPT, folder, missing, '--write'], {
					encoding: 'utf8',
					stdio: 'pipe',
				}),
			(error) => {
				assert.strictEqual(error.status, 1);
				assert.match(error.stderr, /b\.json/);
				assert.match(error.stderr, /missing\.json/);
				assert.strictEqual(commandsIn(error.stdout, folder).length, 1);
				return true;
			},
		);
		assert.strictEqual(read(folder, 'a.json').nodes[0].type, `${NEW}.homeAssistantWs`);
	});

	it('reads a file that starts with a byte order mark', () => {
		const folder = folderWith({
			'a.json': '\uFEFF' + JSON.stringify(workflow(`${OLD}.homeAssistantWs`)),
		});
		run(folder, '--write');
		assert.strictEqual(read(folder, 'a.json').nodes[0].type, `${NEW}.homeAssistantWs`);
	});

	it('shows the notes on what to check by hand', () => {
		const before = workflow(`${OLD}.homeAssistantWsTrigger`, 'n8n-nodes-base.set');
		before.nodes[1].parameters = {
			value: "={{ $('Node 0').params.resource }}",
		};
		assert.match(run(folderWith({ 'a.json': before })), /NOTE: .*"Node 1".*resource/);
	});

	it('takes a file that holds a list of workflows, and keeps its layout', () => {
		const list = [workflow(`${OLD}.homeAssistantWs`), workflow('n8n-nodes-base.set')];
		const folder = folderWith({
			'all.json': JSON.stringify(list),
			'pretty.json': JSON.stringify(list, null, 2) + '\n',
		});
		run(path.join(folder, 'all.json'), path.join(folder, 'pretty.json'), '--write');
		assert.strictEqual(read(folder, 'all.json')[0].nodes[0].type, `${NEW}.homeAssistantWs`);
		assert.ok(!fs.readFileSync(path.join(folder, 'all.json'), 'utf8').includes('\n'));
		assert.match(fs.readFileSync(path.join(folder, 'pretty.json'), 'utf8'), /^\[\n {2}\{\n/);
	});

	it('leaves alone what is not a workflow, and says so', () => {
		const folder = folderWith({
			'credentials.json': [{ id: 'c1', name: 'Home', type: 'homeAssistantWsApi', data: {} }],
			'broken.json': '{ not json',
			'notes.txt': `${OLD}.homeAssistantWs`,
		});
		const output = run(folder, '--write');
		assert.match(output, /credentials\.json.*not a workflow/);
		assert.match(output, /broken\.json.*not a workflow/);
		assert.deepStrictEqual(fs.readdirSync(folder).sort(), [
			'broken.json',
			'credentials.json',
			'notes.txt',
		]);
	});

	it('fails with a usage line when it is given nothing to read', () => {
		assert.throws(
			() => execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', stdio: 'pipe' }),
			(error) => error.status === 2 && /Usage/.test(error.stderr),
		);
	});
});
