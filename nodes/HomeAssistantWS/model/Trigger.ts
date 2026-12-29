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

/** A setting a device trigger takes on top of what the list returns, such as the threshold "above". */
export interface TriggerSetting {
	name: string;
	/** The type of the form field in Home Assistant, such as float or positive_time_period_dict. */
	type?: string;
	required?: boolean;
	description?: { suffix?: string };
	options?: unknown;
	[key: string]: unknown;
}

/** The listed triggers that were selected by ID, and the selected IDs that are not listed. */
export function selectTriggers(
	listed: Trigger[],
	selected: unknown,
): { triggers: Trigger[]; wanted: string[]; missing: string[] } {
	// An expression can supply a single ID as text, and text.includes() would match parts of it.
	const wanted = [selected]
		.flat()
		.map((id) => String(id ?? '').trim())
		.filter(Boolean);
	// IDs are compared without the blanks around them, on both sides.
	const listedId = (trigger: Trigger) => triggerId(trigger).trim();
	const ids = new Set(listed.map(listedId));
	return {
		triggers: listed.filter((trigger) => wanted.includes(listedId(trigger))),
		wanted,
		missing: wanted.filter((id) => !ids.has(id)),
	};
}
