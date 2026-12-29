// Runs the built nodes inside n8n's own execution contexts (n8n-core), so that parameters are
// resolved, converted and validated by n8n and not by a stand-in written for the tests.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// n8n-core writes an encryption key to its user folder on first use. Keep that out of the home directory.
process.env.N8N_USER_FOLDER ??= fs.mkdtempSync(path.join(os.tmpdir(), 'n8n-test-'));

const { Tournament } = require('@n8n/tournament');
const { ExecuteContext, LoadOptionsContext, TriggerContext } = require('n8n-core');
const { Expression, Workflow } = require('n8n-workflow');

Expression.registerLegacyEvaluator(Tournament);

const PACKAGE = 'n8n-nodes-ha-websockets';

function setUp(Node, parameters, { ha, credentials = ha.credentials, node: nodeOverrides = {} }) {
	const nodeType = new Node();
	const { description } = nodeType;
	const node = {
		id: 'node',
		name: description.defaults.name,
		type: `${PACKAGE}.${description.name}`,
		typeVersion: [].concat(description.version).at(-1),
		position: [0, 0],
		parameters,
		credentials: Object.fromEntries(
			(description.credentials ?? []).map(({ name }) => [name, { id: 'credential', name: 'Test' }]),
		),
		...nodeOverrides,
	};
	const nodeTypes = {
		getByName: () => nodeType,
		getByNameAndVersion: () => nodeType,
		getKnownTypes: () => ({}),
	};
	const workflow = new Workflow({
		id: 'workflow',
		name: 'Test',
		nodes: [node],
		connections: {},
		active: false,
		nodeTypes,
		settings: { timezone: 'America/Phoenix' },
	});
	const additionalData = {
		executionId: 'execution',
		credentialsHelper: {
			isCredentialUsableByNode: () => true,
			getDecrypted: async () => credentials(),
		},
	};
	return { nodeType, node: workflow.getNode(node.name), workflow, additionalData };
}

/**
 * Executes an action node as n8n does. Parameters are the node's stored parameters, in the shape the
 * editor saves them. Returns the items of the node's one output.
 */
async function executeNode(Node, parameters, options) {
	const { nodeType, node, workflow, additionalData } = setUp(Node, parameters, options);
	const items = options.items ?? [{ json: {} }];
	const inputData = { main: [items] };
	const context = new ExecuteContext(
		workflow,
		node,
		additionalData,
		'manual',
		{ resultData: { runData: {} } },
		0,
		items,
		inputData,
		{ node, data: inputData, source: null },
		[],
	);
	const [output] = await nodeType.execute.call(context);
	return output;
}

/** Starts a trigger node as n8n does. The caller must call stop(). */
async function startTriggerNode(Node, parameters, options) {
	const { nodeType, node, workflow, additionalData } = setUp(Node, parameters, options);
	// emits counts executions: every emit starts one, also an emit without items.
	const run = { emitted: [], emits: 0, errors: [] };
	const context = new TriggerContext(
		workflow,
		node,
		additionalData,
		options.mode ?? 'trigger',
		'activate',
		(data) => {
			run.emits++;
			run.emitted.push(...data[0]);
		},
		(error) => run.errors.push(error),
	);
	const { closeFunction } = await nodeType.trigger.call(context);
	run.stop = closeFunction;
	return run;
}

/** Calls an editor method of a node (methods.loadOptions, listSearch or resourceMapping) as the editor does. */
function callEditorMethod(Node, kind, method, parameters, options) {
	const { nodeType, node, workflow, additionalData } = setUp(Node, parameters, options);
	const context = new LoadOptionsContext(workflow, node, additionalData, options.path ?? '');
	return nodeType.methods[kind][method].call(context, options.filter);
}

module.exports = { callEditorMethod, executeNode, startTriggerNode };
