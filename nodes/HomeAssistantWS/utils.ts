import { IDataObject, IExecuteFunctions, INodeExecutionData } from "n8n-workflow";

/** Both action nodes have one output. Keep each result linked to its source input. */
export function mapResults(t: IExecuteFunctions, items: IDataObject[], results: IDataObject[][]): INodeExecutionData[][] {
	const output = items.flatMap((_, i) =>
		t.helpers.constructExecutionMetaData(t.helpers.returnJsonArray(results[i]), {
			itemData: { item: i },
		}),
	);
	return [output];
}
