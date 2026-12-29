import {
	deepCopy,
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	NodeApiError,
	NodeOperationError,
} from 'n8n-workflow';
import { CommandError } from './errors';

/**
 * Runs an operation once per input item and returns the output of a node with one output: every
 * result linked to its input item, in input order, and no object shared between two items. An
 * operation may return the same objects for every item, such as a list that it loaded once.
 */
export async function perItem(
	t: IExecuteFunctions,
	items: unknown[],
	run: (itemIndex: number) => Promise<object[]>,
): Promise<INodeExecutionData[][]> {
	const results = await forEachItem(t, items, async (i) => {
		const result = (await run(i)) as IDataObject[];
		// Changing an item in a later node must not change the others.
		return i === 0 ? result : deepCopy(result);
	});
	const output = items.flatMap((_, i) =>
		// Not returnJsonArray: it mistakes a result that has a "json" key for an item.
		t.helpers.constructExecutionMetaData(
			(results[i] ?? []).map((json) => ({ json })),
			{ itemData: { item: i } },
		),
	);
	return [output];
}

/**
 * Collects the results of an operation in input order.
 *
 * A failure names its item. When the node is set to continue on failure, the item gets the error
 * message, and the code if Home Assistant sent one, as its result and the remaining items still run.
 */
async function forEachItem(
	t: IExecuteFunctions,
	items: unknown[],
	run: (itemIndex: number) => Promise<IDataObject[]>,
): Promise<IDataObject[][]> {
	const results: IDataObject[][] = [];
	for (let i = 0; i < items.length; i++) {
		try {
			results.push(await run(i));
		} catch (error) {
			if (!t.continueOnFail()) {
				throw itemError(t, error, i);
			}
			const code = commandErrorCode(error);
			results.push([{ error: error?.message ?? String(error), ...(code ? { code } : {}) }]);
		}
	}
	return results;
}

/** Home Assistant sends a code with its errors, such as not_found or unknown_command. */
function commandErrorCode(error: unknown): string | undefined {
	return error instanceof CommandError ? error.code : undefined;
}

function itemError(t: IExecuteFunctions, error: unknown, itemIndex: number): Error {
	if (error instanceof NodeOperationError || error instanceof NodeApiError) {
		return error;
	}
	const code = commandErrorCode(error);
	const description = code ? `Home Assistant error code: ${code}` : undefined;
	const message = error instanceof Error ? error.message : undefined;
	const nodeError = new NodeOperationError(t.getNode(), error as Error, { itemIndex, description });
	// n8n replaces messages it recognises, such as a refused connection, with a general one.
	if (!description && message && nodeError.message !== message) {
		nodeError.description = message;
	}
	return nodeError;
}

/** Loads on the first call. Every call returns that same promise, also when it is rejected. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
	let loading: Promise<T> | undefined;
	return () => (loading ??= load());
}

/**
 * The items for what Home Assistant sent, be it a result or an event: each object is an item, also
 * each object of a list, and anything else is put under "result". n8n needs every item to be an object.
 */
export function resultItems(result: unknown): IDataObject[] {
	const values = Array.isArray(result) ? result : [result];
	return values.map((value) =>
		value !== null && typeof value === 'object' && !Array.isArray(value)
			? (value as IDataObject)
			: { result: value },
	);
}

/**
 * The fields of a resource mapper parameter, each converted by n8n to the type of its field.
 *
 * Asking for the path that ends in ".value" is what makes n8n convert and check them: read as a whole,
 * a list typed into a list field arrives as text. n8n also converts blank text, to 0 or false. A field
 * whose expression gave nothing is not a setting, so those fields are left out.
 */
export function mapperFields(read: (path: string) => unknown, parameter: string): IDataObject {
	const converted = (read(`${parameter}.value`) ?? {}) as IDataObject;
	const entered = ((read(parameter) as IDataObject | null | undefined)?.value ?? {}) as IDataObject;
	return Object.fromEntries(
		Object.entries(converted).filter(([field, value]) => {
			const text = entered[field];
			const blankTurnedIntoAValue = typeof text === 'string' && !text.trim() && value !== text;
			return !blankTurnedIntoAValue;
		}),
	);
}
