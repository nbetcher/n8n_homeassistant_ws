// Runs the packed package in a real n8n against the fake house, the way a user would use it:
// workflows and a credential are imported, an action workflow is executed, three trigger workflows
// are activated, and the editor's own endpoints are asked for lists and fields.
//
//   npm run build && npm pack
//   node test-support/smoke/run.js --docker [image]      n8n from its Docker image (what CI does)
//   node test-support/smoke/run.js --n8n <n8n binary>    an n8n installed from npm
//
// Both ways use port 5678 for n8n and 18123 for the fake house.
const assert = require('node:assert');
const { execFile, execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { isDeepStrictEqual, promisify } = require('node:util');

const { BUTTON, TEMPERATURE, startFakeHouse } = require('../fakeHouse');

const ROOT = path.join(__dirname, '..', '..');
const MIGRATE = path.join(ROOT, 'scripts', 'migrate-workflows.js');
const PACKAGE = 'n8n-nodes-ha-websockets';
const N8N = 'http://127.0.0.1:5678';
const HOUSE_PORT = 18123;
const CREDENTIAL = { homeAssistantWsApi: { id: 'smoke-credential', name: 'Fake house' } };
/** How long n8n gets to shut down before it is killed. */
const STOP_LIMIT_MS = 60000;
const TRIGGER_WORKFLOWS = [
	'smoke-state-trigger',
	'smoke-device-trigger',
	'smoke-generic-trigger',
	// Saved with the upstream package, with a device trigger ID that has no domain.
	'smoke-migrated-trigger',
];
const ENVIRONMENT = {
	N8N_DIAGNOSTICS_ENABLED: 'false',
	N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
	// This package is not a verified one.
	N8N_UNVERIFIED_PACKAGES_ENABLED: 'true',
};

function tarball() {
	const found = fs
		.readdirSync(ROOT)
		.filter((file) => /^n8n-nodes-ha-websockets-.*\.tgz$/.test(file));
	assert.strictEqual(
		found.length,
		1,
		`Expected one tarball from "npm pack", found ${found.length}`,
	);
	return path.join(ROOT, found[0]);
}

/**
 * Runs a command and returns what it printed. Not execFileSync: the fake house lives in this
 * process, and could not answer n8n while this process waits for a command to end.
 */
async function run(command, args, options = {}) {
	const { stdout } = await promisify(execFile)(command, args, {
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
		...options,
	});
	return stdout;
}

/** Runs a command whose failure does not matter, such as removing what may not exist. */
function attempt(command, args) {
	try {
		execFileSync(command, args, { stdio: 'ignore' });
	} catch {
		// Nothing to clean up.
	}
}

/** An n8n installed from npm, with a user folder of its own. */
class LocalN8n {
	constructor(binary) {
		this.binary = path.resolve(binary);
		this.home = fs.mkdtempSync(path.join(os.tmpdir(), 'n8n-smoke-'));
		this.files = __dirname;
		// Settings of an n8n that the caller may have are not for this one.
		const inherited = Object.fromEntries(
			Object.entries(process.env).filter(([name]) => !/^(N8N|DB|EXECUTIONS|QUEUE)_/.test(name)),
		);
		this.env = { ...inherited, ...ENVIRONMENT, N8N_USER_FOLDER: this.home };
		this.log = path.join(this.home, 'n8n.log');
	}

	async install() {
		const nodes = path.join(this.home, '.n8n', 'nodes');
		fs.mkdirSync(nodes, { recursive: true });
		await run('npm', ['install', '--omit=peer', tarball()], { cwd: nodes });
	}

	cli(...args) {
		return run(this.binary, args, { env: this.env });
	}

	/** Imports a workflow file of this machine. */
	importWorkflow(file) {
		return this.cli('import:workflow', `--input=${file}`);
	}

	start() {
		const log = fs.openSync(this.log, 'a');
		this.server = spawn(this.binary, ['start'], {
			env: { ...this.env, N8N_LISTEN_ADDRESS: '127.0.0.1' },
			stdio: ['ignore', log, log],
		});
	}

	logs() {
		return fs.existsSync(this.log) ? fs.readFileSync(this.log, 'utf8') : '';
	}

	async stopServer() {
		const server = this.server;
		if (!server || server.exitCode !== null || server.signalCode !== null) {
			return;
		}
		const exited = new Promise((resolve) => server.once('exit', resolve));
		server.kill();
		// n8n shuts down in a few seconds. One that does not is not waited for.
		const unwilling = setTimeout(() => server.kill('SIGKILL'), STOP_LIMIT_MS);
		await exited;
		clearTimeout(unwilling);
	}

	async stop() {
		await this.stopServer();
		fs.rmSync(this.home, { recursive: true, force: true });
	}
}

/** n8n from its Docker image: one container, in which the commands and then the server run. */
class DockerN8n {
	constructor(image) {
		this.image = image;
		this.files = '/smoke';
		this.container = 'n8n-smoke';
		this.stop();
	}

	async install() {
		const environment = Object.entries({ ...ENVIRONMENT, N8N_LISTEN_ADDRESS: '0.0.0.0' }).flatMap(
			([name, value]) => ['-e', `${name}=${value}`],
		);
		await run('docker', [
			...['run', '-d', '--name', this.container],
			// The host network lets n8n reach the fake house, and this script reach n8n.
			...['--network', 'host'],
			...environment,
			...['-v', `${__dirname}:${this.files}:ro`],
			...['-v', `${tarball()}:/tmp/package.tgz:ro`],
			// Keeps the container alive without starting n8n yet.
			...['--entrypoint', 'tail', this.image, '-f', '/dev/null'],
		]);
		await this.shell(
			'mkdir -p ~/.n8n/nodes && cd ~/.n8n/nodes && npm install --omit=peer /tmp/package.tgz',
		);
	}

	shell(script, ...mode) {
		return run('docker', ['exec', ...mode, this.container, 'sh', '-c', script]);
	}

	cli(...args) {
		return run('docker', ['exec', this.container, 'n8n', ...args]);
	}

	/** Imports a workflow file of this machine. */
	async importWorkflow(file) {
		const inside = `/tmp/${path.basename(file)}`;
		await run('docker', ['cp', file, `${this.container}:${inside}`]);
		return this.cli('import:workflow', `--input=${inside}`);
	}

	start() {
		// The shell becomes n8n, so its process ID is the one of n8n.
		return this.shell('echo $$ >/tmp/n8n.pid; exec n8n start >>/tmp/n8n.log 2>&1', '-d');
	}

	stopServer() {
		const seconds = STOP_LIMIT_MS / 1000;
		return this.shell(
			`pid=$(cat /tmp/n8n.pid); kill "$pid"; i=0; while kill -0 "$pid" 2>/dev/null; do i=$((i+1)); [ "$i" -gt ${seconds} ] && kill -9 "$pid"; sleep 1; done`,
		);
	}

	logs() {
		try {
			return execFileSync('docker', ['exec', this.container, 'cat', '/tmp/n8n.log'], {
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'pipe'],
			});
		} catch (error) {
			return String(error.stderr ?? error);
		}
	}

	stop() {
		attempt('docker', ['rm', '-f', this.container]);
	}
}

/**
 * The nodes or credentials that n8n offers its editor. n8n can write this file again while it serves
 * it, so a file that is cut short is read again.
 */
function typeList(editor, name) {
	return eventually(
		async () => {
			const headers = { Cookie: editor.cookie };
			return (await fetch(`${N8N}/types/${name}.json`, { headers })).json();
		},
		`n8n to serve its whole list of ${name}`,
		30000,
	);
}

async function eventually(check, what, timeout) {
	const end = Date.now() + timeout;
	let problem = '';
	for (;;) {
		const result = await check().catch((error) => {
			// Shown if the wait runs out: a refused request says more than "timed out".
			problem = `. The last attempt failed: ${error.message}`;
		});
		if (result) return result;
		assert.ok(Date.now() < end, `Timed out waiting for ${what}${problem}`);
		await sleep(1000);
	}
}

/** The editor's API, as the owner of the instance. */
class Editor {
	async signIn() {
		const response = await fetch(`${N8N}/rest/owner/setup`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				email: 'ci@example.com',
				firstName: 'CI',
				lastName: 'Smoke',
				password: 'Smoke-test-1',
			}),
		});
		assert.ok(response.ok, `Setting up the owner failed: HTTP ${response.status}`);
		this.cookie = response.headers
			.getSetCookie()
			.map((cookie) => cookie.split(';')[0])
			.join('; ');
	}

	async request(route, body) {
		const response = await fetch(`${N8N}${route}`, {
			method: body ? 'POST' : 'GET',
			headers: { 'Content-Type': 'application/json', Cookie: this.cookie, 'browser-id': 'smoke' },
			body: body && JSON.stringify(body),
		});
		const text = await response.text();
		assert.ok(response.ok, `${route} failed: HTTP ${response.status} ${text.slice(0, 500)}`);
		return JSON.parse(text);
	}

	/** Asks one of a node's editor methods, as the editor does when a field is opened. */
	async ask(endpoint, node, parameter, methodName, currentNodeParameters) {
		const { data } = await this.request(`/rest/dynamic-node-parameters/${endpoint}`, {
			path: `parameters.${parameter}`,
			nodeTypeAndVersion: { name: `${PACKAGE}.${node}`, version: 1 },
			methodName,
			currentNodeParameters,
			credentials: CREDENTIAL,
		});
		return data;
	}
}

/** What the "execute" command prints: n8n's own lines, then the execution as JSON. */
function executionIn(output) {
	const start = output.search(/^\{/m);
	assert.ok(start >= 0, `No execution in the output:\n${output.slice(0, 2000)}`);
	return JSON.parse(output.slice(start));
}

async function main() {
	const [mode, value] = process.argv.slice(2);
	assert.ok(
		['--docker', '--n8n'].includes(mode),
		'Usage: run.js --docker [image] | --n8n <binary>',
	);
	const n8n =
		mode === '--docker'
			? new DockerN8n(value ?? 'docker.n8n.io/n8nio/n8n:latest')
			: new LocalN8n(value);

	// Another n8n on the port would answer in place of the one that is started here.
	const taken = await fetch(`${N8N}/healthz`).then(
		() => true,
		() => false,
	);
	assert.ok(!taken, 'Something already answers on port 5678. Stop it first.');

	const received = [];
	const house = await startFakeHouse({
		port: HOUSE_PORT,
		onCommand: (command) => received.push(command),
	});
	// Only the API key of the imported credential is accepted.
	house.expectedToken = 'token';
	const last = (type) => received.findLast((command) => command.type === type);
	/** What the trigger workflows passed on of the events that started them. */
	const reported = (from) =>
		received.filter((command) => command.type === 'smoke_report' && command.from === from);
	const firing = setInterval(() => house.fireSamples(), 500);
	const done = [];
	const step = (text) => {
		done.push(text);
		console.log(`ok - ${text}`);
	};

	const ready = () =>
		eventually(
			async () => (await fetch(`${N8N}/healthz/readiness`)).ok,
			'n8n to become ready',
			180000,
		);

	try {
		await n8n.install();
		// A new n8n makes its encryption key when its server first starts. Until then its commands
		// cannot store a credential.
		await n8n.start();
		await ready();
		await n8n.stopServer();
		await n8n.cli('import:credentials', `--input=${n8n.files}/credentials.json`);
		await n8n.cli('import:workflow', `--input=${n8n.files}/actions.json`);
		await n8n.cli('import:workflow', `--input=${n8n.files}/triggers.json`);
		step('n8n imported the credential and the workflows');

		const execution = executionIn(await n8n.cli('execute', '--id=smoke-actions', '--rawOutput'));
		const { runData, error } = execution.data.resultData;
		assert.ok(!error, `The action workflow failed: ${JSON.stringify(error)}`);
		const items = (node) => runData[node][0].data.main[0].map((item) => item.json);
		assert.deepStrictEqual(last('call_service').service_data, {
			entity_id: 'light.desk',
			rgb_color: [255, 0, 0],
			hs_color: [300, 70],
			brightness: 128,
		});
		assert.deepStrictEqual(
			items('Areas').map((area) => area.area_id),
			['kitchen', 'living_room'],
		);
		assert.ok(items('States').every((state) => state.entity_id.startsWith('sensor.')));
		assert.ok(items('States').some((state) => state.entity?.device?.id === 'remote'));
		assert.strictEqual(items('Generic')[0].state, 'RUNNING');
		// States got the two areas as input. Its results must be linked to both, in order.
		const pairedWith = runData.States[0].data.main[0].map(
			(item) => item.pairedItem?.item ?? item.pairedItem,
		);
		assert.deepStrictEqual([...new Set(pairedWith)], [0, 1]);
		step('the action workflow ran, and the fake house got lists as lists');

		// Workflows as the upstream package saved them run once the migration script has changed them.
		const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-migrate-'));
		const saved = path.join(folder, 'saved.json');
		fs.copyFileSync(path.join(__dirname, 'upstream.json'), saved);
		execFileSync(process.execPath, [MIGRATE, saved, '--write']);
		await n8n.importWorkflow(saved);
		fs.rmSync(folder, { recursive: true, force: true });
		const migrated = executionIn(await n8n.cli('execute', '--id=smoke-migrated', '--rawOutput'));
		assert.ok(
			!migrated.data.resultData.error,
			`The migrated workflow failed: ${JSON.stringify(migrated.data.resultData.error)}`,
		);
		assert.strictEqual(received.filter((one) => one.type === 'call_service').length, 2);
		assert.strictEqual(last('smoke_migrated').from, 'action');
		step('a workflow saved with the upstream package ran after the migration script changed it');

		for (const id of TRIGGER_WORKFLOWS) {
			try {
				await n8n.cli('publish:workflow', `--id=${id}`);
			} catch (error) {
				// n8n before workflows had published versions. If that is not it, the first error counts.
				await n8n.cli('update:workflow', `--id=${id}`, '--active=true').catch(() => {
					throw error;
				});
			}
		}
		await n8n.start();
		await ready();
		const editor = new Editor();
		await editor.signIn();

		const types = await typeList(editor, 'nodes');
		for (const node of [
			'homeAssistantWs',
			'homeAssistantWsTrigger',
			'homeAssistantWsGeneric',
			'homeAssistantWsGenericTrigger',
		]) {
			assert.ok(
				types.some((type) => type.name === `${PACKAGE}.${node}`),
				`n8n did not load ${node}`,
			);
		}
		// The credential shows the icon of the nodes, and n8n can serve the file.
		const credentialTypes = await typeList(editor, 'credentials');
		const { iconUrl } = credentialTypes.find((type) => type.name === 'homeAssistantWsApi');
		assert.match(String(iconUrl), /homeAssistantWs\.svg$/, 'The credential has no icon');
		const icon = await fetch(`${N8N}/${iconUrl}`, { headers: { Cookie: editor.cookie } });
		assert.ok(icon.ok, `The icon of the credential is not served: HTTP ${icon.status}`);
		step('n8n loaded all four nodes, and the credential with its icon');

		await eventually(
			async () => {
				const { data } = await editor.request('/rest/executions?limit=100');
				const executions = data.results ?? data;
				return TRIGGER_WORKFLOWS.every((id) =>
					executions.some(
						(one) => one.workflowId === id && one.status === 'success' && one.mode === 'trigger',
					),
				);
			},
			'an execution of every trigger workflow',
			60000,
		);
		const subscribed = received
			.filter((command) => command.type === 'subscribe_trigger')
			.map((command) => command.trigger);
		assert.strictEqual(subscribed.length, 2);
		for (const wanted of [[BUTTON, { ...TEMPERATURE, above: 25 }], [BUTTON]]) {
			assert.ok(
				subscribed.some((trigger) => isDeepStrictEqual(trigger, wanted)),
				`Nothing subscribed to ${JSON.stringify(wanted)}: ${JSON.stringify(subscribed)}`,
			);
		}
		step(
			'all triggers were activated, the migrated one too, and started executions, the sensor trigger with its threshold',
		);

		// Each trigger workflow sends a field of its event back to the house.
		await eventually(
			async () =>
				reported('state').length > 0 &&
				reported('device').length > 0 &&
				reported('migrated').length > 0 &&
				reported('generic').some((report) => report.entity_id === 'sensor.other'),
			'every trigger workflow to pass on an event',
			60000,
		);
		assert.deepStrictEqual(
			[...new Set(reported('state').map((report) => report.entity_id))],
			['sensor.reader'],
		);
		assert.ok(reported('generic').some((report) => report.entity_id === 'sensor.reader'));
		assert.strictEqual(reported('device')[0].description, 'the remote did something');
		assert.strictEqual(reported('migrated')[0].description, 'the remote did something');
		step('the events reached the next node, and the state trigger kept to its entity');

		// Home Assistant restarts, and the integration of the remote is late: its triggers are missing
		// at first. The node reports that, and n8n must start the trigger again until they are back.
		const restart = received.length;
		const listedSinceRestart = () =>
			received.slice(restart).filter((one) => one.type === 'device_automation/trigger/list').length;
		// Each of the two workflows lists the triggers once when it reconnects. More is n8n trying again.
		house.remoteIsLate = true;
		house.dropClients();
		await eventually(
			async () => listedSinceRestart() > 2,
			'n8n to try the device trigger again',
			90000,
		);
		house.remoteIsLate = false;
		const back = received.length;
		await eventually(
			async () => received.slice(back).some((one) => one.type === 'subscribe_trigger'),
			'the device trigger to be subscribed again',
			90000,
		);
		const since = Date.now();
		await eventually(
			async () => {
				const { data } = await editor.request('/rest/executions?limit=100');
				return (data.results ?? data).some(
					(one) =>
						one.workflowId === 'smoke-device-trigger' &&
						one.status === 'success' &&
						Date.parse(one.startedAt) > since,
				);
			},
			'an execution of the device trigger after the restart',
			60000,
		);
		step('n8n started the device trigger again after a restart in which its device was late');

		const entities = await editor.ask(
			'options',
			'homeAssistantWsTrigger',
			'entityId',
			'loadEntityOptions',
			{
				event: 'state',
			},
		);
		assert.deepStrictEqual(
			entities.map((option) => option.value),
			['light.desk', 'sensor.reader', 'sensor.template_only'],
		);
		const triggers = await editor.ask(
			'options',
			'homeAssistantWsTrigger',
			'triggerId',
			'loadTriggerOptions',
			{
				event: 'trigger',
				deviceId: 'remote',
			},
		);
		assert.strictEqual(triggers.length, 2);
		const settings = await editor.ask(
			'resource-mapper-fields',
			'homeAssistantWsTrigger',
			'triggerSettings',
			'getTriggerSettingColumns',
			{
				event: 'trigger',
				deviceId: 'remote',
				triggerId: triggers.map((option) => option.value),
			},
		);
		assert.deepStrictEqual(
			settings.fields.map((field) => `${field.id}: ${field.type}`),
			['above: number', 'below: number', 'for: object'],
		);
		const byList = (value) => ({ __rl: true, mode: 'list', value });
		const serviceFields = await editor.ask(
			'resource-mapper-fields',
			'homeAssistantWs',
			'serviceAttributeFields',
			'getMappingColumns',
			{
				resource: 'serviceAction',
				operation: 'execute',
				serviceDomainId: byList('light'),
				serviceId: byList('turn_on'),
			},
		);
		const typeOf = (id) => serviceFields.fields.find((field) => field.id === id)?.type;
		assert.deepStrictEqual(['entity_id', 'brightness', 'rgb_color', 'hs_color'].map(typeOf), [
			'string',
			'number',
			'array',
			'string',
		]);
		const services = await editor.ask(
			'resource-locator-results',
			'homeAssistantWs',
			'serviceId',
			'searchServiceOptions',
			{ resource: 'serviceAction', operation: 'execute', serviceDomainId: byList('light') },
		);
		assert.deepStrictEqual(
			services.results.map((result) => result.value),
			['turn_on'],
		);
		step('the editor got its lists and fields');

		const credentials = JSON.parse(
			fs.readFileSync(path.join(__dirname, 'credentials.json'), 'utf8'),
		);
		const test = await editor.request('/rest/credentials/test', { credentials: credentials[0] });
		assert.strictEqual(test.data.status, 'OK', JSON.stringify(test.data));
		const wrong = await editor.request('/rest/credentials/test', {
			credentials: { ...credentials[0], data: { ...credentials[0].data, apiKey: 'wrong' } },
		});
		assert.strictEqual(wrong.data.status, 'Error', JSON.stringify(wrong.data));
		assert.match(wrong.data.message, /rejected the API key/);
		step('the credential test passed, and failed for a wrong API key');
	} catch (error) {
		console.error(n8n.logs().split('\n').slice(-60).join('\n'));
		// A failed command carries everything it printed, which for "execute" is a whole workflow.
		for (const stream of ['stdout', 'stderr']) {
			if (typeof error[stream] === 'string') error[stream] = error[stream].slice(-3000);
		}
		throw error;
	} finally {
		clearInterval(firing);
		await n8n.stop();
		await house.down().catch(() => {});
	}
	console.log(`The package works in a real n8n: ${done.length} checks passed`);
}

main().then(
	() => process.exit(0),
	(error) => {
		console.error(error);
		process.exit(1);
	},
);
