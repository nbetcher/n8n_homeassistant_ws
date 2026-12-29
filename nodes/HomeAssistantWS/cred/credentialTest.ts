import {
	ICredentialsDecrypted,
	ICredentialTestFunctions,
	INodeCredentialTestResult,
} from 'n8n-workflow';
import { createSession } from '../client';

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
		const session = createSession(credential.data, this.logger, 'single');
		try {
			// Home Assistant accepted the API key once the connection is ready.
			await session.connected();
		} finally {
			session.close();
		}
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
