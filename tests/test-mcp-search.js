/* Node-only contract checks for blg_search_content (deterministic on-demand
   content search, no permanent index). Loads blg-mcp-server.js in a vm. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

class TFolder { constructor(pathname) { this.path = pathname; } }
class TFile {
  constructor(pathname) {
    this.path = pathname;
    this.parent = new TFolder(path.posix.dirname(pathname) === "." ? "" : path.posix.dirname(pathname));
    this.name = path.posix.basename(pathname);
    this.extension = (this.name.match(/\.([^.]+)$/) || [null, "md"])[1];
    this.basename = this.name.replace(/\.[^.]+$/, "");
    this.stat = { ctime: 1, mtime: 2, size: 3 };
  }
}

const obsidian = { TFile, TFolder, Notice: class { constructor() {} } };
const httpStub = { createServer: () => ({ on() {}, once() {}, removeListener() {}, listen(_p, _h, cb) { if (cb) cb(); }, close(cb) { if (cb) cb(); } }) };

class FakePlugin {
  async onload() {}
  async onunload() {}
}

const source = fs.readFileSync(path.join(__dirname, "..", "blg-mcp-server.js"), "utf8");
const context = {
  module: { exports: { default: FakePlugin } },
  require(name) {
    if (name === "obsidian") return obsidian;
    if (name === "http") return httpStub;
    return require(name);
  },
  console
};
context.globalThis = context;
vm.runInNewContext(source, context, { filename: "blg-mcp-server.js" });

function makeApp() {
  const files = new Map();
  const contents = new Map();
  const caches = new Map();
  const app = {
    files, contents, caches,
    vault: {
      getAbstractFileByPath: p => files.get(p) || null,
      getMarkdownFiles: () => Array.from(files.values()).filter(f => f.extension === "md"),
      cachedRead: async f => {
        if (!contents.has(f.path)) throw new Error("no content: " + f.path);
        return contents.get(f.path);
      }
    },
    metadataCache: {
      getFileCache: f => caches.get(f.path) || null,
      getFirstLinkpathDest: () => null,
      resolvedLinks: {}
    },
    fileManager: { processFrontMatter: async () => ({}) },
    workspace: {}
  };
  app.add = (p, text, opts = {}) => {
    const f = new TFile(p);
    if (opts.size) f.stat.size = opts.size;
    if (opts.mtime) f.stat.mtime = opts.mtime;
    files.set(p, f);
    contents.set(p, text);
    if (opts.cache) caches.set(p, opts.cache);
    return f;
  };
  return app;
}

async function makeServer(extraSettings = {}) {
  const plugin = new FakePlugin();
  plugin.settings = { mcpEnabled: true, mcpToken: "t", mcpPort: 0, mcpGatewayEnabled: false, ...extraSettings };
  plugin.app = makeApp();
  await plugin.onload();
  assert.ok(plugin._blgMcp, "servidor MCP creado");
  assert.equal(plugin._blgMcp.port, 27126, "el puerto interno arranca tras el puerto público del gateway");
  return plugin;
}

const call = (plugin, name, args) => plugin._blgMcp.tools[name].handler(args);

const SUBCOOLING = [
  "---",
  "tags: [refrigeracion]",
  "---",
  "# Subcooling",
  "",
  "El manómetro tiene dos escalas: presión en PSI y temperatura de saturación del refrigerante (para R410 se usa la escala rosada).",
  "",
  "El subcooling se mide en la línea de líquido."
].join("\n");

function seedVault(app) {
  app.add("ReadItLater Inbox/Cómo calculamos el subcooling.md", SUBCOOLING,
    { cache: { frontmatter: { tags: ["refrigeracion"] } }, mtime: 100 });
  app.add("Notas/nota dispersa.md",
    "El manómetro se calibra anualmente.\n\n" + ("Relleno sin relación. ".repeat(40)) + "\n\nAquellas escalas del dibujo eran bonitas.",
    { mtime: 200 });
  app.add("Notas/solo escalas.md", "Las escalas de temperatura son Celsius y Fahrenheit.", { mtime: 300 });
  app.add("Notas/nada que ver.md", "Receta de pan casero con masa madre.", { mtime: 400 });
}

(async () => {
  /* tools/list expone la herramienta con su esquema */
  {
    const plugin = await makeServer();
    const reply = await plugin._blgMcp._dispatch({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const t = reply.result.tools.find(t => t.name === "blg_search_content");
    assert.ok(t, "blg_search_content debe aparecer en tools/list");
    assert.equal(t.inputSchema.required[0], "query");
    assert.equal(Array.from(t.inputSchema.properties.mode.enum).join(","), "tokens,phrase,regex");
    assert.equal(Array.from(t.inputSchema.properties.scope.enum).join(","), "vault,view");
  }

  /* Caso real: "escalas del manómetro" → subcooling rank #1 */
  {
    const plugin = await makeServer();
    seedVault(plugin.app);
    const r = await call(plugin, "blg_search_content", { query: "escalas del manómetro" });
    assert.ok(r.results.length >= 1);
    assert.equal(r.results[0].path, "ReadItLater Inbox/Cómo calculamos el subcooling.md");
    assert.equal(r.results[0].matches[0].line, 6);
    assert.ok(r.results[0].matches[0].text.includes("manómetro tiene dos escalas"));
    const dispersa = r.results.find(x => x.path === "Notas/nota dispersa.md");
    assert.ok(dispersa, "la nota dispersa también contiene ambos tokens");
    assert.ok(dispersa.score < r.results[0].score, "proximidad: dispersa < subcooling");
    assert.equal(r.searchedFiles, 4);
  }

  /* tildes y stopwords */
  {
    const plugin = await makeServer();
    seedVault(plugin.app);
    const r = await call(plugin, "blg_search_content", { query: "¿alguna nota habla sobre las escalas del manometro?" });
    assert.equal(JSON.stringify(r.tokens), '["escalas","manometro"]');
    assert.equal(r.results[0].path, "ReadItLater Inbox/Cómo calculamos el subcooling.md");
  }

  /* phrase, regex, filtros y validaciones */
  {
    const plugin = await makeServer();
    seedVault(plugin.app);
    const phrase = await call(plugin, "blg_search_content", { query: "escala rosada", mode: "phrase" });
    assert.equal(phrase.results.length, 1);
    assert.equal(phrase.results[0].path, "ReadItLater Inbox/Cómo calculamos el subcooling.md");
    const reverse = await call(plugin, "blg_search_content", { query: "rosada escala", mode: "phrase" });
    assert.equal(reverse.results.length, 0);
    const regex = await call(plugin, "blg_search_content", { query: "R\\d{3}", mode: "regex" });
    assert.equal(regex.results.length, 1);
    await assert.rejects(() => call(plugin, "blg_search_content", { query: "([", mode: "regex" }), e => e.code === -32602);
    const folder = await call(plugin, "blg_search_content", { query: "escalas manómetro", folder: "Notas" });
    assert.equal(folder.results.length, 1);
    assert.equal(folder.results[0].path, "Notas/nota dispersa.md");
    const tag = await call(plugin, "blg_search_content", { query: "escalas manómetro", tag: "refrigeracion" });
    assert.equal(tag.results.length, 1);
    await assert.rejects(() => call(plugin, "blg_search_content", { query: "  " }), e => e.code === -32602);
    await assert.rejects(() => call(plugin, "blg_search_content", { query: "x", mode: "fuzzy" }), e => e.code === -32602);
  }

  /* excludedFolders, limit y truncated */
  {
    const plugin = await makeServer({ excludedFolders: ["Privado"] });
    seedVault(plugin.app);
    plugin.app.add("Privado/secreto.md", "El manómetro y sus escalas secretas.");
    const r = await call(plugin, "blg_search_content", { query: "escalas manómetro" });
    assert.ok(!r.results.some(x => x.path.startsWith("Privado/")));
    const limited = await call(plugin, "blg_search_content", { query: "escalas manómetro", limit: 1 });
    assert.equal(limited.results.length, 1);
    const truncated = await call(plugin, "blg_search_content", { query: "escalas manómetro", maxFiles: 2 });
    assert.equal(truncated.truncated, true);
    assert.equal(truncated.searchedFiles, 2);
  }

  /* scope:'view': grafo, pinboard, alias y errores */
  {
    const mockView = paths => ({
      cy: {
        nodes: () => paths.map(p => ({
          id: () => p,
          data: () => ({})
        }))
      }
    });
    const plugin = await makeServer();
    seedVault(plugin.app);
    const SUB = "ReadItLater Inbox/Cómo calculamos el subcooling.md";
    plugin.app.add("Notas/fuera de vista.md", "También hablo de la escala rosada del R410 aquí.");
    plugin.getView = () => mockView([SUB, "Notas/solo escalas.md"]);
    const rv = await call(plugin, "blg_search_content", { query: "escala rosada R410", scope: "view" });
    assert.equal(rv.scope, "view");
    assert.equal(rv.results.length, 1);
    assert.equal(rv.results[0].path, SUB);
    assert.equal(rv.searchedFiles, 2);

    const rall = await call(plugin, "blg_search_content", { query: "escala rosada R410" });
    assert.ok(rall.results.some(x => x.path === "Notas/fuera de vista.md"));

    plugin._blgPin = { attached: { active: () => true } };
    context.__BLG_PINBOARD = { boardState: () => ({ cards: [{ path: "Notas/fuera de vista.md" }] }) };
    const rp = await call(plugin, "blg_search_content", { query: "escala rosada R410", scope: "view" });
    assert.equal(rp.results.length, 1);
    assert.equal(rp.results[0].path, "Notas/fuera de vista.md");
    delete plugin._blgPin; delete context.__BLG_PINBOARD;

    context.__BLG_DROPS = { resolveFile: (_view, p) => p === "viejo.md" ? SUB : p };
    plugin.getView = () => mockView(["viejo.md"]);
    const aliased = await call(plugin, "blg_search_content", { query: "escala rosada", scope: "view" });
    assert.equal(aliased.results[0].path, SUB);
    delete context.__BLG_DROPS;

    plugin.getView = () => null;
    await assert.rejects(() => call(plugin, "blg_search_content", { query: "escala rosada", scope: "view" }), e => e.code === -32603);
    await assert.rejects(() => call(plugin, "blg_search_content", { query: "x", scope: "todo" }), e => e.code === -32602);
  }

  /* helpers puros y determinismo */
  {
    const plugin = await makeServer();
    seedVault(plugin.app);
    const S = context.__BLG_MCP_SEARCH;
    assert.ok(S, "__BLG_MCP_SEARCH expuesto");
    assert.equal(S.normText("Manómetro ROSA"), "manometro rosa");
    assert.equal(JSON.stringify(S.tokenize("las escalas del manómetro")), '["escalas","manometro"]');
    assert.equal(S.minCoverWindow([[0, 0], [4, 0], [10, 1]], 2), 6);
    const a = await call(plugin, "blg_search_content", { query: "escalas del manómetro" });
    const b = await call(plugin, "blg_search_content", { query: "escalas del manómetro" });
    assert.equal(JSON.stringify(a.results), JSON.stringify(b.results));
  }

  console.log("test-mcp-search: all checks passed");
})().catch(e => { console.error(e); process.exit(1); });
