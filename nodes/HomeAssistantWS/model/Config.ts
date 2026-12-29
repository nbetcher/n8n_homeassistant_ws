/** The configuration of Home Assistant, as it sends it. */
export interface Config {
	state?: string;
	[key: string]: unknown;
}
