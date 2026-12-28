import { ILoadOptionsFunctions, INodePropertyOptions, ResourceMapperField, ResourceMapperFields } from "n8n-workflow";
import { HomeAssistant } from "./HomeAssistant";


export async function getMappingColumns(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {

	const serviceDomainId = this.getNodeParameter('serviceDomainId', null, { extractValue: true }) as string;
	const serviceId = this.getNodeParameter('serviceId', null, { extractValue: true }) as string;


	const fields: ResourceMapperField[] = [];

	if (!serviceDomainId || !serviceId) {
		return Promise.resolve({
			fields: [],
			emptyFieldsNotice: 'No service domain or service id provided',
		}
		);
	} else {
		const cred = await this.getCredentials('homeAssistantWsApi');

		const assistant = new HomeAssistant(cred.protocol, cred.host, cred.apiKey, this.logger)

		const service = await assistant.oneShot(a => a.get_service_action(serviceDomainId, serviceId));

		if (!service) {
			return Promise.resolve({
				fields: [],
				emptyFieldsNotice: 'Service not found',
			})
		} else {
			if (service.target?.entity) { // TODO target devices
				fields.push({
					id: 'entity_id',
					displayName: 'Target Entity',
					type: 'string',
					defaultMatch: true,
					required: true,
					display: true,
				});
			}

			addFields(fields, service.fields);
		}
		return { fields };
	}
}

function addFields(fields: ResourceMapperField[], definitions: Record<string, any> = {}): void {
	for (const [id, field] of Object.entries(definitions)) {
		if (field?.fields) {
			addFields(fields, field.fields);
		} else {
			fields.push(createMappedField(id, field ?? {}));
		}
	}
}

function createMappedField(f: string, fieldDesc: any): ResourceMapperField {
	const type = Object.keys(fieldDesc.selector ?? {})[0];

	let fieldType:any = {
		type: "string"
	}

	switch (type) {
		case 'number':
		case 'color_temp':
			fieldType = {
				type: "number"
			}
			break;

		case 'rgb_color':
			case 'color_rgb':
		case 'object':
			fieldType = {
				type: "object"
			}
			break;

		case 'select':
			let options: INodePropertyOptions[] = [];
			fieldDesc.selector.select.options.forEach((o: string) => {
				options.push({
					name: o,
					value: o
				})
			});
			fieldType = {
				type: "options",
				options: options
			}
			break;

			case 'boolean':
				fieldType = {
					type: "boolean",

				}
				break;

			case 'entity':
				fieldType = {
					type: "object",
				}
				break;

	}



	return {
		id: f,
		displayName: fieldDesc.name ?? f,
		defaultMatch: true,
		required: fieldDesc.required ?? false,
		display: true,
		...fieldType
	};
}

