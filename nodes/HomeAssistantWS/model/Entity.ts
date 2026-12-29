import { Device } from "./Device";

/** An entry of the entity registry, as Home Assistant sends it, plus the fields toEntity adds. */
export interface Entity {
	entity_id: string;
	id?: string;
	device_id?: string | null;
	area_id?: string | null;
	name?: string | null;
	original_name?: string | null;
	/** The part of the entity ID before the first dot. */
	entity_type: string;
	/** The part of the entity ID after the first dot. */
	entity_name_id: string;
	device?: Device;
	[key: string]: unknown;
}

/** Adds the parts of the entity ID and, when there is one, a copy of the device to a registry entry. */
export function toEntity(raw: Record<string, unknown>, device?: Device): Entity {
	const [entity_type, ...rest] = String(raw.entity_id ?? '').split('.');
	const entity = { ...raw, entity_type, entity_name_id: rest.join('.') } as Entity;
	if (device) {
		// Entities of one device must not share it: changing one in a later node would change the others.
		entity.device = { ...device };
	}
	return entity;
}

/** An entity without an area of its own is in the area of its device. */
export function effectiveAreaId(entity?: Entity): string | null | undefined {
	return entity?.area_id ?? entity?.device?.area_id;
}
