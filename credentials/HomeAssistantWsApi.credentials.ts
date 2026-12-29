import { ICredentialType, Icon, INodeProperties } from 'n8n-workflow';

export class HomeAssistantWsApi implements ICredentialType {
	name = 'homeAssistantWsApi';
	displayName = 'HomeAssistant WS API';
	// The icon of the nodes. The build copies it to the same place under dist.
	icon: Icon = 'file:../nodes/HomeAssistantWS/homeAssistantWs.svg';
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
			// ws matches the default host below, which is Home Assistant's own unencrypted port. It is also
			// what credentials used before this setting existed, and n8n gives those the default.
			default: 'ws',
			description:
				'Use wss when Home Assistant is reached over HTTPS, for example through a reverse proxy',
		},
		{
			displayName: 'Ignore SSL Issues (Insecure)',
			name: 'allowUnauthorizedCerts',
			type: 'boolean',
			displayOptions: {
				show: {
					protocol: ['wss'],
				},
			},
			default: false,
			description:
				'Whether to connect even if the certificate of Home Assistant cannot be verified, as with a self-signed one. The connection is then encrypted, but not proven to reach your Home Assistant.',
		},
		{
			displayName: 'Host',
			name: 'host',
			type: 'string',
			default: 'homeassistant.local:8123',
			placeholder: 'homeassistant.local:8123',
			description:
				'Host name and port, without http://. A path is only needed behind a reverse proxy that serves Home Assistant under one.',
		},
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			description: 'A long-lived access token from your Home Assistant user profile',
		},
		{
			displayName: 'Reconnect Delay (Seconds)',
			name: 'reconnectDelay',
			type: 'number',
			typeOptions: {
				minValue: 1,
			},
			default: 5,
			description:
				'How long triggers wait between attempts to reconnect to Home Assistant. They keep trying until it is back.',
		},
		{
			displayName: 'Request Timeout (Seconds)',
			name: 'requestTimeout',
			type: 'number',
			typeOptions: {
				minValue: 1,
			},
			default: 30,
			description:
				'How long actions and editor dropdowns wait for Home Assistant to answer. Increase it if you call scripts or services that take longer to finish.',
		},
	];
	documentationUrl = 'https://developers.home-assistant.io/docs/api/websocket';
}
