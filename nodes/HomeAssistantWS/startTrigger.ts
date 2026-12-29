import { ITriggerFunctions, ITriggerResponse, NodeOperationError } from 'n8n-workflow';
import { openClient } from './client';
import { HomeAssistant } from './HomeAssistant';
import { ConnectionError } from './SocketConnection';
import { resultItems } from './utils';

type Subscribe = (assistant: HomeAssistant, onEvent: (event: any) => void) => Promise<void>;

/**
 * Runs a trigger: subscribes on every connection, and keeps reconnecting until it is stopped.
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
	const assistant = await openClient(context, 'reconnecting');
	// Not returnJsonArray: it mistakes an event that has a "json" key for an item.
	const onEvent = (event: unknown) => {
		const items = resultItems(event).map((json) => ({ json }));
		// An empty list is no event. An emit without items would still start an execution.
		if (items.length > 0) {
			context.emit([items]);
		}
	};

	let active = false;
	let subscribed: Promise<void> | undefined;

	const stop = () => {
		active = false;
		assistant.close();
	};

	// A subscription that fails for any reason but a lost connection cannot be fixed by retrying: report it.
	const reportIfActive = (error: Error) => {
		if (active && !(error instanceof ConnectionError)) {
			stop();
			context.emitError(new NodeOperationError(context.getNode(), error));
		}
	};

	assistant.on('connected', () => {
		subscribed = subscribe(assistant, onEvent);
		subscribed.catch((error) => {
			if (error instanceof ConnectionError) {
				// Without a subscription the connection looks healthy but never receives an event.
				assistant.reconnect(error);
			}
			reportIfActive(error);
		});
	});
	assistant.on('rejected', reportIfActive);

	try {
		// Relies on HomeAssistant registering its own reaction to the connection before this one: 'connected' has fired, and subscribed is set, by the time this resumes.
		await assistant.waitForConnection();
		await subscribed;
	} catch (error) {
		// Someone testing the trigger in the editor wants to see what is wrong, not wait for a retry.
		if (context.getMode() === 'manual' || !(error instanceof ConnectionError)) {
			assistant.close();
			throw new NodeOperationError(context.getNode(), error);
		}
		context.logger.warn(`Home Assistant is not available yet, will keep trying: ${error.message}`);
	}
	active = true;

	return { closeFunction: async () => stop() };
}
