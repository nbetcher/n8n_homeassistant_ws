//  {
// 	name: 'Turn on',
// 	description: 'Turns on one or more lights and adjusts their properties, even when they are turned on already.',
// 	fields: {
// 		transition: [Object],
// 		rgb_color: [Object],
// 		color_temp_kelvin: [Object],
// 		brightness_pct: [Object],
// 		brightness_step_pct: [Object],
// 		effect: [Object],
// 		advanced_fields: [Object]
// 	},
// 	target: { entity: [Array] },
// 	id: 'turn_on',
// 	domain: 'light'
// },

/** One field of a service, or a group of fields, as Home Assistant describes it. */
export interface ServiceField {
	name?: string;
	required?: boolean;
	/** One key, the kind of the form field in Home Assistant, with its settings. */
	selector?: Record<string, unknown> | null;
	/** What a group holds, such as the advanced fields of light.turn_on. */
	fields?: Record<string, ServiceField | null> | null;
	[key: string]: unknown;
}

/** A service, as Home Assistant describes it, plus its ID and domain. */
export interface ServiceAction {
	id: string;
	domain: string;
	name?: string;
	description?: string;
	fields?: Record<string, ServiceField | null> | null;
	target?: Record<string, unknown> | null;
	[key: string]: unknown;
}
