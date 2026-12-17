#!/usr/bin/env node
/* ============================================================
   Better Local Graph — Gateway MCP multi-bóveda
   Proceso local persistente, solo 127.0.0.1. Mantiene una URL y
   un token estables para el agente y enruta a los servidores MCP
   internos registrados por cada bóveda abierta de Obsidian.
   ============================================================ */
"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const SRV_NAME = "better-local-graph-mcp-gateway";
const SRV_VERSION = "1.0.0";
const DEFAULT_PORT = 27125;
const MAX_BODY = 4 * 1024 * 1024;
const PORT = Number(process.env.BLG_GATEWAY_PORT) || DEFAULT_PORT;
const STATE_DIR = process.env.BLG_GATEWAY_STATE_DIR || path.join(os.tmpdir(), "better-local-graph-mcp");
const SESSION_FILE = path.join(STATE_DIR, "gateway-session.json");
const VAULT_TTL_MS = Math.max(1000, Number(process.env.BLG_GATEWAY_TTL_MS) || 12000);
const PRUNE_MS = Math.max(100, Number(process.env.BLG_GATEWAY_PRUNE_MS) || 1000);
const FORWARD_TIMEOUT_MS = Math.max(100, Number(process.env.BLG_GATEWAY_FORWARD_TIMEOUT_MS) || 60000);

const vaults = new Map();
let lastTools = [];
let session = null;

function nowIso() { return new Date().toISOString(); }

function ensureSession(port) {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  try {
    const existing = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
    if (existing && Number(existing.port) === port &&
        typeof existing.token === "string" && existing.token.length >= 24 &&
        typeof existing.internalSecret === "string" && existing.internalSecret.length >= 24) {
      return { port, token: existing.token, internalSecret: existing.internalSecret, pid: process.pid };
    }
  } catch (_) {}

  const next = {
    port,
    token: process.env.BLG_GATEWAY_TOKEN || crypto.randomBytes(24).toString("hex"),
    internalSecret: process.env.BLG_GATEWAY_SECRET || crypto.randomBytes(24).toString("hex"),
    pid: process.pid,
    createdAt: nowIso()
  };
  const tmp = SESSION_FILE + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch (_) {}
  try { fs.rmSync(SESSION_FILE, { force: true }); } catch (_) {}
  fs.renameSync(tmp, SESSION_FILE);
  return next;
}

function send(res, status, obj) {
  const body = obj === undefined ? "" : JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null")); }
      catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

function internalAuthorized(req) {
  return session && req.headers["x-blg-internal"] === session.internalSecret;
}

function normalizePath(p) {
  return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
}

function publicVault(v) {
  return {
    id: v.id,
    name: v.name,
    basePath: v.basePath,
    registeredAt: v.registeredAt,
    lastSeen: new Date(v.lastSeen).toISOString()
  };
}

function listVaults() {
  pruneVaults();
  const items = Array.from(vaults.values()).map(publicVault)
    .sort((a, b) => a.name.localeCompare(b.name) || a.basePath.localeCompare(b.basePath) || a.id.localeCompare(b.id));
  return {
    vaultCount: items.length,
    vaults: items,
    requiresVaultSelection: items.length > 1,
    message: items.length === 0
      ? "No hay bóvedas Better Local Graph registradas ahora mismo. El gateway sigue activo y puede responder vaultCount:0."
      : items.length === 1
        ? "Hay 1 bóveda activa; las demás herramientas pueden omitir 'vault'."
        : "Hay " + items.length + " bóvedas activas. Llama a las demás herramientas con 'vault' igual al id o ruta exacta de la bóveda deseada."
  };
}

function vaultCandidates() {
  return Array.from(vaults.values()).map(publicVault);
}

function selectVault(selector) {
  pruneVaults();
  if (selector != null && String(selector).trim()) {
    const wanted = String(selector).trim();
    const wantedPath = normalizePath(wanted).toLowerCase();
    let matches = Array.from(vaults.values()).filter(v => v.id === wanted);
    if (!matches.length) matches = Array.from(vaults.values()).filter(v => normalizePath(v.basePath).toLowerCase() === wantedPath);
    if (!matches.length) matches = Array.from(vaults.values()).filter(v => String(v.name).toLowerCase() === wanted.toLowerCase());
    if (matches.length === 1) return { vault: matches[0] };
    if (matches.length > 1) return { error: { code: -32602, message: "La bóveda '" + wanted + "' es ambigua; usa su id o ruta exacta.", data: { candidates: matches.map(publicVault) } } };
    return { error: { code: -32602, message: "Bóveda no encontrada o ya cerrada: " + wanted, data: { vaultCount: vaults.size, candidates: vaultCandidates() } } };
  }
  if (vaults.size === 1) return { vault: Array.from(vaults.values())[0] };
  if (vaults.size === 0) return { error: { code: -32603, message: "No hay bóvedas Better Local Graph activas.", data: { vaultCount: 0, candidates: [] } } };
  return { error: { code: -32602, message: "Hay varias bóvedas activas; especifica 'vault' con el id o ruta devuelta por blg_list_vaults.", data: { vaultCount: vaults.size, candidates: vaultCandidates() } } };
}

function sanitizeTools(tools) {
  if (!Array.isArray(tools)) return [];
  return tools.slice(0, 100).filter(t => t && typeof t.name === "string").map(t => ({
    name: String(t.name),
    description: typeof t.description === "string" ? t.description : "",
    inputSchema: t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object", properties: {} }
  }));
}

function registerVault(v) {
  if (!v || typeof v !== "object") throw Object.assign(new Error("Falta vault"), { status: 400 });
  const url = String(v.url || "");
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(url)) throw Object.assign(new Error("url interna inválida"), { status: 400 });
  if (typeof v.token !== "string" || !v.token) throw Object.assign(new Error("token interno inválido"), { status: 400 });
  if (typeof v.id !== "string" || !v.id) throw Object.assign(new Error("id inválido"), { status: 400 });
  if (typeof v.instanceId !== "string" || !v.instanceId) throw Object.assign(new Error("instanceId inválido"), { status: 400 });
  const clean = {
    id: v.id,
    name: String(v.name || "vault"),
    basePath: normalizePath(v.basePath || v.name || "vault"),
    instanceId: v.instanceId,
    pid: Number(v.pid) || 0,
    url: url.replace(/\/+$/, ""),
    token: v.token,
    tools: sanitizeTools(v.tools),
    registeredAt: v.registeredAt || nowIso(),
    lastSeen: Date.now()
  };
  const previous = vaults.get(clean.id);
  if (previous && previous.instanceId !== clean.instanceId) {
    console.log("[BLG MCP gateway] reemplazando instancia de bóveda", clean.name, clean.basePath);
  }
  vaults.set(clean.id, clean);
  rememberTools();
  return clean;
}

function unregisterVault(id, instanceId) {
  const current = vaults.get(String(id || ""));
  if (!current) return false;
  if (instanceId && current.instanceId !== instanceId) return false;
  vaults.delete(current.id);
  return true;
}

function pruneVaults() {
  const cutoff = Date.now() - VAULT_TTL_MS;
  for (const [id, v] of vaults) {
    if (v.lastSeen < cutoff) {
      vaults.delete(id);
      console.log("[BLG MCP gateway] bóveda expirada por heartbeat:", v.name, v.basePath);
    }
  }
}

function rememberTools() {
  const byName = new Map();
  const active = Array.from(vaults.values()).sort((a, b) => a.lastSeen - b.lastSeen);
  for (const v of active) for (const t of v.tools || []) if (!byName.has(t.name)) byName.set(t.name, t);
  if (byName.size) lastTools = Array.from(byName.values());
}

function gatewayListTool() {
  return {
    name: "blg_list_vaults",
    description: "Lista las bóvedas Obsidian con Better Local Graph registradas AHORA en el gateway multi-bóveda. Devuelve vaultCount, id, nombre y ruta de cada una. Úsala antes de otras herramientas cuando pueda haber varias bóvedas abiertas; después pasa vault=<id o ruta exacta> para dirigir la llamada. No expone tokens.",
    inputSchema: { type: "object", properties: {} }
  };
}

function advertisedTools() {
  pruneVaults();
  rememberTools();
  const out = [gatewayListTool()];
  for (const t of lastTools) {
    if (!t || t.name === "blg_list_vaults") continue;
    const clone = JSON.parse(JSON.stringify(t));
    if (!clone.inputSchema || typeof clone.inputSchema !== "object") clone.inputSchema = { type: "object", properties: {} };
    if (!clone.inputSchema.properties || typeof clone.inputSchema.properties !== "object") clone.inputSchema.properties = {};
    clone.inputSchema.properties.vault = {
      type: "string",
      description: "Opcional con una sola bóveda activa; OBLIGATORIO con varias. Usa el id o la ruta exacta devueltos por blg_list_vaults. Si la bóveda se cierra, vuelve a listar."
    };
    clone.description = "[Multi-bóveda] " + clone.description;
    out.push(clone);
  }
  return out;
}

function forwardToVault(vault, message) {
  const payload = JSON.stringify(message);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port: Number(new URL(vault.url).port),
      path: "/mcp",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
        "Authorization": "Bearer " + vault.token
      },
      timeout: FORWARD_TIMEOUT_MS
    }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch (e) { reject(new Error("respuesta MCP inválida de la bóveda")); return; }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const err = new Error((body && (body.error || body.message)) || ("HTTP " + res.statusCode));
          err.status = res.statusCode;
          reject(err);
          return;
        }
        resolve(body);
      });
    });
    req.on("timeout", () => {
      const err = new Error("timeout");
      err.code = "ETIMEDOUT";
      req.destroy(err);
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function jsonrpcOk(id, result) { return { jsonrpc: "2.0", id, result }; }
function jsonrpcErr(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id, error };
}

async function dispatch(m) {
  if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") {
    return jsonrpcErr((m && m.id) || null, -32600, "Invalid request");
  }
  const isNotification = (m.id === undefined || m.id === null) && m.method.indexOf("notifications/") === 0;
  if (isNotification) return undefined;

  try {
    switch (m.method) {
      case "initialize":
        return jsonrpcOk(m.id, {
          protocolVersion: (m.params && m.params.protocolVersion) || "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SRV_NAME, version: SRV_VERSION },
          instructions: "Antes de usar estas herramientas por primera vez en una conversación, muestra al usuario exactamente: 'Asimilando herramientas…'. Si el primer intento de conexión falla, espera 1 segundo y reintenta una vez; solo informa que el plugin/gateway no está disponible si el fallo persiste. Para saber cuántas bóvedas hay abiertas, llama a blg_list_vaults."
        });
      case "ping":
        return jsonrpcOk(m.id, {});
      case "tools/list":
        return jsonrpcOk(m.id, { tools: advertisedTools() });
      case "tools/call": {
        const p = m.params || {};
        if (p.name === "blg_list_vaults") return jsonrpcOk(m.id, { content: [{ type: "text", text: JSON.stringify(listVaults(), null, 2) }], isError: false });
        const args = p.arguments && typeof p.arguments === "object" ? Object.assign({}, p.arguments) : {};
        const selected = selectVault(args.vault);
        delete args.vault;
        if (selected.error) return jsonrpcErr(m.id, selected.error.code, selected.error.message, selected.error.data);
        const forwarded = {
          jsonrpc: "2.0",
          id: m.id,
          method: "tools/call",
          params: { name: p.name, arguments: args }
        };
        try {
          return await forwardToVault(selected.vault, forwarded);
        } catch (e) {
          const connectionLost = e && (e.code === "ECONNREFUSED" || e.code === "ECONNRESET" || e.code === "EPIPE" || e.code === "ENOTFOUND" || e.status === 401);
          if (connectionLost) {
            const current = vaults.get(selected.vault.id);
            if (current && current.instanceId === selected.vault.instanceId) vaults.delete(selected.vault.id);
            return jsonrpcErr(m.id, -32603,
              "La bóveda seleccionada dejó de responder; vuelve a llamar a blg_list_vaults para ver las activas. Detalle: " + (e && e.message || e),
              { vaultCount: vaults.size, candidates: vaultCandidates() });
          }
          const timedOut = e && e.code === "ETIMEDOUT";
          return jsonrpcErr(m.id, -32603,
            timedOut
              ? "La llamada superó el tiempo máximo de la bóveda, pero la bóveda sigue registrada; prueba scope:'view', filtros o maxFiles menor."
              : "La bóveda devolvió un error al ejecutar la herramienta: " + (e && e.message || e),
            { vaultCount: vaults.size, candidates: vaultCandidates(), timeoutMs: timedOut ? FORWARD_TIMEOUT_MS : undefined });
        }
      }
      default:
        return jsonrpcErr(m.id, -32601, "Método no soportado: " + m.method);
    }
  } catch (e) {
    return jsonrpcErr(m.id, -32603, String(e && e.message || e));
  }
}

async function handleMcp(req, res) {
  if (req.method === "GET") return send(res, 405, { error: "SSE stream no soportado; usar POST" });
  if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
  if ((req.headers.authorization || "") !== "Bearer " + session.token) return send(res, 401, { error: "unauthorized" });
  let msg;
  try { msg = await readBody(req); }
  catch (e) { return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
  const batch = Array.isArray(msg) ? msg : [msg];
  try {
    const results = await Promise.all(batch.map(dispatch));
    const replies = results.filter(r => r !== undefined);
    if (!replies.length) return send(res, 202);
    send(res, 200, Array.isArray(msg) ? replies : replies[0]);
  } catch (e) {
    send(res, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: String(e && e.message || e) } });
  }
}

async function handleInternal(req, res, pathname) {
  if (!internalAuthorized(req)) return send(res, 401, { error: "unauthorized" });
  if (pathname === "/internal/status" && req.method === "GET") {
    pruneVaults();
    return send(res, 200, { ok: true, name: SRV_NAME, version: SRV_VERSION, vaultCount: vaults.size, pid: process.pid });
  }
  if (pathname === "/internal/register" && req.method === "POST") {
    try {
      const body = await readBody(req);
      const vault = registerVault(body && body.vault);
      return send(res, 200, { ok: true, id: vault.id, gatewayPort: PORT });
    } catch (e) {
      return send(res, e.status || 500, { error: e.message || String(e) });
    }
  }
  if (pathname === "/internal/unregister" && req.method === "POST") {
    try {
      const body = await readBody(req);
      return send(res, 200, { ok: true, removed: unregisterVault(body && body.id, body && body.instanceId) });
    } catch (e) {
      return send(res, e.status || 500, { error: e.message || String(e) });
    }
  }
  return send(res, 404, { error: "not found" });
}

function handle(req, res) {
  const pathname = String(req.url || "").split("?")[0];
  if (pathname.indexOf("/internal/") === 0) return void handleInternal(req, res, pathname);
  if (pathname === "/mcp" || pathname === "/") return void handleMcp(req, res);
  send(res, 404, { error: "not found" });
}

const server = http.createServer(handle);
server.once("error", e => {
  console.error("[BLG MCP gateway] no se pudo escuchar en 127.0.0.1:" + PORT + ":", e && e.message || e);
  process.exit(1);
});

const pruneTimer = setInterval(pruneVaults, PRUNE_MS);
pruneTimer.unref();

function shutdown() {
  clearInterval(pruneTimer);
  try { server.close(() => process.exit(0)); } catch (_) { process.exit(0); }
  setTimeout(() => process.exit(0), 500).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.title = "blg-mcp-gateway";

server.listen(PORT, "127.0.0.1", () => {
  try {
    session = ensureSession(PORT);
  } catch (e) {
    console.error("[BLG MCP gateway] no se pudo preparar la sesión:", e && e.message || e);
    process.exit(1);
  }
  console.log("[BLG MCP gateway] escuchando en http://127.0.0.1:" + PORT + "/mcp");
});
