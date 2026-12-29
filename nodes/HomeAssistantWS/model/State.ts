import { Entity } from "./Entity";

/** The state of an entity, as Home Assistant sends it. */
export interface State {
	entity_id: string;
	/** Added by this package when entities are resolved. */
	entity?: Entity;
	[key: string]: unknown;
}
