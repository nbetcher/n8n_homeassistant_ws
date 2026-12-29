import { EventEmitter } from 'events';
import { Logger } from 'n8n-workflow';

import { Area } from './model/Area';
import { Config } from './model/Config';
import { Device } from './model/Device';
import { Entity, entityDomain, toEntity } from './model/Entity';
import { State } from './model/State';
import { selectTriggers, Trigger, TriggerSetting } from './model/Trigger';
import {
	AccessError,
	CommandError,
	ConfigurationError,
	SocketConnection,
} from './SocketConnection';

import { ServiceAction } from './model/ServiceAction';

/** An answer that is not a list, such as null, counts as an empty one. */
function asList<T>(data: unknown): T[] {
	return Array.isArray(data) ? data : [];
}

export const DEFAULT_RECONNECT_DELAY_SECONDS = 5;
export const DEFAULT_REQUEST_TIMEOUT_SECONDS = 30;

/** What a client is made from. Text is trimmed and numbers get their defaults when the client is created. */
export interface HomeAssistantSettings {
	/** ws or wss. Credentials saved before the setting existed have none, and mean ws. */
	protocol?: string;
	host: string;
	apiKey: string;
	/** Whether to accept a certificate that cannot be verified, such as a self-signed one. */
	allowUnauthorizedCerts?: boolean;
	/** Whether a lost connection is restored. */
	reconnect: boolean;
	/** Seconds between attempts to reconnect. */
	reconnectDelaySeconds?: number;
	/** Seconds to wait for the result of a command. */
	requestTimeoutSeconds?: number;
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

/** Node.js runs a timer with a longer delay after 1 ms instead. */
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/** Credentials saved before a setting existed do not have it, and n8n does not enforce its minimum. */
function toMilliseconds(seconds: number | undefined, defaultSeconds: number): number {
	return Math.min(MAX_TIMER_DELAY, Math.max(1, Number(seconds) || defaultSeconds) * 1000);
}

/** Builds the address to connect to, and refuses settings that can never work. */
export function websocketUrl(protocol: string | undefined, host: string): string {
	// Credentials saved before the protocol could be chosen always used ws.
	const scheme =
		String(protocol ?? '')
			.trim()
			.toLowerCase() || 'ws';
	if (scheme !== 'ws' && scheme !== 'wss') {
		throw new ConfigurationError(`Protocol must be ws or wss, not "${scheme}".`);
	}
	const address = String(host ?? '')
		.trim()
		.replace(/\/+$/, '')
		.replace(/\/api\/websocket$/i, '');
	if (!address) {
		throw new ConfigurationError('Host is required.');
	}
	const pastedScheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(address);
	if (pastedScheme) {
		throw new ConfigurationError(
			`Host must not include a scheme such as "${pastedScheme[0]}". Enter the host name and port, and choose the protocol separately.`,
		);
	}
	// None of these messages repeats the host: a password or token typed into it would end up in
	// execution data and error workflows.
	let url: URL;
	try {
		url = new URL(`${scheme}://${address}/api/websocket`);
	} catch {
		throw new ConfigurationError('Host is not a valid host name and port.');
	}
	if (url.username || url.password || url.search || url.hash) {
		throw new ConfigurationError(
			'Host must not include a user name, password, query or fragment. Enter the host name and port only.',
		);
	}
	return url.href;
}

/**
 * A client for Home Assistant.
 *
 * Emits 'connected' whenever a connection is ready, including the first one, and 'rejected' when access
 * is refused: a rejected API key, HTTP 401 or 403, or a redirect. That ends the attempts to reconnect.
 */
export class HomeAssistant extends EventEmitter {
	private connection: SocketConnection;
	private readonly url: string;
	private readonly requestTimeout: number;
	/** The last problem a warning was written for, so that it is not repeated on every attempt. */
	private reportedProblem?: string;
	private reconnectTimer?: NodeJS.Timeout;
	private stopped = false;
	private readonly accessToken: string;

	/** Throws a ConfigurationError when the host or protocol cannot be used, or there is no API key. */
	constructor(
		private readonly settings: HomeAssistantSettings,
		private readonly logger: Logger,
	) {
		super();
		this.url = websocketUrl(settings.protocol, settings.host);
		// A key is usually pasted, and often with a line break. Trying a missing one would be a failed
		// login, and Home Assistant can ban an address for those.
		this.accessToken = String(settings.apiKey ?? '').trim();
		if (!this.accessToken) {
			throw new ConfigurationError('API Key is required.');
		}
		this.requestTimeout = toMilliseconds(
			settings.requestTimeoutSeconds,
			DEFAULT_REQUEST_TIMEOUT_SECONDS,
		);
		this.connection = this.connect();
	}

	async oneShot<T>(callback: (a: HomeAssistant) => Promise<T>): Promise<T> {
		try {
			return await callback(this);
		} finally {
			this.close();
		}
	}

	/** Settles when the current attempt to connect does. */
	waitForConnection(): Promise<void> {
		return this.connection.ready;
	}

	/** Drops a connection that is of no use, so that a new one is made. */
	reconnect(reason: Error): void {
		this.connection.fail(reason);
	}

	close(): void {
		this.stopped = true;
		clearTimeout(this.reconnectTimer);
		this.connection.close();
	}

	private connect(): SocketConnection {
		const connection = new SocketConnection(this.url, this.accessToken, this.logger, {
			allowUnauthorizedCerts: this.settings.allowUnauthorizedCerts,
		});
		connection.ready.then(
			() => this.onConnected(),
			() => {},
		);
		void connection.closed.then((reason) => this.onClosed(reason));
		return connection;
	}

	private onConnected(): void {
		if (this.reportedProblem !== undefined) {
			this.logger.info('The connection to Home Assistant is restored');
			this.reportedProblem = undefined;
		}
		this.emit('connected');
	}

	private onClosed(reason: Error): void {
		if (this.stopped || !this.settings.reconnect) {
			return;
		}
		// A connection ends for one of two reasons (see SocketConnection.fail): refused access stops, everything else is retried.
		if (reason instanceof AccessError) {
			// Repeating this could make Home Assistant ban our address
			this.stopped = true;
			this.logger.error(reason.message);
			this.emit('rejected', reason);
			return;
		}
		const delay = toMilliseconds(
			this.settings.reconnectDelaySeconds,
			DEFAULT_RECONNECT_DELAY_SECONDS,
		);
		// An outage of a day is thousands of attempts. Warn about each problem once, not on every attempt.
		if (reason.message !== this.reportedProblem) {
			this.reportedProblem = reason.message;
			this.logger.warn(`${reason.message}. Reconnecting every ${delay / 1000} s until it works`);
		} else {
			this.logger.debug(`${reason.message}. Reconnecting in ${delay / 1000} s`);
		}
		this.reconnectTimer = setTimeout(() => {
			this.connection = this.connect();
		}, delay);
	}

	get_logbook({
		startTime,
		endTime,
		deviceIds,
		entityIds,
		contextId,
	}: LogbookQuery): Promise<unknown[]> {
		const params: any = {
			start_time: startTime,
		};

		if (endTime) {
			params.end_time = endTime;
		}

		if (deviceIds) {
			params.device_ids = deviceIds;
		}

		if (entityIds) {
			params.entity_ids = entityIds;
		}

		if (contextId) {
			params.context_id = contextId;
		}

		return this.send_with_single_response(
			'logbook/get_events',
			(data: any) => {
				return Promise.resolve(asList<unknown>(data));
			},
			params,
		);
	}

	get_service_domains(): Promise<string[]> {
		return this.send_with_single_response('get_services', (data: any) =>
			Promise.resolve(Object.keys(data ?? {})),
		);
	}

	/** All entities of the registry, each with the device it belongs to. */
	get_entities(): Promise<Entity[]> {
		return this.get_all_devices().then((devices) => {
			return this.send_with_single_response('config/entity_registry/list', (data: any) => {
				const result = asList<Record<string, unknown>>(data).map((row) =>
					toEntity(row, row.device_id ? devices.find((d) => d.id === row.device_id) : undefined),
				);

				return Promise.resolve(result);
			});
		});
	}

	get_states(resolve: boolean = false): Promise<State[]> {
		return this.send_with_single_response('get_states', (data: any) => {
			let resolving: Promise<Entity[]>;
			if (resolve) {
				resolving = this.get_entities();
			} else {
				resolving = Promise.resolve([]);
			}

			return resolving.then((entities) => {
				const resolvedData = asList<State>(data).map((state) => {
					const entity =
						resolve && state.entity_id
							? entities.find((e) => e.entity_id === state.entity_id)
							: undefined;
					return entity ? { ...state, entity } : state;
				});
				return Promise.resolve(resolvedData);
			});
		});
	}

	/** The domains that entities exist for, such as light or sensor. Not every loaded component has entities. */
	async get_entity_domains(): Promise<string[]> {
		const states = await this.get_states();
		const entities = await this.get_entities();
		const domains = [...states, ...entities]
			.map((item) => entityDomain(item.entity_id))
			.filter(Boolean);
		return [...new Set(domains)].sort();
	}

	get_system_config(): Promise<Config> {
		return this.send_with_single_response('get_config', (data: any) => {
			return Promise.resolve(data as Config);
		});
	}

	get_all_devices(): Promise<Device[]> {
		return this.send_with_single_response('config/device_registry/list', (data: any) => {
			return Promise.resolve(asList<Device>(data));
		});
	}

	get_categories(scope: string): Promise<any[]> {
		return this.send_with_single_response(
			'config/category_registry/list',
			(data: any) => {
				return Promise.resolve(asList<any>(data));
			},
			{ scope: scope },
		);
	}

	get_areas(): Promise<Area[]> {
		return this.send_with_single_response('config/area_registry/list', (data: any) => {
			return Promise.resolve(asList<Area>(data));
		});
	}

	get_triggers_for_device(deviceId: string): Promise<Trigger[]> {
		return this.send_with_single_response(
			'device_automation/trigger/list',
			(data: any) => {
				return Promise.resolve(asList<Trigger>(data));
			},
			{ device_id: deviceId },
		);
	}

	private subscribe_trigger_mapped(
		triggers: Trigger[],
		onEvent: (event: any) => void,
	): Promise<void> {
		return this.subscribe_generic('subscribe_trigger', { trigger: triggers }, onEvent);
	}

	/** The settings a device trigger takes, such as above and below for a sensor. Most triggers take none. */
	get_trigger_settings(trigger: Trigger): Promise<TriggerSetting[]> {
		return this.send_with_single_response(
			'device_automation/trigger/capabilities',
			(data: any) =>
				Promise.resolve(
					asList<TriggerSetting>(data?.extra_fields).filter(
						(setting) => typeof setting?.name === 'string',
					),
				),
			{ trigger },
		);
	}

	/**
	 * Subscribes to all the given device triggers, or throws a ConfigurationError and subscribes to none.
	 * Each setting is added to the triggers that take it.
	 */
	async subscribe_trigger(
		device_id: string,
		trigger: string | string[],
		onEvent: (event: any) => void,
		settings: Record<string, unknown> = {},
	): Promise<void> {
		const { triggers, wanted, missing } = selectTriggers(
			await this.get_triggers_for_device(device_id),
			trigger,
		);
		if (wanted.length === 0) {
			throw new ConfigurationError('No device trigger is selected');
		}
		if (missing.length > 0) {
			throw new ConfigurationError(
				`Device trigger not found on device "${device_id}": ${missing.join(', ')}`,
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
				const names = (await this.get_trigger_settings(one)).map((setting) => setting.name);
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
			await this.subscribe_trigger_mapped(configured, onEvent);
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
				for (const { name } of await this.get_trigger_settings(one)) {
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

	async subscribe_generic(type: string, params: any, onEvent: (event: any) => void): Promise<void> {
		const connection = this.connection;
		await connection.ready;
		await connection.subscribe(type, params, onEvent);
	}

	subscribe_events(type: string, onEvent: (event: any) => void): Promise<void> {
		return this.subscribe_generic('subscribe_events', { event_type: type }, onEvent);
	}

	call_service({ domain, service, serviceData, returnResponse }: ServiceCall): Promise<unknown> {
		const params: any = {
			domain: domain,
			service: service,
			service_data: serviceData,
		};

		if (returnResponse !== undefined) {
			params.return_response = returnResponse;
		}

		return this.sendCommand('call_service', params);
	}

	/** The service with that ID in that domain. Blanks around either are ignored. */
	async get_service_action(domain: string, service: string): Promise<ServiceAction | undefined> {
		const id = service.trim();
		return (await this.get_service_actions(domain)).find((action) => action.id === id);
	}

	/** The services of one domain, or of every domain when none is given. Each carries its ID and domain. */
	get_service_actions(domain?: string): Promise<ServiceAction[]> {
		const wanted = domain?.trim();
		return this.send_with_single_response('get_services', (services: any) => {
			const actions: ServiceAction[] = [];
			for (const [serviceDomain, definitions] of Object.entries<any>(services ?? {})) {
				if (wanted && serviceDomain !== wanted) {
					continue;
				}
				for (const [id, definition] of Object.entries<any>(definitions ?? {})) {
					actions.push({ ...definition, id, domain: serviceDomain });
				}
			}
			return Promise.resolve(actions);
		});
	}

	/** Sends any command and returns its result as Home Assistant sent it. */
	sendCommand(type: string, params?: object): Promise<unknown> {
		return this.send_with_single_response(type, (data: unknown) => Promise.resolve(data), params);
	}

	private async send_with_single_response<T>(
		type: string,
		mapping: (data: any) => Promise<T>,
		params?: any,
	): Promise<T> {
		const connection = this.connection;
		await connection.ready;
		return await mapping(await connection.request(type, params, this.requestTimeout));
	}

	async send_no_response(type: string, params?: any): Promise<void> {
		const connection = this.connection;
		await connection.ready;
		connection.send(type, params);
	}
}
