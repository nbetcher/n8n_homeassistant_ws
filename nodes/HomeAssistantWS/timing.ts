/** The time limits of a connection, in milliseconds. */
export interface Timing {
	/** Opening the socket. */
	handshakeMs: number;
	/** From opening the socket until Home Assistant has started and can be used. */
	readyMs: number;
	/** Between two looks at whether Home Assistant has started. */
	startPollMs: number;
	/** After Home Assistant has started, integrations may still need a moment. */
	settleMs: number;
	/** Confirming a subscription. */
	subscribeMs: number;
	/** Between two pings. */
	pingIntervalMs: number;
	/** Answering a ping. */
	pongMs: number;
}

/** What a connection uses unless it is given its own. */
export const DEFAULT_TIMING: Timing = {
	handshakeMs: 10000,
	readyMs: 45000,
	startPollMs: 1000,
	settleMs: 10000,
	subscribeMs: 10000,
	pingIntervalMs: 30000,
	pongMs: 10000,
};
