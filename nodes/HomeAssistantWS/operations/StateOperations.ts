import { IDataObject, IExecuteFunctions, INodeExecutionData, INodeProperties } from "n8n-workflow";
import { HomeAssistant } from "../HomeAssistant";
import { mapResults } from "../utils";



export const stateOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		options: [
			{
				name: 'List',
				value: 'list',
				action: 'Return a list of states',
			}
		],
		default: 'list',
		displayOptions: {
			show: {
				resource: [
					'state'
				],
			},
		},
		noDataExpression: true,
	},

]
export const stateFields: INodeProperties[] = [
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: [
					'state',
				],
			},
		},
		options: [
			{
				displayName: 'Entity Type Name or ID',
				name: 'entityType',
				type: 'resourceLocator',
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: { mode: 'list', value: '' },
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchable: true,
							searchListMethod: 'search_component_options',
						},
					},
					{
						displayName: 'By Name',
						name: 'name',
						type: 'string',
					},
				],
			},

			{
				displayName: 'Entity Name or ID',
				name: 'entityId',
				type: 'resourceLocator',
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: { mode: 'list', value: '' },
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchable: true,
							searchListMethod: 'search_entity_options',
						},
					},
					{
						displayName: 'By Name',
						name: 'name',
						type: 'string',
					},
				],
			},

			{
				displayName: 'Area Name or ID',
				name: 'areaId',
				type: 'resourceLocator',
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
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
						displayName: 'By Name',
						name: 'name',
						type: 'string',
					},
				],
			},

			{
				displayName: 'Resolve Entities',
				name: 'resolveEntities',
				type: 'boolean',
				default: false,
			},
		],
	},
]

async function getStates(t: IExecuteFunctions, assistant: HomeAssistant, items: IDataObject[]): Promise<INodeExecutionData[][]> {
	const filters = items.map((_, i) => ({
		entityType: (t.getNodeParameter('additionalFields.entityType', i, '', { extractValue: true }) as string)?.trim(),
		areaId: (t.getNodeParameter('additionalFields.areaId', i, '', { extractValue: true }) as string)?.trim(),
		entityId: (t.getNodeParameter('additionalFields.entityId', i, '', { extractValue: true }) as string)?.trim(),
		resolveEntities: t.getNodeParameter('additionalFields.resolveEntities', i, false),
	}));

	const states = await assistant.get_states(filters.some((filter) => filter.resolveEntities || filter.areaId));
	const results = filters.map(({ entityType, areaId, entityId, resolveEntities }) =>
		states
			.filter((state) =>
				(!areaId || (state.entity?.area_id ?? state.entity?.device?.area_id) === areaId) &&
				(!entityType || state.entity_id.startsWith(`${entityType}.`)) &&
				(!entityId || state.entity_id === entityId),
			)
			.map(({ entity, ...state }) => resolveEntities ? { ...state, entity } : state),
	);

	return mapResults(t, items, results);
}

export function executeStateOperation(t: IExecuteFunctions, assistant: HomeAssistant, items: IDataObject[]): Promise<INodeExecutionData[][]> {
	const operation = t.getNodeParameter("operation", 0) as string


	switch (operation) {
		case 'list':
			return getStates(t, assistant, items)
		default:
			throw new Error(`Unknown operation: ${operation}`);
	}
}
