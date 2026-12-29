/** An entry of the device registry, as Home Assistant sends it. */
export interface Device {
	id: string;
	area_id?: string | null;
	name?: string | null;
	name_by_user?: string | null;
	manufacturer?: string | null;
	model?: string | null;
	[key: string]: unknown;
}
