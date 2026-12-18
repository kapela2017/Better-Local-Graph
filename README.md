# Better Local Graph

![GitHub stars](https://img.shields.io/github/stars/kapela2017/Better-Local-Graph?style=social)
![GitHub release](https://img.shields.io/github/v/release/kapela2017/Better-Local-Graph)
![License](https://img.shields.io/github/license/kapela2017/Better-Local-Graph)

[![Click to watch demo — Better Local Graph in action](assets/Preview.png)](assets/0805.mp4)

**Better Local Graph** is an Obsidian plugin that transforms the local graph into a **live project context for you and your AI agents**. It goes beyond visualization: it lets you define meaningful parent-child relationships between notes through a visual **Sewing** session, bookmark nodes for quick access, and cross-reference tags from the tag panel. The embedded **MCP server** exposes your note graph to external AI agents (Claude Code, OpenCode, Gemini, etc.), giving them precise context about what you're working on — **your agent will never search your entire vault again, saving tokens and providing direct context on what you're currently viewing**.

No more generic graphs. Your agent knows your current project structure because you built it, note by note, through the `sewing` property.

## Features

**Local Graph** — See the connections of your active note at a glance. Nodes show Lucide icons, edges have direction arrows, and colors reflect how recently notes were modified (subtle pulse animation for fresh content). Right-click any node to bookmark it and access it later from any note via the **Coser A** command.

**Sewing (`sewing` property)** — The core relationship system. Create **parent-child** links between notes through a visual session or the command palette:

> **Example**: You're working on a project called "Apolo". You sew `Apolo` as parent and add `Diseño`, `Backend`, `API Docs` as children. The plugin writes `sewing: [Diseño, Backend, API Docs]` in `Apolo`'s frontmatter and assigns each child a tag like `apolo/sewing/diseno`. Now your AI agent, querying via MCP, instantly knows the scope of "Apolo" — it doesn't need to scan the whole vault.

> **Cross-tag relationships**: From the tag panel, you can select nodes from different tag branches and sew them together, creating relationships that cut across your classification system — a note tagged `ia/agentes` can be parent to one tagged `backend/api`, bridging silos.

**Bookmarks** — Right-click any node in the graph to **bookmark** it (adds it to the bookmark selection panel). Then, from any other note, run the command **"Coser A"** (Sew To) to quickly relate the active note to your bookmarked nodes — seamless, no hunting.

**Tag Overview** — Switch to tag mode and filter the whole vault by a tag or subtag. The fcose layout arranges nodes in a clustered, readable graph. Age-based coloring and pulse make old vs new content instantly visible. Select nodes and sew them across tags for cross-domain relationships.

**Tag mindmap** — Run the **Tag mindmap** command to open a markmap of any tag and its subtags in a modal. Branches fold, clicking a node opens the note at the exact tag line, and right-clicking a branch renames that tag across every note under it.

**Animated backgrounds** — Programmable canvas backgrounds: the plugin loads small JS snippets from the `backgrounds/` folder inside its own directory, with a picker and live preview in settings.

**AI Tooltips** — Hover over any node to see an AI-generated summary of that note. Bring Your Own Key (BYOK) — works with any OpenAI-compatible provider.

**MCP Server** — Local Streamable HTTP gateway on `127.0.0.1` so external AI agents can query and manipulate your graph in real time. Multiple open vaults receive internal ports automatically and are discovered through one stable gateway URL/token.

> **MCP usage example**: Your coding agent needs to know the context of your current feature. It calls `sewingTargets("Apolo.md")` via MCP and immediately gets `["Diseño", "Backend", "API Docs"]` — the exact scope. It can then call `getTagGraph("apolo")` to explore the full subtree, or `sew("Diseño.md", ["Mockups.md"])` to add a new child programmatically. Your agent works *with your structure*, not against it.

**Bilingual** — Full English & Spanish interface.

## Requirements

- Obsidian v1.4.11+
- Desktop only (uses canvas/graph rendering)
- Node.js available on the system `PATH` for the multi-vault MCP gateway (`BLG_GATEWAY_NODE` may point to an exact executable)
- Optional: OpenAI-compatible API key for AI tooltips

## Installation

### From GitHub Release

1. Go to [Releases](https://github.com/kapela2017/Better-Local-Graph/releases) and open the release for the version you want.
2. Download the three supported release assets: `main.js`, `manifest.json` and `styles.css`.
3. Create the folder `.obsidian/plugins/better-local-graph/` inside your vault and put the three files there.
4. Enable the plugin in **Settings → Community plugins**.

There is no zip: the release ships the three files separately, exactly as Obsidian expects them. The multi-vault MCP gateway source is included inside `main.js`; no auxiliary plugin file is needed.

### From Source (development)

This repository distributes the assembled bundle, not a TypeScript project. See [Build](#build) for how `main.js` is produced from the sources.

```bash
git clone --branch entrevista --single-branch https://github.com/kapela2017/Better-Local-Graph.git
cd Better-Local-Graph
npm ci
npm run check
npm test
```

### Tests

Requires Node.js with `node` on the system `PATH` (`BLG_GATEWAY_NODE` can point to an exact executable for the embedded gateway test). Tested on Node 22.x; there are no npm dependencies and no vault or `data.json` is needed.

```bash
npm run check   # byte-for-byte parity of main.js with the assembled sources
npm test        # 7 Node-only suites
```

## Configuration

Key settings in the plugin options tab:

| Setting | Description |
|---------|-------------|
| MCP Enabled | Enable the embedded MCP server for AI agent integration |
| MCP Port | Public gateway port (default: 27125); vaults use the next free ports automatically |
| MCP Token | Internal per-vault token (auto-generated); the copied agent prompt uses the gateway token |
| AI Provider | OpenAI-compatible endpoint for AI tooltips |
| UI Language | English or Spanish |

## MCP Server

The plugin includes a local multi-vault MCP gateway for AI agents. Each open vault starts an internal server on the first free port after 27125, registers with the gateway, and disappears from the registry when it closes.

**One click, done:** the plugin has a button in Settings called "MCP: copy agent prompt" (also available from the command palette Ctrl+P as "Copy agent MCP prompt"). It copies the full prompt with the stable gateway URL, token and tools to your clipboard. Paste into ChatGPT, Claude or Gemini, and you are ready. The prompt tells the agent to show **“Asimilando herramientas…”** on its first access and to call `blg_list_vaults` before selecting a vault.

If you prefer direct config for your coding agent (Claude Code, OpenCode, Cursor):

```json
{
  "mcpServers": {
    "better-local-graph": {
      "url": "http://localhost:27125/mcp",
      "headers": {
        "Authorization": "Bearer <your-token>"
      }
    }
  }
}
```

Available tools: `blg_list_vaults`, `blg_exit_tag_view`, `blg_get_active_note_relations`, `blg_get_current_view`, `blg_get_note`, `blg_get_tag_graph`, `blg_list_tags`, `blg_open_tag_view`, `blg_pin_board`, `blg_search_content`, `blg_search_notes`, `blg_sew`. Every vault tool accepts `vault` (id or exact path) when several vaults are open.

## Network use and privacy

- **Local MCP gateway:** the gateway and vault servers bind to `127.0.0.1` only, use token authentication, and are not exposed to the network. Vault tokens are exchanged only internally and are not returned by `blg_list_vaults`.
- **AI tooltips:** the note content is sent to the OpenAI-compatible endpoint configured by the user, using the user's own API key (BYOK).
- No telemetry, no background calls and no auto-update.

## Filesystem, shell and clipboard access

This plugin is desktop-only. Features that need Node.js APIs silently disable themselves when those APIs are unavailable.

- **Filesystem (`fs`):**
  - Animated backgrounds live in the plugin's own `backgrounds/` folder. The plugin lists, reads, writes and deletes `backgrounds/*.js` snippets, creates that folder if needed, and seeds three example snippets when it is empty.
  - The multi-vault MCP gateway shares its session through `os.tmpdir()/better-local-graph-mcp/gateway-session.json` (override with `BLG_GATEWAY_STATE_DIR`). The directory is created with mode `0700` and the file with mode `0600`; it contains the gateway port and local authentication secrets. The gateway process creates, replaces and removes this file, and the embedded MCP server reads it.
  - The plugin checks file existence for the optional `BLG_GATEWAY_NODE` executable.
  - Vault notes and plugin settings (`data.json`) are read and written through Obsidian's vault and plugin APIs, not through direct `fs` access.
- **Shell (`child_process`):** the plugin runs `node --version` to detect a system Node.js executable, and launches the embedded gateway with `node -` as a detached local process bound to `127.0.0.1`. The gateway source is written to the child's standard input. Both calls pass argument arrays without `shell: true` and without interpolating user commands.
- **Clipboard:** the clipboard is written only after an explicit user action — “Copy as tag”, copy path (`P` over a node), TaskNotes reconnect diagnostics, and “MCP: copy agent prompt” (Electron clipboard with a `navigator.clipboard` and manual-copy fallback). The MCP prompt includes the local gateway URL and token so it can be pasted into an AI agent.
- **Vault enumeration (`blg_search_content`):** each search calls Obsidian's `getMarkdownFiles()` on demand; there is no persistent index and search does not write to the vault. It honors excluded folders, skips files larger than 2 MB, reads through the vault cache, scans at most `maxFiles` notes (default 5000, maximum 50000), and with `scope: "view"` limits the scan to notes in the active graph or pin board.
- **Dynamic code execution (`new Function`):** the minified core artifact — which contains bundled third-party libraries — uses `new Function` to load its embedded layout bundle. The Animated backgrounds feature also executes user-created `backgrounds/*.js` snippets with `new Function`, passing Node's `require`; only create or edit snippets you trust.

## Build

This repository distributes the runnable bundle. There is no TypeScript source or sourcemap for the minified core: `src/core.bundle.js` is that core, preserved byte for byte as a build artifact, and its original source is unavailable.

The build uses Node.js only, with no npm dependencies. It assembles `main.js` in this order:

1. `src/core.bundle.js`
2. `src/vendor-markmap.inline.js`
3. `blg-mcp-server.js`
4. `blg-backgrounds.js`
5. `blg-tag-mindmap.js`
6. `blg-pin-board.js`
7. `blg-folder-drops.js`

Module line endings are normalized in memory; source files are not rewritten. No separators are added except the explicit newline between the pin-board and folder-drops modules. The markmap vendor is embedded in `main.js`; the original `blg-vendor-markmap.js` remains in the repository for traceability. The build also embeds the `blg-mcp-gateway.js` source inside the MCP module, so `main.js` can launch the multi-vault gateway without a separate release asset; the standalone file remains in the repository for development and tests.

```bash
# Assemble main.js
node scripts/build.mjs

# Validate the sources and compare without writing
node scripts/build.mjs --check
```

A release distributes only `main.js`, `manifest.json` and `styles.css`. When a new release is published, the `Release assets` GitHub Actions workflow checks out its tag, runs `npm ci`, `npm run check` and `npm test`, generates build provenance attestations with `actions/attest`, uploads those three files and downloads them again to compare their bytes. Only after that verification does it remove the legacy `blg-mcp-gateway.js` asset if present; it never deletes other assets. The workflow must be present on the repository's default branch to handle `release: published` events.

Always publish a new immutable tag whose version matches `manifest.json`, `package.json`, `package-lock.json` and `versions.json`. Do not move or reuse an older tag: the workflow intentionally checks out the release tag so the reviewed source and the published assets refer to the same version.

To verify a downloaded release asset:

```bash
gh attestation verify main.js --repo kapela2017/Better-Local-Graph
```

## Origin and my contribution

- Base v3.2.0 initially committed on 2026-07-10 (local graph, sewing core and basic embedded MCP server).
- Subsequent work: reproducible assembly (`scripts/build.mjs` + `npm run check`), multi-vault MCP gateway and deterministic content search, animated backgrounds, tag mindmap (rename, sewing edges, Shift+click), pin board with TaskNotes integration, folder drops, native tag-pane and properties-modal fixes, and the Node test suites.
- Limitation: `src/core.bundle.js` is a preserved, minified build artifact whose original TypeScript source and sourcemaps are unavailable. New functionality lives in readable `blg-*.js` modules injected at build time and covered by tests.

## License

MIT
