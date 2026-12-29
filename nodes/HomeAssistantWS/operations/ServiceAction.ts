import {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	NodeOperationError,
} from 'n8n-workflow';
import { HomeAssistant } from '../HomeAssistant';
import { TARGET_FIELDS } from '../serviceMapping';
import { forEachItem, mapResults, once, ownCopy } from '../utils';

function serviceDomain(settings: {
	operation: string;
	description: string;
	required?: boolean;
}): INodeProperties {
	return {
		displayName: 'Service Domain ID',
		name: 'serviceDomainId',
		type: 'resourceLocator',
		required: settings.required,
		description: settings.description,
		default: { mode: 'list', value: '' },
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: {
					searchable: true,
					searchListMethod: 'search_service_domain_options',
				},
			},
			{
				displayName: 'By ID',
				name: 'name',
				type: 'string',
				placeholder: 'light',
			},
		],
		displayOptions: {
			show: {
				resource: ['serviceAction'],
				operation: [settings.operation],
			},
		},
	};
}

export const serviceActionOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		options: [
			{
				name: 'List',
				value: 'list',
				action: 'Return a list of service actions',
			},
			{
				name: 'Execute',
				value: 'execute',
				action: 'Execute a service action',
			},
		],
		default: 'list',
		displayOptions: {
			show: {
				resource: ['serviceAction'],
			},
		},
		noDataExpression: true,
	},
	// The domain is a filter when listing and a must when executing, so it is declared once for each.
	serviceDomain({
		operation: 'list',
		description: 'Only the service actions of this domain, such as light. Leave empty for all.',
	}),
	serviceDomain({
		operation: 'execute',
		required: true,
		description: 'The domain of the service action, such as light',
	}),
	{
		displayName: 'Service ID',
		name: 'serviceId',
		type: 'resourceLocator',
		required: true,
		description: 'The ID of the service to execute',
		default: { mode: 'list', value: '' },
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: {
					searchable: true,
					searchListMethod: 'search_service_options',
				},
			},
			{
				displayName: 'By ID',
				name: 'name',
				type: 'string',
				placeholder: 'turn_on',
			},
		],
		displayOptions: {
			show: {
				resource: ['serviceAction'],
				operation: ['execute'],
			},
		},
	},
	{
		displayName: 'Service Attribute Fields',
		name: 'serviceAttributeFields',
		type: 'resourceMapper',
		default: {
			mappingMode: 'defineBelow',
			value: null,
		},
		noDataExpression: true,
		required: true,
		typeOptions: {
			loadOptionsDependsOn: ['serviceDomainId.value', 'serviceId.value'],
			resourceMapper: {
				resourceMapperMethod: 'getMappingColumns',
				mode: 'add',
				fieldWords: {
					singular: 'field',
					plural: 'fields',
				},
				addAllFields: false,
				multiKeyMatch: true,
				supportAutoMap: false,
			},
		},
		displayOptions: {
			show: {
				resource: ['serviceAction'],
				operation: ['execute'],
			},
		},
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['serviceAction'],
				operation: ['execute'],
			},
		},
		options: [
			{
				displayName: 'Return Response Data',
				name: 'response',
				type: 'boolean',
				description:
					'Whether to ask for the data a service action returns. Sent to Home Assistant as return_response.',
				default: false,
			},
		],
	},
];
export const serviceActionFields: INodeProperties[] = [];

export async function executeServiceActionOperation(
	t: IExecuteFunctions,
	assistant: HomeAssistant,
	items: IDataObject[],
): Promise<INodeExecutionData[][]> {
	const operation = t.getNodeParameter('operation', 0) as string; // all operations are the same

	switch (operation) {
		case 'list': {
			// The answer holds every service of every domain. One request serves all items.
			const load = once(() => assistant.get_service_actions());
			return mapResults(
				t,
				items,
				await forEachItem(t, items, async (i) => {
					const domain = String(
						t.getNodeParameter('serviceDomainId', i, '', { extractValue: true }) ?? '',
					).trim();
					const matching = (await load()).filter((action) => !domain || action.domain === domain);
					return ownCopy(matching as IDataObject[], i);
				}),
			);
		}
		case 'execute':
			return mapResults(
				t,
				items,
				await forEachItem(t, items, async (i) => [await executeServiceAction(t, assistant, i)]),
			);
		default:
			throw new NodeOperationError(t.getNode(), `Unknown operation: ${operation}`);
	}
}
async function executeServiceAction(
	t: IExecuteFunctions,
	assistant: HomeAssistant,
	item: number,
): Promise<IDataObject> {
	const additionalFields = t.getNodeParameter('additionalFields', item, {});
	const serviceDomain = (
		t.getNodeParameter('serviceDomainId', item, '', { extractValue: true }) as string
	)?.trim();
	const serviceName = (
		t.getNodeParameter('serviceId', item, '', { extractValue: true }) as string
	)?.trim();
	if (!serviceDomain) {
		throw new NodeOperationError(t.getNode(), 'Service Domain is required', { itemIndex: item });
	}
	if (!serviceName) {
		throw new NodeOperationError(t.getNode(), 'Service is required', { itemIndex: item });
	}
	// Asking for ".value" is what makes n8n convert and check each field against its type: without it
	// a list typed into a list field arrives as text.
	const serviceAttributeFields = t.getNodeParameter(
		'serviceAttributeFields.value',
		item,
		{},
	) as IDataObject;

	const serviceData: IDataObject = {};
	for (const [f, value] of Object.entries(serviceAttributeFields ?? {})) {
		// A field that was added but left unset. Home Assistant rejects null for most fields.
		if (value === null || value === undefined) {
			continue;
		}
		// A target that was added and cleared again means no such target, not the target "".
		if (TARGET_FIELDS.includes(f) && typeof value === 'string' && !value.trim()) {
			continue;
		}
		// Home Assistant splits "light.a, light.b" itself, but not the other kinds of target.
		const isIdList =
			TARGET_FIELDS.includes(f) &&
			f !== 'entity_id' &&
			typeof value === 'string' &&
			value.includes(',');
		serviceData[f] = isIdList
			? value
					.split(',')
					.map((id) => id.trim())
					.filter(Boolean)
			: value;
	}

	const returnResponse = additionalFields.response as boolean | undefined;

	return (await assistant.call_service({
		domain: serviceDomain,
		service: serviceName,
		serviceData,
		returnResponse,
	})) as IDataObject;
}
