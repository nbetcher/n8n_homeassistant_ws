import { EventEmitter } from 'events';
import { Logger } from "n8n-workflow";


import { Area } from "./model/Area";
import { Config } from "./model/Config";
import { Device } from "./model/Device";
import { effectiveAreaId, Entity, toEntity } from "./model/Entity";
import { State } from "./model/State";
import { Trigger, triggerId } from "./model/Trigger";
import { AccessError, ConfigurationError, SocketConnection } from "./SocketConnection";


import { ServiceAction } from "./model/ServiceAction";

/** The part of an entity ID before the dot. */
export function entityDomain(entityId: unknown): string {
	return String(entityId ?? '').split('.')[0];
}

/** "sensor", " sensor " and "sensor." all mean the sensor domain. */
export function normalizeDomain(entityType: unknown): string {
	return String(entityType ?? '').trim().replace(/\.+$/, '');
}

/** An answer that is not a list, such as null, counts as an empty one. */
function asList<T>(data: unknown): T[] {
	return Array.isArray(data) ? data : [];
}

export const DEFAULT_RECONNECT_DELAY_SECONDS = 5;
export const DEFAULT_REQUEST_TIMEOUT_SECONDS = 30;

export interface HomeAssistantSettings {
	protocol: unknown;
	host: unknown;
	apiKey: unknown;
	/** Whether a lost connection is restored. */
	reconnect: boolean;
	/** Seconds between attempts to reconnect. */
	reconnectDelaySeconds?: unknown;
	/** Seconds to wait for the result of a command. */
	requestTimeoutSeconds?: unknown;
}

/** Node.js runs a timer with a longer delay after 1 ms instead. */
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/** Credentials saved before a setting existed do not have it, and n8n does not enforce its minimum. */
function toMilliseconds(seconds: unknown, defaultSeconds: number): number {
	return Math.min(MAX_TIMER_DELAY, Math.max(1, Number(seconds) || defaultSeconds) * 1000);
}

/** Builds the address to connect to, and refuses settings that can never work. */
export function websocketUrl(protocol: unknown, host: unknown): string {
	// Credentials saved before the protocol could be chosen always used ws.
	const scheme = String(protocol ?? '').trim().toLowerCase() || 'ws';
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
			`Host must not include a scheme such as "${pastedScheme[0]}". Enter the host name and port only, and choose the protocol separately.`,
		);
	}
	let url: URL;
	try {
		url = new URL(`${scheme}://${address}/api/websocket`);
	} catch {
		throw new ConfigurationError(`"${address}" is not a valid host name and port.`);
	}
	if (url.username || url.password || url.search || url.hash) {
		throw new ConfigurationError(`"${address}" is not a valid host name and port.`);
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

	/** Throws a ConfigurationError when the host or protocol cannot be used. */
	constructor(
		private readonly settings: HomeAssistantSettings,
		private readonly logger: Logger,
	) {
		super();
		this.url = websocketUrl(settings.protocol, settings.host);
		this.requestTimeout = toMilliseconds(settings.requestTimeoutSeconds, DEFAULT_REQUEST_TIMEOUT_SECONDS);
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
		const connection = new SocketConnection(this.url, String(this.settings.apiKey), this.logger);
		connection.ready.then(() => this.onConnected(), () => {});
		void connection.closed.then(reason => this.onClosed(reason));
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
		const delay = toMilliseconds(this.settings.reconnectDelaySeconds, DEFAULT_RECONNECT_DELAY_SECONDS);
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

	get_logbook(
		startTime: any,
		endTime: any,
		deviceIds: any,
		entityIds: any,
		contextId: any
	) {

		const params: any = {
			start_time: startTime
		}

		if (endTime) {
			params.end_time = endTime
		}

		if (deviceIds) {
			params.device_ids = deviceIds
		}

		if (entityIds) {
			params.entity_ids = entityIds
		}

		if (contextId) {
			params.context_id = contextId
		}

		return this.send_with_single_response('logbook/get_events', (data: any) => {
			return Promise.resolve(asList<any>(data))
		}, params)
	}

	get_service_domains(): Promise<string[]> {

		const promise = this.send_with_single_response("get_services", (data: any) => {
			const options: string[] = [];
			for (let k in data) {
				options.push(k)
			}
			return Promise.resolve(options)
		})

		return promise
	}

	get_all_entities(): Promise<Entity[]> {


		return this.get_entities()
	}

	get_entities(entityType?: string, areaId?: string, deviceId?: string): Promise<Entity[]> {
		const domain = normalizeDomain(entityType);
		const area = areaId?.trim();
		const device = deviceId?.trim();

		return this.get_all_devices().then(devices => {

			return this.send_with_single_response('config/entity_registry/list', (data: any) => {
				const result = asList<Record<string, unknown>>(data)
					.map(row => toEntity(row, row.device_id ? devices.find(d => d.id === row.device_id) : undefined))
					.filter(item => {
						const inArea = !area || effectiveAreaId(item) === area;
						const inType = !domain || item.entity_type === domain;
						const inDevice = !device || item.device_id === device;

						return inArea && inType && inDevice;
					})

				return Promise.resolve(result)
			})
		})
	}

	get_states(resolve: boolean = false): Promise<State[]> {


		return this.send_with_single_response('get_states', (data: any) => {

			let resolving: Promise<Entity[]>
			if (resolve) {
				resolving = this.get_all_entities()
			} else {
				resolving = Promise.resolve([])
			}

			return resolving.then(entities => {
				const resolvedData = asList<State>(data)
					.map(state => {
						if (resolve) {
							return { ...state, entity: entities.find(e => e.entity_id === state.entity_id) }
						} else {
							return state
						}
					})
				return Promise.resolve(resolvedData)
			})


		})

	}

	/** The domains that entities exist for, such as light or sensor. Not every loaded component has entities. */
	async get_entity_domains(): Promise<string[]> {
		const states = await this.get_states()
		const entities = await this.get_all_entities()
		const domains = [...states, ...entities].map(item => entityDomain(item.entity_id)).filter(Boolean)
		return [...new Set(domains)].sort()
	}

	get_system_config(): Promise<Config> {
		return this.send_with_single_response('get_config', (data: any) => {
			return Promise.resolve(data as Config)
		})
	}

	get_all_devices(): Promise<Device[]> {
		return this.send_with_single_response('config/device_registry/list', (data: any) => {
			return Promise.resolve(asList<Device>(data))
		})
	}

	get_device(deviceId: string): Promise<Device | undefined> {
		return this.get_all_devices().then(devices => devices.find(device => device.id === deviceId))
	}

	get_devices_by_area(areaId?: string): Promise<Device[]> {
		const area = areaId?.trim();
		return this.get_all_devices().then(devices => devices.filter(device => !area || device.area_id === area))
	}

	get_categories(scope: string): Promise<any[]> {
		return this.send_with_single_response('config/category_registry/list', (data: any) => {
			return Promise.resolve(asList<any>(data))
		}, { scope: scope })
	}

	get_areas(): Promise<Area[]> {
		return this.send_with_single_response('config/area_registry/list', (data: any) => {
			return Promise.resolve(asList<Area>(data))
		})
	}

	get_triggers_for_device(deviceId: string): Promise<Trigger[]> {
		return this.send_with_single_response('device_automation/trigger/list', (data: any) => {
			return Promise.resolve(asList<Trigger>(data))
		}, { device_id: deviceId })
	}

	subscribe_trigger_mapped(triggers: Trigger[], onEvent: (event: any) => void): Promise<void> {
		return this.subscribe_generic('subscribe_trigger', { trigger: triggers }, onEvent)
	}

	/** Subscribes to all the given device triggers, or throws a ConfigurationError and subscribes to none. */
	async subscribe_trigger(device_id: string, trigger: string | string[], onEvent: (event: any) => void): Promise<void> {
		// An expression can supply a single ID as text, and text.includes() would match parts of it.
		const wanted = (Array.isArray(trigger) ? trigger : [trigger])
			.map(id => String(id ?? ''))
			.filter(id => id.trim());
		if (wanted.length === 0) {
			throw new ConfigurationError('No device trigger is selected');
		}

		const triggers = await this.get_triggers_for_device(device_id);
		const listed = new Set(triggers.map(triggerId));
		const missing = wanted.filter(id => !listed.has(id));
		if (missing.length > 0) {
			throw new ConfigurationError(`Device trigger not found on device "${device_id}": ${missing.join(', ')}`);
		}

		return this.subscribe_trigger_mapped(triggers.filter(t => wanted.includes(triggerId(t))), onEvent);
	}

	async subscribe_generic(type: string, params: any, onEvent: (event: any) => void): Promise<void> {
		const connection = this.connection;
		await connection.ready;
		await connection.subscribe(type, params, onEvent);
	}

	subscribe_events(type: string, onEvent: (event: any) => void): Promise<void> {
		return this.subscribe_generic("subscribe_events", { event_type: type }, onEvent)
	}

	call_service(domain: string, service: string, attributes: any, response: boolean): Promise<any> {

		return this.send_with_single_response('call_service', (data: any) => {
			return Promise.resolve(data)
		}, {
			domain: domain,
			service: service,
			service_data: attributes,
			return_response: response
		})
	}

	get_service_action(domain: string, service: string): Promise<ServiceAction | undefined> {
		return this.get_service_actions(domain).then(calls => {
			const call = calls.find(c => c.id == service);
			return Promise.resolve(call);
		});
	}

	get_service_actions(domain?: string): Promise<ServiceAction[]> {
		const services = this.send_with_single_response("get_services", (services: any) => {
			const options: any[] = [];
			for (let k in services) {
				if (!domain || domain.trim() === '' || k == domain) {

					for (let s in services[k]) {
						const serviceDef = services[k][s]
						serviceDef['id'] = s
						serviceDef['domain'] = k
						options.push(serviceDef)
					}
				}
			}

			return Promise.resolve(options)
		})



		return services
	}


	send_with_response<T>(type: string, mapping: (data: any) => Promise<T>, params?: any): Promise<T> {
		return this.send_with_single_response(type, mapping, params)
	}

	private async send_with_single_response<T>(type: string, mapping: (data: any) => Promise<T>, params?: any): Promise<T> {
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
