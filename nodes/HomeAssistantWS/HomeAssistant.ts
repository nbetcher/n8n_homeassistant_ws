import { EventEmitter } from 'events';
import { CredentialInformation, Logger } from "n8n-workflow";


import { Area } from "./model/Area";
import { Config } from "./model/Config";
import { Device } from "./model/Device";
import { Entity } from "./model/Entity";
import { State } from "./model/State";
import { Trigger } from "./model/Trigger";
import { AuthenticationError, SocketConnection } from "./SocketConnection";


import { ServiceAction } from "./model/ServiceAction";

interface HomeAssistantOptions {
	/** Seconds between attempts to reconnect. Without it, a lost connection is not restored. */
	reconnectDelay?: unknown;
	/** Seconds to wait for the result of a command. */
	requestTimeout?: unknown;
}

/** Credentials saved before a setting existed do not have it, and n8n does not enforce its minimum. */
function toMilliseconds(seconds: unknown, defaultSeconds: number): number {
	return Math.max(1, Number(seconds) || defaultSeconds) * 1000;
}

/**
 * A client for Home Assistant.
 *
 * Emits 'connected' whenever a connection is ready, including the first one, and 'rejected' when Home
 * Assistant does not accept the API key, which ends the attempts to reconnect.
 */
export class HomeAssistant extends EventEmitter {

	private connection: SocketConnection;
	private readonly requestTimeout: number;
	private reconnectTimer?: NodeJS.Timeout;
	private stopped = false;

	constructor(
		private protocol: CredentialInformation,
		private host: CredentialInformation,
		private apiKey: CredentialInformation,
		private logger: Logger,
		private options: HomeAssistantOptions = {},
	) {
		super();
		this.requestTimeout = toMilliseconds(options.requestTimeout, 30);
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
		const url = this.protocol + '://' + this.host + '/api/websocket';
		const connection = new SocketConnection(url, String(this.apiKey), this.logger);
		connection.ready.then(() => this.emit('connected'), () => {});
		void connection.closed.then(reason => this.onClosed(reason));
		return connection;
	}

	private onClosed(reason: Error): void {
		if (this.stopped || this.options.reconnectDelay === undefined) {
			return;
		}
		if (reason instanceof AuthenticationError) {
			// Repeating this could make Home Assistant ban our address
			this.stopped = true;
			this.logger.error(reason.message);
			this.emit('rejected', reason);
			return;
		}
		const delay = toMilliseconds(this.options.reconnectDelay, 5);
		this.logger.warn(`${reason.message}. Reconnecting in ${delay / 1000} s`);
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
			return Promise.resolve(data as any[])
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


		return this.get_all_devices().then(devices => {

			return this.send_with_single_response('config/entity_registry/list', (data: any) => {
				const result = (data as any[])
					.map(item => {
						const entity = Entity.fromJSON(item)
						const device = devices.find(d => d.id === entity.device_id);
						entity.device = device;
						return entity;
					})
					.filter(item => {
						const inArea = !areaId || areaId.trim() === '' || item.area_id === areaId || item.device?.area_id === areaId;
						const inType = !entityType || entityType.trim() === '' || item.entity_type === entityType;

						const inDevice = !deviceId || deviceId.trim() === '' || item.device_id === deviceId;

						return inArea && inType && inDevice;
					})

				return Promise.resolve(result)
			})
		})
	}

	resolve_state(state: State, entities: Entity[]): State {
		const entity = entities.find(e => e.entity_id === state.entity_id);

		state.entity = entity;
		return state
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
				const resolvedData = (data as any[])
					.map(item => State.fromJSON(item))
					.map(item => {
						if (resolve) {
							return this.resolve_state(item, entities)
						} else {
							return item
						}
					})
				return Promise.resolve(resolvedData)
			})


		})

	}

	get_components(): Promise<any[]> {
		return this.get_system_config().then(config => config.components)
	}

	get_system_config(): Promise<Config> {
		return this.send_with_single_response('get_config', (data: any) => {
			return Promise.resolve(Config.fromJSON(data))
		})
	}

	get_all_devices(): Promise<Device[]> {
		return this.send_with_single_response('config/device_registry/list', (data: any) => {
			return Promise.resolve((data as any[])
				.map(item => Device.fromJSON(item)))
		})
	}

	get_device(deviceId: string): Promise<Device | undefined> {
		return this.get_all_devices().then(devices => devices.find(device => device.id === deviceId))
	}

	get_devices_by_area(areaId?: string): Promise<Device[]> {
		return this.get_all_devices().then(devices => devices.filter(device => !areaId || areaId.trim() === '' || device.area_id === areaId))
	}

	get_categories(scope: string): Promise<any[]> {
		return this.send_with_single_response('config/category_registry/list', (data: any) => {
			return Promise.resolve(data)
		}, { scope: scope })
	}

	get_areas(): Promise<Area[]> {
		return this.send_with_single_response('config/area_registry/list', (data: any) => {
			return Promise.resolve((data as any[])
				.map(item => Area.fromJSON(item)))
		})
	}

	get_triggers_for_device(deviceId: string): Promise<Trigger[]> {
		return this.send_with_single_response('device_automation/trigger/list', (data: any) => {
			return Promise.resolve((data as any[])
				.map(item => Trigger.fromJSON(item)))
		}, { device_id: deviceId })
	}

	subscribe_trigger_mapped(triggers: Trigger[], onEvent: (event: any) => void): Promise<void> {
		return this.subscribe_generic('subscribe_trigger', { trigger: triggers }, onEvent)
	}

	async subscribe_trigger(device_id: string, trigger: string[], onEvent: (event: any) => void): Promise<void> {
		const triggers = await this.get_triggers_for_device(device_id)


		const triggerArray = triggers.filter((t: Trigger) => trigger.includes(t.getId()));


		if (triggerArray.length <= 0) {
			throw new Error("trigger not found")
		} else {
			return this.subscribe_trigger_mapped(triggerArray, onEvent)
		}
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
