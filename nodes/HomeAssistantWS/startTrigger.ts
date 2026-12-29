import { ITriggerFunctions, ITriggerResponse, NodeOperationError } from 'n8n-workflow';

import { openSession } from './client';
import { CertificateError, ConnectionError } from './errors';
import { EventHandler, HomeAssistant } from './HomeAssistant';
import { resultItems } from './utils';

type Subscribe = (assistant: HomeAssistant, onEvent: EventHandler) => Promise<void>;

/**
 * Runs a trigger: subscribes, and stays subscribed across lost connections until it is stopped.
 *
 * A connection problem never ends an active trigger, not even when it starts while Home Assistant is
 * down. Problems that retrying cannot fix, such as a rejected API key, are reported to n8n. When they
 * occur on activation they must be thrown: n8n then waits longer after each failure, whereas emitError
 * always makes it try again after a second.
 */
export async function startTrigger(
	context: ITriggerFunctions,
	subscribe: Subscribe,
): Promise<ITriggerResponse> {
	const session = await openSession(context, 'restoring');
	// Not returnJsonArray: it mistakes an event that has a "json" key for an item.
	const onEvent = (event: unknown) => {
		const items = resultItems(event).map((json) => ({ json }));
		// An empty list is no event. An emit without items would still start an execution.
		if (items.length > 0) {
			context.emit([items]);
		}
	};

	try {
		await session.keepSubscribed(
			(assistant) => subscribe(assistant, onEvent),
			// The session has ended by then.
			(error) => context.emitError(new NodeOperationError(context.getNode(), error)),
		);
	} catch (error) {
		// Someone testing the trigger in the editor wants to see what is wrong, not wait for a retry.
		// A certificate that is refused when the trigger starts will be refused again until a setting
		// changes, and n8n reads the credential again when it retries the activation.
		const cannotWait =
			context.getMode() === 'manual' ||
			!(error instanceof ConnectionError) ||
			error instanceof CertificateError;
		if (cannotWait) {
			session.close();
			throw new NodeOperationError(context.getNode(), error);
		}
		context.logger.warn(`Home Assistant is not available yet, will keep trying: ${error.message}`);
	}

	return { closeFunction: async () => session.close() };
}
