
import { IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties, NodeOperationError } from "n8n-workflow";
import { HomeAssistant } from "../HomeAssistant";
import { forEachItem, mapResults } from "../utils";


export const categoryOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		options: [
			{
				name: 'List',
				value: 'list',
				action: 'Return a list of categories',
			},
		],
		default: 'list',
		displayOptions: {
			show: {
				resource: [
					'category'
				],
			},
		},
		noDataExpression: true,
	},

]
export const categoryFields: INodeProperties[] = [
				{
				displayName: 'Category Scope',
				name: 'categoryScope',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						resource: [
							'category',
						],
					},
				},
			},
]

export async function executeCategoryOperations(t: IExecuteFunctions, assistant: HomeAssistant, items: IDataObject[]): Promise<INodeExecutionData[][]> {

	const operation = t.getNodeParameter('operation', 0); // all operations are the same

	switch (operation) {
		case 'list':
			return mapResults(t, items, await forEachItem(t, items, (i) => {
				const scopeParam = t.getNodeParameter("categoryScope", i)
				return assistant.get_categories(scopeParam as string);
			}));
		default:
			throw new NodeOperationError(t.getNode(), `Unknown operation: ${operation}`);
	}
}
