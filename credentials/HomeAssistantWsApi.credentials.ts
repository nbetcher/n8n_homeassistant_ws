import {
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';


export class HomeAssistantWsApi implements ICredentialType {
	name = 'homeAssistantWsApi';
	displayName = 'HomeAssistant WS API';
	properties: INodeProperties[] = [
		{
			displayName: 'Protocol',
			name: 'protocol',
			type: 'options',
			options: [
				{
					name: 'wss:// (Secure)',
					value: 'wss',
				},
				{
					name: 'ws:// (Unsecure)',
					value: 'ws',
				},
			],
			default: 'wss',
		},
		{
			displayName: 'Host',
			name: 'host',
			type: 'string',
			default: 'homeassistant.local:8123',
		},
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
		},
		{
			displayName: 'Reconnect Delay (Seconds)',
			name: 'reconnectDelay',
			type: 'number',
			typeOptions: {
				minValue: 1,
			},
			default: 5,
			description: 'How long triggers wait between attempts to reconnect to Home Assistant. They keep trying until it is back.',
		},
		{
			displayName: 'Request Timeout (Seconds)',
			name: 'requestTimeout',
			type: 'number',
			typeOptions: {
				minValue: 1,
			},
			default: 30,
			description: 'How long actions wait for Home Assistant to answer. Increase it if you call scripts or services that take longer to finish.',
		},
	];
	documentationUrl = 'https://developers.home-assistant.io/docs/api/websocket';
}
