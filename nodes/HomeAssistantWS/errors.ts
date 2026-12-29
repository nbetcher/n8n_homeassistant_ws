// What can go wrong when talking to Home Assistant. Every part of the package tells these four apart,
// so they live on their own, below the connection and the nodes.

/** The connection failed, dropped or stopped responding. Trying again can work. */
export class ConnectionError extends Error {
	readonly name: string = 'ConnectionError';
}

/**
 * The server's certificate was not accepted. Trying again can work, once the certificate is renewed,
 * but when a connection is first made it is more likely a setting that has to change.
 */
export class CertificateError extends ConnectionError {
	readonly name: string = 'CertificateError';
}

/** Access was refused, or the server would send us elsewhere: a rejected API key, HTTP 401 or 403, a redirect. Trying again cannot work. */
export class AccessError extends Error {
	readonly name = 'AccessError';
}

/** Home Assistant answered a command with an error. The code is its own, such as not_found or unknown_command. */
export class CommandError extends Error {
	readonly name = 'CommandError';

	constructor(
		message: string,
		readonly code?: string,
	) {
		super(message);
	}
}

/** A setting is wrong. Trying again cannot work until it is corrected. */
export class ConfigurationError extends Error {
	readonly name = 'ConfigurationError';
}
