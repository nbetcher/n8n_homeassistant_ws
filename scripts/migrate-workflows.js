#!/usr/bin/env node
// Moves saved n8n workflows from the upstream package, n8n-nodes-homeassistantws, to this one,
// n8n-nodes-ha-websockets. n8n stores each node under the name of its package, so after the switch
// it no longer finds the nodes of a workflow that was saved with the other package.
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

/** The node with the changes made, and one line for each. An unchanged node is returned as it is. */
function migrateNode(node) {
	const changes = [];
	let migrated = node;
	const type = typeof node?.type === 'string' ? node.type : '';
	if (type.startsWith(`${OLD_PACKAGE}.`)) {
		migrated = { ...migrated, type: NEW_PACKAGE + type.slice(OLD_PACKAGE.length) };
		changes.push(`node "${node.name}": type ${type} becomes ${migrated.type}`);
	}
	return { node: migrated, changes };
}

/** Whether this is a workflow as n8n exports it. */
function isWorkflow(value) {
	return value !== null && typeof value === 'object' && Array.isArray(value.nodes);
}

/** A copy of the workflow with its nodes migrated, and one line for each change. */
function migrateWorkflow(workflow) {
	const changes = [];
	const nodes = workflow.nodes.map((node) => {
		const result = migrateNode(node);
		changes.push(...result.changes);
		return result.node;
	});
	return { workflow: changes.length > 0 ? { ...workflow, nodes } : workflow, changes };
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

/** Migrates one file. Returns the lines to report, or undefined when the file holds no workflow. */
function migrateFile(file, write) {
	const text = fs.readFileSync(file, 'utf8');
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

	const lines = [];
	const migrated = workflows.map((workflow) => {
		const result = migrateWorkflow(workflow);
		lines.push(...result.changes.map((change) => `workflow "${workflow.name}", ${change}`));
		return result.workflow;
	});
	if (write && lines.length > 0) {
		// The copy is made once. A second run must not replace it with a migrated file.
		if (!fs.existsSync(`${file}.bak`)) {
			fs.copyFileSync(file, `${file}.bak`);
		}
		// Written the way it was: on one line, or indented with what the file used.
		const indent = /\n([ \t]+)\S/.exec(text)?.[1];
		const result = Array.isArray(content) ? migrated : migrated[0];
		fs.writeFileSync(
			file,
			JSON.stringify(result, null, indent) + (text.endsWith('\n') ? '\n' : ''),
		);
	}
	return lines;
}

function main(args) {
	const write = args.includes('--write');
	const targets = args.filter((arg) => !arg.startsWith('--'));
	const unknown = args.filter((arg) => arg.startsWith('--') && arg !== '--write');
	if (targets.length === 0 || unknown.length > 0) {
		console.error('Usage: node migrate-workflows.js <file or folder>... [--write]');
		return 2;
	}

	let changed = 0;
	for (const file of jsonFiles(targets)) {
		const lines = migrateFile(file, write);
		if (lines === undefined) {
			console.log(`${file}: not a workflow export, left alone`);
		} else if (lines.length > 0) {
			changed++;
			console.log(`${file}:`);
			lines.forEach((line) => console.log(`  ${line}`));
		}
	}
	if (changed === 0) {
		console.log('Nothing to change.');
	} else if (write) {
		console.log(`Changed ${changed} file(s). The originals are beside them, with .bak added.`);
	} else {
		console.log(`${changed} file(s) would change. Run again with --write to change them.`);
	}
	return 0;
}

if (require.main === module) {
	process.exitCode = main(process.argv.slice(2));
}

module.exports = { migrateWorkflow };
