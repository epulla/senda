# Senda Privacy

Senda sends no data outside your machine except to the local Senda server on `127.0.0.1`, which your AI client runs. Page content read by the AI is sent by that client to your chosen AI provider. Screenshots the AI asks for are sent the same way; password, card and one-time-code fields are blurred first, and the agent tab is shown for a moment while it is captured. Senda stores its pairing token, random browser id, the browser name you choose, installed adapters, and adapter drafts in extension local storage; the id and name are sent only to the local server. Recipes stay on the device.

When you ask your AI app to connect Senda, it gets the pairing code from the local server and shows it to you, so your AI provider sees that code too. The code only lets the extension talk to the local server on `127.0.0.1`.

The local server (`senda-mcp.mjs`, not the Claude Desktop bundle) checks `github.com/epulla/senda/releases` at most once a day for a newer version and, if one is found, downloads it and installs it only if its signature checks out. It sends nothing else; GitHub sees your IP address, like any download. Turn it off with the side panel setting "Update the Senda server automatically" (the extension sends that choice only to the local server) or by starting the server with `SENDA_NO_UPDATE=1`.

When the user or AI asks to import a site shortcut recipe by URL, Senda fetches that URL only.

Files you add in the side panel (Files) are copied into the extension's IndexedDB on your device. Your AI sees only their names, types and sizes. Their contents go only to the page your AI attaches them to (after your approval when Senda asks), and only if that page is still on the same site; Senda then deletes its copy. Files you remove, and any not attached within 24 hours, are deleted.

Approval cards, visited hosts, tabs opened by Senda, names of the other browsers connected to the same server, the Senda app version, taint source, suspected-injection source, panic timestamp and which frame (iframe) of a page each element reference from the last page read belongs to use session storage; approval preferences, the auto-update choice, appearance (light or dark), language (English or Spanish), the last setup page tab and activity history use local storage.

## Permissions

- **tabs**: find and select browser tabs.
- **scripting**: read and interact with pages when requested.
- **storage**: store the local pairing token.
- **alarms**: schedule local keepalive checks and delete picked files after 24 hours.
- **tabGroups** (Chromium only): keep the tabs your AI uses in one "🤖 MCP" group.
- **sidePanel** (Chromium only): show your adapters and approval requests in the side panel.
- **All websites**: access pages only to provide browser capabilities requested by your AI.
