import {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	NodeOperationError,
} from 'n8n-workflow';
import { HomeAssistant } from '../HomeAssistant';
import { effectiveAreaId, entityDomain, normalizeDomain } from '../model/Entity';
import { forEachItem, mapResults, once, ownCopy } from '../utils';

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
			},
		],
		default: 'list',
		displayOptions: {
			show: {
				resource: ['state'],
			},
		},
		noDataExpression: true,
	},
];
export const stateFields: INodeProperties[] = [
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['state'],
			},
		},
		options: [
			{
				displayName: 'Entity Type Name or ID',
				name: 'entityType',
				type: 'resourceLocator',
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: { mode: 'list', value: '' },
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchable: true,
							searchListMethod: 'search_entity_type_options',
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
				displayName: 'Entity Name or ID',
				name: 'entityId',
				type: 'resourceLocator',
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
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
						displayName: 'By ID',
						name: 'name',
						type: 'string',
						placeholder: 'sensor.living_room_temperature',
					},
				],
			},

			{
				displayName: 'Area Name or ID',
				name: 'areaId',
				type: 'resourceLocator',
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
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
						displayName: 'By ID',
						name: 'name',
						type: 'string',
						placeholder: 'living_room',
					},
				],
			},

			{
				displayName: 'Resolve Entities',
				name: 'resolveEntities',
				type: 'boolean',
				description: 'Whether to add the registry entry of its entity to each state',
				default: false,
			},
		],
	},
];

async function getStates(
	t: IExecuteFunctions,
	assistant: HomeAssistant,
	items: IDataObject[],
): Promise<INodeExecutionData[][]> {
	// The states are fetched once for all items, so the settings of every item are needed first.
	// A setting that cannot be read fails its own item only.
	const filters = items.map((_, i) => {
		try {
			return {
				entityType: normalizeDomain(
					t.getNodeParameter('additionalFields.entityType', i, '', { extractValue: true }),
				),
				areaId: (
					t.getNodeParameter('additionalFields.areaId', i, '', { extractValue: true }) as string
				)?.trim(),
				entityId: (
					t.getNodeParameter('additionalFields.entityId', i, '', { extractValue: true }) as string
				)?.trim(),
				resolveEntities: t.getNodeParameter('additionalFields.resolveEntities', i, false),
			};
		} catch (error) {
			return error as Error;
		}
	});
	const resolve = filters.some(
		(filter) => !(filter instanceof Error) && Boolean(filter.resolveEntities || filter.areaId),
	);

	const load = once(() => assistant.get_states(resolve));
	const results = await forEachItem(t, items, async (i) => {
		const filter = filters[i];
		if (filter instanceof Error) {
			throw filter;
		}
		const { entityType, areaId, entityId, resolveEntities } = filter;
		const matching = (await load())
			.filter(
				(state) =>
					(!areaId || effectiveAreaId(state.entity) === areaId) &&
					(!entityType || entityDomain(state.entity_id) === entityType) &&
					(!entityId || state.entity_id === entityId),
			)
			.map(({ entity, ...state }) => (resolveEntities && entity ? { ...state, entity } : state));
		return ownCopy(matching as IDataObject[], i);
	});

	return mapResults(t, items, results);
}

export function executeStateOperation(
	t: IExecuteFunctions,
	assistant: HomeAssistant,
	items: IDataObject[],
): Promise<INodeExecutionData[][]> {
	const operation = t.getNodeParameter('operation', 0) as string;

	switch (operation) {
		case 'list':
			return getStates(t, assistant, items);
		default:
			throw new NodeOperationError(t.getNode(), `Unknown operation: ${operation}`);
	}
}
