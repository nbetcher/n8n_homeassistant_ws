import { FunctionsBase, ICredentialsDecrypted, Logger, NodeOperationError } from 'n8n-workflow';
import { HomeAssistant } from './HomeAssistant';
import { ConfigurationError } from './SocketConnection';

export const CREDENTIAL_NAME = 'homeAssistantWsApi';

/** Whether a lost connection ends the client, or is restored until the client is closed. */
export type ClientMode = 'oneShot' | 'reconnecting';

type Credentials = NonNullable<ICredentialsDecrypted['data']>;

/** What a client needs from the n8n function that uses it. */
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

/** Throws a ConfigurationError when the host or protocol cannot be used, or there is no API key. */
export function createClient(
	credentials: Credentials,
	logger: Logger,
	mode: ClientMode,
): HomeAssistant {
	return new HomeAssistant(
		{
			protocol: text(credentials.protocol),
			host: text(credentials.host),
			apiKey: text(credentials.apiKey),
			allowUnauthorizedCerts: credentials.allowUnauthorizedCerts === true,
			reconnect: mode === 'reconnecting',
			reconnectDelaySeconds: seconds(credentials.reconnectDelay),
			requestTimeoutSeconds: seconds(credentials.requestTimeout),
		},
		logger,
	);
}

/** Opens a client with the credential of the node. The caller must close it. */
export async function openClient(context: ClientContext, mode: ClientMode): Promise<HomeAssistant> {
	const credentials = await context.getCredentials(CREDENTIAL_NAME);
	try {
		return createClient(credentials, context.logger, mode);
	} catch (error) {
		if (error instanceof ConfigurationError) {
			// A host, protocol or API key that cannot work. Retrying would hide the mistake.
			throw new NodeOperationError(context.getNode(), error);
		}
		throw error;
	}
}

/** Runs something with a client that is closed afterwards, whatever happens. */
export async function withClient<T>(
	context: ClientContext,
	run: (assistant: HomeAssistant) => Promise<T>,
): Promise<T> {
	const assistant = await openClient(context, 'oneShot');
	return assistant.oneShot(run);
}
