/* Contract checks for the multi-vault MCP gateway and per-vault dynamic ports.
   Uses isolated loopback ports and a temporary state directory; no Obsidian or
   real vault is touched. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawn } = require("node:child_process");

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function requestJson({ port, path: urlPath, method = "POST", body, headers = {}, timeoutMs = 3000 }) {
  const payload = body == null ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path: urlPath,
      method,
      headers: Object.assign(
        { "Content-Type": "application/json" },
        payload ? { "Content-Length": Buffer.byteLength(payload) } : {},
        headers
      ),
      timeout: timeoutMs
    }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch (_) {}
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function waitFor(fn, timeoutMs = 5000, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) { last = e; }
    await sleep(stepMs);
  }
  throw last || new Error("waitFor timeout");
}

/* ---------- dynamic per-vault ports in the embedded server ---------- */
async function testDynamicPorts() {
  class FakePlugin {
    async onload() {}
    async onunload() {}
  }
  const source = fs.readFileSync(path.join(__dirname, "..", "blg-mcp-server.js"), "utf8");
  const context = {
    module: { exports: { default: FakePlugin } },
    require,
    console
  };
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename: "blg-mcp-server.js" });
  const publicPort = await freePort();

  async function makePlugin(token) {
    const plugin = new FakePlugin();
    plugin.settings = { mcpEnabled: true, mcpPort: publicPort, mcpToken: token, mcpGatewayEnabled: false };
    plugin.app = { vault: { getName: () => "Mi Boveda", adapter: { getBasePath: () => "C:/tmp/" + token } } };
    await plugin.onload();
    return plugin;
  }

  const a = await makePlugin("token-a");
  const b = await makePlugin("token-b");
  assert.equal(a._blgMcp.port, publicPort + 1, "primera bóveda usa el primer puerto posterior al gateway");
  assert.equal(b._blgMcp.port, publicPort + 2, "segunda bóveda salta al siguiente libre");
  a._blgMcp.stop();
  const c = await makePlugin("token-c");
  assert.equal(c._blgMcp.port, publicPort + 1, "al cerrar una bóveda su puerto se libera y se reutiliza");
  b._blgMcp.stop();
  c._blgMcp.stop();

  /* stop() mientras el gateway aún se está asegurando: no registro fantasma */
  let registerCalls = 0;
  context.__BLG_MCP_GATEWAY_CLIENT_FACTORY = () => ({
    ensure: () => new Promise(resolve => setTimeout(() => resolve({ port: publicPort, token: "gw", internalSecret: "secret" }), 120)),
    register: async () => { registerCalls++; },
    unregister: async () => {}
  });
  const racing = new FakePlugin();
  racing.settings = { mcpEnabled: true, mcpPort: publicPort, mcpToken: "token-race" };
  racing.app = { vault: { getName: () => "Mi Boveda", adapter: { getBasePath: () => "C:/tmp/race" } } };
  const loading = racing.onload();
  await waitFor(() => racing._blgMcp ? true : null, 1000, 10);
  racing._blgMcp.stop();
  await loading;
  assert.equal(registerCalls, 0, "stop durante ensure no debe registrar la bóveda al resolverse");
  assert.equal(racing._blgMcp.heartbeatTimer, null);
  assert.equal(racing._blgMcp.srv, null);
  delete context.__BLG_MCP_GATEWAY_CLIENT_FACTORY;
  console.log("ok - puertos internos dinámicos y liberación");
}

/* ---------- embedded module auto-starts/registers the real gateway ---------- */
async function testEmbeddedGatewayIntegration() {
  class FakePlugin {
    async onload() {}
    async onunload() {}
  }
  const rawSource = fs.readFileSync(path.join(__dirname, "..", "blg-mcp-server.js"), "utf8");
  const marker = "var EMBEDDED_GATEWAY_SOURCE = null; /* __BLG_EMBED_GATEWAY_SOURCE__ */";
  assert.equal(rawSource.split(marker).length - 1, 1, "el servidor debe exponer un único marcador para embeber el gateway");
  const gatewaySource = fs.readFileSync(path.join(__dirname, "..", "blg-mcp-gateway.js"), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/^#!.*\n/, "");
  const source = rawSource.replace(marker, "var EMBEDDED_GATEWAY_SOURCE = " + JSON.stringify(gatewaySource) + ";");
  const noGatewayDir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-no-gateway-file-"));
  const context = {
    module: { exports: { default: FakePlugin } },
    require,
    console,
    process,
    Buffer,
    setTimeout,
    setInterval,
    clearTimeout,
    clearInterval,
    __dirname: noGatewayDir
  };
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename: "blg-mcp-server.js" });

  const publicPort = await freePort();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-embedded-gateway-test-"));
  const previousStateDir = process.env.BLG_GATEWAY_STATE_DIR;
  process.env.BLG_GATEWAY_STATE_DIR = stateDir;

  function appFor(basePath) {
    return {
      vault: {
        getName: () => "Mi Boveda",
        adapter: { getBasePath: () => basePath },
        getMarkdownFiles: () => []
      },
      metadataCache: { getFileCache: () => null, getFirstLinkpathDest: () => null, resolvedLinks: {} },
      workspace: {}
    };
  }
  async function makePlugin(token, basePath) {
    const plugin = new FakePlugin();
    plugin.settings = { mcpEnabled: true, mcpPort: publicPort, mcpToken: token };
    plugin.app = appFor(basePath);
    await plugin.onload();
    assert.ok(plugin._blgMcp.gatewaySession, "gateway registrado durante onload");
    return plugin;
  }
  async function gatewayCall(body) {
    const session = JSON.parse(fs.readFileSync(path.join(stateDir, "gateway-session.json"), "utf8"));
    return requestJson({ port: publicPort, path: "/mcp", body, headers: { Authorization: "Bearer " + session.token } });
  }
  async function listedVaults() {
    const reply = await gatewayCall({ jsonrpc: "2.0", id: 100, method: "tools/call", params: { name: "blg_list_vaults", arguments: {} } });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return JSON.parse(reply.body.result.content[0].text);
  }

  let session;
  try {
    const one = await makePlugin("embedded-token-one", "C:/tmp/vault-one");
    const two = await makePlugin("embedded-token-two", "C:/tmp/vault-two");
    assert.equal(one._blgMcp.port, publicPort + 1);
    assert.equal(two._blgMcp.port, publicPort + 2);

    session = await waitFor(() => {
      const file = path.join(stateDir, "gateway-session.json");
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    });
    await waitFor(async () => {
      const r = await requestJson({ port: publicPort, path: "/internal/status", method: "GET", headers: { "x-blg-internal": session.internalSecret } });
      return r.status === 200 ? r.body : null;
    });
    const both = await waitFor(async () => {
      const l = await listedVaults();
      return l.vaultCount === 2 ? l : null;
    });
    assert.deepEqual(both.vaults.map(v => v.name), ["Mi Boveda", "Mi Boveda"]);

    const tools = await gatewayCall({ jsonrpc: "2.0", id: 101, method: "tools/list" });
    assert.ok(tools.body.result.tools.some(t => t.name === "blg_search_content"), "tools/list del gateway incluye la búsqueda portada");
    const target = both.vaults.find(v => v.id === two._blgMcp.vaultRegistration.id);
    const routed = await gatewayCall({ jsonrpc: "2.0", id: 102, method: "tools/call", params: { name: "blg_list_tags", arguments: { vault: target.id } } });
    assert.equal(routed.status, 200);
    assert.deepEqual(JSON.parse(routed.body.result.content[0].text), { total: 0, tags: [] });

    two._blgMcp.stop();
    const remaining = await waitFor(async () => {
      const l = await listedVaults();
      return l.vaultCount === 1 ? l : null;
    });
    assert.equal(remaining.vaults[0].id, one._blgMcp.vaultRegistration.id);
    one._blgMcp.stop();
    await waitFor(async () => {
      const l = await listedVaults();
      return l.vaultCount === 0 ? l : null;
    });
  } finally {
    if (previousStateDir === undefined) delete process.env.BLG_GATEWAY_STATE_DIR;
    else process.env.BLG_GATEWAY_STATE_DIR = previousStateDir;
    if (session && session.pid) {
      try { process.kill(session.pid, "SIGTERM"); } catch (_) {}
    }
    await waitFor(async () => {
      try {
        await requestJson({ port: publicPort, path: "/internal/status", method: "GET", headers: { "x-blg-internal": session && session.internalSecret || "" }, timeoutMs: 300 });
        return null;
      } catch (_) { return true; }
    }, 3000, 50).catch(() => {});
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(noGatewayDir, { recursive: true, force: true });
  }
  console.log("ok - módulo embebido: gateway incrustado sin archivo auxiliar, autoarranque y cierre 2→1→0");
}

/* ---------- standalone persistent gateway ---------- */
async function testGateway() {
  const gatewayPort = await freePort();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "blg-gateway-test-"));
  let childLog = "";
  function spawnGateway() {
    const proc = spawn(process.execPath, [path.join(__dirname, "..", "blg-mcp-gateway.js")], {
      env: Object.assign({}, process.env, {
        BLG_GATEWAY_PORT: String(gatewayPort),
        BLG_GATEWAY_STATE_DIR: stateDir,
        BLG_GATEWAY_TTL_MS: "1000",
        BLG_GATEWAY_PRUNE_MS: "50",
        BLG_GATEWAY_FORWARD_TIMEOUT_MS: "100"
      }),
      stdio: ["ignore", "pipe", "pipe"]
    });
    proc.stdout.on("data", d => { childLog += d; });
    proc.stderr.on("data", d => { childLog += d; });
    return proc;
  }
  let child = spawnGateway();

  const targets = [];
  async function startTarget(suffix, name, basePath, delayMs = 0) {
    const port = await freePort();
    const token = "internal-" + suffix;
    const targetId = "vault_" + suffix;
    const server = http.createServer((req, res) => {
      const send = (status, obj) => {
        const body = JSON.stringify(obj);
        res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
        res.end(body);
      };
      if (req.url !== "/mcp" || req.method !== "POST") return send(404, { error: "not found" });
      if (req.headers.authorization !== "Bearer " + token) return send(401, { error: "unauthorized" });
      let raw = "";
      req.on("data", c => { raw += c; });
      req.on("end", () => {
        const m = JSON.parse(raw);
        if (m.method === "tools/list") {
          return send(200, { jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "blg_whoami", description: "Who am I", inputSchema: { type: "object", properties: {} } }] } });
        }
        if (m.method === "tools/call" && m.params.name === "blg_whoami") {
          const reply = () => send(200, { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ vaultId: targetId, basePath }) }], isError: false } });
          if (delayMs) return setTimeout(reply, delayMs);
          return reply();
        }
        send(200, { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "unknown" } });
      });
    });
    await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
    const target = { id: targetId, name, basePath, port, token, server, closed: false };
    targets.push(target);
    return target;
  }

  async function internal(pathname, body, secret) {
    return requestJson({ port: gatewayPort, path: pathname, body, headers: { "x-blg-internal": secret } });
  }

  async function register(target, secret) {
    const r = await internal("/internal/register", {
      vault: {
        id: target.id,
        name: target.name,
        basePath: target.basePath,
        instanceId: "instance-" + target.id,
        pid: process.pid,
        url: "http://127.0.0.1:" + target.port,
        token: target.token,
        tools: [{ name: "blg_whoami", description: "Who am I", inputSchema: { type: "object", properties: {} } }]
      }
    }, secret);
    assert.equal(r.status, 200);
  }

  async function closeTarget(target, unregister, secret) {
    if (unregister) await internal("/internal/unregister", { id: target.id, instanceId: "instance-" + target.id }, secret);
    await new Promise(resolve => target.server.close(resolve));
    target.closed = true;
  }

  async function callMcp(body, token) {
    return requestJson({
      port: gatewayPort,
      path: "/mcp",
      body,
      headers: { Authorization: "Bearer " + token }
    });
  }

  function toolText(reply) {
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.ok(!reply.body.error, JSON.stringify(reply.body.error));
    return JSON.parse(reply.body.result.content[0].text);
  }

  try {
    const session = await waitFor(() => {
      const file = path.join(stateDir, "gateway-session.json");
      if (!fs.existsSync(file)) return null;
      const s = JSON.parse(fs.readFileSync(file, "utf8"));
      return s && s.token && s.internalSecret ? s : null;
    });
    await waitFor(async () => {
      const r = await requestJson({ port: gatewayPort, path: "/internal/status", method: "GET", headers: { "x-blg-internal": session.internalSecret } });
      return r.status === 200 ? r.body : null;
    });

    /* auth pública e instrucciones del primer acceso */
    const denied = await callMcp({ jsonrpc: "2.0", id: 1, method: "ping" }, "wrong-token");
    assert.equal(denied.status, 401);
    const init = await callMcp({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} }, session.token);
    assert.equal(init.status, 200);
    assert.ok(init.body.result.instructions.includes("Asimilando herramientas…"));
    assert.ok(init.body.result.instructions.includes("blg_list_vaults"));

    /* registro interno protegido */
    const badInternal = await internal("/internal/register", { vault: {} }, "wrong-secret");
    assert.equal(badInternal.status, 401);

    const one = await startTarget("one", "Mi Boveda", "C:/tmp/vault-one");
    const two = await startTarget("two", "Mi Boveda", "C:/tmp/vault-two");
    await register(one, session.internalSecret);
    await register(two, session.internalSecret);

    const listReply = await callMcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "blg_list_vaults", arguments: {} } }, session.token);
    const listed = toolText(listReply);
    assert.equal(listed.vaultCount, 2);
    assert.equal(listed.requiresVaultSelection, true);
    assert.deepEqual(listed.vaults.map(v => v.name), ["Mi Boveda", "Mi Boveda"]);
    assert.notEqual(listed.vaults[0].id, listed.vaults[1].id, "dos rutas distintas con el mismo basename generan IDs distintos");
    assert.equal(JSON.stringify(listed).includes("internal-one"), false, "no filtra el token interno");

    const tools = await callMcp({ jsonrpc: "2.0", id: 4, method: "tools/list" }, session.token);
    const names = tools.body.result.tools.map(t => t.name);
    assert.ok(names.includes("blg_list_vaults"));
    assert.ok(names.includes("blg_whoami"));
    const who = tools.body.result.tools.find(t => t.name === "blg_whoami");
    assert.ok(who.inputSchema.properties.vault, "el gateway añade selector vault a herramientas enrutadas");

    const noVault = await callMcp({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "blg_whoami", arguments: {} } }, session.token);
    assert.equal(noVault.body.error.code, -32602, "con dos bóvedas se exige seleccionar");
    assert.equal(noVault.body.error.data.vaultCount, 2);

    const byName = await callMcp({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "blg_whoami", arguments: { vault: "Mi Boveda" } } }, session.token);
    assert.equal(byName.body.error.code, -32602, "dos bóvedas con el mismo nombre exigen id/ruta");

    const first = await callMcp({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "blg_whoami", arguments: { vault: one.id } } }, session.token);
    assert.equal(toolText(first).vaultId, one.id, "enruta a la bóveda elegida por id");
    const secondByPath = await callMcp({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "blg_whoami", arguments: { vault: two.basePath } } }, session.token);
    assert.equal(toolText(secondByPath).vaultId, two.id, "enruta por ruta exacta");

    /* cierre limpio: desaparece de inmediato y el gateway conmuta a la restante */
    await closeTarget(one, true, session.internalSecret);
    const afterClose = toolText(await callMcp({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "blg_list_vaults", arguments: {} } }, session.token));
    assert.equal(afterClose.vaultCount, 1);
    assert.equal(afterClose.vaults[0].id, two.id);
    const automatic = await callMcp({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "blg_whoami", arguments: {} } }, session.token);
    assert.equal(toolText(automatic).vaultId, two.id, "con una sola bóveda se enruta automáticamente");
    const gone = await callMcp({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "blg_whoami", arguments: { vault: one.id } } }, session.token);
    assert.equal(gone.body.error.code, -32602);

    /* cierre inesperado: heartbeat TTL expira y queda contexto 0 */
    await closeTarget(two, false, session.internalSecret);
    await waitFor(async () => {
      const r = toolText(await callMcp({ jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "blg_list_vaults", arguments: {} } }, session.token));
      return r.vaultCount === 0 ? r : null;
    }, 3000);
    const none = await callMcp({ jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "blg_whoami", arguments: {} } }, session.token);
    assert.equal(none.body.error.code, -32603);
    assert.equal(none.body.error.data.vaultCount, 0);
    const status = await requestJson({ port: gatewayPort, path: "/internal/status", method: "GET", headers: { "x-blg-internal": session.internalSecret } });
    assert.equal(status.body.vaultCount, 0, "el gateway permanece vivo sin bóvedas");

    /* reinicio del gateway: conserva token/sesión y sigue respondiendo 0 */
    child.kill("SIGTERM");
    await waitFor(() => child.exitCode !== null || child.signalCode ? true : null, 3000, 50);
    child = spawnGateway();
    await waitFor(async () => {
      const r = await requestJson({ port: gatewayPort, path: "/internal/status", method: "GET", headers: { "x-blg-internal": session.internalSecret } });
      return r.status === 200 ? r.body : null;
    });
    const persisted = JSON.parse(fs.readFileSync(path.join(stateDir, "gateway-session.json"), "utf8"));
    assert.equal(persisted.token, session.token, "el token del gateway sobrevive al reinicio del proceso");
    const afterRestart = toolText(await callMcp({ jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "blg_list_vaults", arguments: {} } }, session.token));
    assert.equal(afterRestart.vaultCount, 0);

    /* timeout de una herramienta lenta: NO expulsa una bóveda viva */
    const slow = await startTarget("slow", "Mi Boveda lenta", "C:/tmp/boveda-lenta", 500);
    await register(slow, session.internalSecret);
    const slowReply = await callMcp({ jsonrpc: "2.0", id: 15, method: "tools/call", params: { name: "blg_whoami", arguments: { vault: slow.id } } }, session.token);
    assert.equal(slowReply.body.error.code, -32603);
    assert.ok(slowReply.body.error.message.includes("tiempo máximo"));
    const stillThere = toolText(await callMcp({ jsonrpc: "2.0", id: 16, method: "tools/call", params: { name: "blg_list_vaults", arguments: {} } }, session.token));
    assert.equal(stillThere.vaultCount, 1, "un timeout no debe expulsar la bóveda del registro");
    assert.equal(stillThere.vaults[0].id, slow.id);
    await closeTarget(slow, true, session.internalSecret);
  } catch (e) {
    e.message += "\nGateway log:\n" + childLog;
    throw e;
  } finally {
    for (const t of targets) if (!t.closed) await new Promise(resolve => t.server.close(resolve));
    child.kill("SIGTERM");
    await waitFor(() => child.exitCode !== null || child.signalCode ? true : null, 3000, 50).catch(() => child.kill("SIGKILL"));
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
  console.log("ok - gateway: registro, enrutado, cierre limpio/TTL y vaultCount 0");
}

(async () => {
  await testDynamicPorts();
  await testEmbeddedGatewayIntegration();
  await testGateway();
  console.log("test-mcp-multivault: all checks passed");
})().catch(e => { console.error(e); process.exit(1); });
