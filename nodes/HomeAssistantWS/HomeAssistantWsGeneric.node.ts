

import {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	NodeConnectionType,
} from 'n8n-workflow';
import { HomeAssistant } from './HomeAssistant';
import { mapResults } from './utils';
import { credentialTest }  from './cred';

import { genericNodeProperties, readGenericCommand } from './operations/GenericProperties';

function resultItems(result: unknown): IDataObject[] {
	const values = Array.isArray(result) ? result : [result];
	return values.map((value) =>
		value !== null && typeof value === 'object' && !Array.isArray(value) ? value : { result: value },
	);
}

export class HomeAssistantWsGeneric implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Home Assistant Generic WS',
		name: 'homeAssistantWsGeneric',
		subtitle: '={{ $parameter["type"] }}',
		icon: 'file:homeAssistantWs.svg',
		group: ['transform'],
		version: 1,
		description: 'Node to interact with Home Assistant through the WebSocket API with generic operations',
		defaults: {
			name: 'Home Assistant Generic WS',
		},
		usableAsTool: true,
		inputs: [NodeConnectionType.Main],
		outputs: [NodeConnectionType.Main],
		credentials: [
			{
				name: 'homeAssistantWsApi',
				required: true,
				testedBy: 'homeAssistantWsApiTest'
			},
		],

		properties: [
			...genericNodeProperties(true)
		]
	}

	methods = {
		credentialTest
	}

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const cred = await this.getCredentials('homeAssistantWsApi');
		const assistant = new HomeAssistant(cred.protocol, cred.host, cred.apiKey, this.logger, {
			requestTimeout: cred.requestTimeout,
		});
		const results: IDataObject[][] = [];
		try {
			for (let i = 0; i < items.length; i++) {
				const { type, params } = readGenericCommand(this, (name) => this.getNodeParameter(name, i, null), i);
				if (this.getNodeParameter('response', i, true)) {
					const result = await assistant.send_with_response(type, async (data) => data, params);
					results.push(resultItems(result));
				} else {
					await assistant.send_no_response(type, params);
					results.push([]);
				}
			}
		} finally {
			assistant.close();
		}
		return mapResults(this, items, results);
	}
}
