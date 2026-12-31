# n8n-nodes-ha-websockets

This is an n8n community node. It lets you use the Home Assistant Websocket API in your n8n workflows.

Forked from [Simiil/n8n_homeassistant_ws](https://github.com/Simiil/n8n_homeassistant_ws).

Home Assistant is an open source Smart Home Automation Platform.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/reference/license/) workflow automation platform.

[Installation](#installation)  
[Operations](#operations)  
[Credentials](#credentials)  
[Compatibility](#compatibility)  
[Resources](#resources)  
[Version history](#version-history)  

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation. The package name is `n8n-nodes-ha-websockets`.

This package is not verified by n8n. n8n 3 only installs and loads verified packages by default, so set `N8N_UNVERIFIED_PACKAGES_ENABLED=true` on your n8n instance. n8n 2 allows unverified packages unless that variable is `false`.

## Coming from n8n-nodes-homeassistantws

This package is a fork of [n8n-nodes-homeassistantws](https://github.com/Simiil/n8n_homeassistant_ws). n8n stores every node of a workflow under the name of its package, so workflows saved with that package do not find their nodes in this one: they fail with "Unrecognized node type". This package also stores a few parameters under clearer names. `scripts/migrate-workflows.js` in the repository changes both in exported workflows. The credential is the same. The script needs Node.js 18 or later and nothing else.

1. Export your workflows: `n8n export:workflow --backup --output=ha-migration/`. Keep a second copy of that folder as your backup.
2. See what would change, then change it. This only touches the exported files:

   ```
   node migrate-workflows.js ha-migration/
   node migrate-workflows.js ha-migration/ --write
   ```

   A copy of every changed file is kept beside it, with `.bak` added. The export holds a workflow as the editor shows it. If an active workflow has edits that were not published, the script prints a command that exports its live version too. Run that command, then run the script again.
3. In n8n, uninstall `n8n-nodes-homeassistantws` and install this package. Both define the same credential type, so do not keep both. Saved credentials are of that type and need no change. Then **restart n8n**, with its workers if it has any, and check that the nodes panel shows the new nodes. From here until the end of step 4, workflows with the old nodes do not run, and n8n logs "Unrecognized node type" for them.
4. Run the commands that the script printed. They import the changed workflows, each replacing the one with the same ID, and publish those that were active. Import only the changed files: n8n deactivates every workflow that it imports.
5. Check that the workflows run. Older versions of n8n start published workflows only after another restart.

Do not publish before step 3 is done. A running n8n tries to start a published workflow at once, and without the new nodes that fails with "Unrecognized node type". If that happened, import and publish the workflow again after the restart.

Uninstall the old package in the editor, under **Settings > Community nodes**. The command `n8n community-node --uninstall` also runs `npm prune`, which removes every package that `~/.n8n/nodes/package.json` does not list, such as one that was copied there by hand.

What the script changes in a node:

| Node | In n8n-nodes-homeassistantws | In this package |
|---|---|---|
| All | `n8n-nodes-homeassistantws.…` | `n8n-nodes-ha-websockets.…` |
| Trigger | `resource` | `event` |
| Generic and Generic Trigger | `specifyBody`, `bodyParameters`, `jsonBody` | `specifyParameters`, `commandParameters`, `jsonParameters` |
| Any value entered with **By ID** | mode `name` | mode `id` |

The script points out expressions and Code nodes that read one of these parameters, as far as it recognises them, and does not change them. It also points out workflows that a node holds as text. The IDs of device triggers now contain the domain. Saved ones keep working and are not changed. If two triggers of a device differ only by domain, a saved ID stands for both, as before: remove the saved one and select the one you want.

With n8n in Docker, run the `n8n` commands inside the container. If you run the script outside it, change the paths in the commands to where the container sees the files. [Version history](#version-history) lists what behaves differently from the original package.

## Comparison to the core Home Assistant nodes

n8n comes with built-in Home Assistant nodes that use the REST API. This community node uses the WebSocket API, which provides significant advantages:

| Feature | Core Home Assistant Nodes | Home Assistant WS Node |
|---------|--------------------------|------------------------|
| **API Protocol** | REST API | WebSocket API |
| **Real-time Events** | ❌ Not Available | ✅ Real-time state changes |
| **State Triggers** | ❌ Not available | ✅ State change triggers |
| **Trigger Triggers** | ❌ Not available | ✅ Device trigger events |
| **Areas** | ❌ Not available | ✅ List and filter by areas |
| **Devices** | ❌ Not available | ✅ List and filter by devices |
| **Entities** | ✅ Basic operations | ✅ Filter by type, area and device |
| **States** | ✅ Get/Set states | ✅ Get states |
| **Service Actions** | ✅ Execute services | ✅ Execute services with dynamic options |
| **Logbook** | ✅ Access to logbook entries | ✅ Access to logbook entries |
| **Categories** | ❌ Not available | ✅ List categories by scope |
| **Camera** | ✅ Available | ❌ Not available |

### Key Advantages of WebSocket API

- **Event-driven workflows**: Trigger workflows based on state changes or device events
- **More comprehensive API access**: Access to areas, devices, logbook, and advanced filtering
- **Generic Nodes**: access to all other websocket commands and subscriptions, including those from additional Home Assistant Plugins


## Operations

### Available Nodes

This package provides several nodes for different Home Assistant operations:

#### 1. **Home Assistant WS** (Main Node)
The primary node for interacting with Home Assistant via WebSocket API.

**Resources and Operations:**
- **Area**
  - `list` - Get all areas
- **Category** 
  - `list` - Get categories by scope. The scope is required, for example `automation`.
- **Config**
  - `get` - Get the Home Assistant configuration
- **Device**
  - `list` - Get devices (optionally filtered by area)
- **Entity**
  - `list` - Get entities (with filtering by entity type, area, or device)
- **State**
  - `list` - Get states (with filtering by entity type, entity ID, or area)
- **Service Action**
  - `list` - Get available services
  - `execute` - Execute service calls with parameters. A service that acts on a target accepts an entity, device, area, floor or label. Several IDs can be given separated by commas.
- **Logbook**
  - `read` - Read logbook entries (with time range, device, and entity filtering). A time without a zone is read in the time zone of the workflow.

The filters take IDs, such as the area ID `living_room`, not display names. Pick from the list, or switch to **By ID**. The entity type is the part of an entity ID before the dot, such as `sensor`.

The Logbook device and entity filters are lists without a **By ID** mode. Use an expression to supply IDs there.

When **Continue On Fail** is enabled in the node settings, an input item that fails produces an item with the error message and, if Home Assistant sent one, its error `code`, and the remaining items are still processed.

**Output:** Results are what Home Assistant returned. Nothing is added or filled in, with three exceptions: entities also carry `entity_type`, `entity_name_id` and, when it is known, their `device`; states carry `entity` when **Resolve Entities** is on and the entity is in the registry; service actions carry `id` and `domain`. A value Home Assistant sent as `null` stays `null`.

#### 2. **Home Assistant WS Trigger** (Trigger Node)
Triggers workflows based on Home Assistant events.

**Event Types:**
- **State Changed** - Trigger when entity states change
- **Trigger Fired** - Trigger when device triggers fire

A device trigger can take settings on top of the selection: a sensor trigger, for example, fires above or below a threshold, and Home Assistant refuses it without one. Add them under **Trigger Settings**, which lists what the selected triggers take. Each setting is given to the triggers that take it.

Each State Changed trigger receives every state change from Home Assistant and filters in n8n. Leave **Entity** empty only if you want them all. Events that occur while the connection is down are not delivered later.

#### 3. **Home Assistant Generic WS** (Generic Node)
Provides access to any WebSocket command not covered by the main node.

**Features:**
- Execute any WebSocket command type
- Support for parameters via key-value pairs or JSON
- Optional response handling
- Dynamic parameter support

Each object in a response becomes an output item. Scalar and null results appear under `result`. When a node processes several inputs, it sends all results to the same output and links each result to its input.

Values entered as key-value pairs are sent as text. Use an expression or JSON for numbers, booleans, lists and objects.

With **Wait for Result** off, the node returns no items and does not report a refused command.

#### 4. **Home Assistant Generic WS Trigger** (Generic Trigger Node)
Subscribe to any WebSocket event type not covered by the main trigger node.

**Features:**
- Subscribe to any event type
- Support for parameters via key-value pairs or JSON
- Real-time event streaming

For both generic nodes, set the command in **Type**. Supply parameters as key-value pairs or a JSON object. The top-level keys `type` and `id` are reserved for the command and its request ID.

Both action nodes are marked as usable as tools by an AI agent. Older n8n versions only offer community nodes as tools when `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE` is set to `true`. The generic node passes any command to Home Assistant with the full rights of the API key. Give an agent the Home Assistant WS node unless it needs more.

## Credentials

See the [Home Assistant credential guide](https://docs.n8n.io/integrations/builtin/credentials/homeassistant/) for how to create the API key (a long-lived access token).

**Trigger Fired** needs the token of a user with administrator rights: Home Assistant lets only administrators subscribe to device triggers. Blanks and line breaks around a pasted key are ignored.

- **Protocol**: `ws` for a plain connection, which is what Home Assistant offers on port 8123, or `wss` when it is reached over HTTPS, for example through a reverse proxy.
- **Ignore SSL Issues**: only with `wss`. Accepts a certificate that cannot be verified, such as a self-signed one or one from a private certificate authority. Leave it off unless you need it: with it on, the connection is encrypted but not proven to reach your Home Assistant. A certificate from your own certificate authority is better handed to n8n with the `NODE_EXTRA_CA_CERTS` environment variable, which keeps the check. A trigger whose certificate is refused when its workflow is activated fails the activation and says so.
- **Host**: host name and port, such as `homeassistant.local:8123`. Do not include `http://`, a user name, a password or a query. A path is only needed behind a reverse proxy that serves Home Assistant under one. A host that cannot be used is reported as an error and not retried.

Configure the final WebSocket host and protocol directly. The nodes refuse redirects to keep your API key on the configured server. If a proxy returns HTTP 401 or 403, triggers report the access failure to n8n and stop reconnecting. Triggers also stop and report when Home Assistant refuses the subscription, or when a selected device trigger is missing at the time they connect or reconnect.

Two more settings control how the nodes deal with an unavailable Home Assistant:

- **Reconnect Delay** (default 5 seconds): how long triggers wait between attempts to reconnect. They keep trying until Home Assistant is back, also when the workflow was activated while it was down.
- **Request Timeout** (default 30 seconds): how long actions and editor dropdowns wait for an answer. If there is none, or the connection is lost, the node fails with an error. Actions are not repeated automatically, because Home Assistant may already have carried them out. Increase the timeout if you call scripts or services that take longer to finish. Connecting has its own fixed limits: 10 seconds to open the connection and 45 seconds for Home Assistant to finish starting. If it was still starting, the nodes then wait 10 more seconds for its integrations.

Active workflows use changed settings after they are activated again, or after n8n restarts.


## Compatibility

Tested with Node 22 and 24 and the n8n-workflow version in `package-lock.json`. On every push, the packed package also runs in the current n8n release against a fake Home Assistant: an action workflow, the three kinds of trigger, the editor's lists and the credential test. Node 22 is the oldest version this package supports.

## Development

```
npm ci
npm test                # builds, then runs the tests
npm run format:check    # Prettier
npm run lint
```

To run the package in a real n8n, pack it and point the smoke script at an n8n. It uses ports 5678 and 18123.

```
npm run build && npm pack
node test-support/smoke/run.js --docker             # n8n from its Docker image
node test-support/smoke/run.js --n8n path/to/n8n    # an n8n installed from npm
```

`node test-support/fakeHomeAssistantServer.js` starts the same fake Home Assistant alone, on port 8123, for trying the nodes by hand. Any API key is accepted.

## Resources

* [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
* [Home Assistant Websocket API](https://developers.home-assistant.io/docs/api/websocket)

## Version history
* 1.1.0
  * First release of this fork, under the package name `n8n-nodes-ha-websockets`.
  * Triggers stay connected when Home Assistant restarts, and keep trying while it is down. See [Credentials](#credentials) for the new Reconnect Delay and Request Timeout settings.
  * A node with several input items sends all results to its one output, each linked to its input item. Before, only the results of the first item reached the next node. Use **Execute Once** in the node settings if you want the result a single time.
  * The Protocol setting now defaults to `ws`, which matches the default host and what credentials used before the setting existed. Choose `wss` for HTTPS.
  * Service fields: lists and objects from expressions are accepted, colours are lists, select fields understand labelled options, and a service can target devices, areas, floors and labels as well as entities. The target entity is no longer a required field, so add the kind of target you need.
  * The Entity Type list shows the domains that have entities, not every loaded component.
  * Device triggers of integrations that add their own keys, such as Z-Wave JS, can be subscribed.
  * Continue On Fail is supported, and errors name the input item.
  * Results keep fields this package does not know, such as ones added by a newer Home Assistant.
  * Values pass through unchanged. A missing or `null` value is no longer replaced by an empty one.
  * When Continue On Fail is on, failed items carry Home Assistant's error `code`, if it sent one.
  * A device trigger that is missing when the trigger connects or reconnects stops it with an error naming it.
  * A blank Category Scope is an error.
  * Editor dropdowns honour Request Timeout.
  * Listing areas, devices, entities or states, and reading the config, asks Home Assistant once per execution, not once per input item. With Continue On Fail on, a failed request gives every item the same error.
  * Map Automatically is switched off for the service field mapper. This node never read it.
  * An active trigger keeps retrying when Home Assistant refuses a command during connection setup, or the setup fails unexpectedly, and does not repeat the same warning on every attempt. Before, activation failed.
  * Device triggers can take settings, such as the threshold of a sensor trigger, under Trigger Settings. Before, a sensor trigger could be selected and never activated.
  * Parameters with misleading internal names are renamed. See [Coming from n8n-nodes-homeassistantws](#coming-from-n8n-nodes-homeassistantws).
  * Two device triggers that differ only by domain can be selected separately. Before, selecting one subscribed to both.
  * A list, object or number typed into a service field that takes one is sent as such. Before, it was sent as text unless it came from an expression. A field whose expression gives nothing is left out. A field that takes a list no longer accepts a single value that is not in a list.
  * IDs are used without the blanks around them. A target field that is left blank is not sent.
  * A logbook device or entity filter accepts a single ID, or several separated by commas, from an expression.
  * Listing service actions asks Home Assistant once per execution.
  * The generic trigger emits each entry of a list event as its own item, and a plain value under `result`.
  * The API key is used without the blanks around it. A missing key is an error and is not tried on Home Assistant.
  * The error about a Host that cannot be used no longer repeats it.
  * A logbook time that does not exist, such as February 30, is refused by Home Assistant. Before, it was moved to another date.
  * Entity lists offer entities that have no registry entry. Lists accept a value that is not in them.
  * Waiting for Home Assistant to finish starting works with the token of a user who is not an administrator.
  * The credential can accept a certificate that cannot be verified (Ignore SSL Issues), and the error about such a certificate says so.
* 1.0.6: Secure WebSockets (`wss`)
* 1.0.0: Initial Release

