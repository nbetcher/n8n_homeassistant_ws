import { IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties, NodeOperationError } from "n8n-workflow";
import { HomeAssistant } from "../HomeAssistant";
import { forEachItem, mapResults, ownCopy } from "../utils";

export const areaOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		options: [
			{
				name: 'List',
				value: 'list',
				action: 'Return a list of areas',
			},
		],
		default: 'list',
		displayOptions: {
			show: {
				resource: [
					'area'
				],
			},
		},
		noDataExpression: true,
	},

]
export const areaFields: INodeProperties[] = []

export async function executeAreaOperation(t: IExecuteFunctions, assistant: HomeAssistant, items: IDataObject[]): Promise<INodeExecutionData[][]> {
	const operation = t.getNodeParameter('operation', 0); // all operations are the same

	switch (operation) {
		case 'list': {
			// no need to get areas for each item, its all the same
			let areas: Promise<IDataObject[]> | undefined;
			return mapResults(t, items, await forEachItem(t, items, async (i) => {
				areas ??= assistant.get_areas() as Promise<any[]>;
				return ownCopy(await areas, i);
			}));
		}
		default:
			throw new NodeOperationError(t.getNode(), `Unknown operation: ${operation}`);
	}
}
