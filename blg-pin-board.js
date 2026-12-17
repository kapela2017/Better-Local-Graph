/* ============================================================
   Better Local Graph — Pizarra de notas fijadas (inyectado).
   Añadir este módulo DESPUÉS de blg-tag-mindmap.js y ANTES de
   blg-folder-drops.js al regenerar main.js (drops debe quedar
   al final: test-folder-drops.js exige paridad marker→EOF).
   Desktop únicamente. Estado visual en settings.pinBoard (data.json);
   las relaciones creadas desde el board usan costuras reales del plugin.
   La pizarra es un MODO del mismo panel de BLG (no ItemView ni
   modal): cubre el área del grafo y se sale con el mismo botón.
   Refresco incremental: fijar/desfijar/editar parchea UNA
   tarjeta y sus aristas; jamás reconstruye el grafo ni mueve
   otras tarjetas o la cámara.
   ============================================================ */
(function () {
  "use strict";
  var PLUGIN_PROTO;
  try { PLUGIN_PROTO = module.exports && module.exports.default && module.exports.default.prototype; } catch (_) { return; }
  if (!PLUGIN_PROTO) return;
  var Oe;
  try { Oe = require("obsidian"); } catch (_) { return; } // móvil

  var pluginInstance = null, warned = false;
  function warn(e) { if (!warned) { warned = true; try { console.warn("[BLG PinBoard]", e); } catch (_) {} } }
  function T(key) { return typeof L === "function" ? L(key) : key; }
  function msg(key) { var x = T(key); return typeof x === "function" ? x.apply(null, Array.prototype.slice.call(arguments, 1)) : x; }
  function notice(key) { new Oe.Notice(msg.apply(null, arguments)); }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function svg(tag, parent, attrs) {
    var el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(el);
    return el;
  }

  var CARD_W = 220, CARD_H_EST = 150, SPOT_GAP = 26;
  var DEFAULT_DATE_FONT = '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive';
  var DEFAULT_DATE_COLOR = "#8b6f47";

  /* Colores persistidos: solo hex de 6 dígitos (lo que emite el color picker). */
  function normalizeColor(v) {
    var s = String(v || "").trim();
    return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : null;
  }
  function edgeKey(from, to) { return from + "\0" + to; }
  /* Selección ordenada: 2 = primera→segunda; N = primera padre de todas o cadena. */
  function relationPairs(paths, mode) {
    var raw = Array.isArray(paths) ? paths : [];
    var ps = raw.filter(function (p, i) { return typeof p === "string" && p && raw.indexOf(p) === i; });
    var out = [];
    if (ps.length < 2) return out;
    if (ps.length === 2) return [[ps[0], ps[1]]];
    if (mode === "chain") {
      for (var i = 0; i < ps.length - 1; i++) out.push([ps[i], ps[i + 1]]);
    } else {
      for (var j = 1; j < ps.length; j++) out.push([ps[0], ps[j]]);
    }
    return out;
  }
  /* Misma semántica que el tooltip de la vista tag: aliases→alias, escalares
      como lista, valores vacíos omitidos, orden de la configuración. */
  function tooltipFieldNames(settings) {
    var ps = settings && settings.tooltipProps;
    return Array.isArray(ps) && ps.length ? ps.slice() : ["aliases"];
  }
  function frontmatterValues(fm, name) {
    if (!fm || !name) return [];
    var v = fm[name];
    if (name === "aliases" && v == null) v = fm.alias;
    if (v == null) return [];
    var ls = Array.isArray(v) ? v : [v];
    return ls.filter(function (x) { return x != null && String(x).length > 0; }).map(function (x) { return String(x); });
  }
  function parseFrontmatterBlock(content) {
    var m = String(content || "").match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
    if (!m) return null;
    try {
      var fm = typeof Oe.parseYaml === "function" ? Oe.parseYaml(m[1]) : null;
      return { frontmatter: fm && typeof fm === "object" ? fm : {}, body: String(content).slice(m[0].length) };
    } catch (_) { return { frontmatter: {}, body: String(content).slice(m[0].length) }; }
  }
  function formatMtime(mtime, lang) {
    var d = new Date(+mtime || 0);
    if (!(d.getTime() > 0)) return "—";
    try {
      return new Intl.DateTimeFormat(lang === "en" ? "en" : "es", { dateStyle: "medium", timeStyle: "short" }).format(d);
    } catch (_) {
      return d.toLocaleString();
    }
  }
  function dateFont(settings) {
    var f = String(settings && settings.pinDateFont || "").trim();
    return f || DEFAULT_DATE_FONT;
  }
  function dateColor(settings) { return normalizeColor(settings && settings.pinDateColor) || DEFAULT_DATE_COLOR; }

  /* ---------- utilidades puras (testeables en Node) ---------- */

  /* Pan que mantiene el punto del mundo bajo el cursor al pasar de z0 a z1
     (misma matemática que el zoom anclado de las gotas). */
  function anchorPan(pan, z0, z1, ax, ay) {
    var mx = (ax - pan.x) / z0, my = (ay - pan.y) / z0;
    return { x: ax - mx * z1, y: ay - my * z1 };
  }
  /* Curva S horizontal entre dos puntos (mismo estilo que el mapa mental). */
  function sewCurve(x1, y1, x2, y2) {
    var mx = (x1 + x2) / 2;
    return "M" + x1 + "," + y1 + " C" + mx + "," + y1 + " " + mx + "," + y2 + " " + x2 + "," + y2;
  }
  /* Punto sobre el borde de un rect (centrado en cx,cy, tamaño w×h, margen de
     4px) en la dirección de (tx,ty): la arista nace en el borde de la tarjeta. */
  function borderPoint(cx, cy, w, h, tx, ty) {
    var dx = tx - cx, dy = ty - cy;
    if (!dx && !dy) return { x: cx, y: cy };
    var hw = w / 2 + 4, hh = h / 2 + 4;
    var sx = dx ? hw / Math.abs(dx) : Infinity;
    var sy = dy ? hh / Math.abs(dy) : Infinity;
    var s = Math.min(sx, sy);
    return { x: cx + dx * s, y: cy + dy * s };
  }
  /* Estado persistido: versión + cámara + tarjetas {ruta:{x,y,z,color?}},
     estilos por arista y color propio del board. Limpia valores corruptos
     sin borrar silenciosamente lo rescatable. */
  function normalizeState(raw) {
    var st = { version: 1, camera: null, nextZ: 1, cards: {}, edgeStyles: {}, boardColor: null };
    if (!raw || typeof raw !== "object") return st;
    if (raw.camera && typeof raw.camera === "object") {
      var c = raw.camera, x = +c.x, y = +c.y, z = +c.z;
      if (isFinite(x) && isFinite(y) && isFinite(z) && z > 0) st.camera = { x: x, y: y, z: clamp(z, 0.2, 4) };
    }
    st.boardColor = normalizeColor(raw.boardColor);
    var cards = raw.cards && typeof raw.cards === "object" ? raw.cards : {};
    Object.keys(cards).forEach(function (p) {
      var e = cards[p];
      if (!e || typeof e !== "object") return;
      var x = +e.x, y = +e.y, z = Math.round(+e.z);
      if (!isFinite(x) || !isFinite(y)) return;
      if (!isFinite(z) || z < 1) z = 1;
      st.cards[p] = { x: x, y: y, z: z };
      var color = normalizeColor(e.color);
      if (color) st.cards[p].color = color;
      st.nextZ = Math.max(st.nextZ, z + 1);
    });
    var styles = raw.edgeStyles && typeof raw.edgeStyles === "object" ? raw.edgeStyles : {};
    Object.keys(styles).forEach(function (k) {
      var v = styles[k];
      if (!k || k.indexOf("\0") < 0 || !v || typeof v !== "object") return;
      var out = {};
      var color = normalizeColor(v.color);
      if (color) out.color = color;
      if (v.dash === "solid" || v.dash === "dash") out.dash = v.dash;
      if (Object.keys(out).length) st.edgeStyles[k] = out;
    });
    return st;
  }
  /* Renombrado/movido: la tarjeta conserva posición, z y color bajo la nueva
     ruta; sus estilos de arista migran con ella. Un renombrado de CARPETA
     migra todos sus descendientes (prefijo + "/"). */
  function migrateRename(state, oldPath, newPath) {
    var cards = state && state.cards || {}, changed = false;
    function mapped(p) {
      if (p === oldPath) return newPath;
      var pre = oldPath + "/";
      return p.indexOf(pre) === 0 ? newPath + "/" + p.slice(pre.length) : p;
    }
    if (Object.prototype.hasOwnProperty.call(cards, oldPath)) {
      cards[newPath] = cards[oldPath]; delete cards[oldPath]; changed = true;
    }
    var pre = oldPath + "/";
    Object.keys(cards).forEach(function (k) {
      if (k.indexOf(pre) === 0) {
        cards[newPath + "/" + k.slice(pre.length)] = cards[k]; delete cards[k]; changed = true;
      }
    });
    var styles = state && state.edgeStyles;
    if (styles && typeof styles === "object") {
      Object.keys(styles).forEach(function (k) {
        var parts = k.split("\0");
        if (parts.length !== 2) return;
        var from = mapped(parts[0]), to = mapped(parts[1]);
        if (from === parts[0] && to === parts[1]) return;
        styles[edgeKey(from, to)] = styles[k]; delete styles[k]; changed = true;
      });
    }
    return changed;
  }
  function removeEdgeStylesFor(state, path) {
    var styles = state && state.edgeStyles, changed = false;
    if (!styles || typeof styles !== "object") return false;
    Object.keys(styles).forEach(function (k) {
      var parts = k.split("\0");
      if (parts[0] === path || parts[1] === path) { delete styles[k]; changed = true; }
    });
    return changed;
  }
  /* Aristas visibles: costura dirigida fuente→destino, SOLO cuando ambas
     notas están fijadas. Sin wikilinks, backlinks ni tags compartidos. */
  function deriveEdges(paths, sewingOf) {
    var set = new Set(paths), seen = new Set(), edges = [];
    paths.forEach(function (p) {
      var tg;
      try { tg = sewingOf(p); } catch (_) { return; }
      if (!tg) return;
      Array.from(tg).forEach(function (t) {
        if (t === p || !set.has(t)) return;
        var k = edgeKey(p, t);
        if (seen.has(k)) return;

        seen.add(k);
        edges.push({ from: p, to: t });
      });
    });
    return edges;
  }
  function rectsOverlap(ax, ay, aw, ah, bx, by, bw, bh, gap) {
    gap = gap || 0;
    return ax - gap < bx + bw && ax + aw + gap > bx && ay - gap < by + bh && ay + ah + gap > by;
  }
  /* Hueco para una tarjeta nueva: anillos cuadrados alrededor del centro
     visible hasta encontrar una celda que no solape a las existentes. Las
     tarjetas viejas NUNCA se mueven. */
  function findSpot(existing, center, w, h, gap) {
    gap = gap == null ? SPOT_GAP : gap;
    var stepX = w + gap, stepY = h + gap;
    var sx = Math.round((center.x - w / 2) / stepX), sy = Math.round((center.y - h / 2) / stepY);
    for (var ring = 0; ring < 48; ring++) {
      for (var dx = -ring; dx <= ring; dx++) {
        for (var dy = -ring; dy <= ring; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          var x = (sx + dx) * stepX, y = (sy + dy) * stepY, ok = true;
          for (var i = 0; i < existing.length; i++) {
            var e = existing[i];
            if (rectsOverlap(x, y, w, h, e.x, e.y, e.w, e.h, gap)) { ok = false; break; }
          }
          if (ok) return { x: x, y: y };
        }
      }
    }
    return { x: center.x - w / 2, y: center.y - h / 2 };
  }
  /* Cámara que encuadra todas las tarjetas con margen, zoom acotado. */
  function fitCamera(cards, viewport, margin) {
    margin = margin == null ? 60 : margin;
    if (!cards.length) return { x: viewport.w / 2, y: viewport.h / 2, z: 1 };
    var x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    cards.forEach(function (c) {
      x1 = Math.min(x1, c.x); y1 = Math.min(y1, c.y);
      x2 = Math.max(x2, c.x + c.w); y2 = Math.max(y2, c.y + c.h);
    });
    var w = Math.max(1, x2 - x1), h = Math.max(1, y2 - y1);
    var z = clamp(Math.min((viewport.w - margin * 2) / w, (viewport.h - margin * 2) / h), 0.2, 1.25);
    return { x: viewport.w / 2 - z * (x1 + x2) / 2, y: viewport.h / 2 - z * (y1 + y2) / 2, z: z };
  }
  /* Cámara para LEER una tarjeta (primer clic): siempre la centra. Si está
     lejos (z<0.8) acerca a ~1.1; si está tan cerca que desborda el viewport,
     aleja hasta encuadrarla; en rango legible conserva el zoom (solo centra). */
  function focusCam(rect, viewport, z, margin) {
    margin = margin == null ? 40 : margin;
    var zfit = Math.min(
      (viewport.w - margin * 2) / Math.max(1, rect.w),
      (viewport.h - margin * 2) / Math.max(1, rect.h));
    var tz = z;
    if (tz < 0.8) tz = 1.1;
    else if (tz > 2) tz = 1.5;
    if (tz > zfit) tz = zfit;
    tz = clamp(tz, 0.2, 3);
    return {
      x: viewport.w / 2 - tz * (rect.x + rect.w / 2),
      y: viewport.h / 2 - tz * (rect.y + rect.h / 2),
      z: tz
    };
  }
  /* Extracto en texto plano: utilidad pura conservada para contratos/tests;
     la cara de la tarjeta usa las propiedades configuradas del tooltip. */
  function previewText(md, max) {
    max = max || 200;
    var t = String(md || "");
    t = t.replace(/^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/, "");
    t = t.replace(/```[\s\S]*?```/g, " ");
    t = t.replace(/`([^`]*)`/g, "$1");
    t = t.replace(/!\[\[[^\]]*\]\]/g, " ");
    t = t.replace(/\[\[([^\]|]+)\|([^\]]*)\]\]/g, "$2");
    t = t.replace(/\[\[([^\]]*)\]\]/g, "$1");
    t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
    t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
    t = t.replace(/^#{1,6}\s+/gm, "");
    t = t.replace(/^\s*(?:[-*+]|\d+\.)\s+\[[ xX]\]\s+/gm, "");
    t = t.replace(/^\s*>[ \t]?/gm, "");
    t = t.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "");
    t = t.replace(/(\*{1,3}|_{1,3}|~~)([^*_~]+)\1/g, "$2");
    t = t.replace(/<[^>]+>/g, " ");
    t = t.replace(/\s+/g, " ").trim();
    return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
  }
  function folderOf(path) {
    var i = String(path || "").lastIndexOf("/");
    return i < 0 ? "" : path.slice(0, i);
  }
  function baseOf(path) {
    return String(path || "").split("/").pop().replace(/\.md$/i, "");
  }

  /* ---------- estado y persistencia ---------- */

  /* Vive en settings.pinBoard: saveSettings() del bundle lo conserva al ser
     el mismo objeto, y aquí se guarda con saveData(settings) SIN pasar por
     saveSettings (que reconstruiría el cliente de IA y re-aplicaría estilos
     en cada gesto de arrastre). */
  function ensureState(plugin) {
    var s = plugin.settings;
    if (!s.pinBoard || s.pinBoard.version !== 1 || !s.pinBoard.cards || typeof s.pinBoard.cards !== "object") {
      s.pinBoard = normalizeState(s.pinBoard);
    } else {
      if (!s.pinBoard.edgeStyles || typeof s.pinBoard.edgeStyles !== "object") s.pinBoard.edgeStyles = {};
      if (normalizeColor(s.pinBoard.boardColor) !== s.pinBoard.boardColor) s.pinBoard.boardColor = normalizeColor(s.pinBoard.boardColor);
    }
    return s.pinBoard;
  }
  var saveTimer = null;
  function saveState(plugin, soon) {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (soon) {
      saveTimer = setTimeout(function () { saveTimer = null; saveState(plugin); }, 400);
      return;
    }
    try { Promise.resolve(plugin.saveData(plugin.settings)).catch(warn); } catch (e) { warn(e); }
  }
  function isPinned(plugin, path) {
    if (!plugin || !plugin.settings) return false;
    var s = plugin.settings.pinBoard;
    return !!(s && s.cards && Object.prototype.hasOwnProperty.call(s.cards, path));
  }
  /* Costuras salientes resueltas a rutas (misma semántica que el bundle y el
     mapa mental: frontmatter sewing, escalar o lista, alias/heading vía
     getFirstLinkpathDest). */
  function sewingTargets(app, path) {
    var out = new Set();
    var f = app.vault.getAbstractFileByPath(path);
    if (!(f instanceof Oe.TFile)) return out;
    var c = app.metadataCache.getFileCache(f);
    var fm = c && c.frontmatter, sv = fm && fm.sewing;
    if (sv == null) return out;
    var ls = Array.isArray(sv) ? sv : [sv];
    for (var i = 0; i < ls.length; i++) {
      var it = ls[i];
      if (typeof it !== "string") continue;
      var m = it.match(/\[\[([^\]|#]+)/), lt = (m ? m[1] : it).trim();
      if (!lt) continue;
      var tf = app.metadataCache.getFirstLinkpathDest(lt, path);
      if (tf) out.add(tf.path);
    }
    return out;
  }

  /* ---------- TaskNotes: detección, plantilla y conversión (puras) ---------- */

  var DEFAULT_TASK_COLOR = "#00aa88";
  function isBasePath(path) { return /\.base$/i.test(String(path || "")); }
  /* Configuración propia en settings (top-level): activación, color, icono y
     plantilla elegida. La plantilla es SOLO un grupo de propiedades YAML. */
  function taskSettings(settings) {
    settings = settings || {};
    return {
      enabled: settings.pinTasksEnabled !== false,
      color: normalizeColor(settings.pinTaskColor) || DEFAULT_TASK_COLOR,
      icon: String(settings.pinTaskIcon || "").trim(),
      template: String(settings.pinTaskTemplate || "").trim()
    };
  }
  /* TaskNotes solo cuenta cuando está instalado Y activado. Better Plugins
     Manager con carga diferida puede no incluirlo en enabledPlugins aunque la
     instancia ya esté cargada; esa instancia es entonces la prueba real. */
  function taskNotesEnabled(plugin) {
    try {
      var pl = plugin && plugin.app && plugin.app.plugins;
      if (!pl) return false;
      var en = pl.enabledPlugins;
      if (en && typeof en.has === "function" && en.has("tasknotes")) return true;
      if (Array.isArray(en) && en.indexOf("tasknotes") >= 0) return true;
      var reg = pl.plugins;
      if (reg && typeof reg.has === "function" && reg.has("tasknotes")) return true;
      if (reg && typeof reg === "object" && reg.tasknotes) return true;
      if (typeof pl.getPlugin === "function") {
        try { if (pl.getPlugin("tasknotes")) return true; } catch (_) {}
      }
      return false;
    } catch (_) { return false; }
  }
  function taskNotesPlugin(plugin) {
    try {
      if (!taskNotesEnabled(plugin)) return null;
      var pl = plugin.app.plugins, tn = null;
      if (pl && typeof pl.getPlugin === "function") { try { tn = pl.getPlugin("tasknotes"); } catch (_) {} }
      if (!tn && pl && pl.plugins) tn = typeof pl.plugins.get === "function" ? pl.plugins.get("tasknotes") : pl.plugins.tasknotes;
      return tn || null;
    } catch (_) { return null; }
  }
  function taskNotesCapability(api, capability) {
    try { return !!(api && typeof api.hasCapability === "function" && api.hasCapability(capability)); }
    catch (_) { return false; }
  }
  function taskNotesApi(plugin) {
    try {
      var tn = taskNotesPlugin(plugin), api = tn && tn.api;
      return api && +api.apiVersion === 1 && typeof api.hasCapability === "function" ? api : null;
    } catch (_) { return null; }
  }
  function taskNotesSettings(plugin) {
    var st = plugin && plugin._blgPin;
    try {
      var api = taskNotesApi(plugin);
      if (taskNotesCapability(api, "settings.snapshot") && api.settings && typeof api.settings.snapshot === "function") {
        var snapshot = api.settings.snapshot();
        if (snapshot && typeof snapshot === "object") {
          if (st) st.taskNotesSettingsSnapshot = snapshot;
          return snapshot;
        }
      }
    } catch (_) {}
    /* Conserva solo el snapshot público durante una recarga; nunca lee los
       ajustes internos de la instancia ni permite escribir mediante esta copia. */
    return st && st.taskNotesSettingsSnapshot || null;
  }
  /* Lectura pública v1: getByPath es el nombre actual; get cubre las primeras
     versiones 5.x. Nunca se consulta cacheManager ni otra interioridad. */
  function taskNotesReadResult(api, path) {
    var unavailable = { status: "unavailable", task: null, error: "", code: "" };
    try {
      if (!taskNotesCapability(api, "tasks.read") || !api.tasks) return Promise.resolve(unavailable);
      var fn = typeof api.tasks.getByPath === "function" ? api.tasks.getByPath : api.tasks.get;
      if (typeof fn !== "function") return Promise.resolve(unavailable);
      return Promise.resolve(fn.call(api.tasks, path)).then(function (task) {
        return { status: task ? "connected" : "not-cached", task: task || null, error: "", code: "" };
      }, function (error) {
        return { status: "error", task: null, error: taskNotesErrorText(error), code: String(error && error.code || "") };
      });
    } catch (error) {
      return Promise.resolve({ status: "error", task: null, error: taskNotesErrorText(error), code: String(error && error.code || "") });
    }
  }
  function normalizeTaskNotesRead(value) {
    var statuses = ["connected", "not-cached", "not-run", "error", "unavailable"];
    if (value && typeof value === "object" && typeof value.status === "string" &&
        Object.prototype.hasOwnProperty.call(value, "task") && statuses.indexOf(value.status) >= 0) return value;
    return { status: value ? "connected" : "not-run", task: value || null, error: "", code: "" };
  }
  function taskNotesFreshSettings(api) {
    try {
      if (!taskNotesCapability(api, "settings.snapshot") || !api.settings || typeof api.settings.snapshot !== "function") return null;
      var snapshot = api.settings.snapshot();
      return snapshot && typeof snapshot === "object" ? snapshot : null;
    } catch (_) { return null; }
  }
  function taskNotesWithTimeout(value, timeoutMs, fallback) {
    return new Promise(function (resolve, reject) {
      var settled = false, timer = setTimeout(function () {
        if (!settled) { settled = true; resolve(fallback); }
      }, Math.max(1, +timeoutMs || 1200));
      Promise.resolve(value).then(function (result) {
        if (!settled) { settled = true; clearTimeout(timer); resolve(result); }
      }, function (error) {
        if (!settled) { settled = true; clearTimeout(timer); reject(error); }
      });
    });
  }
  function taskNotesNextReadToken(rec) { rec.taskReadSeq = (rec.taskReadSeq || 0) + 1; return rec.taskReadSeq; }
  function taskNotesReadIsCurrent(rec, token) { return !!rec && rec.taskReadSeq === token; }
  function taskNotesGetTask(api, path) {
    return taskNotesReadResult(api, path).then(function (result) { return result.task; });
  }
  /* La API devuelve null tanto para una nota ordinaria como para una tarea que
     aún no está indexada. El frontmatter público configurado desambigua ese
     segundo caso; un error de lectura jamás se convierte en "convertible". */
  function taskNotesCardState(file, fm, readResult, settings, enabled) {
    var read = readResult || { status: "not-run", task: null, error: "", code: "" };
    var out = { isTask: false, task: read.task || null, settings: settings || null,
      status: "unavailable", canConvert: false, cachePending: false, error: read.error || "", code: read.code || "" };
    if (enabled === false) { out.status = "disabled"; return out; }
    if (!file) return out;
    if (out.task) { out.isTask = true; out.status = "connected"; return out; }
    if (!out.settings) return out;
    out.isTask = isTaskNote(null, file, fm, null, out.settings);
    if (out.isTask) {
      out.cachePending = read.status !== "error" && read.status !== "unavailable";
      out.status = out.cachePending ? "cache-pending" : read.status;
    } else if (read.status === "error" || read.status === "unavailable") out.status = read.status;
    else { out.status = "connected"; out.canConvert = true; }
    return out;
  }
  function taskNotesMenuCount(menu) { return menu && Array.isArray(menu.items) ? menu.items.length : null; }
  /* Contrato principal: Runtime API. Contrato de rescate: file-menu público de
     Obsidian, también usado por Canvas Bases. Nunca se llaman internals. */
  async function populateTaskNotesMenu(app, api, menu, file, onUpdate) {
    var out = { status: "unavailable", populated: false, fallback: false, error: "", code: "" };
    var before = taskNotesMenuCount(menu);
    if (taskNotesCapability(api, "ui.task-menu") && api.ui && api.ui.taskMenu && typeof api.ui.taskMenu.populate === "function") {
      try {
        await api.ui.taskMenu.populate(menu, { taskPath: file.path, onUpdate: onUpdate, promoteOccurrenceControls: true });
        var afterApi = taskNotesMenuCount(menu);
        out.populated = before == null || afterApi == null ? true : afterApi > before;
        if (out.populated) { out.status = "connected"; return out; }
      } catch (error) {
        out.error = taskNotesErrorText(error); out.code = String(error && error.code || "");
      }
    }
    try {
      if (!app || !app.workspace || typeof app.workspace.trigger !== "function") return out;
      app.workspace.trigger("file-menu", menu, file, "better-local-graph");
      out.fallback = true;
      var afterFallback = taskNotesMenuCount(menu);
      out.populated = before == null || afterFallback == null ? true : afterFallback > before;
      if (out.code === "task_not_found") out.status = "cache-pending";
      else if (out.error) out.status = "error";
      else out.status = out.populated ? "degraded" : "unavailable";
      return out;
    } catch (error) {
      if (!out.error) out.error = taskNotesErrorText(error);
      if (!out.code) out.code = String(error && error.code || "");
      out.status = "error";
      return out;
    }
  }
  function taskNotesEventPath(payload) {
    return String(payload && (payload.filePath || payload.taskPath || payload.path || payload.task && payload.task.path || payload.updatedTask && payload.updatedTask.path) || "");
  }
  function clearTaskNotesRuntime(plugin) {
    var st = plugin && plugin._blgPin;
    if (!st) return;
    var api = st.taskNotesApi, refs = st.taskNotesRefs || [];
    refs.forEach(function (ref) { try { if (api && api.lifecycle) api.lifecycle.off(ref); } catch (_) {} });
    st.taskNotesRefs = [];
    st.taskNotesApi = null;
  }
  /* Reenlaza la API cuando TaskNotes se recarga. Las referencias antiguas se
     cancelan y una API que emitió unloading no se vuelve a aceptar. */
  function syncTaskNotesRuntime(plugin) {
    var st = plugin && plugin._blgPin;
    if (!st) return null;
    var api = taskNotesApi(plugin);
    if (api && api === st.taskNotesUnloading) return null;
    if (api === st.taskNotesApi) return api;
    clearTaskNotesRuntime(plugin);
    st.taskNotesApi = api;
    st.taskNotesUnloading = null;
    if (!api) return null;
    function update(payload) {
      if (st.taskNotesApi !== api && !(payload && payload.unloading)) return;
      var cb = st.taskNotesUpdate;
      if (typeof cb === "function") cb({ api: api, path: taskNotesEventPath(payload), unloading: !!(payload && payload.unloading) });
    }
    if (taskNotesCapability(api, "lifecycle.events") && api.lifecycle && typeof api.lifecycle.on === "function" && typeof api.lifecycle.off === "function") {
      ["ready", "settings.changed", "cache.rebuilt", "cache.changed"].forEach(function (name) {
        try { st.taskNotesRefs.push(api.lifecycle.on(name, update)); } catch (_) {}
      });
      try {
        st.taskNotesRefs.push(api.lifecycle.on("unloading", function () {
          if (st.taskNotesApi !== api) return;
          st.taskNotesUnloading = api;
          clearTaskNotesRuntime(plugin);
          update({ unloading: true });
        }));
      } catch (_) {}
    }
    update(null);
    return api;
  }
  function scheduleTaskNotesRuntime(plugin, immediate) {
    var st = plugin && plugin._blgPin;
    if (!st || st.taskNotesRetryTimer) return;
    var delays = immediate ? [0, 250, 750, 2000, 3500, 5000] : [250, 750, 2000, 3500, 5000], i = 0;
    function attempt() {
      st.taskNotesRetryTimer = null;
      if (!plugin._blgPin || syncTaskNotesRuntime(plugin) || ++i >= delays.length) return;
      st.taskNotesRetryTimer = setTimeout(attempt, delays[i]);
    }
    if (immediate) attempt(); else st.taskNotesRetryTimer = setTimeout(attempt, delays[0]);
  }
  /* Diagnóstico y reconexión manual: UN intento, solo lectura sobre TaskNotes.
     Nunca recarga plugins ni toca notas, ajustes, tarjetas o archivos del vault. */
  function taskNotesErrorText(error) {
    return String(error && error.message || error || "").replace(/[\r\n]+/g, " ").slice(0, 500);
  }
  function taskNotesDiagnostic(plugin) {
    var manifests = plugin && plugin.app && plugin.app.plugins && plugin.app.plugins.manifests;
    var tm = manifests && manifests.tasknotes;
    return {
      ok: false, stage: "registry", error: "",
      blgVersion: String(plugin && plugin.manifest && plugin.manifest.version || "unknown"),
      taskNotesVersion: String(tm && tm.version || "unknown"),
      enabled: false, loaded: false, apiVersion: null,
      capabilities: {}, degraded: [], settingsProbe: "not-run", readProbe: "not-run",
      cardSummary: { total: 0, recognized: 0, cachePending: 0, convertible: 0, errors: 0, unavailable: 0 },
      menuProbe: "not-run", runtimeApiMatches: false,
      lastMenuError: String(plugin && plugin._blgPin && plugin._blgPin.taskNotesLastMenuError || "")
    };
  }
  function taskNotesDiagnosticText(report) {
    report = report || {};
    var caps = Object.keys(report.capabilities || {}).map(function (k) {
      return k + "=" + (report.capabilities[k] ? "yes" : "no");
    }).join(", ") || "none";
    return [
      "Better Local Graph / TaskNotes — diagnóstico de reconexión",
      "resultado: " + (report.ok ? (report.stage === "degraded" ? "conexión degradada" : "conectado") : "fallo; operación abortada"),
      "etapa: " + (report.stage || "unknown"),
      "BLG: " + (report.blgVersion || "unknown"),
      "TaskNotes: " + (report.taskNotesVersion || "unknown"),
      "habilitado/cargado: " + !!report.enabled + "/" + !!report.loaded,
      "apiVersion: " + (report.apiVersion == null ? "missing" : report.apiVersion),
      "capacidades: " + caps,
      "settings.snapshot: " + (report.settingsProbe || "not-run"),
      "tasks.read: " + (report.readProbe || "not-run"),
      "tarjetas: " + Object.keys(report.cardSummary || {}).map(function (k) { return k + "=" + report.cardSummary[k]; }).join(", "),
      "ui.task-menu: " + (report.menuProbe || "not-run"),
      "API enlazada coincide: " + !!report.runtimeApiMatches,
      "último error de menú: " + (report.lastMenuError || "none"),
      "degradado: " + ((report.degraded || []).join(", ") || "none"),
      "error: " + (report.error || "none"),
      "",
      "Instrucciones seguras para una reparación asistida por IA:",
      "- TaskNotes, su directorio instalado y su repositorio son SOLO LECTURA.",
      "- Modificar exclusivamente la integración de Better Local Graph; no tocar la bóveda, notas, data.json ni ai-cache.json.",
      "- Usar únicamente la API pública soportada; no acceder a internals ni parchear TaskNotes.",
      "- Si no existe una adaptación segura en el primer intento, abortar y reportar la incompatibilidad."
    ].join("\n");
  }
  async function reconnectTaskNotes(plugin) {
    var report = taskNotesDiagnostic(plugin), st = plugin && plugin._blgPin;
    try {
      if (!st) { report.stage = "runtime"; report.error = "Pin board runtime unavailable"; return report; }
      if (st.taskNotesRetryTimer) { clearTimeout(st.taskNotesRetryTimer); st.taskNotesRetryTimer = null; }
      if (!taskSettings(plugin.settings).enabled) { report.stage = "settings"; report.error = "TaskNotes integration disabled in BLG"; return report; }
      report.enabled = taskNotesEnabled(plugin);
      var tn = taskNotesPlugin(plugin);
      report.loaded = !!tn;
      if (tn && tn.manifest && tn.manifest.version) report.taskNotesVersion = String(tn.manifest.version);
      if (!report.enabled || !tn) { report.error = "TaskNotes is not enabled and loaded"; return report; }
      var api = tn.api;
      report.apiVersion = api && api.apiVersion != null ? api.apiVersion : null;
      report.stage = "api";
      if (!api || +api.apiVersion !== 1 || typeof api.hasCapability !== "function") {
        report.error = "Unsupported or missing public Runtime API v1"; return report;
      }
      if (api === st.taskNotesUnloading) { report.stage = "unloading"; report.error = "The registered API is unloading"; return report; }
      ["settings.snapshot", "tasks.read", "lifecycle.events", "ui.task-menu"].forEach(function (name) {
        report.capabilities[name] = taskNotesCapability(api, name);
      });
      report.stage = "settings.snapshot";
      if (!report.capabilities["settings.snapshot"] || !api.settings || typeof api.settings.snapshot !== "function") {
        report.error = "settings.snapshot capability or method missing"; return report;
      }
      var snapshot = taskNotesFreshSettings(api);
      if (!snapshot) { report.error = "settings.snapshot returned no settings"; return report; }
      st.taskNotesSettingsSnapshot = snapshot;
      report.settingsProbe = "ok";
      report.stage = "tasks.read";
      if (!report.capabilities["tasks.read"] || !api.tasks) { report.error = "tasks.read capability or namespace missing"; return report; }
      var read = typeof api.tasks.getByPath === "function" ? api.tasks.getByPath : api.tasks.get;
      if (typeof read !== "function") { report.error = "tasks.getByPath/tasks.get missing"; return report; }
      var files = plugin.app && plugin.app.vault && typeof plugin.app.vault.getMarkdownFiles === "function" ? plugin.app.vault.getMarkdownFiles() : [];
      if (files && files.length && files[0] && files[0].path) {
        var probe = await taskNotesReadResult(api, files[0].path);
        if (probe.status === "error") { report.error = probe.error; return report; }
        report.readProbe = "ok";
      } else report.readProbe = "skipped-empty-vault";
      if (!report.capabilities["lifecycle.events"] || !api.lifecycle || typeof api.lifecycle.on !== "function" || typeof api.lifecycle.off !== "function") report.degraded.push("lifecycle.events");
      var menuAvailable = report.capabilities["ui.task-menu"] && api.ui && api.ui.taskMenu && typeof api.ui.taskMenu.populate === "function";
      if (!menuAvailable) report.degraded.push("ui.task-menu");

      /* Validación real de las tarjetas: null de caché no es un fallo de API,
         pero sí se informa como estado degradado y nunca como éxito pleno. */
      report.stage = "cards";
      var board = plugin.settings && plugin.settings.pinBoard;
      var paths = Object.keys(board && board.cards || {});
      var firstTaskFile = null;
      st.taskNotesCardReports = {};
      for (var i = 0; i < paths.length; i++) {
        var path = paths[i], file = plugin.app.vault.getAbstractFileByPath(path);
        var fm = file && plugin.app.metadataCache ? (plugin.app.metadataCache.getFileCache(file) || {}).frontmatter || null : null;
        var cardRead = await taskNotesReadResult(api, path);
        var card = taskNotesCardState(file, fm, cardRead, snapshot, true);
        report.cardSummary.total++;
        st.taskNotesCardReports[path] = { status: card.status, error: card.error, code: card.code };
        if (card.task) { report.cardSummary.recognized++; if (!firstTaskFile) firstTaskFile = file; }
        if (card.status === "cache-pending") report.cardSummary.cachePending++;
        if (card.canConvert) report.cardSummary.convertible++;
        if (card.status === "error") {
          report.cardSummary.errors++;
          if (!report.error) report.error = card.error;
        }
        if (card.status === "unavailable") report.cardSummary.unavailable++;
      }
      if (report.cardSummary.errors && report.cardSummary.errors === report.cardSummary.total) {
        report.error = report.error || "Every pinned card read failed"; return report;
      }
      if (report.cardSummary.cachePending) report.degraded.push("cache-pending:" + report.cardSummary.cachePending);
      if (report.cardSummary.errors) report.degraded.push("cards.read:" + report.cardSummary.errors);
      if (report.cardSummary.unavailable) report.degraded.push("cards.unavailable:" + report.cardSummary.unavailable);

      report.stage = "ui.task-menu";
      if (firstTaskFile && menuAvailable) {
        try {
          var probeMenu = new Oe.Menu();
          var probeOutcome = await taskNotesWithTimeout(api.ui.taskMenu.populate(probeMenu, { taskPath: firstTaskFile.path, onUpdate: function () {}, promoteOccurrenceControls: true }), 1500,
            { code: "timeout", error: "TaskNotes menu probe timeout" });
          var probeCount = taskNotesMenuCount(probeMenu);
          if (probeOutcome && probeOutcome.code === "timeout") {
            report.menuProbe = "timeout";
            report.lastMenuError = probeOutcome.error;
            st.taskNotesLastMenuError = report.lastMenuError;
            report.degraded.push("ui.task-menu");
          } else if (probeCount === 0) {
            report.menuProbe = "empty";
            report.lastMenuError = "TaskNotes populate returned an empty menu";
            st.taskNotesLastMenuError = report.lastMenuError;
            report.degraded.push("ui.task-menu");
          } else report.menuProbe = "ok";
        } catch (menuError) {
          report.menuProbe = "error";
          report.lastMenuError = taskNotesErrorText(menuError);
          st.taskNotesLastMenuError = report.lastMenuError;
          report.degraded.push("ui.task-menu");
        }
      } else if (report.cardSummary.cachePending) report.menuProbe = "cache-pending";
      else report.menuProbe = menuAvailable ? "not-applicable" : "unavailable";

      report.stage = "attach";
      clearTaskNotesRuntime(plugin);
      st.taskNotesUnloading = null;
      if (syncTaskNotesRuntime(plugin) !== api || st.taskNotesApi !== api) {
        clearTaskNotesRuntime(plugin); report.error = "The validated API could not be attached"; return report;
      }
      report.ok = true;
      report.runtimeApiMatches = true;
      report.stage = report.degraded.length ? "degraded" : "connected";
      return report;
    } catch (error) {
      report.error = taskNotesErrorText(error) || "Unknown reconnect error";
      if (report.stage === "attach") clearTaskNotesRuntime(plugin);
      return report;
    }
  }
  async function reconnectTaskNotesCommand(plugin) {
    var report = await reconnectTaskNotes(plugin);
    if (report.ok) {
      if (report.degraded.length) {
        try { console.info("[BLG PinBoard] TaskNotes degraded\n" + taskNotesDiagnosticText(report)); } catch (_) {}
        notice("pinTaskReconnectDegraded", report.degraded.join(", "));
      } else notice("pinTaskReconnected");
      return report;
    }
    var text = taskNotesDiagnosticText(report), copied = false;
    try { console.warn("[BLG PinBoard] TaskNotes reconnect aborted\n" + text); } catch (_) {}
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text); copied = true;
      }
    } catch (_) {}
    notice(copied ? "pinTaskReconnectFailed" : "pinTaskReconnectFailedConsole");
    return report;
  }
  /* Tras convertir, espera una lectura real de TaskNotes. cache.changed evita
     sondeos en la API actual; el intervalo solo cubre 5.x sin lifecycle. */
  function waitTaskNotesTask(plugin, path, timeoutMs) {
    var api = taskNotesApi(plugin);
    if (!api || !taskNotesCapability(api, "tasks.read")) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var refs = [], timer = null, interval = null, done = false;
      function cleanup() {
        if (timer) clearTimeout(timer);
        if (interval) clearInterval(interval);
        refs.forEach(function (ref) { try { api.lifecycle.off(ref); } catch (_) {} });
      }
      function finish(task) { if (done) return; done = true; cleanup(); resolve(task || null); }
      function read() { if (!done) taskNotesGetTask(api, path).then(function (task) { if (task) finish(task); }); }
      if (taskNotesCapability(api, "lifecycle.events") && api.lifecycle && typeof api.lifecycle.on === "function") {
        ["cache.changed", "cache.rebuilt"].forEach(function (name) {
          try { refs.push(api.lifecycle.on(name, read)); } catch (_) {}
        });
        try { refs.push(api.lifecycle.on("unloading", function () { finish(null); })); } catch (_) {}
      } else {
        interval = setInterval(read, 150);
      }
      read();
      timer = setTimeout(function () { finish(null); }, Math.max(100, +timeoutMs || 2500));
    });
  }
  /* Icono visual: prioriza el configurado en BLG; si está vacío, usa el del
     estado configurado en TaskNotes. */
  function taskIconFromSettings(s, task) {
    var list = s && Array.isArray(s.customStatuses) ? s.customStatuses : [];
    var status = String(task && task.status || s && s.defaultTaskStatus || "");
    for (var i = 0; i < list.length; i++) {
      if (String(list[i] && list[i].value || "") === status && list[i].icon) return String(list[i].icon);
    }
    return "";
  }
  function taskIconUri(plugin, settings, task) {
    try {
      var conf = taskSettings(settings);
      var icon = conf.icon || (plugin ? taskIconFromSettings(taskNotesSettings(plugin), task) : "");
      if (!icon || typeof _blgFmIcon !== "function") return null;
      return _blgFmIcon(icon, conf.color) || null;
    } catch (_) { return null; }
  }
  /* Modal "Asigne el Nombre de la Tarea": aceptar resuelve ANTES de cerrar
     (Modal.close dispara onClose); cancelar/ESC resuelve null y no toca la nota. */
  function askTaskTitle(OeX, app, file, prefill) {
    return new Promise(function (resolve) {
      var m = new OeX.Modal(app), settled = false;
      function done(v) { if (!settled) { settled = true; resolve(v); } }
      m.titleEl.setText(T("pinTaskTitleAsk"));
      var input = m.contentEl.createEl("input", { type: "text" });
      input.style.width = "100%";
      input.style.marginBottom = "12px";
      input.value = prefill || file.basename;
      function accept(v) { done(v); m.close(); }
      input.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); accept(input.value.trim() || file.basename); }
      });
      var row = m.contentEl.createDiv({ cls: "blg-pin-color-actions" });
      var ok = row.createEl("button", { text: T("pinTaskTitleSave"), cls: "mod-cta" });
      ok.addEventListener("click", function () { accept(input.value.trim() || file.basename); });
      var useNote = row.createEl("button", { text: T("pinTaskTitleUseNote") });
      useNote.addEventListener("click", function () { accept(file.basename); });
      var cancel = row.createEl("button", { text: T("cancel") });
      cancel.addEventListener("click", function () { done(null); m.close(); });
      m.onClose = function () { done(null); };
      m.open();
      input.focus();
      input.select();
    });
  }
  /* Es tarea si TaskNotes ya la tiene en caché o si el frontmatter cumple su
     identificador configurado (tag case-insensitive con subtags, o propiedad). */
  function isTaskNote(plugin, file, fm, task, settings) {
    try {
      if (task && typeof task === "object") return true;
      if (file && isBasePath(file.path || "")) return false;
      if (!fm) return false;
      var s = settings || taskNotesSettings(plugin);
      var method = String(s && s.taskIdentificationMethod || "tag");
      if (method === "property") {
        var pn = String(s && s.taskPropertyName || "").trim(), pv = String(s && s.taskPropertyValue || "").trim();
        if (!pn || !Object.prototype.hasOwnProperty.call(fm, pn)) return false;
        if (!pv) return true;
        var v = fm[pn];
        if (Array.isArray(v)) return v.some(function (x) { return String(x) === pv; });
        return String(v) === pv;
      }
      var root = String(s && s.taskTag || "task").trim().replace(/^#/, "").toLowerCase();
      if (!root) return false;
      var tags = fm.tags != null ? fm.tags : fm.tag;
      if (tags == null) return false;
      var ls = Array.isArray(tags) ? tags : String(tags).split(/[\s,]+/);
      for (var i = 0; i < ls.length; i++) {
        var t = String(ls[i] == null ? "" : ls[i]).trim().replace(/^#/, "").toLowerCase();
        if (t && (t === root || t.indexOf(root + "/") === 0)) return true;
      }
      return false;
    } catch (_) { return false; }
  }
  /* Título visible: caché de TaskNotes → frontmatter title → basename. */
  function taskTitle(task, file, fm) {
    var title = task && typeof task.title === "string" ? task.title.trim() : "";
    if (title) return title;
    var v = fm && fm.title;
    if (v != null && String(v).trim()) return String(v).trim();
    return (file && file.basename) || "";
  }
  /* Pedir nombre solo si `title` existe en la nota O en la plantilla (aunque
     sea null): TaskNotes usa esa propiedad para el título de la tarea. */
  function taskTitleProp(fm, templateFm) {
    var has = (fm && typeof fm === "object" && Object.prototype.hasOwnProperty.call(fm, "title")) ||
              (templateFm && typeof templateFm === "object" && Object.prototype.hasOwnProperty.call(templateFm, "title"));
    if (!has) return null;
    var v = fm && fm.title;
    return { prefill: v != null && String(v).trim() ? String(v).trim() : "" };
  }
  /* Anexa propiedades de la plantilla: jamás reemplaza (ni "", false ni 0),
     nunca toca sewing, fusiona tags sin duplicar y añade el identificador. */
  function taskTemplatePatch(fm, templateFm, settings) {
    var current = fm || {}, out = null;
    function set(k, v) { if (!out) out = {}; out[k] = v; }
    function splitTags(v) {
      if (v == null) return [];
      var ls = Array.isArray(v) ? v.slice() : String(v).split(/[\s,]+/);
      return ls.map(function (t) { return String(t == null ? "" : t).trim(); }).filter(Boolean);
    }
    var tfm = templateFm && typeof templateFm === "object" ? templateFm : {};
    var tagAdds = [];
    Object.keys(tfm).forEach(function (k) {
      if (!k || k === "sewing") return;
      var v = tfm[k];
      if (typeof v === "function" || v === undefined) return;
      if (k === "tags" || k === "tag") { tagAdds = tagAdds.concat(splitTags(v)); return; }
      if (current[k] === undefined) set(k, v);
    });
    var tagKey = current.tags !== undefined ? "tags" : (current.tag !== undefined ? "tag" : "tags");
    var tags = splitTags(current[tagKey]);
    var lows = tags.map(function (t) { return t.replace(/^#/, "").toLowerCase(); });
    var added = 0;
    function addTag(t) {
      t = String(t == null ? "" : t).trim().replace(/^#/, "");
      var l = t.toLowerCase();
      if (!l || lows.indexOf(l) >= 0) return;
      tags.push(t); lows.push(l); added++;
    }
    tagAdds.forEach(addTag);
    var s = settings || {};
    if (String(s.taskIdentificationMethod || "tag") === "property") {
      var pn = String(s.taskPropertyName || "").trim(), pv = String(s.taskPropertyValue || "").trim();
      if (pn && current[pn] === undefined) set(pn, pv || true);
    } else {
      var root = String(s.taskTag || "task").trim().replace(/^#/, "");
      if (root) {
        var lroot = root.toLowerCase(), has = false;
        lows.forEach(function (l) { if (l === lroot || l.indexOf(lroot + "/") === 0) has = true; });
        if (!has) addTag(root);
      }
    }
    if (added) set(tagKey, tags);
    return out;
  }
  function taskTemplatePath(path) {
    var p = String(path || "").trim().replace(/^\[\[|\]\]$/g, "");
    if (!p) return "";
    if (!/\.md$/i.test(p)) p += ".md";
    return p;
  }
  /* Plantillas .md SOLO de la carpeta configurada (subcarpetas incluidas). */
  function templateMarkdownFiles(app, folder) {
    var out = [];
    var dir = String(folder || "").trim().replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!dir) return out;
    try {
      var files = app && app.vault && typeof app.vault.getMarkdownFiles === "function" ? app.vault.getMarkdownFiles() : [];
      var pre = dir + "/";
      files.forEach(function (f) {
        if (f && f.path && f.path.toLowerCase().indexOf(pre) === 0) out.push(f.path);
      });
    } catch (_) {}
    return out.sort(function (a, b) { return a.localeCompare(b); });
  }
  /* Autocompletado de carpetas existentes para el ajuste de plantillas. */
  function attachFolderSuggest(app, inputEl) {
    try {
      if (!app || !inputEl || typeof Oe.AbstractInputSuggest !== "function") return null;
      var folders = [];
      (app.vault.getAllLoadedFiles() || []).forEach(function (f) {
        if (f instanceof Oe.TFolder && f.path !== "/") folders.push(f.path);
      });
      folders.sort(function (a, b) { return a.localeCompare(b); });
      var Sug = class extends Oe.AbstractInputSuggest {
        getSuggestions(query) {
          var q = String(query || "").trim().toLowerCase();
          if (!q) return folders.slice(0, 20);
          var pre = [], sub = [];
          folders.forEach(function (p) {
            var lp = p.toLowerCase();
            if (lp.indexOf(q) === 0) pre.push(p);
            else if (lp.indexOf(q) >= 0) sub.push(p);
          });
          return pre.concat(sub).slice(0, 20);
        }
        renderSuggestion(p, el) { el.setText(p); }
        selectSuggestion(p) {
          inputEl.value = p;
          inputEl.dispatchEvent(new Event("input"));
          this.close();
        }
      };
      return new Sug(app, inputEl);
    } catch (_) { return null; }
  }

  function handleOf(plugin) { return plugin._blgPin && plugin._blgPin.attached; }
  function syncButtons(plugin) { var h = handleOf(plugin); if (h) h.syncButton(); }

  /* ---------- acciones públicas ---------- */

  function pinFile(plugin, file) {
    if (!(file instanceof Oe.TFile) || file.extension.toLowerCase() !== "md") return;
    var st = ensureState(plugin);
    if (st.cards[file.path]) return;
    var h = handleOf(plugin), center = { x: 0, y: 0 }, existing = [];
    Object.keys(st.cards).forEach(function (p) {
      var e = st.cards[p];
      var dom = h && h.cardSize(p);
      existing.push({ x: e.x, y: e.y, w: dom ? dom.w : CARD_W, h: dom ? dom.h : CARD_H_EST });
    });
    if (h && h.active()) center = h.viewCenter();
    var spot = findSpot(existing, center, CARD_W, CARD_H_EST, SPOT_GAP);
    st.cards[file.path] = { x: spot.x, y: spot.y, z: st.nextZ++ };
    saveState(plugin);
    notice("pinAdded", file.basename);
    if (h) h.cardAdded(file.path);
    syncButtons(plugin);
  }
  function unpinPath(plugin, path) {
    var st = ensureState(plugin);
    if (!st.cards[path]) return;
    var name = baseOf(path);
    delete st.cards[path];
    removeEdgeStylesFor(st, path);
    saveState(plugin);
    notice("pinRemoved", name);
    var h = handleOf(plugin);
    if (h) h.cardRemoved(path);
    syncButtons(plugin);
  }
  /* Inserción en el menú cxttap compartido (vista local y vista tag), mismo
     patrón que BLG-DROPS: el bundle llama con {plugin, view, file}. */
  function addPinMenu(menu, opts) {
    opts = opts || {};
    var plugin = opts.plugin || pluginInstance;
    if (!plugin || plugin.session) return;
    var file = opts.file;
    if (!(file instanceof Oe.TFile) || file.extension.toLowerCase() !== "md") return;
    var pinned = isPinned(plugin, file.path);
    menu.addItem(function (item) {
      item.setIcon(pinned ? "pin-off" : "pin").setTitle(T(pinned ? "ctxUnpinNote" : "ctxPinNote")).onClick(function () {
        if (pinned) unpinPath(plugin, file.path);
        else pinFile(plugin, file);
      });
    });
  }
  /* Abrir robusto (lo usa el MCP): si el panel BLG aún no existe, lo abre y
     espera el attach (que corre en layout-change y en dos reintentos del
     módulo). Devuelve true solo si la pizarra quedó activa. Con el panel ya
     adjunto el enter sigue siendo inmediato (no hay awaits antes). */
  async function openBoard(plugin, tries) {
    plugin = plugin || pluginInstance;
    if (!plugin) return false;
    var h = handleOf(plugin);
    if (h && h.active()) return true;
    if (!h) {
      try { if (plugin.activateView) await plugin.activateView(); } catch (_) {}
      var n = tries == null ? 25 : tries;
      for (var i = 0; i < n && !handleOf(plugin); i++) {
        await new Promise(function (r) { setTimeout(r, 100); });
      }
      h = handleOf(plugin);
    }
    if (!h) return false;
    if (!h.active()) h.enter();
    return !!h.active();
  }
  function closeBoard(plugin) {
    var h = handleOf(plugin || pluginInstance);
    if (h && h.active()) h.exit();
    return true;
  }
  function focusBoardCard(plugin, path) {
    var h = handleOf(plugin || pluginInstance);
    return !!(h && h.active() && typeof h.focus === "function" && h.focus(path));
  }
  function fitBoard(plugin) {
    var h = handleOf(plugin || pluginInstance);
    if (!h || !h.active() || typeof h.fit !== "function") return false;
    h.fit();
    return true;
  }
  /* Estado completo y serializable para el MCP: funciona con la pizarra
     cerrada (lee settings.pinBoard) y no muta nada. */
  function boardState(plugin) {
    plugin = plugin || pluginInstance;
    if (!plugin || !plugin.settings || !plugin.app) return null;
    var st = ensureState(plugin), app = plugin.app;
    var h = handleOf(plugin);
    var paths = Object.keys(st.cards).sort(function (a, b) { return st.cards[a].z - st.cards[b].z; });
    var cards = paths.map(function (p) {
      var e = st.cards[p];
      var f = app.vault.getAbstractFileByPath(p);
      var ok = f instanceof Oe.TFile;
      return {
        path: p,
        basename: ok ? f.basename : baseOf(p),
        folder: folderOf(p),
        x: Math.round(e.x * 100) / 100, y: Math.round(e.y * 100) / 100, z: e.z,
        color: normalizeColor(e.color),
        available: ok
      };
    });
    var edges = deriveEdges(paths, function (p) { return sewingTargets(app, p); }).map(function (e) {
      var es = st.edgeStyles[edgeKey(e.from, e.to)] || {};
      return { from: e.from, to: e.to, color: normalizeColor(es.color), dash: es.dash === "solid" ? "solid" : "dash" };
    });
    return {
      active: !!(h && h.active()),
      pinnedCount: cards.length,
      camera: st.camera ? { x: st.camera.x, y: st.camera.y, z: st.camera.z } : null,
      boardColor: st.boardColor || null,
      selected: h && typeof h.selected === "function" ? h.selected() : [],
      cards: cards,
      edges: edges
    };
  }

  /* ---------- ajustes propios: fecha manuscrita de las tarjetas ---------- */
  function injectPinSettings(plugin, containerEl) {
    var nav = containerEl.querySelector(".blg-settings-tabs");
    var panelsHost = containerEl.querySelector(".blg-settings-panels");
    if (!panelsHost) { panelsHost = containerEl; nav = null; }
    var TAB_KEY = "pinboard", myBtn = null, myPanel = null;
    if (nav) {
      myBtn = nav.createEl("button", { cls: "blg-settings-tab", text: T("pinTab") });
      myPanel = panelsHost.createDiv({ cls: "blg-settings-panel" });
      myBtn.addEventListener("click", function () {
        containerEl.querySelectorAll(".blg-settings-tab").forEach(function (b) { b.removeClass("active"); });
        containerEl.querySelectorAll(".blg-settings-panel").forEach(function (p) { p.removeClass("active"); });
        myBtn.addClass("active"); myPanel.addClass("active");
        try { plugin.settings.lastSettingsTab = TAB_KEY; plugin.saveSettings(); } catch (e) { warn(e); }
      });
      nav.querySelectorAll(".blg-settings-tab").forEach(function (b) {
        if (b === myBtn) return;
        b.addEventListener("click", function () { myBtn.removeClass("active"); myPanel.removeClass("active"); });
      });
    } else {
      myPanel = panelsHost.createDiv({ cls: "blg-bg-section" });
      myPanel.style.cssText = "margin-top:18px;border-top:1px solid var(--background-modifier-border);padding-top:12px";
    }
    myPanel.createEl("h3", { text: T("pinSettingsTitle") });
    new Oe.Setting(myPanel).setName(T("pinDateFont")).setDesc(T("pinDateFontDesc")).addText(function (t) {
      t.setPlaceholder(DEFAULT_DATE_FONT).setValue(plugin.settings.pinDateFont || "")
        .onChange(async function (v) { plugin.settings.pinDateFont = v.trim(); await plugin.saveSettings(); });
    });
    new Oe.Setting(myPanel).setName(T("pinDateColor")).setDesc(T("pinDateColorDesc")).addColorPicker(function (c) {
      c.setValue(dateColor(plugin.settings))
        .onChange(async function (v) { plugin.settings.pinDateColor = normalizeColor(v) || DEFAULT_DATE_COLOR; await plugin.saveSettings(); });
    });
    if (taskNotesPlugin(plugin)) {
      myPanel.createEl("h3", { text: T("pinTaskSettingsTitle") });
      new Oe.Setting(myPanel).setName(T("pinTasksEnabled")).setDesc(T("pinTasksEnabledDesc")).addToggle(function (t) {
        t.setValue(plugin.settings.pinTasksEnabled !== false)
          .onChange(async function (v) { plugin.settings.pinTasksEnabled = !!v; await plugin.saveSettings(); });
      });
      new Oe.Setting(myPanel).setName(T("pinTaskColor")).setDesc(T("pinTaskColorDesc")).addColorPicker(function (c) {
        c.setValue(taskSettings(plugin.settings).color)
          .onChange(async function (v) { plugin.settings.pinTaskColor = normalizeColor(v) || DEFAULT_TASK_COLOR; await plugin.saveSettings(); });
      });
      new Oe.Setting(myPanel).setName(T("pinTaskIcon")).setDesc(T("pinTaskIconDesc")).addText(function (t) {
        t.setPlaceholder("list-checks").setValue(plugin.settings.pinTaskIcon || "")
          .onChange(async function (v) { plugin.settings.pinTaskIcon = v.trim(); await plugin.saveSettings(); });
      });
      /* Carpeta de plantillas: nunca se lista toda la bóveda. Al cambiarla,
         se limpia una plantilla elegida que quede fuera de la carpeta. */
      var tplSetting = null;
      function rebuildTemplateDropdown() {
        if (!tplSetting) return;
        var dir = String(plugin.settings.pinTaskTemplateFolder || "").trim().replace(/^\/+|\/+$/g, "");
        var files = templateMarkdownFiles(plugin.app, dir);
        var cur = taskTemplatePath(plugin.settings.pinTaskTemplate || "");
        if (dir && cur && files.indexOf(cur) < 0) {
          plugin.settings.pinTaskTemplate = ""; cur = "";
          try { Promise.resolve(plugin.saveSettings()).catch(warn); } catch (e) { warn(e); }
        }
        tplSetting.controlEl.empty();
        tplSetting.addDropdown(function (d) {
          d.addOption("", dir ? T("pinTaskTemplateNone") : T("pinTaskTemplatePickFolder"));
          files.forEach(function (p) { d.addOption(p, p); });
          d.setValue(cur);
          d.selectEl.style.maxWidth = "280px";
          d.onChange(async function (v) { plugin.settings.pinTaskTemplate = v; await plugin.saveSettings(); });
        });
      }
      new Oe.Setting(myPanel).setName(T("pinTaskTemplateFolder")).setDesc(T("pinTaskTemplateFolderDesc")).addText(function (t) {
        t.setPlaceholder("Templater").setValue(plugin.settings.pinTaskTemplateFolder || "")
          .onChange(async function (v) {
            plugin.settings.pinTaskTemplateFolder = v.trim().replace(/^\/+|\/+$/g, "");
            await plugin.saveSettings();
            rebuildTemplateDropdown();
          });
        attachFolderSuggest(plugin.app, t.inputEl);
      });
      tplSetting = new Oe.Setting(myPanel).setName(T("pinTaskTemplate")).setDesc(T("pinTaskTemplateDesc"));
      rebuildTemplateDropdown();
    }
    var wasActive = false;
    try { wasActive = plugin.settings.lastSettingsTab === TAB_KEY; } catch (e) {}
    if (myBtn && wasActive) {
      containerEl.querySelectorAll(".blg-settings-tab").forEach(function (b) { b.removeClass("active"); });
      containerEl.querySelectorAll(".blg-settings-panel").forEach(function (p) { p.removeClass("active"); });
      myBtn.addClass("active"); myPanel.addClass("active");
    } else if (myBtn) {
      myBtn.removeClass("active"); myPanel.removeClass("active");
    }
  }
  function hookPinSettingTab(plugin) {
    var orig = plugin.addSettingTab.bind(plugin);
    plugin.addSettingTab = function (tab) {
      try {
        if (tab && tab.plugin === plugin && typeof tab.display === "function" && !tab._blgPinHooked) {
          var display = tab.display;
          tab.display = function () {
            var r = display.apply(this, arguments);
            try { injectPinSettings(plugin, this.containerEl); } catch (e) { warn(e); }
            return r;
          };
          tab._blgPinHooked = true;
        }
      } catch (e) { warn(e); }
      return orig(tab);
    };
  }

  var sharedApi = { addPinMenu: addPinMenu, isPinned: isPinned, pin: pinFile, unpin: unpinPath,
    openBoard: openBoard, closeBoard: closeBoard, boardState: boardState,
    focusCard: focusBoardCard, fitBoard: fitBoard,
    layoutButtons: function () { if (pluginInstance) syncButtons(pluginInstance); } };
  if (typeof globalThis !== "undefined") globalThis.__BLG_PINBOARD = sharedApi;

  /* ---------- modo pizarra dentro de la vista ---------- */

  function attachView(plugin, view) {
    if (!view || !view.graphEl || !view.contentEl || view._blgPinAttached) return null;
    view._blgPinAttached = true;
    var host = view.contentEl, graph = view.graphEl, settings = plugin.settings;
    var board = host.createDiv({ cls: "blg-pinboard" });
    board.hidden = true; board.tabIndex = -1;
    var dots = board.createDiv({ cls: "blg-pinboard-dots" });
    var world = board.createDiv({ cls: "blg-pinboard-world" });
    var edgeSvg = svg("svg", world, { class: "blg-pinboard-edges", "aria-hidden": "true" });
    var edgeG = svg("g", edgeSvg);
    var cardLayer = world.createDiv({ cls: "blg-pinboard-cards" });
    var empty = board.createDiv({ cls: "blg-pinboard-empty" });
    var controls = board.createDiv({ cls: "blg-pinboard-controls" });
    var fitBtn = controls.createEl("button", { cls: "blg-pinboard-fit" });
    fitBtn.type = "button";
    try { Oe.setIcon(fitBtn, "scan"); } catch (_) {}
    fitBtn.title = T("pinFit"); fitBtn.setAttribute("aria-label", T("pinFit"));
    var button = host.createEl("button", { cls: "blg-pin-toggle" });
    button.type = "button";

    var st = {
      active: false, x: 0, y: 0, z: 1, dom: new Map(), edges: [], edgeRaf: null,
      edgeTimer: null, camTimer: null, camAnim: null, destroyers: [],
      destroying: false, selected: []
    };
    function rememberDestroyer(fn) { st.destroyers.push(fn); return fn; }
    function forgetDestroyer(fn) { var i = st.destroyers.indexOf(fn); if (i >= 0) st.destroyers.splice(i, 1); }

    /* El botón vive en contentEl (sigue visible por encima de la pizarra) pero
       se alinea al borde inferior DEL GRAFO, igual que el de directorios. */
    function layoutTop() { board.style.top = (graph.offsetTop || 0) + "px"; }
    function layoutButton() {
      var h = host.clientHeight || 0;
      var g = (graph.offsetTop || 0) + (graph.offsetHeight || 0);
      button.style.bottom = Math.max(6, h - g + 12) + "px";
    }
    var ro = new ResizeObserver(function () { layoutTop(); layoutButton(); });
    ro.observe(graph); layoutTop(); layoutButton();

    function viewport() { return { w: board.clientWidth || 1, h: board.clientHeight || 1 }; }
    function applyCam() {
      world.style.transform = "translate(" + st.x + "px," + st.y + "px) scale(" + st.z + ")";
      dots.style.backgroundPosition = st.x + "px " + st.y + "px";
    }
    function setCam(x, y, z) { st.x = x; st.y = y; st.z = clamp(z, 0.2, 4); applyCam(); }
    function saveCamSoon() {
      var state = ensureState(plugin);
      state.camera = { x: st.x, y: st.y, z: st.z };
      if (st.camTimer) clearTimeout(st.camTimer);
      st.camTimer = setTimeout(function () { st.camTimer = null; saveState(plugin, true); }, 250);
    }
    function cancelCamAnim() {
      if (st.camAnim != null) { cancelAnimationFrame(st.camAnim); st.camAnim = null; }
    }
    /* Transición suave de cámara (~220 ms, easeOutCubic) para el enfoque. */
    function tweenCam(tx, ty, tz) {
      cancelCamAnim();
      var x0 = st.x, y0 = st.y, z0 = st.z, t0 = performance.now();
      function step(t) {
        var k = Math.min(1, (t - t0) / 220);
        var e = 1 - Math.pow(1 - k, 3);
        st.x = x0 + (tx - x0) * e; st.y = y0 + (ty - y0) * e; st.z = z0 + (tz - z0) * e;
        applyCam();
        if (k < 1 && !st.destroying) st.camAnim = requestAnimationFrame(step);
        else { st.camAnim = null; saveCamSoon(); }
      }
      st.camAnim = requestAnimationFrame(step);
    }
    function viewCenter() {
      var v = viewport();
      return { x: (v.w / 2 - st.x) / st.z, y: (v.h / 2 - st.y) / st.z };
    }
    function cardRects() {
      var state = ensureState(plugin), out = [];
      Object.keys(state.cards).forEach(function (p) {
        var e = state.cards[p], rec = st.dom.get(p);
        out.push({ x: e.x, y: e.y, w: rec ? rec.el.offsetWidth || CARD_W : CARD_W, h: rec ? rec.el.offsetHeight || CARD_H_EST : CARD_H_EST });
      });
      return out;
    }
    function cardSize(p) {
      var rec = st.dom.get(p);
      return rec ? { w: rec.el.offsetWidth || CARD_W, h: rec.el.offsetHeight || CARD_H_EST } : null;
    }
    function applyBoardStyle() {
      var state = ensureState(plugin);
      board.style.background = state.boardColor || "";
      board.style.setProperty("--blg-pin-sew-color", settings.mmSewingColor || "#e0245e");
      board.style.setProperty("--blg-pin-date-font", dateFont(settings));
      board.style.setProperty("--blg-pin-date-color", dateColor(settings));
    }
    function applyHandwriting(rec) {
      rec.dateEl.style.fontFamily = dateFont(settings);
      rec.dateEl.style.color = dateColor(settings);
    }
    function applyCardColor(rec) {
      var state = ensureState(plugin), e = state.cards[rec.path];
      var color = e && normalizeColor(e.color);
      if (color) {
        rec.el.style.setProperty("--blg-pin-card-bg", color);
        rec.el.style.setProperty("--blg-pin-card-border", color);
      } else {
        rec.el.style.removeProperty("--blg-pin-card-bg");
        rec.el.style.removeProperty("--blg-pin-card-border");
      }
    }

    function updateEmpty() {
      var has = Object.keys(ensureState(plugin).cards).length > 0;
      empty.hidden = has;
      if (!has) {
        empty.empty();
        var ic = empty.createDiv({ cls: "blg-pinboard-empty-icon" });
        try { Oe.setIcon(ic, "pin"); } catch (_) {}
        empty.createDiv({ cls: "blg-pinboard-empty-title", text: T("pinEmptyTitle") });
        empty.createDiv({ cls: "blg-pinboard-empty-hint", text: T("pinEmptyHint") });
      }
    }

    /* --- aristas de costura: diff por lista, redibujado de rutas en un RAF --- */
    function reconcileEdges() {
      var state = ensureState(plugin);
      st.edges = deriveEdges(Object.keys(state.cards), function (p) { return sewingTargets(plugin.app, p); });
      drawEdges();
    }
    function edgesSoon() {
      if (st.edgeTimer) clearTimeout(st.edgeTimer);
      st.edgeTimer = setTimeout(function () { st.edgeTimer = null; if (st.active && !st.destroying) reconcileEdges(); }, 500);
    }
    function scheduleDraw() {
      if (st.edgeRaf != null) return;
      st.edgeRaf = requestAnimationFrame(function () { st.edgeRaf = null; drawEdgesNow(); });
    }
    function drawEdges() { scheduleDraw(); }
    function drawEdgesNow() {
      if (st.destroying) return;
      var state = ensureState(plugin);
      edgeG.empty();
      st.edges.forEach(function (e) {
        var a = state.cards[e.from], b = state.cards[e.to];
        if (!a || !b) return;
        var ra = st.dom.get(e.from), rb = st.dom.get(e.to);
        var aw = ra ? ra.el.offsetWidth || CARD_W : CARD_W, ah = ra ? ra.el.offsetHeight || CARD_H_EST : CARD_H_EST;
        var bw = rb ? rb.el.offsetWidth || CARD_W : CARD_W, bh = rb ? rb.el.offsetHeight || CARD_H_EST : CARD_H_EST;
        var ac = { x: a.x + aw / 2, y: a.y + ah / 2 }, bc = { x: b.x + bw / 2, y: b.y + bh / 2 };
        var p1 = borderPoint(ac.x, ac.y, aw, ah, bc.x, bc.y);
        var p2 = borderPoint(bc.x, bc.y, bw, bh, ac.x, ac.y);
        var d = sewCurve(p1.x, p1.y, p2.x, p2.y), key = edgeKey(e.from, e.to);
        var es = state.edgeStyles[key] || {};
        var color = normalizeColor(es.color) || settings.mmSewingColor || "#e0245e";
        var solid = es.dash === "solid";
        var hit = svg("path", edgeG, { class: "blg-pinboard-edge-hit", d: d, "vector-effect": "non-scaling-stroke" });
        hit.addEventListener("contextmenu", function (ev) { ev.preventDefault(); ev.stopPropagation(); edgeMenu(ev, e); });
        var line = svg("path", edgeG, { class: "blg-pinboard-edge", d: d, "vector-effect": "non-scaling-stroke" });
        line.classList.toggle("is-solid", solid);
        line.style.setProperty("--blg-pin-sew-color", color);
        line.style.setProperty("stroke-dasharray", solid ? "none" : "7 5");
        var ang = Math.atan2(bc.y - p2.y, bc.x - p2.x), size = 8;
        var a1 = ang + Math.PI * 0.8, a2 = ang - Math.PI * 0.8;
        var arrow = svg("polygon", edgeG, { class: "blg-pinboard-arrow", points:
          p2.x + "," + p2.y + " " + (p2.x + size * Math.cos(a1)) + "," + (p2.y + size * Math.sin(a1)) +
          " " + (p2.x + size * Math.cos(a2)) + "," + (p2.y + size * Math.sin(a2)) });
        arrow.style.setProperty("--blg-pin-sew-color", color);
        arrow.style.setProperty("fill", color);
      });
    }

    /* --- tarjetas --- */
    /* Icono de la nota (frontmatter `icon`): reutiliza el resolver del bundle
       (Lucide, emoji, Notebook Navigator/Iconize). Tinte = color de la fecha,
       para que la fila manuscrita se vea coherente. Null si no hay icono o el
       resolver aún no está listo (la tarjeta se rellena de nuevo al asentarse
       la caché de metadatos). */
    function cardIconUri(file) {
      try {
        if (typeof _blgFmIcon !== "function") return null;
        var fm = (plugin.app.metadataCache.getFileCache(file) || {}).frontmatter;
        if (!fm || fm.icon == null) return null;
        return _blgFmIcon(fm.icon, dateColor(settings)) || null;
      } catch (_) { return null; }
    }
    /* El frontmatter da una primera respuesta síncrona; la Runtime API aporta
       el DTO autoritativo. Null y error permanecen distinguibles para no
       confundir una tarea pendiente de caché con una nota convertible. */
    function taskInfoFor(file, fm, resolvedRead, skipRead) {
      var read = normalizeTaskNotesRead(resolvedRead);
      var out = taskNotesCardState(file, fm, read, taskNotesSettings(plugin), taskSettings(settings).enabled);
      var api = taskNotesApi(plugin);
      if (out.canConvert && !taskNotesCapability(api, "settings.snapshot")) {
        out.canConvert = false; out.status = "degraded";
      }
      if (!skipRead && api) {
        var requestRec = st.dom.get(file.path);
        var requestToken = requestRec ? taskNotesNextReadToken(requestRec) : 0;
        taskNotesReadResult(api, file.path).then(function (result) {
          if (st.destroying || taskNotesApi(plugin) !== api) return;
          var cur = st.dom.get(file.path);
          if (!cur || cur !== requestRec || !taskNotesReadIsCurrent(cur, requestToken)) return;
          var runtime = plugin._blgPin;
          if (runtime) {
            if (!runtime.taskNotesCardReports) runtime.taskNotesCardReports = {};
            runtime.taskNotesCardReports[file.path] = { status: result.status, error: result.error, code: result.code };
          }
          fillCard(cur, plugin.app.vault.getAbstractFileByPath(file.path), result);
        });
      }
      return out;
    }
    async function taskMenuPopulate(menu, rec, file) {
      var result = await populateTaskNotesMenu(plugin.app, taskNotesApi(plugin), menu, file, function () {
        var r = st.dom.get(rec.path); if (r && !st.destroying) fillCard(r, plugin.app.vault.getAbstractFileByPath(rec.path));
      });
      var runtime = plugin._blgPin;
      if (runtime) {
        runtime.taskNotesMenuStatus = result.status;
        runtime.taskNotesLastMenuError = result.error || "";
      }
      if (result.error) { try { console.warn("[BLG PinBoard] TaskNotes menu: " + result.status + ": " + result.error); } catch (_) {} }
      return result;
    }
    /* Convierte la nota de ESA tarjeta: conserva ruta, costuras, cuerpo y
       propiedades; solo ANEXA las de la plantilla elegida en opciones. */
    async function convertCardToTask(rec) {
      var file = currentFile(rec);
      if (!file || isBasePath(file.path) || String(file.extension || "").toLowerCase() !== "md") return;
      var tnApi = taskNotesApi(plugin), tnSettings = taskNotesFreshSettings(tnApi);
      if (!tnApi || !taskNotesCapability(tnApi, "tasks.read") || !tnSettings) { notice("pinTaskNotesUnavailable"); return; }
      var fm = ((plugin.app.metadataCache.getFileCache(file) || {}).frontmatter) || {};
      var conf = taskSettings(settings), templateFm = null;
      if (conf.template) {
        var tf = plugin.app.vault.getAbstractFileByPath(taskTemplatePath(conf.template));
        if (!(tf instanceof Oe.TFile)) { notice("pinTaskTemplateMissing", taskTemplatePath(conf.template)); return; }
        var parsed = parseFrontmatterBlock(await plugin.app.vault.read(tf)) || { frontmatter: {} };
        templateFm = parsed.frontmatter;
      }
      var ask = taskTitleProp(fm, templateFm);
      var patch = taskTemplatePatch(fm, templateFm, tnSettings) || {};
      if (ask) {
        var title = await askTaskTitle(Oe, plugin.app, file, ask.prefill);
        if (title == null) return;
        patch.title = title;
      }
      var changed = false;
      if (Object.keys(patch).length) {
        if (plugin.app.fileManager && typeof plugin.app.fileManager.processFrontMatter === "function") {
          await plugin.app.fileManager.processFrontMatter(file, function (frontmatter) {
            Object.keys(patch).forEach(function (k) { frontmatter[k] = patch[k]; });
          });
        } else {
          throw new Error("processFrontMatter unavailable");
        }
        changed = true;
      }
      var verified = await waitTaskNotesTask(plugin, file.path, 2500);
      if (verified) {
        notice("pinTaskConverted", file.basename);
        if (!st.destroying && st.dom.get(rec.path) === rec) fillCard(rec, file, verified);
      } else {
        notice("pinTaskVerifyFailed", file.basename);
        if (!st.destroying && st.dom.get(rec.path) === rec) fillCard(rec, file);
      }
      if (changed && view && typeof view._scheduleRefresh === "function") view._scheduleRefresh(true);
    }
    function renderCardProps(rec, file) {
      rec.previewEl.empty();
      var fm = (plugin.app.metadataCache.getFileCache(file) || {}).frontmatter;
      var names = tooltipFieldNames(settings), any = false;
      names.forEach(function (nm) {
        var vals = frontmatterValues(fm, nm);
        if (!vals.length) return;
        any = true;
        var line = rec.previewEl.createDiv({ cls: "blg-pin-card-prop" });
        line.createSpan({ cls: "blg-pin-card-prop-name", text: nm + ":" });
        line.createSpan({ text: " " + vals.join(", ") });
      });
      if (!any) rec.previewEl.createDiv({ cls: "blg-pin-card-prop is-empty", text: "—" });
    }
    function fillCard(rec, file, resolvedRead) {
      if (arguments.length >= 3) taskNotesNextReadToken(rec);
      var ok = file instanceof Oe.TFile;
      var fm = ok ? ((plugin.app.metadataCache.getFileCache(file) || {}).frontmatter || null) : null;
      var taskInfo = ok && String(file.extension || "").toLowerCase() === "md" ? taskInfoFor(file, fm, resolvedRead, arguments.length >= 3) : { isTask: false, task: null, settings: null, status: "unavailable" };
      var task = taskInfo.isTask;
      rec.isTask = task;
      rec.taskState = taskInfo.status;
      rec.el.classList.toggle("is-unavailable", !ok);
      rec.el.classList.toggle("is-task", task);
      rec.el.classList.toggle("is-task-cache-pending", taskInfo.status === "cache-pending");
      rec.el.style.setProperty("--blg-pin-task-color", taskSettings(settings).color);
      rec.titleEl.setText(ok ? file.basename : baseOf(rec.path));
      var folder = folderOf(rec.path);
      rec.folderEl.setText(folder || T("moveRoot"));
      rec.folderEl.title = folder || T("moveRoot");
      var fc = task ? taskSettings(settings).color : (settings.dropsFolderColors || {})[folder] || settings.dropsColor || "#63bfe7";
      rec.dot.style.background = fc;
      rec.openBtn.disabled = !ok;
      applyHandwriting(rec);
      applyCardColor(rec);
      /* Las tareas muestran su título en la fila superior; el resto conserva
         la fecha manuscrita de última modificación. */
      rec.dateTextEl.setText(ok ? (task ? taskTitle(taskInfo.task, file, fm) : formatMtime(file.stat && file.stat.mtime, settings.uiLang)) : "—");
      rec.dateEl.title = ok && task ? T("pinTaskTitle") + (taskInfo.status === "cache-pending" ? " · " + T("pinTaskCachePending") : "") : T("pinModified");
      var iconUri = ok ? (task ? (taskIconUri(plugin, settings, taskInfo.task) || cardIconUri(file)) : cardIconUri(file)) : null;
      if (iconUri) {
        rec.dateIconEl.hidden = false;
        rec.dateIconEl.style.backgroundImage = "url(\"" + iconUri + "\")";
      } else {
        rec.dateIconEl.hidden = true;
        rec.dateIconEl.style.backgroundImage = "";
      }
      if (!ok) {
        rec.previewEl.empty();
        rec.previewEl.setText(T("pinUnavailable"));
        scheduleDraw();
        return;
      }
      renderCardProps(rec, file);
      scheduleDraw();
    }
    function bringToFront(rec) {
      var state = ensureState(plugin), e = state.cards[rec.path];
      if (!e) return;
      e.z = state.nextZ++;
      rec.el.style.zIndex = e.z;
      saveState(plugin, true);
    }
    /* Primer clic sobre la tarjeta = "quiero leerla": la centra siempre;
       acerca solo si está lejos y encuadra lo mínimo si está demasiado cerca. */
    function focusCard(rec) {
      var state = ensureState(plugin), ce = state.cards[rec.path];
      if (!ce) return;
      bringToFront(rec);
      var t = focusCam({ x: ce.x, y: ce.y,
        w: rec.el.offsetWidth || CARD_W, h: rec.el.offsetHeight || CARD_H_EST },
        viewport(), st.z);
      tweenCam(t.x, t.y, t.z);
    }
    function openNote(path) {
      var f = plugin.app.vault.getAbstractFileByPath(path);
      if (!(f instanceof Oe.TFile)) return;
      var ws = plugin.app.workspace, leaf = null;
      var recent = ws.getMostRecentLeaf && ws.getMostRecentLeaf();
      if (recent && recent.view && recent.view.getViewType && recent.view.getViewType() === "markdown") leaf = recent;
      if (!leaf) { var md = ws.getLeavesOfType("markdown"); if (md.length) leaf = md[md.length - 1]; }
      if (!leaf) leaf = ws.getLeaf("tab");
      leaf.openFile(f).catch(warn);
      if (ws.revealLeaf) ws.revealLeaf(leaf);
    }
    function cardDown(e, rec) {
      if (e.button !== 0) return;
      if (e.target.closest(".blg-pin-card-btn")) return;
      e.preventDefault(); e.stopPropagation();
      var state = ensureState(plugin), ce = state.cards[rec.path];
      if (!ce) return;
      bringToFront(rec);
      var sx = e.clientX, sy = e.clientY, ox = ce.x, oy = ce.y, moved = false;
      function mv(ev) {
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        moved = true;
        rec.el.classList.add("is-dragging");
        ce.x = ox + (ev.clientX - sx) / st.z;
        ce.y = oy + (ev.clientY - sy) / st.z;
        rec.el.style.transform = "translate(" + ce.x + "px," + ce.y + "px)";
        drawEdges();
      }
      function up() {
        cleanup();
        rec.el.classList.remove("is-dragging");
        if (moved) {
          /* El click que sigue al pointerup no debe re-enfocar tras arrastrar. */
          rec._dragged = true;
          setTimeout(function () { rec._dragged = false; }, 0);
          if (!st.destroying) saveState(plugin);
        }
      }
      function cleanup() {
        window.removeEventListener("pointermove", mv, true);
        window.removeEventListener("pointerup", up, true);
        forgetDestroyer(cleanup);
      }
      window.addEventListener("pointermove", mv, true);
      window.addEventListener("pointerup", up, true);
      rememberDestroyer(cleanup);
    }

    function currentFile(rec) {
      var f = plugin.app.vault.getAbstractFileByPath(rec.path);
      return f instanceof Oe.TFile ? f : null;
    }
    function toggleSelected(rec) {
      var i = st.selected.indexOf(rec.path);
      if (i >= 0) st.selected.splice(i, 1); else st.selected.push(rec.path);
      rec.el.classList.toggle("is-selected", i < 0);
    }
    function clearSelection() {
      st.selected.forEach(function (p) { var r = st.dom.get(p); if (r) r.el.classList.remove("is-selected"); });
      st.selected = [];
    }
    function pickColor(title, initial, cb) {
      var m = new Oe.Modal(plugin.app), value = normalizeColor(initial) || "#63bfe7";
      m.titleEl.setText(title);
      new Oe.Setting(m.contentEl).setName(title).addColorPicker(function (c) {
        c.setValue(value).onChange(function (v) { value = normalizeColor(v) || value; });
      });
      var row = m.contentEl.createDiv({ cls: "blg-pin-color-actions" });
      var ok = row.createEl("button", { text: T("pinApply"), cls: "mod-cta" });
      ok.addEventListener("click", function () { m.close(); cb(value); });
      var cancel = row.createEl("button", { text: T("cancel") });
      cancel.addEventListener("click", function () { m.close(); });
      m.open();
    }
    function setCardColor(rec, color) {
      var state = ensureState(plugin), e = state.cards[rec.path];
      if (!e) return;
      var c = normalizeColor(color);
      if (c) e.color = c; else delete e.color;
      saveState(plugin); applyCardColor(rec);
    }
    async function sewPairs(pairs) {
      var done = 0;
      for (var i = 0; i < pairs.length; i++) {
        var a = plugin.app.vault.getAbstractFileByPath(pairs[i][0]);
        var b = plugin.app.vault.getAbstractFileByPath(pairs[i][1]);
        if (!(a instanceof Oe.TFile) || !(b instanceof Oe.TFile) || a.path === b.path) continue;
        try { await plugin.coserInmediata(a, b, true); done++; }
        catch (e) { warn(e); }
      }
      clearSelection();
      if (done) notice("sewBySelection", done);
      edgesSoon();
    }
    function confirmSelectedRelations() {
      var paths = st.selected.filter(function (p) { return !!ensureState(plugin).cards[p]; });
      if (paths.length < 2) return;
      var files = paths.map(function (p) { return plugin.app.vault.getAbstractFileByPath(p); })
        .filter(function (f) { return f instanceof Oe.TFile; });
      if (files.length !== paths.length) { notice("pinUnavailable"); return; }
      if (paths.length === 2) {
        var a = files[0], b = files[1];
        if (typeof Vq === "function") new Vq(plugin.app, msg("pinSewTwo", a.basename, b.basename), function () { sewPairs(relationPairs(paths)); }).open();
        else sewPairs(relationPairs(paths));
        return;
      }
      var m = new Oe.Modal(plugin.app);
      m.titleEl.setText(msg("pinRelateCount", paths.length));
      var box = m.contentEl.createDiv({ cls: "blg-pin-relate-actions" });
      var all = box.createEl("button", { text: msg("pinSewParentAll", files[0].basename, paths.length - 1), cls: "mod-cta" });
      all.addEventListener("click", function () { m.close(); sewPairs(relationPairs(paths, "parent")); });
      var chain = box.createEl("button", { text: T("pinSewChain") });
      chain.addEventListener("click", function () { m.close(); sewPairs(relationPairs(paths, "chain")); });
      var cancel = box.createEl("button", { text: T("cancel") });
      cancel.addEventListener("click", function () { m.close(); });
      m.open();
    }
    async function cardMenu(e, rec) {
      e.preventDefault(); e.stopPropagation(); bringToFront(rec);
      var menu = new Oe.Menu(), file = currentFile(rec), state = ensureState(plugin);
      var menuSeq = rec.menuSeq = (rec.menuSeq || 0) + 1, apiAtStart = taskNotesApi(plugin);
      function current() {
        return !st.destroying && rec.menuSeq === menuSeq && st.dom.get(rec.path) === rec && !!state.cards[rec.path];
      }
      taskSection: if (file && String(file.extension || "").toLowerCase() === "md" && taskSettings(settings).enabled) {
        var resolved = await taskNotesWithTimeout(taskNotesReadResult(apiAtStart, file.path), 1200,
          { status: "error", task: null, error: "TaskNotes read timeout", code: "timeout" });
        if (!current()) return;
        /* Releer tras la espera: la tarjeta pudo cambiar mientras respondía. */
        file = currentFile(rec);
        if (!file || String(file.extension || "").toLowerCase() !== "md") break taskSection;
        if (taskNotesApi(plugin) !== apiAtStart) resolved = { status: "unavailable", task: null, error: "TaskNotes instance changed", code: "stale-api" };
        var fm = ((plugin.app.metadataCache.getFileCache(file) || {}).frontmatter) || null;
        var ti = taskInfoFor(file, fm, resolved, true);
        if (ti.isTask) {
            var populated = await taskNotesWithTimeout(taskMenuPopulate(menu, rec, file), 1500,
              { status: "error", populated: false, fallback: false, error: "TaskNotes menu timeout", code: "timeout" });
            if (!current() || taskNotesApi(plugin) !== apiAtStart) return;
          if (populated.status === "cache-pending" || !populated.populated) {
            menu.addItem(function (item) {
              var key = populated.status === "cache-pending" ? "pinTaskCachePending" : (populated.status === "error" ? "pinTaskReadError" : "pinTaskMenuUnavailable");
              item.setTitle(T(key)).setIcon("list-checks").setDisabled(true);
            });
          }
        } else if (ti.canConvert && ti.settings) {
          menu.addItem(function (item) {
            item.setTitle(T("pinConvertTask")).setIcon("list-checks").onClick(function () { convertCardToTask(rec).catch(warn); });
          });
        } else {
          menu.addItem(function (item) {
            item.setTitle(T(ti.status === "error" ? "pinTaskReadError" : "pinTaskIntegrationUnavailable")).setIcon("list-checks").setDisabled(true);
          });
        }
        menu.addSeparator();
      }
      if (!current()) return;
      if (file && typeof Wq === "function") {
        menu.addItem(function (item) {
          item.setTitle(T("ctxEditYaml")).setIcon("pencil").onClick(function () { new Wq(plugin.app, file, view).open(); });
        });
      }
      menu.addItem(function (item) {
        item.setTitle(T("pinCardColor")).setIcon("palette").onClick(function () {
          var cur = state.cards[rec.path] && state.cards[rec.path].color;
          pickColor(T("pinCardColor"), cur || settings.dropsColor || "#63bfe7", function (c) { setCardColor(rec, c); });
        });
      });
      if (state.cards[rec.path] && state.cards[rec.path].color) {
        menu.addItem(function (item) {
          item.setTitle(T("pinResetColor")).setIcon("rotate-ccw").onClick(function () { setCardColor(rec, null); });
        });
      }
      if (st.selected.length >= 2) {
        menu.addItem(function (item) {
          item.setTitle(msg("pinRelateCount", st.selected.length)).setIcon("git-merge").onClick(confirmSelectedRelations);
        });
      }
      menu.addItem(function (item) {
        item.setTitle(T("pinUnpin")).setIcon("pin-off").onClick(function () { unpinPath(plugin, rec.path); });
      });
      if (current()) menu.showAtPosition({ x: e.clientX, y: e.clientY });
    }
    function setEdgeStyle(edge, patch) {
      var state = ensureState(plugin), key = edgeKey(edge.from, edge.to);
      var out = Object.assign({}, state.edgeStyles[key] || {});
      if (Object.prototype.hasOwnProperty.call(patch, "color")) {
        var c = normalizeColor(patch.color);
        if (c) out.color = c; else delete out.color;
      }
      if (patch.dash) out.dash = patch.dash === "solid" ? "solid" : "dash";
      if (Object.keys(out).length) state.edgeStyles[key] = out; else delete state.edgeStyles[key];
      saveState(plugin); drawEdges();
    }
    function edgeMenu(e, edge) {
      var menu = new Oe.Menu(), state = ensureState(plugin), es = state.edgeStyles[edgeKey(edge.from, edge.to)] || {};
      menu.addItem(function (item) {
        item.setTitle(T("pinEdgeColor")).setIcon("palette").onClick(function () {
          pickColor(T("pinEdgeColor"), es.color || settings.mmSewingColor || "#e0245e", function (c) { setEdgeStyle(edge, { color: c }); });
        });
      });
      menu.addItem(function (item) {
        item.setTitle(T("pinLineSolid")).setIcon("minus").onClick(function () { setEdgeStyle(edge, { dash: "solid" }); });
      });
      menu.addItem(function (item) {
        item.setTitle(T("pinLineDashed")).setIcon("ellipsis").onClick(function () { setEdgeStyle(edge, { dash: "dash" }); });
      });
      if (Object.keys(es).length) {
        menu.addItem(function (item) {
          item.setTitle(T("pinResetStyle")).setIcon("rotate-ccw").onClick(function () {
            var state2 = ensureState(plugin); delete state2.edgeStyles[edgeKey(edge.from, edge.to)]; saveState(plugin); drawEdges();
          });
        });
      }
      menu.showAtPosition({ x: e.clientX, y: e.clientY });
    }
    function setBoardColor(color) {
      var state = ensureState(plugin);
      state.boardColor = normalizeColor(color);
      saveState(plugin); applyBoardStyle();
    }
    function boardMenu(e) {
      var menu = new Oe.Menu(), state = ensureState(plugin);
      menu.addItem(function (item) {
        item.setTitle(T("pinBoardColor")).setIcon("palette").onClick(function () {
          pickColor(T("pinBoardColor"), state.boardColor || "#1e1e1e", function (c) { setBoardColor(c); });
        });
      });
      if (state.boardColor) {
        menu.addItem(function (item) {
          item.setTitle(T("pinResetColor")).setIcon("rotate-ccw").onClick(function () { setBoardColor(null); });
        });
      }
      if (st.selected.length) {
        menu.addItem(function (item) { item.setTitle(T("pinClearSelection")).setIcon("x").onClick(clearSelection); });
      }
      menu.showAtPosition({ x: e.clientX, y: e.clientY });
    }
    function buildCard(path, entering) {
      var state = ensureState(plugin), e = state.cards[path];
      if (!e || st.dom.has(path)) return st.dom.get(path) || null;
      var file = plugin.app.vault.getAbstractFileByPath(path);
      var el = cardLayer.createDiv({ cls: "blg-pin-card" });
      el.tabIndex = 0;
      el.style.transform = "translate(" + e.x + "px," + e.y + "px)";
      el.style.zIndex = e.z;
      var dateEl = el.createDiv({ cls: "blg-pin-card-date" });
      var dateIconEl = dateEl.createSpan({ cls: "blg-pin-card-date-icon" });
      dateIconEl.hidden = true;
      var dateTextEl = dateEl.createSpan({ cls: "blg-pin-card-date-text" });
      var head = el.createDiv({ cls: "blg-pin-card-head" });
      var dot = head.createSpan({ cls: "blg-pin-card-dot" });
      var titleEl = head.createSpan({ cls: "blg-pin-card-title" });
      var openBtn = head.createEl("button", { cls: "blg-pin-card-btn blg-pin-card-open" });
      openBtn.type = "button";
      try { Oe.setIcon(openBtn, "external-link"); } catch (_) {}
      openBtn.title = T("pinOpen"); openBtn.setAttribute("aria-label", T("pinOpen"));
      var unpinBtn = head.createEl("button", { cls: "blg-pin-card-btn blg-pin-card-unpin" });
      unpinBtn.type = "button";
      try { Oe.setIcon(unpinBtn, "pin-off"); } catch (_) {}
      unpinBtn.title = T("pinUnpin"); unpinBtn.setAttribute("aria-label", T("pinUnpin"));
      var folderEl = el.createDiv({ cls: "blg-pin-card-folder" });
      var previewEl = el.createDiv({ cls: "blg-pin-card-preview" });
      var rec = { path: path, el: el, head: head, dot: dot, titleEl: titleEl, folderEl: folderEl,
        previewEl: previewEl, dateEl: dateEl, dateIconEl: dateIconEl, dateTextEl: dateTextEl,
        openBtn: openBtn, rev: 0 };
      st.dom.set(path, rec);
      if (st.selected.indexOf(path) >= 0) el.classList.add("is-selected");
      fillCard(rec, file);
      el.addEventListener("pointerdown", function (e2) {
        if (e2.button !== 0 || !(e2.ctrlKey || e2.metaKey) || e2.target.closest(".blg-pin-card-btn")) return;
        e2.preventDefault(); e2.stopPropagation(); toggleSelected(rec); bringToFront(rec);
      }, true);
      head.addEventListener("pointerdown", function (e2) { cardDown(e2, rec); });
      el.addEventListener("contextmenu", function (e2) { cardMenu(e2, rec).catch(warn); });
      openBtn.addEventListener("click", function (e2) { e2.stopPropagation(); openNote(rec.path); });
      unpinBtn.addEventListener("click", function (e2) { e2.stopPropagation(); unpinPath(plugin, rec.path); });
      el.addEventListener("dblclick", function (e2) {
        if (e2.target.closest(".blg-pin-card-btn") || e2.ctrlKey || e2.metaKey) return;
        openNote(rec.path);
      });
      el.addEventListener("keydown", function (e2) {
        if (e2.key === "Enter") { e2.preventDefault(); openNote(rec.path); }
      });
      /* Rueda sobre la tarjeta: recorre sus propiedades (vertical; con Shift,
         horizontal si desbordan, como en el tooltip). Si NO hay desborde, el
         evento sigue hasta la pizarra y conserva el zoom con rueda. */
      el.addEventListener("wheel", function (e2) {
        var pv = rec.previewEl;
        var canY = pv.scrollHeight > pv.clientHeight + 1;
        var canX = pv.scrollWidth > pv.clientWidth + 1;
        if (e2.shiftKey ? !canX : !canY) return;
        e2.preventDefault(); e2.stopPropagation();
        if (e2.shiftKey) pv.scrollLeft += e2.deltaY || e2.deltaX;
        else pv.scrollTop += e2.deltaY;
      }, { passive: false });
      /* Primer clic (sin arrastrar, sin Ctrl, fuera de botones): enfocar. */
      el.addEventListener("click", function (e2) {
        if (e2.button !== 0) return;
        if (e2.target.closest(".blg-pin-card-btn")) return;
        if (e2.ctrlKey || e2.metaKey) return;
        if (rec._dragged) return;
        focusCard(rec);
      });
      var roz = new ResizeObserver(function () { scheduleDraw(); });
      roz.observe(el);
      rec.roz = roz;
      rec.cleanup = rememberDestroyer(function () { roz.disconnect(); });
      if (entering) {
        el.classList.add("is-entering");
        setTimeout(function () { el.classList.remove("is-entering"); }, 260);
      }
      return rec;
    }
    function removeCard(path) {
      var rec = st.dom.get(path);
      if (!rec) return;
      taskNotesNextReadToken(rec);
      rec.menuSeq = (rec.menuSeq || 0) + 1;
      st.dom.delete(path);
      if (rec.cleanup) { forgetDestroyer(rec.cleanup); rec.cleanup(); rec.cleanup = null; }
      if (rec.roz) rec.roz = null;
      var si = st.selected.indexOf(path);
      if (si >= 0) st.selected.splice(si, 1);
      rec.el.classList.add("is-leaving");
      setTimeout(function () { rec.el.remove(); scheduleDraw(); }, 160);
      scheduleDraw();
    }
    function buildAll() {
      st.dom.forEach(function (rec) {
        if (rec.cleanup) { forgetDestroyer(rec.cleanup); rec.cleanup(); rec.cleanup = null; }
        if (rec.roz) rec.roz = null;
      });
      cardLayer.empty(); st.dom.clear();
      var state = ensureState(plugin);
      st.selected = st.selected.filter(function (p) { return !!state.cards[p]; });
      Object.keys(state.cards).sort(function (a, b) { return state.cards[a].z - state.cards[b].z; })
        .forEach(function (p) { buildCard(p, false); });
      scheduleDraw();
    }

    /* --- entrada/salida del modo --- */
    function enter() {
      if (st.active || plugin.session) return;
      // Las gotas siguen al grafo; salir de ellas antes de cubrirlo.
      var dt = graph.querySelector(".blg-drops-toggle.is-active");
      if (dt) dt.click();
      st.active = true;
      board.hidden = false;
      layoutTop(); applyBoardStyle();
      buildAll();
      cancelCamAnim();
      var f = fitCamera(cardRects(), viewport(), 70);
      setCam(f.x, f.y, f.z); saveCamSoon();
      reconcileEdges(); updateEmpty(); syncButton();
      try { board.focus({ preventScroll: true }); } catch (_) {}
    }
    function exit() {
      if (!st.active) return;
      st.active = false;
      clearSelection();
      var state = ensureState(plugin);
      state.camera = { x: st.x, y: st.y, z: st.z };
      saveState(plugin);
      board.hidden = true;
      syncButton();
      try { button.focus({ preventScroll: true }); } catch (_) {}
    }
    button.addEventListener("click", function () { if (st.active) exit(); else enter(); });

    /* --- pan / zoom / fit --- */
    board.addEventListener("wheel", function (e) {
      e.preventDefault(); e.stopPropagation();
      cancelCamAnim();
      var rect = board.getBoundingClientRect();
      var ax = e.clientX - rect.left, ay = e.clientY - rect.top;
      var z1 = clamp(st.z * (1 - e.deltaY * 0.001), 0.2, 3);
      var p = anchorPan({ x: st.x, y: st.y }, st.z, z1, ax, ay);
      st.x = p.x; st.y = p.y; st.z = z1;
      applyCam(); saveCamSoon();
    }, { passive: false });
    board.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 && e.button !== 1) return;
      if (e.target.closest(".blg-pin-card") || e.target.closest(".blg-pinboard-controls")) return;
      e.preventDefault();
      cancelCamAnim();
      var sx = e.clientX, sy = e.clientY, ox = st.x, oy = st.y, moved = false;
      function mv(ev) {
        var dx = ev.clientX - sx, dy = ev.clientY - sy;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        moved = true;
        board.classList.add("is-panning");
        st.x = ox + dx; st.y = oy + dy;
        applyCam();
      }
      function up() {
        cleanup();
        board.classList.remove("is-panning");
        if (moved) saveCamSoon();
      }
      function cleanup() {
        window.removeEventListener("pointermove", mv, true);
        window.removeEventListener("pointerup", up, true);
        forgetDestroyer(cleanup);
      }
      window.addEventListener("pointermove", mv, true);
      window.addEventListener("pointerup", up, true);
      rememberDestroyer(cleanup);
    });
    board.addEventListener("dblclick", function (e) {
      if (e.target.closest(".blg-pin-card") || e.target.closest(".blg-pinboard-controls")) return;
      cancelCamAnim();
      var f = fitCamera(cardRects(), viewport(), 70);
      setCam(f.x, f.y, f.z); saveCamSoon();
    });
    board.addEventListener("contextmenu", function (e) {
      if (e.target.closest(".blg-pin-card") || e.target.closest(".blg-pinboard-controls")) return;
      e.preventDefault(); e.stopPropagation(); boardMenu(e);
    });
    fitBtn.addEventListener("click", function () {
      cancelCamAnim();
      var f = fitCamera(cardRects(), viewport(), 70);
      setCam(f.x, f.y, f.z); saveCamSoon();
    });
    board.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { e.preventDefault(); exit(); }
    });

    function syncButton() {
      button.hidden = !!plugin.session;
      var state = ensureState(plugin);
      var n = Object.keys(state.cards).length;
      button.classList.toggle("is-active", st.active);
      button.empty();
      var ic = button.createSpan({ cls: "blg-pin-toggle-icon" });
      try { Oe.setIcon(ic, "pin"); } catch (_) {}
      if (n) { var badge = button.createSpan({ cls: "blg-pin-toggle-count", text: String(n) }); badge.setAttribute("aria-hidden", "true"); }
      var dt = graph.querySelector(".blg-drops-toggle");
      var dropsShown = dt && !dt.hidden && !st.active;
      button.classList.toggle("is-with-drops", !!dropsShown);
      layoutButton();
      button.style.right = "";
      button.title = T(st.active ? "pinBtnHide" : "pinBtnShow") + " · " + msg("pinCount", n);
      button.setAttribute("aria-label", button.title);
    }

    /* --- envolturas de refresco: solo re-sincronizan el botón; el grafo
       sigue su curso normal debajo de la pizarra. Si empieza una sesión de
       costura, la pizarra se cierra. --- */
    var oMode = view.renderMode, oLocal = view.renderLocalGraph, oTag = view.renderTagGraph,
      oSched = view._scheduleRefresh, oRef = view.refreshLocal;
    function after() { if (plugin.session && st.active) exit(); syncButton(); }
    view.renderMode = function () { var r = oMode.apply(this, arguments); after(); return r; };
    view.refreshLocal = function () { var r = oRef.apply(this, arguments); after(); return r; };
    view.renderLocalGraph = function () { var r = oLocal.apply(this, arguments); after(); return r; };
    view.renderTagGraph = function () { var r = oTag.apply(this, arguments); after(); return r; };
    view._scheduleRefresh = function () { var r = oSched.apply(this, arguments); after(); return r; };

    var handle = {
      active: function () { return st.active; },
      enter: enter, exit: exit,
      viewCenter: viewCenter, cardSize: cardSize,
      syncButton: syncButton,
      /* API para el MCP: selección actual, foco de una tarjeta y encuadre. */
      selected: function () { return st.selected.slice(); },
      focus: function (path) { var rec = st.dom.get(path); if (!rec) return false; focusCard(rec); return true; },
      fit: function () { cancelCamAnim(); var f = fitCamera(cardRects(), viewport(), 70); setCam(f.x, f.y, f.z); saveCamSoon(); },
      edgesSoon: edgesSoon,
      /* parches incrementales: nunca tocan cámara ni otras tarjetas */
      cardAdded: function (path) {
        syncButton();
        if (!st.active) return;
        buildCard(path, true);
        updateEmpty(); reconcileEdges();
      },
      cardRemoved: function (path) {
        syncButton();
        if (!st.active) return;
        removeCard(path);
        updateEmpty();
        edgesSoon();
      },
      cardUpdated: function (path) {
        if (!st.active) return;
        var rec = st.dom.get(path);
        if (!rec) return;
        fillCard(rec, plugin.app.vault.getAbstractFileByPath(path));
      },
      settingsChanged: function () {
        applyBoardStyle();
        if (!st.active) return;
        st.dom.forEach(function (rec) { fillCard(rec, plugin.app.vault.getAbstractFileByPath(rec.path)); });
        drawEdges();
      },
      availability: function (path, ok) {
        if (!st.active) return;
        var rec = st.dom.get(path);
        if (rec) fillCard(rec, ok ? plugin.app.vault.getAbstractFileByPath(path) : null);
        edgesSoon();
      },
      renamed: function (oldPath, newPath) {
        var si = st.selected.indexOf(oldPath);
        if (si >= 0) st.selected[si] = newPath;
        if (!st.active) return;
        var rec = st.dom.get(oldPath);
        if (rec) {
          st.dom.delete(oldPath);
          rec.path = newPath;
          st.dom.set(newPath, rec);
          fillCard(rec, plugin.app.vault.getAbstractFileByPath(newPath));
        }
        edgesSoon();
      },
      destroy: function () {
        st.destroying = true;
        if (st.edgeRaf != null) cancelAnimationFrame(st.edgeRaf);
        if (st.edgeTimer) clearTimeout(st.edgeTimer);
        if (st.camTimer) clearTimeout(st.camTimer);
        cancelCamAnim();
        st.destroyers.slice().forEach(function (fn) { try { fn(); } catch (_) {} });
        st.destroyers = [];
        ro.disconnect();
        view.renderMode = oMode; view.renderLocalGraph = oLocal; view.renderTagGraph = oTag;
        view._scheduleRefresh = oSched; view.refreshLocal = oRef;
        board.remove(); button.remove();
        view._blgPinAttached = false;
      }
    };
    // El cierre de la vista destruye Cytoscape y contentEl se vacía.
    if (view.cy && view.cy.on) view.cy.on("destroy", function () {
      if (plugin._blgPin && plugin._blgPin.attached === handle) {
        handle.destroy(); plugin._blgPin.attached = null;
      }
    });
    syncButton();
    return handle;
  }

  /* ---------- ciclo de vida del plugin ---------- */

  var _onload = PLUGIN_PROTO.onload, _onunload = PLUGIN_PROTO.onunload;
  PLUGIN_PROTO.onload = async function () {
    pluginInstance = this;
    this._blgPin = { attached: null, taskNotesApi: null, taskNotesRefs: [], taskNotesRetryTimer: null, taskNotesUpdate: null, taskNotesUnloading: null, taskNotesSettingsSnapshot: null, taskNotesCardReports: {}, taskNotesMenuStatus: "not-run", taskNotesLastMenuError: "" };
    try { hookPinSettingTab(this); } catch (e) { warn(e); }
    await _onload.call(this);
    try {
      var plugin = this;
      ensureState(plugin);
      function h() { return plugin._blgPin && plugin._blgPin.attached; }
      plugin._blgPin.taskNotesUpdate = function (ev) {
        if (ev && ev.unloading) scheduleTaskNotesRuntime(plugin, false);
        var hh = h(); if (!hh) return;
        if (ev && ev.path) hh.cardUpdated(ev.path); else hh.settingsChanged();
      };
      scheduleTaskNotesRuntime(plugin, true);
      plugin.addCommand({
        id: "pinboard-reconnect-tasknotes",
        name: T("pinTaskReconnectCommand"),
        callback: function () { reconnectTaskNotesCommand(plugin).catch(warn); }
      });
      if (!plugin._blgPinSaveWrapped) {
        var originalSaveSettings = plugin.saveSettings;
        plugin.saveSettings = async function () {
          var r = await originalSaveSettings.apply(this, arguments);
          var hh = h(); if (hh) hh.settingsChanged();
          return r;
        };
        plugin._blgPinSaveWrapped = true;
      }
      /* Identidad: el renombrado migra rutas conservando posición; borrar
         marca la tarjeta como no disponible (sin perder su sitio); crearla
         de nuevo la revive. Funciona también con la pizarra cerrada. */
      plugin.registerEvent(plugin.app.vault.on("rename", function (file, oldPath) {
        try {
          var st = ensureState(plugin);
          if (migrateRename(st, oldPath, file.path)) {
            saveState(plugin);
            var hh = h(); if (hh) hh.renamed(oldPath, file.path);
          }
        } catch (e) { warn(e); }
      }));
      plugin.registerEvent(plugin.app.vault.on("delete", function (file) {
        try {
          if (!(file instanceof Oe.TFile)) return;
          if (!isPinned(plugin, file.path)) return;
          var hh = h(); if (hh) hh.availability(file.path, false);
        } catch (e) { warn(e); }
      }));
      plugin.registerEvent(plugin.app.vault.on("create", function (file) {
        try {
          if (!(file instanceof Oe.TFile)) return;
          if (!isPinned(plugin, file.path)) return;
          var hh = h(); if (hh) hh.availability(file.path, true);
        } catch (e) { warn(e); }
      }));
      /* Metadatos: actualizar SOLO la tarjeta afectada y reconciliar aristas
         cuando la caché se asiente (nunca reconstruir la pizarra entera). */
      plugin.registerEvent(plugin.app.metadataCache.on("changed", function (file) {
        try {
          if (!file || !file.path) return;
          if (!isPinned(plugin, file.path)) return;
          var hh = h(); if (hh) { hh.cardUpdated(file.path); hh.edgesSoon(); }
        } catch (e) { warn(e); }
      }));
      plugin.registerEvent(plugin.app.metadataCache.on("resolved", function () {
        try { var hh = h(); if (hh) hh.edgesSoon(); } catch (e) { warn(e); }
      }));
      function tryAttach() {
        try {
          scheduleTaskNotesRuntime(plugin, true);
          var v = plugin.getView && plugin.getView();
          if (!v || !v.graphEl) return;
          if (plugin._blgPin.attached && plugin._blgPin.attached.view !== v) {
            plugin._blgPin.attached.destroy(); plugin._blgPin.attached = null;
          }
          if (!plugin._blgPin.attached) {
            var hh = attachView(plugin, v);
            if (hh) { hh.view = v; plugin._blgPin.attached = hh; }
          }
        } catch (e) { warn(e); }
      }
      plugin.registerEvent(plugin.app.workspace.on("layout-change", tryAttach));
      plugin.registerEvent(plugin.app.workspace.on("active-leaf-change", tryAttach));
      setTimeout(tryAttach, 250); setTimeout(tryAttach, 1100);
    } catch (e) { warn(e); }
  };
  PLUGIN_PROTO.onunload = function () {
    try { if (this._blgPin && this._blgPin.attached) this._blgPin.attached.destroy(); } catch (e) { warn(e); }
    if (this._blgPin && this._blgPin.taskNotesRetryTimer) clearTimeout(this._blgPin.taskNotesRetryTimer);
    clearTaskNotesRuntime(this);
    this._blgPin = null; pluginInstance = null;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (typeof globalThis !== "undefined" && globalThis.__BLG_PINBOARD === sharedApi) delete globalThis.__BLG_PINBOARD;
    return _onunload.call(this);
  };
})();
