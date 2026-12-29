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
			parameters: { resource: 'area', operation: 'list' },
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
