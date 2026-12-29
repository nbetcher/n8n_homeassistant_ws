import {
	ILoadOptionsFunctions,
	INodePropertyOptions,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';
import { withClient } from './client';
import { selectTriggers, TriggerSetting } from './model/Trigger';

/** "battery_level" with the suffix "%" becomes "Battery Level (%)". */
function settingLabel({ name, description }: TriggerSetting): string {
	const words = name
		.split('_')
		.filter(Boolean)
		.map((word) => word[0].toUpperCase() + word.slice(1))
		.join(' ');
	return description?.suffix ? `${words} (${description.suffix})` : words;
}

/** Home Assistant lists the options of a select as pairs of value and label. */
function settingOptions(options: unknown): INodePropertyOptions[] {
	if (!Array.isArray(options)) {
		return [];
	}
	return options
		.map((option) => (Array.isArray(option) ? option : [option, option]))
		.filter(([value]) => value !== undefined && value !== null)
		.map(([value, label]) => ({ name: String(label ?? value), value }));
}

/** The n8n type for a setting, from the type Home Assistant gives its form field. */
export function settingType(
	setting: TriggerSetting,
): Pick<ResourceMapperField, 'type' | 'options'> {
	switch (setting.type) {
		case 'float':
		case 'integer':
		case 'positive_int':
			return { type: 'number' };
		case 'boolean':
			return { type: 'boolean' };
		case 'multi_select':
			return { type: 'array' };
		case 'positive_time_period_dict':
			// A duration, such as { "minutes": 5 }.
			return { type: 'object' };
		case 'select': {
			const options = settingOptions(setting.options);
			return options.length > 0 ? { type: 'options', options } : { type: 'string' };
		}
		default:
			return { type: 'string' };
	}
}

/**
 * The settings the selected device triggers take, such as the threshold of a sensor trigger. Home
 * Assistant does not list them with the trigger: it has to be asked for each one.
 */
export async function getTriggerSettingColumns(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const deviceId = String(this.getNodeParameter('deviceId', '') ?? '').trim();
	const selected = this.getNodeParameter('triggerId', []) as string | string[];
	if (!deviceId || [selected].flat().every((id) => !String(id ?? '').trim())) {
		return { fields: [], emptyFieldsNotice: 'Select a device and a trigger first' };
	}

	return withClient(this, async (assistant) => {
		const { triggers } = selectTriggers(
			await assistant.get_triggers_for_device(deviceId),
			selected,
		);
		const fields: ResourceMapperField[] = [];
		for (const trigger of triggers) {
			for (const setting of await assistant.get_trigger_settings(trigger)) {
				if (!fields.some((field) => field.id === setting.name)) {
					fields.push({
						id: setting.name,
						displayName: settingLabel(setting),
						required: setting.required === true,
						defaultMatch: false,
						canBeUsedToMatch: false,
						display: true,
						...settingType(setting),
					});
				}
			}
		}
		return fields.length > 0
			? { fields }
			: { fields, emptyFieldsNotice: 'The selected triggers take no settings' };
	});
}
