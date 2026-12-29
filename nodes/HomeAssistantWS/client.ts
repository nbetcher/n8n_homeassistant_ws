import { FunctionsBase, ICredentialsDecrypted, Logger, NodeOperationError } from 'n8n-workflow';

import { ConfigurationError } from './errors';
import { HomeAssistant } from './HomeAssistant';
import { Session } from './Session';

export const CREDENTIAL_NAME = 'homeAssistantWsApi';

/** Whether a session ends with its one connection, or restores lost ones until it is closed. */
export type SessionMode = 'single' | 'restoring';

type Credentials = NonNullable<ICredentialsDecrypted['data']>;

/** What a session needs from the n8n function that uses it. */
export interface ClientContext {
	getCredentials(type: string): Promise<Credentials>;
	getNode: FunctionsBase['getNode'];
	logger: Logger;
}

/** n8n hands over credential fields without a type. A field that was never filled in is missing. */
function text(value: unknown): string {
	return value === undefined || value === null ? '' : String(value);
}

function seconds(value: unknown): number | undefined {
	const number = Number(value);
	return Number.isFinite(number) && number > 0 ? number : undefined;
}

/**
 * Starts a session from the fields of a credential. The caller must close it.
 * Throws a ConfigurationError when the host or protocol cannot be used, or there is no API key.
 */
export function createSession(
	credentials: Credentials,
	logger: Logger,
	mode: SessionMode,
): Session {
	return new Session(
		{
			protocol: text(credentials.protocol),
			host: text(credentials.host),
			apiKey: text(credentials.apiKey),
			allowUnauthorizedCerts: credentials.allowUnauthorizedCerts === true,
			restore: mode === 'restoring',
			reconnectDelaySeconds: seconds(credentials.reconnectDelay),
			requestTimeoutSeconds: seconds(credentials.requestTimeout),
		},
		logger,
	);
}

/** Starts a session with the credential of the node. The caller must close it. */
export async function openSession(context: ClientContext, mode: SessionMode): Promise<Session> {
	const credentials = await context.getCredentials(CREDENTIAL_NAME);
	try {
		return createSession(credentials, context.logger, mode);
	} catch (error) {
		if (error instanceof ConfigurationError) {
			// A host, protocol or API key that cannot work. Retrying would hide the mistake.
			throw new NodeOperationError(context.getNode(), error);
		}
		throw error;
	}
}

/** Runs something with the commands of a session that is closed afterwards, whatever happens. */
export async function withClient<T>(
	context: ClientContext,
	run: (assistant: HomeAssistant) => Promise<T>,
): Promise<T> {
	const session = await openSession(context, 'single');
	try {
		return await run(session.assistant);
	} finally {
		session.close();
	}
}
