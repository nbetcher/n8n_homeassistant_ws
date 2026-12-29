import {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	NodeOperationError,
} from 'n8n-workflow';
import { HomeAssistant } from '../HomeAssistant';
import { matchesEntityFilter } from '../model/Entity';
import { once, perItem } from '../utils';

export const entityOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		options: [
			{
				name: 'List',
				value: 'list',
				action: 'Return a list of entities',
			},
		],
		default: 'list',
		displayOptions: {
			show: {
				resource: ['entity'],
			},
		},
		noDataExpression: true,
	},
];
export const entityFields: INodeProperties[] = [
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['entity'],
			},
		},
		options: [
			{
				displayName: 'Entity Type Name or ID',
				name: 'entityType',
				type: 'resourceLocator',

				description: 'The Entity Type to filter by',
				default: { mode: 'list', value: '' },
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchable: true,
							searchListMethod: 'searchEntityTypeOptions',
						},
					},
					{
						displayName: 'By ID',
						name: 'name',
						type: 'string',
						placeholder: 'sensor',
					},
				],
			},

			{
				displayName: 'Area Name or ID',
				name: 'areaId',
				type: 'resourceLocator',
				description: 'The Area ID to filter by',
				default: { mode: 'list', value: '' },
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchable: true,
							searchListMethod: 'searchAreaOptions',
						},
					},
					{
						displayName: 'By ID',
						name: 'name',
						type: 'string',
						placeholder: 'living_room',
					},
				],
			},

			{
				displayName: 'Device ID',
				name: 'deviceId',
				type: 'resourceLocator',
				description: 'The Device ID to filter by',
				default: { mode: 'list', value: '' },
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchable: true,
							searchListMethod: 'searchDeviceOptions',
						},
					},
					{
						displayName: 'By ID',
						name: 'name',
						type: 'string',
						placeholder: '0123456789abcdef0123456789abcdef',
					},
				],
			},
		],
	},
];

export async function executeEntityOperation(
	t: IExecuteFunctions,
	assistant: HomeAssistant,
	items: IDataObject[],
): Promise<INodeExecutionData[][]> {
	const operation = t.getNodeParameter('operation', 0) as string;

	switch (operation) {
		case 'list': {
			const load = once(() => assistant.getEntities());
			return perItem(t, items, async (i) => {
				const areaId = t.getNodeParameter('additionalFields.areaId', i, '', {
					extractValue: true,
				}) as string;
				const entityType = t.getNodeParameter('additionalFields.entityType', i, '', {
					extractValue: true,
				}) as string;
				const deviceId = t.getNodeParameter('additionalFields.deviceId', i, '', {
					extractValue: true,
				}) as string;

				return (await load()).filter((entity) =>
					matchesEntityFilter(entity, { entityType, areaId, deviceId }),
				);
			});
		}
		default:
			throw new NodeOperationError(t.getNode(), `Unknown operation: ${operation}`);
	}
}
