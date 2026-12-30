/** A device trigger, as Home Assistant lists it. */
export interface Trigger {
	device_id?: string;
	entity_id?: string;
	type?: string;
	subtype?: string;
	domain?: string;
	[key: string]: unknown;
}

const joined = (parts: Array<string | undefined>) => parts.filter(Boolean).join('/');

/**
 * Stored in saved workflows as the value of a selected trigger. Changing the format breaks them.
 * Two integrations can offer a trigger of the same type on one device, so the domain is part of it.
 */
export function triggerId(trigger: Trigger): string {
	return joined([
		trigger.device_id,
		trigger.domain,
		trigger.entity_id,
		trigger.type,
		trigger.subtype,
	]);
}

/** The ID that n8n-nodes-homeassistantws saved. It has no domain, so it can stand for several triggers. */
function formerTriggerId(trigger: Trigger): string {
	return joined([trigger.device_id, trigger.entity_id, trigger.type, trigger.subtype]);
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
	const chosen = new Set<Trigger>();
	const missing: string[] = [];
	for (const id of wanted) {
		// IDs are compared without the blanks around them, on both sides.
		const having = (format: (trigger: Trigger) => string) =>
			listed.filter((trigger) => format(trigger).trim() === id);
		const current = having(triggerId);
		const found = current.length > 0 ? current : having(formerTriggerId);
		found.forEach((trigger) => chosen.add(trigger));
		if (found.length === 0) {
			missing.push(id);
		}
	}
	return { triggers: listed.filter((trigger) => chosen.has(trigger)), wanted, missing };
}
