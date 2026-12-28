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
		return await startTrigger(this, async (assistant, onEvent) => {
			const type = this.getNodeParameter('type', null, {});

			if (!type) {
				throw new NodeOperationError(this.getNode(), 'Type is required')
			}

			const hasParameters = this.getNodeParameter('hasParameters', null)
			const bodyParameters = this.getNodeParameter(
				'bodyParameters.parameters',
				null,
			);

			const jsonBodyParameter = this.getNodeParameter('jsonBody', null) as string;

			const queryParams: any = parseQueryParams(
				this,
				hasParameters as boolean,
				bodyParameters,
				jsonBodyParameter
			);

			await assistant.subscribe_generic(type as string, queryParams, onEvent);
		});
	}
}
