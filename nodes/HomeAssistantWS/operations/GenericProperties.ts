import { FunctionsBase, INodeProperties, NodeOperationError } from 'n8n-workflow';

export function genericNodeProperties(withResponseOption: boolean): INodeProperties[] {
	const properties: INodeProperties[] = [
		{
			displayName: 'Type',
			name: 'type',
			type: 'string',
			required: true,
			default: '',
			placeholder: withResponseOption ? 'get_states' : 'subscribe_events',
			description: withResponseOption
				? 'The command to send, such as get_states'
				: 'The subscription to start, such as subscribe_events',
			noDataExpression: false,
		},
	];

	if (withResponseOption) {
		properties.push({
			displayName: 'Wait for Result',
			description:
				'Whether to wait for the answer of Home Assistant. When off, the node returns no items and does not report a refused command.',
			name: 'response',
			type: 'boolean',
			default: true,
			noDataExpression: true,
		});
	}

	return properties.concat([
		{
			displayName: 'Has Parameters',
			name: 'hasParameters',
			type: 'boolean',
			default: false,
			noDataExpression: true,
			description: 'Whether the request has additional parameters or not',
		},

		{
			displayName: 'Specify Parameters',
			name: 'specifyParameters',
			type: 'options',
			displayOptions: {
				show: {
					hasParameters: [true],
				},
			},
			options: [
				{
					name: 'Using Fields Below',
					value: 'keypair',
				},
				{
					name: 'Using JSON',
					value: 'json',
				},
			],
			default: 'keypair',
			// eslint-disable-next-line n8n-nodes-base/node-param-description-miscased-json
			description:
				'The parameters can be specified using explicit fields (<code>keypair</code>) or using a JavaScript object (<code>json</code>)',
		},

		{
			displayName: 'Parameters',
			name: 'commandParameters',
			type: 'fixedCollection',
			displayOptions: {
				show: {
					hasParameters: [true],
					specifyParameters: ['keypair'],
				},
			},
			typeOptions: {
				multipleValues: true,
			},
			placeholder: 'Add Parameter',
			default: {
				parameters: [
					{
						name: '',
						value: '',
					},
				],
			},
			options: [
				{
					name: 'parameters',
					displayName: 'Parameter',
					values: [
						{
							displayName: 'Name',
							name: 'name',
							type: 'string',
							default: '',
							description: 'Name of the parameter',
						},
						{
							displayName: 'Value',
							name: 'value',
							type: 'string',
							default: '',
							description:
								'Sent as text. Use an expression or the JSON option for numbers, booleans, lists and objects.',
						},
					],
				},
			],
		},

		{
			displayName: 'JSON',
			name: 'jsonParameters',
			type: 'json',
			displayOptions: {
				show: {
					hasParameters: [true],
					specifyParameters: ['json'],
				},
			},
			default: '',
			description:
				'A JSON object with the parameters of the command. The keys type and ID (lowercase) are reserved.',
		},
	]);
}

export function readGenericCommand(
	context: FunctionsBase,
	getParameter: (name: string) => unknown,
	itemIndex?: number,
): { type: string; params: object } {
	const invalid = (message: string) =>
		new NodeOperationError(context.getNode(), message, { itemIndex });
	const rawType = getParameter('type');
	if (typeof rawType !== 'string' || !rawType.trim()) {
		throw invalid('Type is required');
	}
	const type = rawType.trim();

	if (!getParameter('hasParameters')) return { type, params: {} };

	let params: object;
	if (getParameter('specifyParameters') === 'json') {
		let given = getParameter('jsonParameters');
		try {
			if (typeof given === 'string') given = JSON.parse(given);
		} catch {
			throw invalid('JSON parameter needs to be valid JSON');
		}
		if (!given || typeof given !== 'object' || Array.isArray(given)) {
			throw invalid('JSON parameters must be an object');
		}
		params = given;
	} else {
		const fields = getParameter('commandParameters.parameters');
		if (!Array.isArray(fields)) throw invalid('No parameters specified');
		// The editor starts with one blank row. A row without a name is not a parameter.
		params = Object.fromEntries(
			fields.map(({ name, value }) => [String(name ?? '').trim(), value]).filter(([name]) => name),
		);
	}

	for (const key of ['id', 'type']) {
		if (Object.prototype.hasOwnProperty.call(params, key)) {
			throw invalid(`Parameter "${key}" is reserved by the WebSocket protocol`);
		}
	}
	return { type, params };
}
