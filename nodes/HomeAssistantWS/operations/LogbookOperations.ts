import {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	NodeOperationError,
} from 'n8n-workflow';
import { HomeAssistant } from '../HomeAssistant';
import { forEachItem, mapResults } from '../utils';

export const logbookOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		options: [
			{
				name: 'Read',
				value: 'read',
				action: 'Read the logbook',
			},
		],
		default: 'read',
		displayOptions: {
			show: {
				resource: ['logbook'],
			},
		},
		noDataExpression: true,
	},
];

export const logbookFields: INodeProperties[] = [
	// start time
	{
		displayName: 'Start Time',
		name: 'startTime',
		type: 'dateTime',
		required: true,
		description:
			'Start of the period. A time without a zone is read in the time zone of the workflow.',
		default: '',
		displayOptions: {
			show: {
				resource: ['logbook'],
			},
		},
	},
	// additional fields
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: {
			show: {
				resource: ['logbook'],
			},
		},
		options: [
			// end time
			{
				displayName: 'End Time',
				name: 'endTime',
				type: 'dateTime',
				description: 'End of the period. Leave empty for everything since the start time.',
				default: '',
			},
			// device ids
			{
				displayName: 'Device Names or IDs',
				name: 'deviceIds',
				type: 'multiOptions',
				description:
					'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: [],
				typeOptions: {
					loadOptionsMethod: 'load_device_options',
					allowArbitraryValues: true,
				},
			},
			// entity ids
			{
				displayName: 'Entity Names or IDs',
				name: 'entityIds',
				type: 'multiOptions',
				description:
					'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				default: [],
				typeOptions: {
					loadOptionsMethod: 'load_entity_options',
					allowArbitraryValues: true,
				},
			},
			// context id
			{
				displayName: 'Context ID',
				name: 'contextId',
				type: 'string',
				description: 'Only entries caused by this context',
				default: '',
			},
		],
	},
];

export async function executeLogbookOperation(
	t: IExecuteFunctions,
	assistant: HomeAssistant,
	items: IDataObject[],
): Promise<INodeExecutionData[][]> {
	const operation = t.getNodeParameter('operation', 0) as string; // all operations are the same

	switch (operation) {
		case 'read':
			return mapResults(
				t,
				items,
				await forEachItem(t, items, async (i) => {
					const timeZone = t.getTimezone();
					const startTime = withTimeZone(t.getNodeParameter('startTime', i), timeZone);
					if (!startTime) {
						throw new NodeOperationError(t.getNode(), 'Start Time is required', { itemIndex: i });
					}
					const endTime = withTimeZone(
						t.getNodeParameter('additionalFields.endTime', i, null),
						timeZone,
					);
					const deviceIds = idList(t.getNodeParameter('additionalFields.deviceIds', i, null));
					const entityIds = idList(t.getNodeParameter('additionalFields.entityIds', i, null));
					const contextId = t.getNodeParameter('additionalFields.contextId', i, null);

					return (await assistant.get_logbook({
						startTime,
						endTime,
						deviceIds,
						entityIds,
						contextId,
					})) as IDataObject[];
				}),
			);
		default:
			throw new NodeOperationError(t.getNode(), `Unknown operation: ${operation}`);
	}
}

/**
 * Home Assistant wants a list of IDs. An expression can supply one ID, or several separated by commas,
 * as text. Nothing selected means no filter.
 */
export function idList(value: unknown): string[] | undefined {
	const ids = (typeof value === 'string' ? value.split(',') : [value].flat())
		.map((id) => String(id ?? '').trim())
		.filter(Boolean);
	return ids.length > 0 ? ids : undefined;
}

/**
 * n8n's date picker gives a time without a zone, meant in the time zone of the workflow. Home Assistant
 * reads such a time in its own zone, so the zone is made explicit before it is sent.
 */
export function withTimeZone(value: unknown, timeZone: string): unknown {
	if (value instanceof Date) {
		return value.toISOString();
	}
	// A Luxon DateTime, which expressions such as $now produce.
	if (value !== null && typeof value === 'object' && typeof (value as any).toISO === 'function') {
		return (value as any).toISO();
	}
	if (typeof value !== 'string') {
		return value;
	}
	const text = value.trim();
	const parts =
		/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?$/.exec(text);
	if (!parts) {
		// Empty, already has a zone, or a format that is left for Home Assistant to judge.
		return text;
	}
	const [year, month, day, hour, minute, second] = parts
		.slice(1, 7)
		.map((part) => Number(part ?? 0));
	const milliseconds = Number((parts[7] ?? '0').padEnd(3, '0'));
	const wallClock = Date.UTC(year, month - 1, day, hour, minute, second, milliseconds);
	// Date.UTC rolls an impossible value over into the next unit: February 30 becomes March 2.
	const read = new Date(wallClock);
	const exists =
		read.getUTCFullYear() === year &&
		read.getUTCMonth() === month - 1 &&
		read.getUTCDate() === day &&
		read.getUTCHours() === hour &&
		read.getUTCMinutes() === minute &&
		read.getUTCSeconds() === second;
	if (!exists) {
		return text;
	}
	try {
		// The offset depends on the moment, which depends on the offset. Two rounds settle it, except
		// inside the hour that a change to daylight saving time skips.
		let moment = wallClock - zoneOffset(wallClock, timeZone);
		moment = wallClock - zoneOffset(moment, timeZone);
		return new Date(moment).toISOString();
	} catch {
		// An unknown time zone name.
		return text;
	}
}

/** How far the time zone is ahead of UTC at that moment, in milliseconds. */
function zoneOffset(moment: number, timeZone: string): number {
	const fields: Record<string, number> = {};
	const format = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric',
	});
	for (const { type, value } of format.formatToParts(new Date(moment))) {
		fields[type] = Number(value);
	}
	const local = Date.UTC(
		fields.year,
		fields.month - 1,
		fields.day,
		fields.hour,
		fields.minute,
		fields.second,
	);
	return local - Math.floor(moment / 1000) * 1000;
}
