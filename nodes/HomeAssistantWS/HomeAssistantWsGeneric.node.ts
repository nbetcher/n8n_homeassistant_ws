import {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { MAIN } from './connectionTypes';
import { withClient } from './client';
import { perItem, resultItems } from './utils';
import { credentialTest } from './cred';

import { genericNodeProperties, readGenericCommand } from './operations/GenericProperties';

export class HomeAssistantWsGeneric implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Home Assistant Generic WS',
		name: 'homeAssistantWsGeneric',
		subtitle: '={{ $parameter["type"] }}',
		icon: 'file:homeAssistantWs.svg',
		group: ['transform'],
		version: 1,
		description:
			'Node to interact with Home Assistant through the WebSocket API with generic operations',
		defaults: {
			name: 'Home Assistant Generic WS',
		},
		usableAsTool: true,
		inputs: [MAIN],
		outputs: [MAIN],
		credentials: [
			{
				name: 'homeAssistantWsApi',
				required: true,
				testedBy: 'homeAssistantWsApiTest',
			},
		],

		properties: [...genericNodeProperties(true)],
	};

	methods = {
		credentialTest,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		return withClient(this, async (assistant) => {
			return perItem(this, items, async (i) => {
				const { type, params } = readGenericCommand(
					this,
					(name) => this.getNodeParameter(name, i, null),
					i,
				);
				if (this.getNodeParameter('response', i, true)) {
					return resultItems(await assistant.sendCommand(type, params));
				}
				await assistant.sendWithoutResult(type, params);
				return [];
			});
		});
	}
}
