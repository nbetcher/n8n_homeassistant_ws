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

/** A service, as Home Assistant describes it, plus its ID and domain. */
export interface ServiceAction {
	id: string;
	domain: string;
	name?: string;
	description?: string;
	fields?: Record<string, any>;
	target?: Record<string, any> | null;
	[key: string]: unknown;
}
