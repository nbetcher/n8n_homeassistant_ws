import {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	NodeOperationError,
} from 'n8n-workflow';
import { HomeAssistant } from '../HomeAssistant';
import { forEachItem, mapResults, once, ownCopy } from '../utils';

export const deviceOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		options: [
			{
				name: 'List',
				value: 'list',
				action: 'Return a list of devices',
			},
		],
		default: 'list',
		displayOptions: {
			show: {
				resource: ['device'],
			},
		},
		noDataExpression: true,
	},
];
export const deviceFields: INodeProperties[] = [
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['device'],
				operation: ['list'],
			},
		},
		options: [
			{
				displayName: 'Area Name or ID',
				name: 'areaId',
				type: 'resourceLocator',
				description: 'The Area to filter by',
				default: { mode: 'list', value: '' },
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchable: true,
							searchListMethod: 'search_area_options',
						},
					},
					{
						// The internal name stays "name" so that saved workflows keep working.
						displayName: 'By ID',
						name: 'name',
						type: 'string',
						placeholder: 'living_room',
					},
				],
			},
		],
	},
];

export async function executeDeviceOperation(
	t: IExecuteFunctions,
	assistant: HomeAssistant,
	items: IDataObject[],
): Promise<INodeExecutionData[][]> {
	const operation = t.getNodeParameter('operation', 0) as string;

	switch (operation) {
		case 'list': {
			const load = once(() => assistant.get_all_devices());
			return mapResults(
				t,
				items,
				await forEachItem(t, items, async (i) => {
					const areaId = (
						t.getNodeParameter('additionalFields.areaId', i, '', { extractValue: true }) as string
					)?.trim();
					const matching = (await load()).filter((device) => !areaId || device.area_id === areaId);
					return ownCopy(matching as any[], i);
				}),
			);
		}
		default:
			throw new NodeOperationError(t.getNode(), `Unknown operation: ${operation}`);
	}
}
