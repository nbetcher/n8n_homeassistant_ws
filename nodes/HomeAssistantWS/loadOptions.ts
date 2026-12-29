import { ILoadOptionsFunctions, INodeListSearchResult, INodePropertyOptions } from "n8n-workflow";
import { HomeAssistant } from "./HomeAssistant";
import { triggerId, triggerName } from "./model/Trigger";



async function map_options_to_search(
	this: ILoadOptionsFunctions,
	fn: (this: ILoadOptionsFunctions) => Promise<INodePropertyOptions[]>,
	filter?: string,
): Promise<INodeListSearchResult> {
	return await fn.call(this).then(res => {
		let results: INodePropertyOptions[]

		if(filter){
			results = res.filter(r =>
				r.name.toLowerCase().includes(filter?.toLowerCase() ?? '') ||
				r.value?.toString().toLowerCase().includes(filter?.toLowerCase() ?? '') ||
				r.description?.toLowerCase().includes(filter?.toLowerCase() ?? '')
			)
		}else{
			results = res
		}

		return {
			results: results
		}
	})
}

/** Entity types are the domains that entities exist for. Most loaded components have no entities. */
export async function load_entity_type_options(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {

	const cred = await this.getCredentials('homeAssistantWsApi');
	return new HomeAssistant(cred.protocol, cred.host, cred.apiKey, this.logger).oneShot(async assistant => {
		const domains = await assistant.get_entity_domains()
		return domains.map(domain => ({ name: domain, value: domain }))
	})
}

export async function search_entity_type_options(
	this: ILoadOptionsFunctions,
	filter?: string,
): Promise<INodeListSearchResult> {
	return await map_options_to_search.call(this, load_entity_type_options, filter)
}


export async function load_service_options(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const domain = (this.getNodeParameter('serviceDomainId', "", {extractValue: true}) as string)?.trim()
	if (!domain) {
		// Without a domain the IDs are not unique: light, switch and fan all have a turn_on.
		return [];
	}

	const cred = await this.getCredentials('homeAssistantWsApi');
	return new HomeAssistant(cred.protocol, cred.host, cred.apiKey, this.logger).oneShot(async assistant => {
		const services = await assistant.get_service_actions(domain)

		// Scripts and other services created by the user often have no name.
		return services.map(service => ({ name: service.name || service.id, value: service.id, description: service.description ?? '' }))
	})
}

export async function search_service_options(
	this: ILoadOptionsFunctions,
	filter?: string,
): Promise<INodeListSearchResult> {
	return await map_options_to_search.call(this, load_service_options, filter)
}


export async function load_service_domain_options(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {

	const cred = await this.getCredentials('homeAssistantWsApi');
	return new HomeAssistant(cred.protocol, cred.host, cred.apiKey, this.logger).oneShot(async assistant => {
		const services = await assistant.get_service_domains()

		return services.map(service => ({ name: service, value: service }))
	})
}


export async function search_service_domain_options(
	this: ILoadOptionsFunctions,
	filter?: string,
): Promise<INodeListSearchResult> {
	return await map_options_to_search.call(this, load_service_domain_options, filter)
}


export async function load_entity_options(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const cred = await this.getCredentials('homeAssistantWsApi');
	return new HomeAssistant(cred.protocol, cred.host, cred.apiKey, this.logger).oneShot(async assistant => {
		const entities = await assistant.get_all_entities()

		return entities.map(entity => {
			const entityName = entity.name || entity.original_name;
			const deviceName = entity.device?.name_by_user || entity.device?.name;

			if (entityName) {
				// we have an entity name, use the device name as description
				const description = [deviceName, entity.entity_id].filter(Boolean).join(': ')
				return ({ name: entityName, value: entity.entity_id, description: description })
			} else {
				return ({ name: deviceName || entity.entity_id || '', value: entity.entity_id, description: entity.entity_id })
			}
		})
	})
}


export async function search_entity_options(
	this: ILoadOptionsFunctions,
	filter?: string,
): Promise<INodeListSearchResult> {
	return await map_options_to_search.call(this, load_entity_options, filter)
}



export async function load_device_options(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {

	const cred = await this.getCredentials('homeAssistantWsApi');
	return new HomeAssistant(cred.protocol, cred.host, cred.apiKey, this.logger).oneShot(async assistant => {
		const components = await assistant.get_all_devices()

		return components.map(component => {
			const description = [component.manufacturer, component.model].filter(Boolean).join(' ')
			return ({ name: component.name_by_user || component.name || component.id || '', value: component.id, description })
		})
	})
}


export async function search_device_options(
	this: ILoadOptionsFunctions,
	filter?: string,
): Promise<INodeListSearchResult> {
	return await map_options_to_search.call(this, load_device_options, filter)
}



export async function load_trigger_options(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const deviceId = this.getNodeParameter('deviceId', null, {});
	if (!deviceId) {
		return Promise.resolve([]);
	}

	const cred = await this.getCredentials('homeAssistantWsApi');
	return new HomeAssistant(cred.protocol, cred.host, cred.apiKey, this.logger).oneShot(async assistant => {
		const triggers = await assistant.get_triggers_for_device(deviceId as string)
		const entities = triggers.some(trigger => trigger.entity_id) ? await assistant.get_all_entities() : []
		return triggers.map(trigger => {
			// A device with several entities has the same trigger types for each of them. Home Assistant
			// identifies the entity by its registry ID, or by its entity ID in older versions.
			const entity = trigger.entity_id
				? entities.find(e => e.id === trigger.entity_id || e.entity_id === trigger.entity_id)
				: undefined
			const entityName = entity ? entity.name || entity.original_name || entity.entity_id : trigger.entity_id
			const name = entityName ? `${triggerName(trigger)} (${entityName})` : triggerName(trigger)
			return ({ name, value: triggerId(trigger), description: trigger.domain ?? '' })
		})
	})
}


export async function search_trigger_options(
	this: ILoadOptionsFunctions,
	filter?: string,
): Promise<INodeListSearchResult> {
	return await map_options_to_search.call(this, load_trigger_options, filter)
}


export async function load_area_options(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {

	const cred = await this.getCredentials('homeAssistantWsApi');
	return new HomeAssistant(cred.protocol, cred.host, cred.apiKey, this.logger).oneShot(async assistant => {
		const components = await assistant.get_areas()
		return components.map(area => ({ name: area.name || area.area_id || '', value: area.area_id }))
	})
}


export async function search_area_options(
	this: ILoadOptionsFunctions,
	filter?: string,
): Promise<INodeListSearchResult> {
	return await map_options_to_search.call(this, load_area_options, filter)
}

