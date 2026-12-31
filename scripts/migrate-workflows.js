#!/usr/bin/env node
// Moves saved n8n workflows from the upstream package, n8n-nodes-homeassistantws, to this one,
// n8n-nodes-ha-websockets. n8n stores each node under the name of its package, so after the switch
// it no longer finds the nodes of a workflow that was saved with the other package. This package
// also stores some parameters under other names.
//
//   node migrate-workflows.js <file or folder>... [--write]
//
// It reads workflow files as "n8n export:workflow" writes them: one workflow per file, or a list of
// workflows in one file. Without --write it only reports what it would change. With --write it
// changes the files and keeps a copy of each one it changed beside it, with ".bak" added.
//
// It needs Node.js 18 or later and nothing else, and it does not talk to n8n. See "Coming from
// n8n-nodes-homeassistantws" in the README for the steps around it.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const OLD_PACKAGE = 'n8n-nodes-homeassistantws';
const NEW_PACKAGE = 'n8n-nodes-ha-websockets';

const GENERIC_PARAMETERS = {
	specifyBody: 'specifyParameters',
	bodyParameters: 'commandParameters',
	jsonBody: 'jsonParameters',
};

/** The parameters that have a new name, by node. A node that is used as a tool is stored with "Tool" added. */
const RENAMED_PARAMETERS = {
	homeAssistantWsTrigger: { resource: 'event' },
	homeAssistantWsGeneric: GENERIC_PARAMETERS,
	homeAssistantWsGenericTool: GENERIC_PARAMETERS,
	homeAssistantWsGenericTrigger: GENERIC_PARAMETERS,
};
const RENAMED_NAMES = [
	...new Set(Object.values(RENAMED_PARAMETERS).flatMap((names) => Object.keys(names))),
];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Copies a parameter value. What was entered with "By ID" was stored as mode "name", and now is "id". */
function migrateLocators(value, at, changes) {
	if (Array.isArray(value)) {
		return value.map((entry, index) => migrateLocators(entry, `${at}[${index}]`, changes));
	}
	if (!isObject(value)) {
		return value;
	}
	if ('mappingMode' in value) {
		// The fields of a service. What is in them is the user's data.
		return value;
	}
	if (value.__rl === true && value.mode === 'name') {
		changes.push(`${at}: mode name becomes id`);
		return { ...value, mode: 'id' };
	}
	return Object.fromEntries(
		Object.entries(value).map(([key, entry]) => [
			key,
			migrateLocators(entry, `${at}.${key}`, changes),
		]),
	);
}

/** The node with the changes made, and one line for each. An unchanged node is returned as it is. */
function migrateNode(node) {
	const type = typeof node?.type === 'string' ? node.type : '';
	const [packageName, name] = type.split('.');
	if (packageName !== OLD_PACKAGE && packageName !== NEW_PACKAGE) {
		return { node, changes: [] };
	}

	const changes = [];
	const migrated = { ...node, type: `${NEW_PACKAGE}.${name}` };
	if (migrated.type !== type) {
		changes.push(`type ${type} becomes ${migrated.type}`);
	}
	if (isObject(node.parameters)) {
		const renamed = RENAMED_PARAMETERS[name] ?? {};
		migrated.parameters = Object.fromEntries(
			Object.entries(node.parameters).map(([key, value]) => {
				const newKey = Object.hasOwn(renamed, key) ? renamed[key] : key;
				if (newKey === key || Object.hasOwn(node.parameters, newKey)) {
					return [key, migrateLocators(value, key, changes)];
				}
				changes.push(`parameter ${key} becomes ${newKey}`);
				return [newKey, migrateLocators(value, newKey, changes)];
			}),
		);
	}
	return {
		node: changes.length > 0 ? migrated : node,
		changes: changes.map((change) => `node "${node.name}": ${change}`),
	};
}

/**
 * What to look at by hand in this node. An expression can read a renamed parameter, of its own node with
 * $parameter.jsonBody or of another with $('Trigger').params.resource. Whose parameter it is cannot
 * be told reliably, so these are pointed out and not changed. Neither is a workflow stored as text.
 */
function nodeNotes(node) {
	const names = RENAMED_NAMES.join('|');
	const read = `(?:\\??\\.|\\??\\.?\\[\\s*["'\`])(${names})\\b`;
	const readingOwn = new RegExp(`\\$(?:parameter|rawParameter)${read}`, 'g');
	const readingOther = new RegExp(`\\.(?:params|parameter)${read}`, 'g');
	const ownNames = RENAMED_PARAMETERS[String(node?.type).split('.')[1]] ?? {};
	const found = new Set();
	const search = (value) => {
		if (typeof value === 'string') {
			// Code nodes read parameters too, and their code does not start with "=".
			for (const [, name] of value.matchAll(readingOwn)) {
				if (Object.hasOwn(ownNames, name)) {
					found.add(`reads the parameter ${name} in an expression: check it by hand`);
				}
			}
			for (const [, name] of value.matchAll(readingOther)) {
				found.add(`reads the parameter ${name} in an expression: check it by hand`);
			}
			if (value.includes(`${OLD_PACKAGE}.`)) {
				found.add(`holds text that names ${OLD_PACKAGE}, which is not changed: check it by hand`);
			}
		} else if (value !== null && typeof value === 'object') {
			Object.values(value).forEach(search);
		}
	};
	search(node?.parameters);
	return [...found].map((note) => `node "${node.name}" ${note}`);
}

/** Whether this is a workflow as n8n exports it. */
function isWorkflow(value) {
	return isObject(value) && Array.isArray(value.nodes);
}

/**
 * A copy of the workflow with its nodes migrated, one line for each change, and notes on what to look
 * at by hand.
 */
function migrateWorkflow(workflow) {
	const notes = workflow.nodes.flatMap(nodeNotes);
	const results = workflow.nodes.map(migrateNode);
	const changes = results.flatMap((result) => result.changes);
	const migrated = { ...workflow, nodes: results.map((result) => result.node) };
	return { workflow: changes.length > 0 ? migrated : workflow, changes, notes };
}

/** The workflow files among the given files and folders. A folder is read one level deep. */
function jsonFiles(targets) {
	return targets.flatMap((target) => {
		if (!fs.statSync(target).isDirectory()) {
			return [target];
		}
		return fs
			.readdirSync(target)
			.filter((name) => name.endsWith('.json'))
			.sort()
			.map((name) => path.join(target, name));
	});
}

/** Copies the file to a name that is still free, so that no earlier copy is lost. */
function backUp(file) {
	let copy = `${file}.bak`;
	for (let number = 1; fs.existsSync(copy); number++) {
		copy = `${file}.bak.${number}`;
	}
	fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
}

/** Migrates one file. Returns what to report, or undefined when the file holds no workflow. */
function migrateFile(file, write) {
	// Some editors start a file with a byte order mark, which JSON.parse refuses.
	const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
	let content;
	try {
		content = JSON.parse(text);
	} catch {
		return undefined;
	}
	const workflows = Array.isArray(content) ? content : [content];
	if (workflows.length === 0 || !workflows.every(isWorkflow)) {
		return undefined;
	}

	const changes = [];
	const notes = [];
	const migrated = workflows.map((workflow) => {
		const result = migrateWorkflow(workflow);
		changes.push(...result.changes.map((change) => `workflow "${workflow.name}", ${change}`));
		notes.push(...result.notes.map((note) => `NOTE: workflow "${workflow.name}", ${note}`));
		return result.workflow;
	});
	// A copy beside a file that needs no change is from an earlier run.
	const changedBefore = changes.length === 0 && fs.existsSync(`${file}.bak`);
	if (write && changes.length > 0) {
		backUp(file);
		// Written the way it was: on one line, or indented with what the file used.
		const indent = /\n([ \t]+)\S/.exec(text)?.[1];
		const result = Array.isArray(content) ? migrated : migrated[0];
		fs.writeFileSync(
			file,
			JSON.stringify(result, null, indent) + (text.endsWith('\n') ? '\n' : ''),
		);
	}
	return { changes, notes, changedBefore, workflows };
}

/**
 * Whether the workflow is active in another version than the one in the file. n8n exports the version
 * in the editor, with the edits that were not published, and only the ID of the live one.
 */
function isDraft({ id, active, versionId, activeVersionId }) {
	return Boolean(
		id && active === true && versionId && activeVersionId && versionId !== activeVersionId,
	);
}

/** Finds the live version of an edited workflow among the entries, where it was exported too. */
function liveVersionOf(draft, entries) {
	return entries.find(
		({ workflow }) => workflow.id === draft.id && workflow.versionId === draft.activeVersionId,
	);
}

/** How to get the live versions that the export does not hold. They can have nodes of the old package too. */
function printMissingVersions(entries) {
	for (const { workflow, file } of entries) {
		if (!isDraft(workflow) || liveVersionOf(workflow, entries)) {
			continue;
		}
		const { name, id, activeVersionId } = workflow;
		const output = path.join(path.dirname(file), `${id}.live.json`);
		console.log(
			`\nWorkflow "${name}" (${id}) has edits that were not published. Its file holds those edits, not the version that is live. Export that one beside it, then run this script on both:`,
		);
		console.log(
			`  n8n export:workflow --id=${id} --version=${activeVersionId} --output="${output}"`,
		);
	}
}

/**
 * The commands that bring the changed files back into n8n, and what was active back to life. An
 * entry is a workflow, its file, and whether that file is to be imported.
 */
function printCommands(entries) {
	const drafts = entries.filter(({ workflow }) => isDraft(workflow));
	const liveVersions = drafts
		.map(({ workflow }) => liveVersionOf(workflow, entries))
		.filter((entry) => entry !== undefined);

	const files = [...new Set(entries.filter((entry) => entry.toImport).map((entry) => entry.file))];
	// The version that is imported last is the one that n8n publishes.
	const liveFiles = new Set(liveVersions.map((entry) => entry.file));
	const inOrder = [
		...files.filter((file) => !liveFiles.has(file)),
		...files.filter((file) => liveFiles.has(file)),
	];
	console.log(`
Install ${NEW_PACKAGE} and restart n8n before you run these, with its workers if it has any. n8n
cannot start a workflow whose nodes it does not know yet.

To bring the changed files back into n8n:`);
	inOrder.forEach((file) => console.log(`  n8n import:workflow --input="${file}"`));

	const publish = new Set();
	for (const { workflow, toImport } of entries) {
		if (isDraft(workflow)) {
			const live = liveVersionOf(workflow, entries);
			if (live?.toImport) {
				publish.add(`--id=${workflow.id}`);
			} else if (live && toImport) {
				publish.add(`--id=${workflow.id} --versionId=${workflow.activeVersionId}`);
			}
		} else if (toImport && workflow.id && workflow.active === true) {
			publish.add(`--id=${workflow.id}`);
		}
	}
	if (publish.size > 0) {
		console.log('\nThese were active, and n8n deactivates what it imports. Publish them again:');
		publish.forEach((version) => console.log(`  n8n publish:workflow ${version}`));
	}

	for (const { workflow, file } of drafts) {
		if (liveVersionOf(workflow, entries)?.toImport) {
			console.log(
				`\nWorkflow "${workflow.name}" (${workflow.id}) then has its live version in the editor. The edits that were not published are in ${file}.`,
			);
		}
	}
}

function main(args) {
	const write = args.includes('--write');
	const targets = args.filter((arg) => !arg.startsWith('--'));
	const unknown = args.filter((arg) => arg.startsWith('--') && arg !== '--write');
	if (targets.length === 0 || unknown.length > 0) {
		console.error('Usage: node migrate-workflows.js <file or folder>... [--write]');
		return 2;
	}

	let failed = false;
	/** What an unreadable file throws must not hide what was done with the others. */
	const attempt = (target, work) => {
		try {
			return work();
		} catch (error) {
			failed = true;
			console.error(`${target}: ${error.message}`);
			return undefined;
		}
	};

	let changed = 0;
	const entries = [];
	const files = targets.flatMap((target) => attempt(target, () => jsonFiles([target])) ?? []);
	for (const file of files) {
		attempt(file, () => {
			const result = migrateFile(file, write);
			if (result === undefined) {
				console.log(`${file}: not a workflow export, left alone`);
				return;
			}
			if (result.changes.length > 0) {
				changed++;
			}
			const toImport = result.changes.length > 0 || result.changedBefore;
			entries.push(...result.workflows.map((workflow) => ({ workflow, file, toImport })));
			if (result.changes.length + result.notes.length > 0) {
				console.log(`${file}:`);
				[...result.changes, ...result.notes].forEach((line) => console.log(`  ${line}`));
			}
		});
	}

	if (changed === 0) {
		console.log('Nothing to change.');
	} else if (write) {
		console.log(`Changed ${changed} file(s). The originals are beside them, with .bak added.`);
	} else {
		console.log(`${changed} file(s) would change. Run again with --write to change them.`);
	}
	printMissingVersions(entries);
	if (write && entries.some((entry) => entry.toImport)) {
		printCommands(entries);
	}
	return failed ? 1 : 0;
}

if (require.main === module) {
	process.exitCode = main(process.argv.slice(2));
}

module.exports = { migrateWorkflow };
