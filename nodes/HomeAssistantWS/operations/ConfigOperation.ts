import {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	NodeOperationError,
} from 'n8n-workflow';
import { HomeAssistant } from '../HomeAssistant';
import { forEachItem, mapResults, once, ownCopy } from '../utils';

export const configOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		options: [
			{
				name: 'Get',
				value: 'get',
				action: 'Return the configuration',
			},
		],
		default: 'get',
		displayOptions: {
			show: {
				resource: ['config'],
			},
		},
		noDataExpression: true,
	},
];
export const configFields: INodeProperties[] = [];

export async function executeConfigOperations(
	t: IExecuteFunctions,
	assistant: HomeAssistant,
	items: IDataObject[],
): Promise<INodeExecutionData[][]> {
	const operation = t.getNodeParameter('operation', 0); // all operations are the same

	switch (operation) {
		case 'get': {
			const load = once(() => assistant.get_system_config());
			return mapResults(
				t,
				items,
				await forEachItem(t, items, async (i) => {
					const config = await load();
					return ownCopy([config as any], i);
				}),
			);
		}
		default:
			throw new NodeOperationError(t.getNode(), `Unknown operation: ${operation}`);
	}
}
