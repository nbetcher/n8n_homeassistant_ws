import { INodeType, INodeTypeDescription, ITriggerFunctions, ITriggerResponse } from "n8n-workflow";
import { MAIN } from './connectionTypes';
import { genericNodeProperties, readGenericCommand } from "./operations/GenericProperties";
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
		outputs: [MAIN],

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
		const { type, params } = readGenericCommand(this, (name) => this.getNodeParameter(name, null));
		return startTrigger(this, (assistant, onEvent) =>
			assistant.subscribe_generic(type, params, onEvent),
		);
	}
}
