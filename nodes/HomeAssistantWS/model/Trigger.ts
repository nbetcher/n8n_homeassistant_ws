/** A device trigger, as Home Assistant lists it. */
export interface Trigger {
	device_id?: string;
	entity_id?: string;
	type?: string;
	subtype?: string;
	domain?: string;
	[key: string]: unknown;
}

// Stored in saved workflows as the value of a selected trigger. Changing the format breaks them.
export function triggerId(trigger: Trigger): string {
	return [trigger.device_id, trigger.entity_id, trigger.type, trigger.subtype]
		.filter(Boolean)
		.join('/');
}

export function triggerName(trigger: Trigger): string {
	return [trigger.type, trigger.subtype].filter(Boolean).join(': ');
}
