import {
	ICredentialsDecrypted,
	ICredentialTestFunctions,
	INodeCredentialTestResult,
} from 'n8n-workflow';
import { createClient } from '../client';

export async function homeAssistantWsApiTest(
	this: ICredentialTestFunctions,
	credential: ICredentialsDecrypted,
): Promise<INodeCredentialTestResult> {
	if (!credential.data?.host) {
		return {
			status: 'Error',
			message: 'Host is required',
		};
	}
	if (!credential.data?.apiKey) {
		return {
			status: 'Error',
			message: 'API key is required',
		};
	}
	try {
		// Home Assistant accepted the API key once the connection is ready.
		await createClient(credential.data, this.logger, 'oneShot').oneShot((assistant) =>
			assistant.waitForConnection(),
		);
	} catch (error) {
		// n8n expects the reason as a result. A thrown error would not reach the credential dialog.
		return {
			status: 'Error',
			message: error?.message ?? String(error),
		};
	}
	return {
		status: 'OK',
		message: 'Connection successful',
	};
}
