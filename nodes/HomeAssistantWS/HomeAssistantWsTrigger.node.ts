import {
	INodeType,
	INodeTypeDescription,
	ITriggerFunctions,
	ITriggerResponse,
	NodeOperationError,
} from 'n8n-workflow';
import { MAIN } from './connectionTypes';
import { loadDeviceOptions, loadEntityOptions, loadTriggerOptions } from './loadOptions';
import { startTrigger } from './startTrigger';
import { getTriggerSettingColumns } from './triggerSettings';
import { mapperFields } from './utils';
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
					loadOptionsMethod: 'loadEntityOptions',
					allowArbitraryValues: true,
				},
			},

			{
				displayName: 'Device Name or ID',
				name: 'deviceId',
				type: 'options',
				required: true,
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: '',
				displayOptions: {
					show: {
						resource: ['trigger'],
					},
				},

				typeOptions: {
					loadOptionsMethod: 'loadDeviceOptions',
					allowArbitraryValues: true,
				},
			},
			{
				displayName: 'Trigger Names or IDs',
				name: 'triggerId',
				type: 'multiOptions',
				required: true,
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
					loadOptionsMethod: 'loadTriggerOptions',
					allowArbitraryValues: true,
				},
			},
			{
				displayName: 'Trigger Settings',
				name: 'triggerSettings',
				type: 'resourceMapper',
				description:
					'What the selected triggers take on top of the selection, such as the threshold of a sensor trigger. Home Assistant refuses a sensor trigger that has neither Above nor Below.',
				default: {
					mappingMode: 'defineBelow',
					value: null,
				},
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['trigger'],
					},
				},
				typeOptions: {
					loadOptionsDependsOn: ['deviceId', 'triggerId'],
					resourceMapper: {
						resourceMapperMethod: 'getTriggerSettingColumns',
						mode: 'add',
						fieldWords: {
							singular: 'setting',
							plural: 'settings',
						},
						addAllFields: false,
						supportAutoMap: false,
					},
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
			loadEntityOptions,
			loadDeviceOptions,
			loadTriggerOptions,
		},
		resourceMapping: {
			getTriggerSettingColumns,
		},
		credentialTest,
	};

	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		// Read once, here, and not when subscribing: that happens again on every reconnect, when n8n
		// no longer holds what it needs to evaluate an expression.
		const resource = this.getNodeParameter('resource', null, {});

		switch (resource) {
			case 'state': {
				const entityId = String(this.getNodeParameter('entityId', null, {}) ?? '').trim();
				return await startTrigger(this, (assistant, onEvent) =>
					assistant.subscribeEvents('state_changed', (event) => {
						const changedId = event.data?.entity_id;
						if (typeof changedId === 'string' && (!entityId || changedId === entityId)) {
							onEvent(event);
						}
					}),
				);
			}
			case 'trigger': {
				const triggerId = this.getNodeParameter('triggerId', null, {}) as string[];
				const deviceId = String(this.getNodeParameter('deviceId', null, {}) ?? '').trim();
				const settings = mapperFields((path) => this.getNodeParameter(path, {}), 'triggerSettings');
				return await startTrigger(this, (assistant, onEvent) =>
					assistant.subscribeDeviceTriggers({ deviceId, triggerIds: triggerId, settings }, onEvent),
				);
			}
			default:
				throw new NodeOperationError(this.getNode(), `Unknown resource: ${resource}`);
		}
	}
}
