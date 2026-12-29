// The fake house as a server of its own, for trying the nodes in an n8n by hand:
//   node test-support/fakeHomeAssistantServer.js [port]        (the default port is 8123)
// Every command it receives is printed as one line of JSON. It reports a state change of
// sensor.reader, and fires its device triggers, every FAKE_HA_EVENT_MS milliseconds (default 1000).
const { startFakeHouse } = require('./fakeHouse');

async function main() {
	const ha = await startFakeHouse({
		port: Number(process.argv[2] ?? 8123),
		onCommand: (command) => console.log(JSON.stringify(command)),
	});
	setInterval(() => ha.fireSamples(), Number(process.env.FAKE_HA_EVENT_MS ?? 1000));
	console.error(`Fake Home Assistant listens on ws://127.0.0.1:${ha.port}/api/websocket`);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
