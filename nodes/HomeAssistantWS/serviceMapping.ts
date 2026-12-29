import {
	ILoadOptionsFunctions,
	INodePropertyOptions,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';
import { withClient } from './client';
import { ServiceField } from './model/ServiceAction';

/**
 * The ways to say what a service acts on. Home Assistant accepts them next to the fields of the
 * service, and wants at least one of them for a service that has a target.
 */
export const TARGET_FIELDS = ['entity_id', 'device_id', 'area_id', 'floor_id', 'label_id'];

const TARGET_NAMES: Record<string, string> = {
	entity_id: 'Target Entity',
	device_id: 'Target Device',
	area_id: 'Target Area',
	floor_id: 'Target Floor',
	label_id: 'Target Label',
};

export async function getMappingColumns(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const serviceDomainId = String(
		this.getNodeParameter('serviceDomainId', null, { extractValue: true }) ?? '',
	).trim();
	const serviceId = String(
		this.getNodeParameter('serviceId', null, { extractValue: true }) ?? '',
	).trim();

	const fields: ResourceMapperField[] = [];

	if (!serviceDomainId || !serviceId) {
		return Promise.resolve({
			fields: [],
			emptyFieldsNotice: 'No service domain or service id provided',
		});
	} else {
		return withClient(this, async (assistant) => {
			const service = await assistant.getServiceAction(serviceDomainId, serviceId);

			if (!service) {
				return Promise.resolve({
					fields: [],
					emptyFieldsNotice: 'Service not found',
				});
			} else {
				if (service.target !== undefined && service.target !== null) {
					for (const id of TARGET_FIELDS) {
						fields.push({
							id,
							displayName: TARGET_NAMES[id],
							type: 'string',
							defaultMatch: true,
							// Any one of them will do, so none can be required.
							required: false,
							display: true,
						});
					}
				}

				addFields(fields, service.fields);
			}
			return { fields };
		});
	}
}

/**
 * The fields of a service by ID. Home Assistant groups some of them, such as the advanced fields of
 * light.turn_on, and a call takes them all side by side. The first field with an ID wins.
 */
export function serviceFieldDefinitions(
	definitions: Record<string, ServiceField | null> | null | undefined,
	found: Record<string, ServiceField> = {},
): Record<string, ServiceField> {
	for (const [id, field] of Object.entries(definitions ?? {})) {
		if (field?.fields) {
			serviceFieldDefinitions(field.fields, found);
		} else if (!(id in found)) {
			found[id] = field ?? {};
		}
	}
	return found;
}

/** Whether Home Assistant takes any structure for this field: a list, an object or a plain value. */
export function takesAnyStructure(field: ServiceField | undefined): boolean {
	return Object.keys(field?.selector ?? {})[0] === 'object';
}

function addFields(
	fields: ResourceMapperField[],
	definitions: Record<string, ServiceField | null> | null = {},
): void {
	for (const [id, field] of Object.entries(serviceFieldDefinitions(definitions))) {
		if (!fields.some((existing) => existing.id === id)) {
			fields.push(createMappedField(id, field));
		}
	}
}

/** A select option is either its value, or a value with a label. */
function selectOptions(options: unknown): INodePropertyOptions[] {
	if (!Array.isArray(options)) {
		return [];
	}
	return options
		.map((option) => (option !== null && typeof option === 'object' ? option : { value: option }))
		.filter((option) => option.value !== undefined && option.value !== null)
		.map((option) => ({ name: String(option.label ?? option.value), value: option.value }));
}

/**
 * The n8n type for a Home Assistant selector.
 *
 * n8n checks a value against its type before the node runs. It does not check 'string', so that is
 * also the type for fields that take a list or an object, such as the object, duration and entity
 * selectors: an expression can then supply either. 'object' would refuse lists and entity IDs.
 */
export function fieldType(
	selector?: Record<string, unknown> | null,
): Pick<ResourceMapperField, 'type' | 'options'> {
	// A service that an integration registers itself can describe a field without a selector.
	const kind = Object.keys(selector ?? {})[0];
	const config = (selector?.[kind] ?? {}) as {
		options?: unknown;
		multiple?: unknown;
		custom_value?: unknown;
	};

	switch (kind) {
		case 'number':
		case 'color_temp':
			return { type: 'number' };
		case 'boolean':
			return { type: 'boolean' };
		case 'rgb_color':
		case 'color_rgb':
			return { type: 'array' };
		case 'select': {
			const options = selectOptions(config.options);
			if (config.multiple) {
				return { type: 'array' };
			}
			// A fixed list would refuse the custom values that Home Assistant allows here.
			if (config.custom_value || options.length === 0) {
				return { type: 'string' };
			}
			return { type: 'options', options };
		}
		default:
			return { type: 'string' };
	}
}

function createMappedField(f: string, fieldDesc: ServiceField): ResourceMapperField {
	return {
		id: f,
		displayName: String(fieldDesc.name ?? f),
		defaultMatch: true,
		required: fieldDesc.required === true,
		display: true,
		...fieldType(fieldDesc.selector),
	};
}
