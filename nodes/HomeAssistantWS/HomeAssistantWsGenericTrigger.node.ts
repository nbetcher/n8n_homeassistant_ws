import { INodeType, INodeTypeDescription, ITriggerFunctions, ITriggerResponse, NodeConnectionType, NodeOperationError } from "n8n-workflow";
import { genericNodeProperties, parseQueryParams } from "./operations/GenericProperties";
import { startTrigger } from "./startTrigger";
import { credentialTest }  from './cred';

export class HomeAssistantWsGenericTrigger  implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Home Assistant Generic WS Trigger',
		name: 'homeAssistantWsGenericTrigger',
		icon: 'file:homeAssistantWs.svg',
		group: ['trigger'],
		version: 1,
		subtitle: '={{ $parameter["type"] }}',
		description: 'Starts a Workflow on a Generic Home Assistant Event',
		defaults: {
			name: 'Home Assistant Generic WS Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionType.Main],

		credentials: [
			{
				name: 'homeAssistantWsApi',
				required: true,
				testedBy: 'homeAssistantWsApiTest'
			},
		],

		properties: [
			...genericNodeProperties(false)
		]

	}

	methods = {
			credentialTest
	}

	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		const type = this.getNodeParameter('type', null);
		if (typeof type !== 'string' || !type.trim()) {
			throw new NodeOperationError(this.getNode(), 'Type is required');
		}

		const queryParams = parseQueryParams(
			this,
			this.getNodeParameter('hasParameters', false) as boolean,
			this.getNodeParameter('bodyParameters.parameters', null),
			this.getNodeParameter('jsonBody', null) as string,
		);
		return startTrigger(this, (assistant, onEvent) =>
			assistant.subscribe_generic(type, queryParams, onEvent),
		);
	}
}
