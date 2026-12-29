/** An entry of the area registry, as Home Assistant sends it. */
export interface Area {
	area_id: string;
	name?: string | null;
	[key: string]: unknown;
}
