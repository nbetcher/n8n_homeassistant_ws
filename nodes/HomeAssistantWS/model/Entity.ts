import { Device } from './Device';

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
		// Each entity gets its own device object: changing a field in a later node must not change the others.
		// The copy is shallow, so nested values such as identifiers are still shared.
		entity.device = { ...device };
	}
	return entity;
}

/** An entity without an area of its own is in the area of its device. */
export function effectiveAreaId(entity?: Entity): string | null | undefined {
	return entity?.area_id ?? entity?.device?.area_id;
}

/** The part of an entity ID before the dot. */
export function entityDomain(entityId: unknown): string {
	return String(entityId ?? '').split('.')[0];
}

/** "sensor", " sensor " and "sensor." all mean the sensor domain. */
export function normalizeDomain(entityType: unknown): string {
	return String(entityType ?? '')
		.trim()
		.replace(/\.+$/, '');
}

/** A blank or missing field matches every entity. */
export interface EntityFilter {
	entityType?: string;
	areaId?: string;
	deviceId?: string;
}

export function matchesEntityFilter(entity: Entity, filter: EntityFilter): boolean {
	const domain = normalizeDomain(filter.entityType);
	const areaId = filter.areaId?.trim();
	const deviceId = filter.deviceId?.trim();
	return (
		(!domain || entity.entity_type === domain) &&
		(!areaId || effectiveAreaId(entity) === areaId) &&
		(!deviceId || entity.device_id === deviceId)
	);
}
