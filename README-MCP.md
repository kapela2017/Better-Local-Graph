# Better Local Graph — Embedded MCP Server

## Installation
1. Install the release assets `main.js`, `manifest.json` and `styles.css` in `<vault>/.obsidian/plugins/better-local-graph/` (the local deploy script also copies development sources when present). The gateway is embedded in `main.js`.
2. Reload Obsidian or disable/enable the plugin.
3. Console (Ctrl+Shift+I): the vault logs its internal port (`27126+`) and its registration with the gateway at `http://127.0.0.1:27125/mcp`.

## Configuration (data.json)
- `mcpEnabled`: true/false
- `mcpPort`: public gateway port, 27125 by default
- `mcpToken`: internal per-vault Bearer token (auto-generated; not the token copied to agents)

Each open vault automatically starts its internal server on the first free port after `mcpPort` and registers with the persistent local gateway. The plugin launches that gateway with the system `node` executable found on `PATH` (or `BLG_GATEWAY_NODE`); it must never launch it as an Obsidian document. Closing a vault unregisters it; a crashed instance expires by heartbeat TTL. The gateway can answer `vaultCount: 0` when no vaults remain.

## Registering agents

Use the plugin command **Better Local Graph: Copy agent MCP prompt**. It copies the current gateway URL/token and the complete tool instructions.

### Claude Code
```bash
claude mcp add --transport http blg http://127.0.0.1:27125/mcp \
  --header "Authorization: Bearer <gateway-token>"
```

### OpenCode (opencode.json)
```json
"mcp": { "blg": { "type": "remote", "url": "http://127.0.0.1:27125/mcp",
  "headers": { "Authorization": "Bearer <gateway-token>" } } }
```

### Gemini CLI (~/.gemini/settings.json) — uses httpUrl, not url
```json
"mcpServers": { "blg": { "httpUrl": "http://127.0.0.1:27125/mcp",
  "headers": { "Authorization": "Bearer <gateway-token>" } } }
```

### Hermes (WSL2)
WSL2 `127.0.0.1` does not point to Windows. Enable `networkingMode=mirrored` in `.wslconfig` or use the host IP: `ip route show | grep default`.

## Exposed tools
| Tool | Function |
|---|---|
| blg_list_vaults | Live count and identity of registered vaults (`id`, name, path). Gateway-owned; never exposes tokens |
| blg_list_tags | Vault tags with count (optional prefix filter) |
| blg_get_tag_graph | Nodes + edges + orphans for a tag/subtag |
| blg_sew | Sew parent→children (identical to plugin format) |
| blg_open_tag_view | Opens tag view in Obsidian UI |
| blg_exit_tag_view | Returns to local view |
| blg_get_note | Frontmatter, tags, links, backlinks, sewing, optional content |
| blg_search_notes | File name search |
| blg_search_content | Deterministic full-text search inside note bodies (no permanent index). Modes: `tokens`, `phrase`, `regex`; `scope:"view"` scans only the current plugin view/pinboard |
| blg_get_current_view | Current local/tag/sewing/pinboard view |
| blg_get_active_note_relations | Active note outgoing wikilinks/sewing |
| blg_pin_board | Read/manipulate the pinned-note board (`get/open/close/pin/unpin/focus/fit`) |

All vault tools accept `vault` (`id` or exact path). With one active vault it is optional; with several it is required so writes cannot target the wrong vault.

## Maintenance
The server is injected into `main.js` from `blg-mcp-server.js`, and `scripts/build.mjs` embeds the `blg-mcp-gateway.js` source inside that block so the gateway runs as a detached `node -` process without a separate plugin file. If you regenerate `main.js`, run `npm run build` so the server and embedded gateway are up to date.

## Quick test
```bash
curl -s http://127.0.0.1:27125/mcp \
  -H "Authorization: Bearer <gateway-token>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"blg_list_vaults","arguments":{}}}'
```
