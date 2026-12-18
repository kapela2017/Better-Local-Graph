/* ============================================================
   Better Local Graph — Servidor MCP embebido (inyectado)
   Transporte: MCP Streamable HTTP (JSON-RPC 2.0) en 127.0.0.1
   Pegar este bloque COMPLETO al FINAL de main.js (última línea).
   Solo desktop. Config en data.json:
     "mcpEnabled": true,
     "mcpPort": 27125,
     "mcpToken": "un-token-largo-y-aleatorio"
   ============================================================ */
(function () {
  "use strict";
  var PLUGIN_PROTO;
  try {
    PLUGIN_PROTO = module.exports && module.exports.default && module.exports.default.prototype;
  } catch (e) { return; }
  if (!PLUGIN_PROTO) { try { console.warn("[BLG MCP] no se encontró el prototipo del plugin"); } catch (_) {} return; }

  var http;
  try { http = require("http"); } catch (e) { return; } // móvil: sin Node, salir en silencio

  var crypto;
  try { crypto = require("crypto"); } catch (e) { crypto = null; }

  var SRV_NAME = "better-local-graph-mcp";
  var SRV_VERSION = "1.0.0";
  var DEFAULT_PORT = 27125;
  var MAX_PORT_ATTEMPTS = 100;
  var GATEWAY_HEARTBEAT_MS = 5000;
  var GATEWAY_ENSURE_TIMEOUT_MS = 8000;

  var fs = null, os = null, path = null, childProcess = null;
  try { fs = require("fs"); } catch (_) {}
  try { os = require("os"); } catch (_) {}
  try { path = require("path"); } catch (_) {}
  try { childProcess = require("child_process"); } catch (_) {}

  /* build.mjs sustituye este marcador por el código fuente del gateway. */
  var EMBEDDED_GATEWAY_SOURCE = null; /* __BLG_EMBED_GATEWAY_SOURCE__ */

  /* ---------- cliente del gateway multi-bóveda ----------
     El gateway mantiene una URL/token estables para el agente; cada instancia
     del plugin expone su servidor real en el primer puerto libre posterior a
     mcpPort y se registra mediante un secreto interno. Los tokens de bóveda
     jamás se devuelven en herramientas ni se escriben en el repo. */

  function gatewayStateDir() {
    if (process && process.env && process.env.BLG_GATEWAY_STATE_DIR) return process.env.BLG_GATEWAY_STATE_DIR;
    return path.join(os.tmpdir(), "better-local-graph-mcp");
  }

  function gatewaySessionFile(stateDir) {
    return path.join(stateDir, "gateway-session.json");
  }

  function readGatewaySession(stateDir) {
    try {
      var raw = fs.readFileSync(gatewaySessionFile(stateDir), "utf8");
      var s = JSON.parse(raw);
      if (!s || typeof s.token !== "string" || typeof s.internalSecret !== "string") return null;
      if (!Number.isFinite(Number(s.port)) || Number(s.port) <= 0) return null;
      return { port: Number(s.port), token: s.token, internalSecret: s.internalSecret, pid: s.pid || 0 };
    } catch (_) { return null; }
  }

  function gatewayJson(opts) {
    var payload = opts.body == null ? null : JSON.stringify(opts.body);
    return new Promise(function (resolve, reject) {
      var req = http.request({
        hostname: "127.0.0.1",
        port: opts.port,
        path: opts.path,
        method: opts.method || "POST",
        headers: Object.assign({
          "Content-Type": "application/json",
          "x-blg-internal": opts.internalSecret || ""
        }, payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
        timeout: opts.timeoutMs || 2500
      }, function (res) {
        var chunks = [];
        res.on("data", function (c) { chunks.push(c); });
        res.on("end", function () {
          var text = Buffer.concat(chunks).toString("utf8"), body = null;
          try { body = text ? JSON.parse(text) : null; } catch (_) {}
          if (res.statusCode < 200 || res.statusCode >= 300) {
            var err = new Error((body && (body.error || body.message)) || ("HTTP " + res.statusCode));
            err.status = res.statusCode;
            reject(err);
            return;
          }
          resolve(body);
        });
      });
      req.on("timeout", function () { req.destroy(new Error("timeout")); });
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  function sleepMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function stableHash(text) {
    text = String(text || "");
    if (crypto) return crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16);
  }

  function vaultBasePath(app) {
    try {
      if (app && app.vault && app.vault.adapter && typeof app.vault.adapter.getBasePath === "function") {
        return String(app.vault.adapter.getBasePath() || "");
      }
    } catch (_) {}
    try { return app && app.vault && typeof app.vault.getName === "function" ? String(app.vault.getName()) : "vault"; }
    catch (_) { return "vault"; }
  }

  function vaultIdentity(app) {
    var name = "vault";
    try { name = app && app.vault && typeof app.vault.getName === "function" ? String(app.vault.getName()) : name; } catch (_) {}
    var basePath = vaultBasePath(app);
    var normalized = basePath.replace(/\\/g, "/").replace(/\/+$/, "") || name;
    return { id: "vault_" + stableHash(normalized.toLowerCase()), name: name, basePath: normalized };
  }

  /* En Obsidian el __dirname del wrapper no es una API formal: la ruta real y
     portable del plugin sale de manifest.dir + FileSystemAdapter#getBasePath. */
  function pluginDirectory(plugin) {
    try {
      var dir = plugin && plugin.manifest && plugin.manifest.dir;
      var base = vaultBasePath(plugin && plugin.app);
      if (dir && base && path) return path.join(base, dir);
    } catch (_) {}
    return typeof __dirname !== "undefined" ? __dirname : "";
  }

  /* Nunca usar process.execPath: en Obsidian es Obsidian.exe y, si Electron no
     entra en modo Node, la app intenta abrir el gateway como archivo.
     El sidecar requiere un Node real del sistema (o BLG_GATEWAY_NODE explícito). */
  function findNodeExecutable() {
    try {
      var explicit = process && process.env && process.env.BLG_GATEWAY_NODE;
      if (explicit && fs.existsSync(explicit)) return explicit;
    } catch (_) {}
    try {
      var probe = childProcess.spawnSync("node", ["--version"], { stdio: "pipe", windowsHide: true, timeout: 2500 });
      if (!probe.error && probe.status === 0) return "node";
    } catch (_) {}
    return null;
  }

  function gatewaySource(opts) {
    if (typeof EMBEDDED_GATEWAY_SOURCE === "string" && EMBEDDED_GATEWAY_SOURCE) return EMBEDDED_GATEWAY_SOURCE;
    /* Fallback solo para pruebas con el módulo sin ensamblar. */
    try {
      var gatewayDir = opts.gatewayDir || (typeof __dirname !== "undefined" ? __dirname : "");
      var gatewayPath = path.join(gatewayDir, "blg-mcp-gateway.js");
      if (fs.existsSync(gatewayPath)) return fs.readFileSync(gatewayPath, "utf8");
    } catch (_) {}
    return "";
  }

  function defaultGatewayClient(opts) {
    var stateDir = gatewayStateDir();
    function status(session, timeoutMs) {
      return gatewayJson({ port: session.port, path: "/internal/status", method: "GET", internalSecret: session.internalSecret, timeoutMs: timeoutMs || 1200 });
    }
    return {
      ensure: async function () {
        if (!fs || !os || !path || !childProcess) throw new Error("Node child_process/fs no disponibles");
        var deadline = Date.now() + (opts.ensureTimeoutMs || GATEWAY_ENSURE_TIMEOUT_MS);
        var session = readGatewaySession(stateDir), spawned = false, lastError = null;
        // Si otro proceso ya publicó el gateway, úsalo aunque el bundle no lo haya arrancado.
        if (session && session.port === opts.gatewayPort) {
          try { await status(session, 1500); return session; } catch (e) { lastError = e; }
        }
        var source = gatewaySource(opts);
        if (!source) throw new Error("Falta el código del gateway MCP en main.js; regenera el bundle con npm run build");
        var nodeExe = findNodeExecutable();
        if (!nodeExe) throw new Error("No se encontró Node.js en PATH; instala Node.js o define BLG_GATEWAY_NODE para lanzar el gateway MCP");
        while (Date.now() < deadline) {
          session = readGatewaySession(stateDir);
          if (session && session.port === opts.gatewayPort) {
            try {
              await status(session);
              return session;
            } catch (e) { lastError = e; }
          }
          if (!spawned) {
            spawned = true;
            try {
              fs.mkdirSync(stateDir, { recursive: true });
              var env = Object.assign({}, process.env, {
                BLG_GATEWAY_PORT: String(opts.gatewayPort),
                BLG_GATEWAY_STATE_DIR: stateDir
              });
              var child = childProcess.spawn(nodeExe, ["-"], {
                detached: true,
                stdio: ["pipe", "ignore", "ignore"],
                windowsHide: true,
                env: env
              });
              if (child.on) child.on("error", function () {});
              if (child.stdin) {
                child.stdin.on("error", function () {});
                child.stdin.end(source, "utf8");
              }
              child.unref();
            } catch (e) { lastError = e; }
          }
          await sleepMs(150);
        }
        var err = new Error("Gateway MCP no disponible en 127.0.0.1:" + opts.gatewayPort + (lastError ? " (" + lastError.message + ")" : ""));
        err.cause = lastError;
        throw err;
      },
      register: function (session, vault) {
        return gatewayJson({ port: session.port, path: "/internal/register", body: { vault: vault }, internalSecret: session.internalSecret, timeoutMs: 2500 });
      },
      unregister: function (session, vault) {
        return gatewayJson({ port: session.port, path: "/internal/unregister", body: { id: vault.id, instanceId: vault.instanceId }, internalSecret: session.internalSecret, timeoutMs: 1200 });
      }
    };
  }

  /* ---------- utilidades compartidas con el plugin ---------- */

  // idéntico a Qf() del bundle
  function blgSlug(t) {
    return String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9_-]+/g, "-").replace(/-+/g, "-")
      .replace(/^-|-$/g, "").toLowerCase() || "nota";
  }

  // idéntico al matching de subtags de renderTagGraph()
  function tagMatches(candidate, wanted) {
    var x = String(candidate).replace(/^#/, "");
    if (x === wanted) return true;
    if (x.indexOf(wanted + "/") === 0) return true;
    var seg = x.split("/"), w = wanted.split("/"), wl = w.length;
    for (var i = 0; i + wl <= seg.length; i++) {
      var ok = true;
      for (var j = 0; j < wl; j++) { if (seg[i + j] !== w[j]) { ok = false; break; } }
      if (ok) return true;
    }
    return false;
  }

  function fileTags(app, file) {
    var c = app.metadataCache.getFileCache(file);
    var out = [];
    if (!c) return out;
    if (c.tags) for (var i = 0; i < c.tags.length; i++) out.push(String(c.tags[i].tag).replace(/^#/, ""));
    if (c.frontmatter && c.frontmatter.tags != null) {
      var arr = Array.isArray(c.frontmatter.tags) ? c.frontmatter.tags : [c.frontmatter.tags];
      for (var k = 0; k < arr.length; k++) if (arr[k] != null) out.push(String(arr[k]).replace(/^#/, "").trim());
    }
    return out;
  }

  /* ---------- búsqueda determinista de contenido (blg_search_content) ----------
     Sin índice permanente: estos helpers puros solo corren cuando la herramienta
     es invocada; nada se engancha a metadataCache ni al refresh de las vistas. */

  function normSearchText(s) {
    return String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }

  var STOP_ES = {};
  ("el la los las un una unos unas de del en y o que con para por sobre es son al su sus se lo le les a e u " +
   "como cual cuales quien quienes donde cuando cuanto cuanta hay habla hablan hablais nota notas alguna algun " +
   "alguno algo me mi tu te si no mas muy ya ser esta este esto estan están fue eran han has he").split(" ")
    .forEach(function (w) { if (w) STOP_ES[w] = 1; });

  function tokenizeSearch(q) {
    var all = normSearchText(q).split(/[^a-z0-9ñ]+/).filter(function (t) { return t.length >= 2; });
    var sig = all.filter(function (t) { return !STOP_ES[t]; });
    return sig.length ? sig : all;
  }

  function tokenPositions(haystack, tok) {
    var out = [], i = haystack.indexOf(tok);
    while (i !== -1 && out.length < 500) { out.push(i); i = haystack.indexOf(tok, i + 1); }
    return out;
  }

  function minCoverWindow(events, k) {
    var best = Infinity, have = {}, count = 0, l = 0;
    for (var r = 0; r < events.length; r++) {
      var id = events[r][1];
      if (!have[id]) count++;
      have[id] = (have[id] || 0) + 1;
      while (count === k && l <= r) {
        var span = events[r][0] - events[l][0];
        if (span < best) best = span;
        var lid = events[l][1];
        have[lid]--;
        if (!have[lid]) count--;
        l++;
      }
    }
    return best;
  }

  function makeSnippet(lineText, hitCol, ctx) {
    var t = String(lineText).trim();
    if (t.length <= ctx) return t;
    var start = Math.max(0, hitCol - Math.floor(ctx / 3));
    if (start + ctx > t.length) start = t.length - ctx;
    return (start > 0 ? "…" : "") + t.substr(start, ctx) + (start + ctx < t.length ? "…" : "");
  }

  function pickLines(rawLines, testFn, ctx, maxLines) {
    var cand = [];
    for (var i = 0; i < rawLines.length; i++) {
      var hits = testFn(rawLines[i]);
      if (hits.count > 0) cand.push({ line: i + 1, text: makeSnippet(rawLines[i], hits.col, ctx), _hits: hits.count });
    }
    cand.sort(function (a, b) { return b._hits - a._hits || a.line - b.line; });
    return cand.slice(0, maxLines).map(function (c) { return { line: c.line, text: c.text }; });
  }

  function scoreTokenSearch(raw, tokens, ctx) {
    var body = normSearchText(raw), events = [], totalOcc = 0;
    for (var k = 0; k < tokens.length; k++) {
      var pos = tokenPositions(body, tokens[k]);
      if (!pos.length) return null;
      totalOcc += pos.length;
      for (var p = 0; p < pos.length; p++) events.push([pos[p], k]);
    }
    events.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    var win = tokens.length === 1 ? tokens[0].length : minCoverWindow(events, tokens.length);
    if (!isFinite(win)) return null;
    var score = Math.round(((tokens.length * 1000) / (win + tokens.length * 8) + Math.min(totalOcc, 10) * 0.01) * 1000) / 1000;
    var rawLines = String(raw).split(/\r?\n/), ntoks = tokens.map(normSearchText);
    var matches = pickLines(rawLines, function (line) {
      var nl = normSearchText(line), c = 0, col = 0;
      for (var t = 0; t < ntoks.length; t++) {
        var ix = nl.indexOf(ntoks[t]);
        if (ix !== -1) { c++; if (!col) col = ix; }
      }
      return { count: c, col: col };
    }, ctx, 3);
    return { score: score, matches: matches };
  }

  function phraseSearch(raw, q, ctx) {
    var body = normSearchText(raw), needle = normSearchText(q).trim();
    if (!needle) return null;
    var occ = tokenPositions(body, needle);
    if (!occ.length) return null;
    var rawLines = String(raw).split(/\r?\n/);
    var matches = pickLines(rawLines, function (line) {
      var ix = normSearchText(line).indexOf(needle);
      return { count: ix === -1 ? 0 : 1, col: ix === -1 ? 0 : ix };
    }, ctx, 3);
    return { score: occ.length + Math.min(occ.length, 10) * 0.01, matches: matches };
  }

  function regexSearch(raw, source, ctx) {
    var re;
    try { re = new RegExp(source, "gi"); } catch (e) { throw { code: -32602, message: "Regex inválida: " + (e && e.message) }; }
    var rawLines = String(raw).split(/\r?\n/), total = 0;
    var matches = pickLines(rawLines, function (line) {
      re.lastIndex = 0;
      var m, c = 0, col = 0;
      while ((m = re.exec(line)) && c < 20) { c++; if (!col) col = m.index; if (!m[0]) re.lastIndex++; }
      total += c;
      return { count: c, col: col };
    }, ctx, 3);
    if (!total) return null;
    return { score: total + Math.min(total, 10) * 0.01, matches: matches };
  }

  /* Paths de las notas visibles en la vista ACTIVA del plugin (scope:'view'):
     pinboard si está activa; si no, nodos del grafo Cytoscape dibujado. */
  function currentViewPaths(app, plugin) {
    try {
      var pinH = plugin._blgPin && plugin._blgPin.attached;
      if (pinH && typeof pinH.active === "function" && pinH.active()) {
        var pinApi = (typeof globalThis !== "undefined") && globalThis.__BLG_PINBOARD;
        var st = pinApi && typeof pinApi.boardState === "function" ? pinApi.boardState(plugin) : null;
        if (st && Array.isArray(st.cards) && st.cards.length) {
          var ps = new Set();
          st.cards.forEach(function (c) { if (c && c.path) ps.add(String(c.path)); });
          if (ps.size) return ps;
        }
      }
      var view = plugin.getView && plugin.getView();
      var nodes = view && view.cy && typeof view.cy.nodes === "function" ? view.cy.nodes() : null;
      if (!nodes || typeof nodes.forEach !== "function") return null;
      var out = new Set();
      nodes.forEach(function (n) {
        var id = null;
        try { id = n && typeof n.id === "function" ? n.id() : null; } catch (_) {}
        var data = null;
        try { data = n && typeof n.data === "function" ? n.data() : null; } catch (_) {}
        var p = data && data.path ? String(data.path) : id ? String(id) : null;
        if (p && typeof globalThis !== "undefined" && globalThis.__BLG_DROPS && typeof globalThis.__BLG_DROPS.resolveFile === "function") {
          try { p = globalThis.__BLG_DROPS.resolveFile(view, p) || p; } catch (_) {}
        }
        if (p) out.add(p);
      });
      if (out.size) return out;
    } catch (_) {}
    return null;
  }

  if (typeof globalThis !== "undefined") {
    globalThis.__BLG_MCP_SEARCH = {
      normText: normSearchText,
      tokenize: tokenizeSearch,
      scoreTokens: scoreTokenSearch,
      phrase: phraseSearch,
      regex: regexSearch,
      minCoverWindow: minCoverWindow
    };
  }

  // idéntico a _sewingTargets() del bundle
  function sewingTargets(app, file) {
    var out = new Set();
    var c = app.metadataCache.getFileCache(file);
    var fm = c && c.frontmatter;
    var sv = fm && fm.sewing;
    if (sv == null) return out;
    var ls = Array.isArray(sv) ? sv : [sv];
    for (var i = 0; i < ls.length; i++) {
      var it = ls[i];
      if (typeof it !== "string") continue;
      var mm = it.match(/\[\[([^\]|#]+)/);
      var lt = (mm ? mm[1] : it).trim();
      if (!lt) continue;
      var tf = app.metadataCache.getFirstLinkpathDest(lt, file.path);
      if (tf) out.add(tf.path);
    }
    return out;
  }

  // acepta ruta exacta, ruta sin .md, wikilink o basename
  function resolveFile(app, ref) {
    if (!ref) return null;
    ref = String(ref).trim().replace(/^\[\[|\]\]$/g, "");
    var Oe = require("obsidian");
    var f = app.vault.getAbstractFileByPath(ref);
    if (f instanceof Oe.TFile) return f;
    f = app.vault.getAbstractFileByPath(ref + ".md");
    if (f instanceof Oe.TFile) return f;
    f = app.metadataCache.getFirstLinkpathDest(ref, "");
    if (f) return f;
    var low = ref.toLowerCase();
    var all = app.vault.getMarkdownFiles();
    for (var i = 0; i < all.length; i++) if (all[i].basename.toLowerCase() === low) return all[i];
    return null;
  }

  /* ---------- definición de herramientas MCP ---------- */

  function buildTools(plugin) {
    var app = plugin.app;

    return {
      blg_list_tags: {
        description: "Lista todos los tags del vault (excluyendo carpetas excluidas del plugin) con el número de notas de cada uno. Úsalo para descubrir la estructura del vault antes de pedir un grafo.",
        inputSchema: { type: "object", properties: {
          prefix: { type: "string", description: "Opcional: filtra tags que empiecen por este prefijo, p. ej. 'dev'" }
        } },
        handler: function (args) {
          var counts = {};
          var excluded = (plugin.settings && plugin.settings.excludedFolders) || [];
          var files = app.vault.getMarkdownFiles();
          for (var i = 0; i < files.length; i++) {
            var f = files[i], skip = false;
            for (var e = 0; e < excluded.length; e++) {
              if (f.path === excluded[e] || f.path.indexOf(excluded[e] + "/") === 0) { skip = true; break; }
            }
            if (skip) continue;
            var tags = fileTags(app, f), seen = new Set();
            for (var t = 0; t < tags.length; t++) {
              var tg = tags[t];
              if (!tg || seen.has(tg)) continue;
              seen.add(tg);
              counts[tg] = (counts[tg] || 0) + 1;
            }
          }
          var pfx = args && args.prefix ? String(args.prefix).replace(/^#/, "") : null;
          var out = Object.keys(counts)
            .filter(function (k) { return !pfx || k === pfx || k.indexOf(pfx) === 0; })
            .sort()
            .map(function (k) { return { tag: k, count: counts[k] }; });
          return { total: out.length, tags: out };
        }
      },

      blg_get_tag_graph: {
        description: "Devuelve el grafo de la vista tag: todas las notas que tienen el tag (o subtag) indicado, con metadatos de edad, más las aristas entre ellas (wikilinks resueltos y costuras/sewing). Es la misma lógica que la vista visual del plugin. Si el usuario está viendo una Tag View y quieres traer ESE grafo, usa current:true (sin parámetro tag) para leer el tag activo automáticamente. Si pasas tag explícitamente, se usa ese.",
        inputSchema: { type: "object", properties: {
          tag: { type: "string", description: "Tag sin #, p. ej. 'herreria' o 'dev/obsidian'. Omitir si se usa current:true." },
          current: { type: "boolean", description: "Si true, usa el tag de la Tag View actualmente abierta en pantalla. Requiere que el usuario esté en vista de tag." }
        } },
        handler: function (args) {
          var wanted;
          if (args && args.current === true) {
            var tv = plugin.tagView;
            if (!tv || !tv.tag) throw { code: -32603, message: "No hay una Tag View activa. Pide al usuario que abra una o usa el parámetro 'tag'." };
            wanted = String(tv.tag).replace(/^#/, "").trim();
          } else {
            wanted = String((args && args.tag) || "").replace(/^#/, "").trim();
          }
          if (!wanted) throw { code: -32602, message: "Falta el parámetro 'tag' o 'current:true'" };
          var files = app.vault.getMarkdownFiles().filter(function (f) {
            var tags = fileTags(app, f);
            for (var i = 0; i < tags.length; i++) if (tagMatches(tags[i], wanted)) return true;
            return false;
          });
          var minT = Infinity, maxT = -Infinity;
          files.forEach(function (f) {
            var ct = (f.stat && f.stat.ctime) || 0;
            if (ct < minT) minT = ct; if (ct > maxT) maxT = ct;
          });
          var span = (maxT - minT) || 1;
          var pathSet = new Set(files.map(function (f) { return f.path; }));
          var nodes = files.map(function (f) {
            var ct = (f.stat && f.stat.ctime) || 0;
            return {
              path: f.path, basename: f.basename,
              ctime: ct, mtime: (f.stat && f.stat.mtime) || 0,
              freshness: Math.round(((ct - minT) / span) * 1000) / 1000, // 0=antigua 1=reciente
              tags: fileTags(app, f)
            };
          });
          var edges = [], seen = new Map();
          function pushEdge(A, B, kind) {
            if (!A || !B || A === B) return;
            if (!pathSet.has(A) || !pathSet.has(B)) return;
            var k = A < B ? A + "\u0000" + B : B + "\u0000" + A;
            var ex = seen.get(k);
            if (ex) {
              // igual que el bundle: si el par ya tiene arista y además hay
              // costura, se marca (classes += " sewing"), no se descarta
              if (kind === "sewing") ex.sewn = true;
              return;
            }
            var e = { source: A, target: B, kind: kind, sewn: kind === "sewing" };
            seen.set(k, e);
            edges.push(e);
          }
          var RL = app.metadataCache.resolvedLinks || {};
          files.forEach(function (src) {
            var tgts = RL[src.path];
            if (!tgts) return;
            for (var dst in tgts) if (pathSet.has(dst)) pushEdge(src.path, dst, "wikilink");
          });
          files.forEach(function (sf) {
            sewingTargets(app, sf).forEach(function (tp) { pushEdge(sf.path, tp, "sewing"); });
          });
          var orphans = nodes
            .filter(function (n) {
              return !edges.some(function (e) { return e.source === n.path || e.target === n.path; });
            })
            .map(function (n) { return n.path; });
          return { tag: wanted, noteCount: nodes.length, nodes: nodes, edges: edges, orphans: orphans };
        }
      },

      blg_sew: {
        description: "Cose (relaciona padre→hijos) notas usando el mismo formato del plugin: agrega '[[Hijo]]' a la propiedad frontmatter 'sewing' del padre y el tag 'slug-padre/sewing/slug-hijo' al hijo. Acepta rutas, basenames o wikilinks.",
        inputSchema: { type: "object", required: ["parent", "children"], properties: {
          parent: { type: "string", description: "Nota padre (ruta o nombre)" },
          children: { type: "array", items: { type: "string" }, description: "Notas hijas (rutas o nombres)" }
        } },
        handler: async function (args) {
          var parent = resolveFile(app, args.parent);
          if (!parent) throw { code: -32602, message: "Padre no encontrado: " + args.parent };
          var kids = [], missing = [];
          (args.children || []).forEach(function (c) {
            var f = resolveFile(app, c);
            if (f && f.path !== parent.path) kids.push(f); else missing.push(String(c));
          });
          if (!kids.length) throw { code: -32602, message: "Ningún hijo válido. No encontrados: " + missing.join(", ") };
          await app.fileManager.processFrontMatter(parent, function (fm) {
            var o = Array.isArray(fm.sewing) ? fm.sewing.slice() : fm.sewing ? [fm.sewing] : [];
            var u = new Set(o.map(String));
            kids.forEach(function (k) { u.add("[[" + k.basename + "]]"); });
            fm.sewing = Array.from(u);
          });
          var pslug = blgSlug(parent.basename);
          for (var i = 0; i < kids.length; i++) {
            var k = kids[i];
            var tag = pslug + "/sewing/" + blgSlug(k.basename);
            await app.fileManager.processFrontMatter(k, function (fm) {
              var o = Array.isArray(fm.tags) ? fm.tags.slice() : fm.tags ? [fm.tags] : [];
              if (o.indexOf(tag) === -1) o.push(tag);
              fm.tags = o;
            });
          }
          var v = plugin.getView && plugin.getView();
          if (v && v.renderMode) { try { v._noRf = false; v._lastSig = null; v.renderMode(); } catch (_) {} }
          return {
            ok: true, parent: parent.path,
            sewn: kids.map(function (k) { return k.path; }),
            notFound: missing
          };
        }
      },

      blg_open_tag_view: {
        description: "Abre la vista de tag en la interfaz de Obsidian del usuario, mostrando el grafo visual del tag indicado. Úsalo cuando el usuario pida VER algo en pantalla.",
        inputSchema: { type: "object", required: ["tag"], properties: {
          tag: { type: "string", description: "Tag sin #, p. ej. 'herreria'" }
        } },
        handler: async function (args) {
          var tag = String(args.tag || "").replace(/^#/, "").trim();
          if (!tag) throw { code: -32602, message: "Falta 'tag'" };
          if (plugin.session) throw { code: -32603, message: "Hay una sesión de costura activa; ciérrala primero" };
          plugin.tagView = { tag: tag };
          await plugin.activateView();
          var v = plugin.getView && plugin.getView();
          if (v && v.renderMode) v.renderMode();
          return { ok: true, tag: tag };
        }
      },

      blg_exit_tag_view: {
        description: "Cierra la vista de tag y vuelve a la vista local del plugin.",
        inputSchema: { type: "object", properties: {} },
        handler: function () {
          if (plugin.salirVistaTag) plugin.salirVistaTag();
          else { plugin.tagView = null; var v = plugin.getView && plugin.getView(); if (v && v.renderMode) v.renderMode(); }
          return { ok: true };
        }
      },

      blg_get_note: {
        description: "Devuelve metadatos de una nota: frontmatter, tags, wikilinks salientes, backlinks, costuras y opcionalmente el contenido markdown.",
        inputSchema: { type: "object", required: ["note"], properties: {
          note: { type: "string", description: "Ruta o nombre de la nota" },
          includeContent: { type: "boolean", description: "Si true, incluye el markdown completo" }
        } },
        handler: async function (args) {
          var f = resolveFile(app, args.note);
          if (!f) throw { code: -32602, message: "Nota no encontrada: " + args.note };
          var c = app.metadataCache.getFileCache(f) || {};
          var RL = app.metadataCache.resolvedLinks || {};
          var out = Object.keys(RL[f.path] || {});
          var back = [];
          for (var src in RL) if (RL[src] && RL[src][f.path]) back.push(src);
          var res = {
            path: f.path, basename: f.basename,
            ctime: f.stat && f.stat.ctime, mtime: f.stat && f.stat.mtime,
            frontmatter: c.frontmatter || {},
            tags: fileTags(app, f),
            linksOut: out, backlinks: back,
            sewing: Array.from(sewingTargets(app, f))
          };
          if (args.includeContent) res.content = await app.vault.cachedRead(f);
          return res;
        }
      },

      blg_search_notes: {
        description: "Busca notas por coincidencia parcial en el nombre de archivo. Útil para resolver referencias ambiguas antes de coser.",
        inputSchema: { type: "object", required: ["query"], properties: {
          query: { type: "string" },
          limit: { type: "number", description: "Máximo de resultados (default 20)" }
        } },
        handler: function (args) {
          var q = String(args.query || "").toLowerCase();
          var lim = Math.max(1, Math.min(100, args.limit || 20));
          var hits = app.vault.getMarkdownFiles()
            .filter(function (f) { return f.basename.toLowerCase().indexOf(q) !== -1; })
            .slice(0, lim)
            .map(function (f) { return { path: f.path, basename: f.basename }; });
          return { count: hits.length, results: hits };
        }
      },

      blg_search_content: {
        description: "Búsqueda DETERMINISTA en el CONTENIDO (cuerpo) de las notas .md, sin índice permanente: escanea solo al invocarla y no afecta el refresh de las vistas. Úsala SIEMPRE que el usuario pregunte '¿alguna nota habla de X?', '¿dónde menciono Y?' o pida localizar texto; si menciona 'la vista actual'/'lo que estoy viendo'/'esta vista', usa scope:'view' (solo los nodos de la vista activa del plugin). PROHIBIDO usar terminal/find/grep para buscar contenido de notas: esta herramienta es la única vía determinista. Modos: 'tokens' (default; ignora tildes/mayúsculas y stopwords, exige TODOS los tokens y puntúa por proximidad), 'phrase' (subcadena literal) y 'regex'. Devuelve path, score y líneas exactas; después llama a blg_get_note(path, includeContent:true). No busca por nombre de archivo (usa blg_search_notes).",
        inputSchema: { type: "object", required: ["query"], properties: {
          query: { type: "string", description: "Texto a buscar (o patrón si mode='regex')" },
          mode: { type: "string", enum: ["tokens", "phrase", "regex"], description: "Estrategia de matching (default 'tokens')" },
          scope: { type: "string", enum: ["vault", "view"], description: "'vault' (default): toda la bóveda; 'view': solo las notas del grafo/vista actual del plugin (local, tag, sewing o pinboard)" },
          folder: { type: "string", description: "Opcional: limita a una carpeta (prefijo)" },
          tag: { type: "string", description: "Opcional: limita a notas con este tag (sin #), mismo matching de subtags que el plugin" },
          limit: { type: "number", description: "Máximo de resultados (default 10, máx 50)" },
          maxFiles: { type: "number", description: "Máximo de archivos a escanear (default 5000); si se alcanza, truncated=true" },
          contextChars: { type: "number", description: "Longitud máxima del snippet por línea (default 160)" }
        } },
        handler: async function (args) {
          var q = String((args && args.query) || "");
          if (!q.trim()) throw { code: -32602, message: "Falta el parámetro 'query'" };
          var mode = String(args.mode || "tokens").toLowerCase();
          if (mode !== "tokens" && mode !== "phrase" && mode !== "regex") throw { code: -32602, message: "mode debe ser 'tokens', 'phrase' o 'regex'" };
          var scope = String(args.scope || "vault").toLowerCase();
          if (scope !== "vault" && scope !== "view") throw { code: -32602, message: "scope debe ser 'vault' o 'view'" };
          var lim = Math.max(1, Math.min(50, args.limit || 10));
          var maxFiles = Math.max(1, Math.min(50000, args.maxFiles || 5000));
          var ctx = Math.max(40, Math.min(500, args.contextChars || 160));
          var folder = args.folder ? String(args.folder).replace(/\/+$/, "").trim() : null;
          var tag = args.tag ? String(args.tag).replace(/^#/, "").trim() : null;
          var tokens = mode === "tokens" ? tokenizeSearch(q) : null;
          if (mode === "tokens" && !tokens.length) throw { code: -32602, message: "La query no contiene tokens buscables" };

          var excluded = (plugin.settings && plugin.settings.excludedFolders) || [];
          var files = app.vault.getMarkdownFiles().filter(function (f) {
            for (var e = 0; e < excluded.length; e++) {
              if (f.path === excluded[e] || f.path.indexOf(excluded[e] + "/") === 0) return false;
            }
            if (folder && f.path !== folder && f.path.indexOf(folder + "/") !== 0) return false;
            if (f.stat && f.stat.size > 2 * 1024 * 1024) return false;
            return true;
          });
          if (tag) {
            files = files.filter(function (f) {
              var tags = fileTags(app, f);
              for (var i = 0; i < tags.length; i++) if (tagMatches(tags[i], tag)) return true;
              return false;
            });
          }
          if (scope === "view") {
            var viewPaths = currentViewPaths(app, plugin);
            if (!viewPaths) throw { code: -32603, message: "No hay una vista Better Local Graph activa con nodos; abre la vista o usa scope:'vault'" };
            files = files.filter(function (f) { return viewPaths.has(f.path); });
          }
          var truncated = files.length > maxFiles;
          if (truncated) files = files.slice(0, maxFiles);

          var t0 = Date.now(), scored = [];
          for (var i = 0; i < files.length; i += 8) {
            var batch = files.slice(i, i + 8);
            var texts = await Promise.all(batch.map(function (f) {
              return app.vault.cachedRead(f).catch(function () { return null; });
            }));
            for (var b = 0; b < batch.length; b++) {
              var raw = texts[b];
              if (raw == null) continue;
              var r = mode === "tokens" ? scoreTokenSearch(raw, tokens, ctx)
                    : mode === "phrase" ? phraseSearch(raw, q, ctx)
                    : regexSearch(raw, q, ctx);
              if (r) scored.push({
                path: batch[b].path, basename: batch[b].basename,
                score: r.score, matches: r.matches,
                mtime: (batch[b].stat && batch[b].stat.mtime) || 0
              });
            }
          }
          scored.sort(function (a, b) {
            return b.score - a.score || b.mtime - a.mtime || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
          });
          var out = scored.slice(0, lim).map(function (s) {
            return { path: s.path, basename: s.basename, score: s.score, matches: s.matches };
          });
          var res = { query: q, mode: mode, scope: scope, results: out, searchedFiles: files.length, elapsedMs: Date.now() - t0 };
          if (tokens) res.tokens = tokens;
          if (truncated) res.truncated = true;
          if (!out.length && mode === "tokens") res.hint = "Sin resultados: prueba mode='phrase' con la cadena literal o menos tokens.";
          return res;
        }
      },
      /* ===== NUEVA HERRAMIENTA: estado de la vista actual del plugin ===== */
      blg_get_current_view: {
        description: "Detecta qué está viendo el usuario en el plugin Better Local Graph AHORA MISMO: vista local (nota central), vista de tag (Tag View con un tag concreto y selección), pizarra de notas fijadas (pin board) o sesión de costura (sewing). Úsalo PRIMERO cuando el usuario diga 'la vista actual', 'lo que estoy viendo', 'trae lo que tengo en pantalla', 'esta vista' o pida trabajar con lo que ve sin nombrar un archivo. No modifica nada; solo lee el estado. Después, según el modo devuelto, usa la herramienta adecuada: mode='local' → blg_get_active_note_relations; mode='tag' → blg_get_tag_graph con current:true o con el tag devuelto; mode='pinboard' → blg_pin_board con action:'get'; mode='sewing' → usa los datos de sewing de la respuesta.",
        inputSchema: { type: "object", properties: {} },
        handler: function () {
          var view = plugin.getView && plugin.getView();
          var result = { mode: "unknown" };

          // --- helper: bookmark info ---
          var bm = plugin.bookmark || null;
          var bmInfo = null;
          if (bm) {
            var bmFile = app.vault.getAbstractFileByPath(bm.path);
            bmInfo = {
              path: bm.path,
              basename: bm.name || (bmFile ? bmFile.basename : bm.path.replace(/\.md$/, "").split("/").pop())
            };
          }
          function activeIsBookmarkFn(activePath) {
            if (!bmInfo || !activePath) return false;
            return activePath === bmInfo.path;
          }

          // --- pizarra de notas fijadas (cubre la vista local/tag) ---
          var pinH = plugin._blgPin && plugin._blgPin.attached;
          if (pinH && typeof pinH.active === "function" && pinH.active()) {
            result.mode = "pinboard";
            var pbCards = (plugin.settings && plugin.settings.pinBoard && plugin.settings.pinBoard.cards) || {};
            result.pinnedCount = Object.keys(pbCards).length;
            var pbSel = (typeof pinH.selected === "function") ? pinH.selected() : [];
            result.selectedNotes = pbSel.map(function (p) {
              var pf = app.vault.getAbstractFileByPath(p);
              return { path: p, basename: pf ? pf.basename : p.replace(/\.md$/, "").split("/").pop() };
            });
            result.selectionCount = result.selectedNotes.length;
            result.bookmark = bmInfo;
            result.message = "El usuario está viendo la pizarra de notas fijadas (pin board). Usa la herramienta blg_pin_board con action:'get' para leer su estado completo o con open/close/pin/unpin/focus/fit para manipularla.";
            return result;
          }

          // --- sesión de costura ---
          if (plugin.session) {
            var s = plugin.session;
            result.mode = "sewing";
            result.sewing = {
              parentPath: s.parentPath || null,
              parentName: s.parentName || null,
              children: (s.children || []).map(function (c) {
                return { path: c.path, basename: c.name };
              })
            };
            result.bookmark = bmInfo;
            result.activeIsBookmark = activeIsBookmarkFn(s.parentPath);
            return result;
          }

          // --- Tag View ---
          if (plugin.tagView && plugin.tagView.tag) {
            result.mode = "tag";
            result.tag = plugin.tagView.tag;
            var sel = (view && view._sel) ? view._sel : [];
            result.selectedNotes = (sel || []).map(function (p) {
              var f = app.vault.getAbstractFileByPath(p);
              return { path: p, basename: f ? f.basename : p.replace(/\.md$/, "").split("/").pop() };
            });
            result.selectionCount = result.selectedNotes.length;
            result.bookmark = bmInfo;
            var mv = app.workspace.getActiveViewOfType && app.workspace.getActiveViewOfType(require("obsidian").MarkdownView);
            var actF = (mv && mv.file) ? mv.file.path : (app.workspace.getActiveFile ? app.workspace.getActiveFile() : null);
            result.activeIsBookmark = activeIsBookmarkFn(actF ? actF.path || actF : null);
            return result;
          }

          // --- vista local ---
          if (view && view.currentPath) {
            result.mode = "local";
            var f = app.vault.getAbstractFileByPath(view.currentPath);
            result.localNote = {
              path: view.currentPath,
              basename: f ? f.basename : view.currentPath.replace(/\.md$/, "").split("/").pop()
            };
            result.bookmark = bmInfo;
            result.activeIsBookmark = activeIsBookmarkFn(view.currentPath);
            return result;
          }

          // --- no se detectó nada ---
          result.bookmark = bmInfo;
          result.message = "No se detectó ninguna vista activa del plugin. Abre una nota o una Tag View.";
          return result;
        }
      },

      /* ===== nota activa (vista estándar/local) + relaciones salientes ===== */
      blg_get_active_note_relations: {
        description: "Detecta la nota ACTIVA en la vista estándar (local) de Obsidian — la misma que muestra el grafo local del plugin — y devuelve sus relaciones SALIENTES: wikilinks resueltos y costuras (sewing). IMPORTANTE: esta herramienta solo aplica cuando el usuario está en la VISTA LOCAL (no en Tag View ni en sesión de costura). Si el usuario dice 'la vista actual' o 'lo que estoy viendo', llama PRIMERO a blg_get_current_view para saber el modo. Las costuras se priorizan y se marcan con kind='sewing'. Si una relación es a la vez wikilink y costura, se marca sewn=true.",
        inputSchema: { type: "object", properties: {
          includeBacklinks: { type: "boolean", description: "Si true, incluye también las relaciones ENTRANTES (backlinks y costuras que apuntan a esta nota). Default false." },
          includeContent:   { type: "boolean", description: "Si true, incluye el markdown completo de la nota activa. Default false." },
          sewingOnly:       { type: "boolean", description: "Si true, devuelve únicamente las relaciones de tipo sewing (ignora wikilinks puros). Default false." }
        } },
        handler: async function (args) {
          args = args || {};
          var Oe = require("obsidian");

          // --- 1) resolver la nota activa igual que la vista local del plugin ---
          // preferimos el MarkdownView activo (la nota que el usuario está editando/viendo);
          // si no hay, caemos a getActiveFile() — idéntico patrón al de renderMode() del bundle.
          var active = null;
          var mv = app.workspace.getActiveViewOfType(Oe.MarkdownView);
          if (mv && mv.file) active = mv.file;
          if (!active) active = app.workspace.getActiveFile();

          if (!(active instanceof Oe.TFile) || active.extension !== "md") {
            throw { code: -32603, message: "No hay ninguna nota markdown activa en la vista estándar." };
          }

          var sewingOnly = !!args.sewingOnly;

          // --- 2) relaciones SALIENTES ---
          var sewOut = sewingTargets(app, active);           // Set<path> de costuras salientes
          var RL = app.metadataCache.resolvedLinks || {};
          var linkOut = RL[active.path] || {};

          var outMap = new Map(); // path -> edge
          function put(path, kind) {
            if (!path || path === active.path) return;
            var ex = outMap.get(path);
            if (ex) { if (kind === "sewing") ex.sewn = true; return; }
            var tf = app.vault.getAbstractFileByPath(path);
            outMap.set(path, {
              path: path,
              basename: tf ? tf.basename : path.replace(/\.md$/, "").split("/").pop(),
              kind: kind,
              sewn: kind === "sewing"
            });
          }
          // costuras primero (prioridad), luego wikilinks
          sewOut.forEach(function (p) { put(p, "sewing"); });
          if (!sewingOnly) {
            for (var dst in linkOut) if (linkOut.hasOwnProperty(dst)) put(dst, "wikilink");
          } else {
            // en modo sewingOnly, marcamos sewn en los que además son wikilink
            for (var d2 in linkOut) if (outMap.has(d2)) outMap.get(d2).sewn = true;
          }
          var outgoing = Array.from(outMap.values());

          var result = {
            active: {
              path: active.path,
              basename: active.basename,
              ctime: active.stat && active.stat.ctime,
              mtime: active.stat && active.stat.mtime,
              tags: fileTags(app, active)
            },
            outgoing: outgoing,
            sewingOutCount: outgoing.filter(function (e) { return e.kind === "sewing"; }).length,
            outgoingCount: outgoing.length
          };

          // --- 3) relaciones ENTRANTES (opcional) ---
          if (args.includeBacklinks) {
            var inMap = new Map();
            function putIn(srcPath, kind) {
              if (!srcPath || srcPath === active.path) return;
              var ex = inMap.get(srcPath);
              if (ex) { if (kind === "sewing") ex.sewn = true; return; }
              var sf = app.vault.getAbstractFileByPath(srcPath);
              inMap.set(srcPath, {
                path: srcPath,
                basename: sf ? sf.basename : srcPath.replace(/\.md$/, "").split("/").pop(),
                kind: kind,
                sewn: kind === "sewing"
              });
            }
            // costuras entrantes: notas cuyo sewing apunta a la activa
            var all = app.vault.getMarkdownFiles();
            for (var i = 0; i < all.length; i++) {
              var f = all[i];
              if (f.path === active.path) continue;
              if (sewingTargets(app, f).has(active.path)) putIn(f.path, "sewing");
            }
            // backlinks por wikilink
            if (!sewingOnly) {
              for (var src in RL) {
                if (RL[src] && RL[src][active.path]) putIn(src, "wikilink");
              }
            } else {
              for (var src2 in RL) {
                if (RL[src2] && RL[src2][active.path] && inMap.has(src2)) inMap.get(src2).sewn = true;
              }
            }
            var incoming = Array.from(inMap.values());
            result.incoming = incoming;
            result.sewingInCount = incoming.filter(function (e) { return e.kind === "sewing"; }).length;
            result.incomingCount = incoming.length;
          }

          if (args.includeContent) result.content = await app.vault.cachedRead(active);
          return result;
        }
      },

      /* ===== pizarra de notas fijadas (pin board) ===== */
      blg_pin_board: {
        description: "Gestiona la pizarra de notas fijadas (pin board) de Better Local Graph: el tablero visual donde el usuario fija notas como tarjetas conectadas por costuras. Acciones: 'get' = estado completo (¿activa?, tarjetas con posición/carpeta/disponibilidad, selección, cámara y aristas de costura entre tarjetas) — funciona con la pizarra cerrada; 'open' = abre el panel BLG si hace falta y ACTIVA la pizarra en pantalla; 'close' = sale de la pizarra conservando pines y distribución; 'pin' = fija notas nuevas (no duplica ni mueve las existentes); 'unpin' = quita notas de la pizarra (NO borra las notas ni sus costuras; sirve también para tarjetas cuya nota ya no existe); 'focus' = activa la pizarra si hace falta y centra la cámara en la tarjeta; 'fit' = encuadra todas las tarjetas. Úsala cuando el usuario diga 'mi pizarra', 'lo que tengo pineado/fijado', 'fija esta nota', 'quítala de la pizarra' o pida verla en pantalla. Si una referencia es ambigua (varias notas con el mismo nombre) se devuelven los candidatos sin elegir ninguno: pide al usuario que precise la ruta. Las costuras entre tarjetas se crean con blg_sew, no aquí.",
        inputSchema: { type: "object", required: ["action"], properties: {
          action: { type: "string", enum: ["get", "open", "close", "pin", "unpin", "focus", "fit"], description: "Operación a ejecutar." },
          notes: { type: "array", items: { type: "string" }, description: "Requerido para pin/unpin/focus: rutas, basenames o wikilinks (focus usa solo el primero)." }
        } },
        handler: async function (args) {
          args = args || {};
          var api = (typeof globalThis !== "undefined") && globalThis.__BLG_PINBOARD;
          if (!api || typeof api.boardState !== "function") throw { code: -32603, message: "El módulo de la pizarra no está disponible en esta sesión de Obsidian." };
          var action = String(args.action || "").toLowerCase().trim();
          var refs = Array.isArray(args.notes) ? args.notes.filter(function (s) { return s != null && String(s).trim(); }) : [];
          /* Resolución estricta: ruta exacta (con o sin .md), basename ÚNICO y,
             como último recurso, el resolvedor de Obsidian. Un basename con
             varias notas NO se elige: se reporta ambiguo con candidatos. */
          function resolveStrict(ref) {
            var Oe2 = require("obsidian");
            var r = String(ref || "").trim().replace(/^\[\[|\]\]$/g, "");
            if (!r) return { file: null };
            var f = app.vault.getAbstractFileByPath(r);
            if (f instanceof Oe2.TFile) return { file: f };
            f = app.vault.getAbstractFileByPath(r + ".md");
            if (f instanceof Oe2.TFile) return { file: f };
            var low = r.toLowerCase(), matches = [];
            var all = app.vault.getMarkdownFiles();
            for (var i = 0; i < all.length; i++) if (all[i].basename.toLowerCase() === low) matches.push(all[i].path);
            if (matches.length === 1) return { file: app.vault.getAbstractFileByPath(matches[0]) };
            if (matches.length > 1) return { file: null, ambiguous: matches };
            f = app.metadataCache.getFirstLinkpathDest(r, "");
            if (f) return { file: f };
            return { file: null };
          }
          /* Para unpin/focus la nota puede ya no existir: también se resuelve
             contra las rutas pineadas (exacta o basename único). */
          function resolvePinned(ref) {
            var got = resolveStrict(ref);
            if (got.file) return { path: got.file.path };
            var r = String(ref || "").trim().replace(/^\[\[|\]\]$/g, "");
            var pinned = api.boardState(plugin).cards.map(function (c) { return c.path; });
            if (pinned.indexOf(r) >= 0) return { path: r };
            if (pinned.indexOf(r + ".md") >= 0) return { path: r + ".md" };
            var low = r.toLowerCase();
            var matches = pinned.filter(function (p) { return p.replace(/\.md$/i, "").split("/").pop().toLowerCase() === low; });
            if (matches.length === 1) return { path: matches[0] };
            if (matches.length > 1) return { path: null, ambiguous: matches };
            if (got.ambiguous) return { path: null, ambiguous: got.ambiguous };
            return { path: null };
          }
          async function ensureOpen() {
            var opened = await api.openBoard(plugin);
            if (!opened) throw { code: -32603, message: "No se pudo activar la pizarra: el panel Better Local Graph no está disponible." };
          }
          switch (action) {
            case "get":
              return api.boardState(plugin);
            case "open": {
              await ensureOpen();
              return { ok: true, active: true, pinnedCount: api.boardState(plugin).pinnedCount };
            }
            case "close":
              api.closeBoard(plugin);
              return { ok: true, active: false };
            case "fit": {
              await ensureOpen();
              if (!api.fitBoard(plugin)) throw { code: -32603, message: "No se pudo encuadrar la pizarra." };
              return { ok: true };
            }
            case "focus": {
              if (!refs.length) throw { code: -32602, message: "focus requiere 'notes' con la nota a enfocar" };
              var fp = resolvePinned(refs[0]);
              if (fp.ambiguous) return { ok: false, error: "ambiguous", ref: String(refs[0]), candidates: fp.ambiguous };
              if (!fp.path) throw { code: -32602, message: "No hay ninguna tarjeta pineada para: " + refs[0] };
              await ensureOpen();
              if (!api.focusCard(plugin, fp.path)) throw { code: -32603, message: "No se pudo enfocar la tarjeta: " + fp.path };
              return { ok: true, focused: fp.path };
            }
            case "pin": {
              if (!refs.length) throw { code: -32602, message: "pin requiere 'notes' (array de rutas o nombres)" };
              var pinned = [], already = [], notFound = [], ambiguous = [];
              refs.forEach(function (r) {
                var got = resolveStrict(r);
                if (got.ambiguous) { ambiguous.push({ ref: String(r), candidates: got.ambiguous }); return; }
                if (!got.file) { notFound.push(String(r)); return; }
                if (api.isPinned(plugin, got.file.path)) { already.push(got.file.path); return; }
                api.pin(plugin, got.file); pinned.push(got.file.path);
              });
              return { ok: !notFound.length && !ambiguous.length, pinned: pinned, alreadyPinned: already,
                notFound: notFound, ambiguous: ambiguous, pinnedCount: api.boardState(plugin).pinnedCount };
            }
            case "unpin": {
              if (!refs.length) throw { code: -32602, message: "unpin requiere 'notes' (array de rutas o nombres)" };
              var unpinned = [], notPinned = [], notFound2 = [], ambiguous2 = [];
              refs.forEach(function (r) {
                var got = resolvePinned(r);
                if (got.ambiguous) { ambiguous2.push({ ref: String(r), candidates: got.ambiguous }); return; }
                if (!got.path) { notFound2.push(String(r)); return; }
                if (!api.isPinned(plugin, got.path)) { notPinned.push(got.path); return; }
                api.unpin(plugin, got.path); unpinned.push(got.path);
              });
              return { ok: !notFound2.length && !ambiguous2.length, unpinned: unpinned, notPinned: notPinned,
                notFound: notFound2, ambiguous: ambiguous2, pinnedCount: api.boardState(plugin).pinnedCount };
            }
            default:
              throw { code: -32602, message: "action desconocida: '" + action + "'. Usa get|open|close|pin|unpin|focus|fit." };
          }
        }
      },
    };
  }

  /* ---------- servidor HTTP + JSON-RPC (MCP Streamable HTTP) ---------- */

  function BlgMcpServer(plugin) {
    var st = plugin.settings || {};
    this.plugin = plugin;
    this.gatewayPort = Number(st.mcpPort) || DEFAULT_PORT;
    this.requestedPort = this.gatewayPort + 1; // el gateway conserva el puerto público
    this.port = null;
    this.token = typeof st.mcpToken === "string" ? st.mcpToken : "";
    this.tools = buildTools(plugin);
    this.srv = null;
    this.gatewayClient = null;
    this.gatewaySession = null;
    this.gatewayError = null;
    this.heartbeatTimer = null;
    this.gatewayRetryTimer = null;
    this.gatewayRetryDelay = GATEWAY_HEARTBEAT_MS;
    this.vaultRegistration = null;
    this.stopped = false;
    this.instanceId = crypto ? crypto.randomBytes(8).toString("hex") : String(Date.now()) + "_" + String(Math.random()).slice(2);
    if (!this.token) {
      this.token = crypto ? crypto.randomBytes(24).toString("hex") : String(Math.random()).slice(2) + Date.now();
      try {
        plugin.settings.mcpToken = this.token;
        plugin.saveSettings && plugin.saveSettings();
        console.log("[BLG MCP] token generado y guardado en data.json (mcpToken)");
      } catch (_) {
        console.log("[BLG MCP] token de sesión generado (no persistido)");
      }
    }
  }

  BlgMcpServer.prototype._listenFreePort = async function () {
    var lastError = null;
    for (var i = 0; i < MAX_PORT_ATTEMPTS; i++) {
      var candidate = this.requestedPort + i;
      var srv = http.createServer((function (self) { return function (req, res) { self._handle(req, res); }; })(this));
      try {
        await new Promise((function (self, server, port) {
          return function (resolve, reject) {
            function onError(err) { reject(err); }
            server.once("error", onError);
            server.listen(port, "127.0.0.1", function () {
              server.removeListener("error", onError);
              resolve();
            });
          };
        })(this, srv, candidate));
        this.srv = srv;
        this.port = candidate;
        var self = this;
        this.srv.on("error", function (e) {
          console.warn("[BLG MCP] error del servidor de bóveda:", e && e.message);
          self.gatewayError = e;
        });
        console.log("[BLG MCP] bóveda escuchando internamente en http://127.0.0.1:" + this.port + "/mcp");
        return;
      } catch (e) {
        lastError = e;
        try { srv.close(); } catch (_) {}
        if (!e || e.code !== "EADDRINUSE") throw e;
      }
    }
    var err = new Error("No hay puerto MCP libre en el rango " + this.requestedPort + "-" + (this.requestedPort + MAX_PORT_ATTEMPTS - 1));
    err.cause = lastError;
    throw err;
  };

  BlgMcpServer.prototype.toolsPayload = function () {
    var self = this;
    return Object.keys(this.tools).map(function (name) {
      var t = self.tools[name];
      return { name: name, description: t.description, inputSchema: t.inputSchema };
    });
  };

  BlgMcpServer.prototype._connectGateway = async function () {
    if (this.stopped) return;
    if (this.plugin.settings && this.plugin.settings.mcpGatewayEnabled === false) return;
    if (this.heartbeatTimer) { try { clearInterval(this.heartbeatTimer); } catch (_) {} this.heartbeatTimer = null; }
    var factory = (typeof globalThis !== "undefined" && globalThis.__BLG_MCP_GATEWAY_CLIENT_FACTORY) || defaultGatewayClient;
    this.gatewayClient = factory({ gatewayPort: this.gatewayPort, gatewayDir: pluginDirectory(this.plugin), ensureTimeoutMs: GATEWAY_ENSURE_TIMEOUT_MS });
    this.gatewaySession = await this.gatewayClient.ensure();
    if (this.stopped) return;
    var identity = vaultIdentity(this.plugin.app);
    this.vaultRegistration = {
      id: identity.id,
      name: identity.name,
      basePath: identity.basePath,
      instanceId: this.instanceId,
      pid: typeof process !== "undefined" ? process.pid : 0,
      url: "http://127.0.0.1:" + this.port,
      token: this.token,
      tools: this.toolsPayload(),
      registeredAt: new Date().toISOString()
    };
    var self = this;
    async function register() {
      self.vaultRegistration.lastSeenAt = new Date().toISOString();
      try {
        await self.gatewayClient.register(self.gatewaySession, self.vaultRegistration);
      } catch (e) {
        // El gateway pudo morir o reiniciarse: vuelve a asegurarlo y registra
        // esta bóveda en el mismo ciclo, sin recargar Obsidian.
        self.gatewayError = e;
        self.gatewaySession = await self.gatewayClient.ensure();
        await self.gatewayClient.register(self.gatewaySession, self.vaultRegistration);
      }
      self.gatewayError = null;
    }
    await register();
    if (this.stopped) return;
    this.heartbeatTimer = setInterval(function () {
      register().catch(function (e) {
        self.gatewayError = e;
        console.warn("[BLG MCP] heartbeat del gateway falló:", e && e.message);
      });
    }, GATEWAY_HEARTBEAT_MS);
    if (this.heartbeatTimer && typeof this.heartbeatTimer.unref === "function") this.heartbeatTimer.unref();
    console.log("[BLG MCP] bóveda registrada en gateway http://127.0.0.1:" + this.gatewaySession.port + "/mcp (" + identity.name + ")");
  };

  BlgMcpServer.prototype.start = async function () {
    await this._listenFreePort();
    if (this.stopped) return this;
    try {
      await this._connectGateway();
      this.gatewayRetryDelay = GATEWAY_HEARTBEAT_MS;
    } catch (e) {
      this.gatewayError = e;
      console.warn("[BLG MCP] gateway multi-bóveda no disponible:", e && e.message);
      if (!this.stopped && !this.gatewayRetryTimer) {
        var self = this;
        var schedule = function () {
          if (self.stopped) return;
          self.gatewayRetryTimer = setTimeout(async function () {
            self.gatewayRetryTimer = null;
            try {
              await self._connectGateway();
              self.gatewayRetryDelay = GATEWAY_HEARTBEAT_MS;
              console.log("[BLG MCP] gateway multi-bóveda recuperado");
            } catch (err) {
              self.gatewayError = err;
              self.gatewayRetryDelay = Math.min(self.gatewayRetryDelay * 2, 60000);
              schedule();
            }
          }, self.gatewayRetryDelay);
          if (self.gatewayRetryTimer && typeof self.gatewayRetryTimer.unref === "function") self.gatewayRetryTimer.unref();
        };
        schedule();
      }
    }
    return this;
  };

  BlgMcpServer.prototype.agentConfig = async function () {
    if (!this.gatewaySession) throw (this.gatewayError || new Error("Gateway MCP no inicializado"));
    return { port: this.gatewaySession.port, token: this.gatewaySession.token };
  };

  BlgMcpServer.prototype.stop = function () {
    this.stopped = true;
    if (this.heartbeatTimer) { try { clearInterval(this.heartbeatTimer); } catch (_) {} this.heartbeatTimer = null; }
    if (this.gatewayRetryTimer) { try { clearInterval(this.gatewayRetryTimer); } catch (_) {} this.gatewayRetryTimer = null; }
    if (this.gatewayClient && this.gatewaySession && this.vaultRegistration) {
      try { this.gatewayClient.unregister(this.gatewaySession, this.vaultRegistration).catch(function () {}); } catch (_) {}
    }
    try { this.srv && this.srv.close(); } catch (_) {}
    this.srv = null;
  };

  BlgMcpServer.prototype._handle = function (req, res) {
    var self = this;
    function send(status, obj) {
      var body = obj === undefined ? "" : JSON.stringify(obj);
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body)
      });
      res.end(body);
    }
    var url = (req.url || "").split("?")[0];
    if (url !== "/mcp" && url !== "/") return send(404, { error: "not found" });

    // auth
    var auth = req.headers["authorization"] || "";
    if (auth !== "Bearer " + this.token) return send(401, { error: "unauthorized" });

    if (req.method === "GET") return send(405, { error: "SSE stream no soportado; usar POST" });
    if (req.method !== "POST") return send(405, { error: "method not allowed" });

    var chunks = [], size = 0;
    req.on("data", function (c) {
      size += c.length;
      if (size > 4 * 1024 * 1024) { req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", function () {
      var msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch (e) { return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }

      var batch = Array.isArray(msg) ? msg : [msg];
      Promise.all(batch.map(function (m) { return self._dispatch(m); }))
        .then(function (results) {
          var replies = results.filter(function (r) { return r !== undefined; });
          if (!replies.length) return send(202); // solo notificaciones
          send(200, Array.isArray(msg) ? replies : replies[0]);
        })
        .catch(function (e) {
          send(500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: String(e && e.message || e) } });
        });
    });
  };

  BlgMcpServer.prototype._dispatch = async function (m) {
    if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") {
      return { jsonrpc: "2.0", id: (m && m.id) || null, error: { code: -32600, message: "Invalid request" } };
    }
    var isNotification = (m.id === undefined || m.id === null) && m.method.indexOf("notifications/") === 0;
    if (isNotification) return undefined; // notifications/initialized, etc.

    var self = this;
    function ok(result) { return { jsonrpc: "2.0", id: m.id, result: result }; }
    function err(code, message) { return { jsonrpc: "2.0", id: m.id, error: { code: code, message: message } }; }

    try {
      switch (m.method) {
        case "initialize":
          return ok({
            protocolVersion: (m.params && m.params.protocolVersion) || "2025-06-18",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: SRV_NAME, version: SRV_VERSION }
          });

        case "ping":
          return ok({});

        case "tools/list":
          return ok({
            tools: Object.keys(self.tools).map(function (name) {
              var t = self.tools[name];
              return { name: name, description: t.description, inputSchema: t.inputSchema };
            })
          });

        case "tools/call": {
          var p = m.params || {};
          var tool = self.tools[p.name];
          if (!tool) return err(-32602, "Herramienta desconocida: " + p.name);
          try {
            var result = await tool.handler(p.arguments || {});
            return ok({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }], isError: false });
          } catch (te) {
            if (te && te.code) return err(te.code, te.message);
            return ok({ content: [{ type: "text", text: "Error: " + String(te && te.message || te) }], isError: true });
          }
        }

        default:
          return err(-32601, "Método no soportado: " + m.method);
      }
    } catch (e) {
      return err(-32603, String(e && e.message || e));
    }
  };

  /* ---------- inyección: envolver onload / onunload ---------- */

  var _onload = PLUGIN_PROTO.onload;
  var _onunload = PLUGIN_PROTO.onunload;

  PLUGIN_PROTO.onload = async function () {
    await _onload.call(this);
    try {
      var st = this.settings || {};
      if (st.mcpEnabled === false) return; // opt-out explícito
      this._blgMcp = new BlgMcpServer(this);
      await this._blgMcp.start(); // puerto local + gateway listos antes de terminar onload
    } catch (e) {
      try { console.warn("[BLG MCP] no se pudo iniciar:", e && e.message); } catch (_) {}
    }
  };

  PLUGIN_PROTO.onunload = function () {
    try { this._blgMcp && this._blgMcp.stop(); this._blgMcp = null; } catch (_) {}
    return _onunload.call(this);
  };
})();
