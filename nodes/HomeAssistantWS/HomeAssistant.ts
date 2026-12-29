import { CommandError, ConfigurationError } from './errors';
import { Area } from './model/Area';
import { Config } from './model/Config';
import { Device } from './model/Device';
import { Entity, entityDomain, toEntity } from './model/Entity';
import { ServiceAction } from './model/ServiceAction';
import { State } from './model/State';
import { selectTriggers, Trigger, TriggerSetting } from './model/Trigger';

/** Receives what a subscription sends: mostly an object, sometimes a list or a plain value. */
export type EventHandler = (event: unknown) => void;

/** An event of the event bus, such as state_changed. */
export interface BusEvent {
	event_type?: string;
	data?: Record<string, unknown>;
	[key: string]: unknown;
}

/**
 * What the commands need from a connection. A session provides it. A test can stand in for one
 * without a socket.
 */
export interface CommandChannel {
	/** Sends a command and resolves with its result. */
	request(type: string, params?: object): Promise<unknown>;
	/** Resolves once Home Assistant confirms the subscription. Its events go to the handler from then on. */
	subscribe(type: string, params: object, onEvent: EventHandler): Promise<void>;
	/** Sends a command without waiting for its result. */
	send(type: string, params?: object): Promise<void>;
}

export interface LogbookQuery {
	startTime: unknown;
	endTime?: unknown;
	deviceIds?: unknown;
	entityIds?: unknown;
	contextId?: unknown;
}

export interface ServiceCall {
	domain: string;
	service: string;
	serviceData: object;
	/** Whether to ask for the response of the service. Left out of the command when undefined. */
	returnResponse?: boolean;
}

export interface DeviceTriggerSelection {
	deviceId: string;
	/** One ID, several, or several in one text separated by commas. */
	triggerIds: string | string[];
	/** Each setting is added to the triggers that take it. A setting without a value is ignored. */
	settings?: Record<string, unknown>;
}

/** An answer that is not a list, such as null, counts as an empty one. */
function asList<T>(data: unknown): T[] {
	return Array.isArray(data) ? data : [];
}

/** An answer that is not an object, such as null, counts as an empty one. */
function asRecord(data: unknown): Record<string, unknown> {
	return data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : {};
}

/** The commands of Home Assistant that the nodes use. It knows nothing about connecting. */
export class HomeAssistant {
	constructor(private readonly channel: CommandChannel) {}

	/** Sends any command and returns its result as Home Assistant sent it. */
	sendCommand(type: string, params?: object): Promise<unknown> {
		return this.channel.request(type, params);
	}

	/** Sends any command without waiting for its result. */
	sendWithoutResult(type: string, params?: object): Promise<void> {
		return this.channel.send(type, params);
	}

	/** Subscribes with any command that starts a subscription. */
	subscribe(type: string, params: object, onEvent: EventHandler): Promise<void> {
		return this.channel.subscribe(type, params, onEvent);
	}

	/** Subscribes to one type of event of the event bus. */
	subscribeEvents(eventType: string, onEvent: (event: BusEvent) => void): Promise<void> {
		return this.subscribe('subscribe_events', { event_type: eventType }, (event) =>
			onEvent(asRecord(event)),
		);
	}

	async getConfig(): Promise<Config> {
		return (await this.channel.request('get_config')) as Config;
	}

	async getAreas(): Promise<Area[]> {
		return asList<Area>(await this.channel.request('config/area_registry/list'));
	}

	async getDevices(): Promise<Device[]> {
		return asList<Device>(await this.channel.request('config/device_registry/list'));
	}

	/** All entities of the registry, each with the device it belongs to. */
	async getEntities(): Promise<Entity[]> {
		const devices = await this.getDevices();
		const rows = asList<Record<string, unknown>>(
			await this.channel.request('config/entity_registry/list'),
		);
		return rows.map((row) =>
			toEntity(
				row,
				row.device_id ? devices.find((device) => device.id === row.device_id) : undefined,
			),
		);
	}

	/** The states of all entities. When asked to, each state gets its entity of the registry. */
	async getStates(withEntities = false): Promise<State[]> {
		const states = asList<State>(await this.channel.request('get_states'));
		if (!withEntities) {
			return states;
		}
		const entities = await this.getEntities();
		return states.map((state) => {
			const entity = state.entity_id
				? entities.find((one) => one.entity_id === state.entity_id)
				: undefined;
			return entity ? { ...state, entity } : state;
		});
	}

	/** The domains that entities exist for, such as light or sensor. Not every loaded component has entities. */
	async getEntityDomains(): Promise<string[]> {
		const states = await this.getStates();
		const entities = await this.getEntities();
		const domains = [...states, ...entities]
			.map((item) => entityDomain(item.entity_id))
			.filter(Boolean);
		return [...new Set(domains)].sort();
	}

	async getCategories(scope: string): Promise<Array<Record<string, unknown>>> {
		return asList(await this.channel.request('config/category_registry/list', { scope }));
	}

	async getLogbook({
		startTime,
		endTime,
		deviceIds,
		entityIds,
		contextId,
	}: LogbookQuery): Promise<Array<Record<string, unknown>>> {
		return asList(
			await this.channel.request('logbook/get_events', {
				start_time: startTime,
				...(endTime ? { end_time: endTime } : {}),
				...(deviceIds ? { device_ids: deviceIds } : {}),
				...(entityIds ? { entity_ids: entityIds } : {}),
				...(contextId ? { context_id: contextId } : {}),
			}),
		);
	}

	async getServiceDomains(): Promise<string[]> {
		return Object.keys(asRecord(await this.channel.request('get_services')));
	}

	/** The services of one domain, or of every domain when none is given. Each carries its ID and domain. */
	async getServiceActions(domain?: string): Promise<ServiceAction[]> {
		const wanted = domain?.trim();
		const services = asRecord(await this.channel.request('get_services'));
		const actions: ServiceAction[] = [];
		for (const [serviceDomain, definitions] of Object.entries(services)) {
			if (wanted && serviceDomain !== wanted) {
				continue;
			}
			for (const [id, definition] of Object.entries(asRecord(definitions))) {
				actions.push({ ...asRecord(definition), id, domain: serviceDomain });
			}
		}
		return actions;
	}

	/** The service with that ID in that domain. Blanks around either are ignored. */
	async getServiceAction(domain: string, service: string): Promise<ServiceAction | undefined> {
		const id = service.trim();
		return (await this.getServiceActions(domain)).find((action) => action.id === id);
	}

	callService({ domain, service, serviceData, returnResponse }: ServiceCall): Promise<unknown> {
		return this.channel.request('call_service', {
			domain,
			service,
			service_data: serviceData,
			...(returnResponse !== undefined ? { return_response: returnResponse } : {}),
		});
	}

	async getDeviceTriggers(deviceId: string): Promise<Trigger[]> {
		return asList<Trigger>(
			await this.channel.request('device_automation/trigger/list', { device_id: deviceId }),
		);
	}

	/** The settings a device trigger takes, such as above and below for a sensor. Most triggers take none. */
	async getTriggerSettings(trigger: Trigger): Promise<TriggerSetting[]> {
		const capabilities = asRecord(
			await this.channel.request('device_automation/trigger/capabilities', { trigger }),
		);
		return asList<TriggerSetting>(capabilities.extra_fields).filter(
			(setting) => typeof setting?.name === 'string',
		);
	}

	/** Subscribes to all the selected device triggers, or throws a ConfigurationError and subscribes to none. */
	async subscribeDeviceTriggers(
		{ deviceId, triggerIds, settings }: DeviceTriggerSelection,
		onEvent: EventHandler,
	): Promise<void> {
		const { triggers, wanted, missing } = selectTriggers(
			await this.getDeviceTriggers(deviceId),
			triggerIds,
		);
		if (wanted.length === 0) {
			throw new ConfigurationError('No device trigger is selected');
		}
		if (missing.length > 0) {
			throw new ConfigurationError(
				`Device trigger not found on device "${deviceId}": ${missing.join(', ')}`,
			);
		}

		// A field that was added but left unset is not a setting.
		const given = Object.entries(settings ?? {}).filter(
			([, value]) => value !== null && value !== undefined && value !== '',
		);
		let configured = triggers;
		if (given.length > 0) {
			// Home Assistant refuses a trigger that carries a key it does not know.
			const taken = new Set<string>();
			configured = [];
			for (const one of triggers) {
				const names = (await this.getTriggerSettings(one)).map((setting) => setting.name);
				const own = given.filter(([name]) => names.includes(name));
				own.forEach(([name]) => taken.add(name));
				configured.push({ ...one, ...Object.fromEntries(own) });
			}
			const unused = given.map(([name]) => name).filter((name) => !taken.has(name));
			if (unused.length > 0) {
				throw new ConfigurationError(
					`No selected device trigger takes the setting: ${unused.join(', ')}`,
				);
			}
		}

		try {
			await this.subscribe('subscribe_trigger', { trigger: configured }, onEvent);
		} catch (error) {
			if (!(error instanceof CommandError)) {
				throw error;
			}
			throw await this.withHint(
				error,
				triggers,
				given.map(([name]) => name),
			);
		}
	}

	/** Says what to do about a refused device trigger, where Home Assistant's message does not. */
	private async withHint(
		error: CommandError,
		triggers: Trigger[],
		given: string[],
	): Promise<Error> {
		if (error.code === 'unauthorized') {
			return new CommandError(
				`${error.message}. Home Assistant lets only an administrator subscribe to device triggers. Use the API key of one.`,
				error.code,
			);
		}
		// A refused trigger often lacks a setting it requires, such as the threshold of a sensor trigger.
		try {
			const open = new Set<string>();
			for (const one of triggers) {
				for (const { name } of await this.getTriggerSettings(one)) {
					if (!given.includes(name)) {
						open.add(name);
					}
				}
			}
			if (open.size === 0) {
				return error;
			}
			return new CommandError(
				`${error.message}. A selected trigger takes settings that are not set (${[...open].join(', ')}). Set them under Trigger Settings.`,
				error.code,
			);
		} catch {
			return error;
		}
	}
}
