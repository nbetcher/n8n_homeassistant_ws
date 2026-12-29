import {
	INodeType,
	INodeTypeDescription,
	ITriggerFunctions,
	ITriggerResponse,
	NodeOperationError,
} from 'n8n-workflow';
import { MAIN } from './connectionTypes';
import { load_device_options, load_entity_options, load_trigger_options } from './loadOptions';
import { startTrigger } from './startTrigger';
import { credentialTest } from './cred';

export class HomeAssistantWsTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Home Assistant WS Trigger',
		name: 'homeAssistantWsTrigger',
		icon: 'file:homeAssistantWs.svg',
		group: ['trigger'],
		version: 1,
		subtitle: '={{ $parameter["resource"]}}',
		description: 'Starts a Workflow on a Home Assistant Event',
		defaults: {
			name: 'Home Assistant WS Trigger',
		},
		inputs: [],
		outputs: [MAIN],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				options: [
					{
						name: 'State Changed',
						value: 'state',
					},
					{
						name: 'Trigger Fired',
						value: 'trigger',
					},
				],
				default: 'state',
				noDataExpression: true,
				required: true,
				description: 'The type of event to listen for',
			},
			{
				displayName: 'Entity Name or ID',
				name: 'entityId',
				type: 'options',
				hint: 'Leave empty to start the workflow on every state change of every entity',
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: '',
				displayOptions: {
					show: {
						resource: ['state'],
					},
				},

				typeOptions: {
					loadOptionsMethod: 'load_entity_options',
				},
			},

			{
				displayName: 'Device Name or ID',
				name: 'deviceId',
				type: 'options',
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: '',
				displayOptions: {
					show: {
						resource: ['trigger'],
					},
				},

				typeOptions: {
					loadOptionsMethod: 'load_device_options',
				},
			},
			{
				displayName: 'Trigger Names or IDs',
				name: 'triggerId',
				type: 'multiOptions',
				description:
					'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: [],
				displayOptions: {
					show: {
						resource: ['trigger'],
					},
				},

				typeOptions: {
					loadOptionsDependsOn: ['deviceId'],
					loadOptionsMethod: 'load_trigger_options',
				},
			},
		],
		credentials: [
			{
				name: 'homeAssistantWsApi',
				required: true,
				testedBy: 'homeAssistantWsApiTest',
			},
		],
	};

	methods = {
		loadOptions: {
			load_entity_options,
			load_device_options,
			load_trigger_options,
		},
		credentialTest,
	};

	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		return await startTrigger(this, async (assistant, onEvent) => {
			const resource = this.getNodeParameter('resource', null, {});

			switch (resource) {
				case 'state': {
					const entityId = this.getNodeParameter('entityId', null, {});
					await assistant.subscribe_events('state_changed', (event) => {
						const changedId = event.data?.entity_id;
						if (typeof changedId === 'string' && (!entityId || changedId === entityId)) {
							onEvent(event);
						}
					});
					break;
				}
				case 'trigger': {
					const triggerId = this.getNodeParameter('triggerId', null, {});
					const deviceId = this.getNodeParameter('deviceId', null, {});
					await assistant.subscribe_trigger(deviceId as string, triggerId as string[], onEvent);
					break;
				}
				default:
					throw new NodeOperationError(this.getNode(), `Unknown resource: ${resource}`);
			}
		});
	}
}
