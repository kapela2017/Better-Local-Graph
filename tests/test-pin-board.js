/* Node-only contract checks for the pin-board module. No vault writes. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

class TFolder {
  constructor(pathname) { this.path = pathname; }
}
class TFile {
  constructor(pathname, parent) {
    this.path = pathname; this.parent = parent;
    this.name = pathname.split("/").pop(); this.basename = this.name.replace(/\.md$/i, ""); this.extension = "md";
  }
}
const obsidian = { TFile, TFolder, Notice: class { constructor() {} },
  Menu: class {
    constructor() { this.items = []; }
    addItem(fn) { const item = { setTitle() { return this; }, setIcon() { return this; }, onClick() { return this; }, setDisabled() { return this; } }; fn(item); this.items.push(item); }
    addSeparator() { this.items.push({ separator: true }); }
  },
  parseYaml(text) {
    const out = {};
    String(text || "").split(/\r?\n/).forEach(line => {
      const m = line.match(/^([^:#][^:]*):\s*(.*)$/);
      if (!m) return;
      const key = m[1].trim(), raw = m[2].trim();
      if (raw === "") out[key] = null;
      else if (raw.startsWith("[") && raw.endsWith("]")) out[key] = raw.slice(1, -1).split(",").map(x => x.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean);
      else if (raw === "true" || raw === "false") out[key] = raw === "true";
      else out[key] = raw.replace(/^['"]|['"]$/g, "");
    });
    return out;
  } };
const source = fs.readFileSync(path.join(__dirname, "..", "blg-pin-board.js"), "utf8");
const bundle = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

/* Paridad: el módulo va incrustado en main.js ANTES del marcador de drops
   (drops debe seguir siendo marker→EOF para test-folder-drops.js). */
const pinMarker = "/* ============================================================\n   Better Local Graph — Pizarra de notas fijadas";
const dropsMarker = "/* ============================================================\n   Better Local Graph — Gotas de ubicación";
const pinIdx = bundle.indexOf(pinMarker), dropsIdx = bundle.indexOf(dropsMarker);
assert.ok(pinIdx >= 0 && dropsIdx > pinIdx, "pin module embedded before drops");
assert.equal(bundle.slice(pinIdx, dropsIdx), source + "\n");

/* i18n: toda clave usada existe en es y en */
const dict = {};
vm.runInNewContext(bundle.slice(bundle.indexOf('var BLG_LANG="es";'), bundle.indexOf("function L(k)")) + "\nglobalThis.dict = BLG_T;", dict);
const usedKeys = new Set(Array.from(source.matchAll(/\b(?:T|msg|notice)\(\s*["']([A-Za-z]\w+)["']/g), m => m[1]));
for (const key of usedKeys) for (const lang of ["es", "en"]) assert.ok(key in dict.dict[lang], `${lang}: ${key}`);
/* claves referenciadas por ternario/variable que el escaneo no alcanza */
for (const key of ["ctxPinNote", "ctxUnpinNote", "pinBtnShow", "pinBtnHide", "pinCount", "pinAdded", "pinRemoved",
  "pinEmptyTitle", "pinEmptyHint", "pinUnavailable", "pinOpen", "pinUnpin", "pinFit", "moveRoot"])
  for (const lang of ["es", "en"]) assert.ok(key in dict.dict[lang], `${lang}: ${key}`);

/* Instrumentación: exponer las funciones puras sin tocar el bundle. */
const instrumented = source.replace("  var _onload = PLUGIN_PROTO.onload",
  "  globalThis.__BLG_PINBOARD_TEST = { normalizeState, migrateRename, deriveEdges, findSpot, fitCamera, focusCam, anchorPan, previewText, sewCurve, borderPoint, rectsOverlap, folderOf, normalizeColor, edgeKey, relationPairs, tooltipFieldNames, frontmatterValues, formatMtime, dateFont, dateColor, parseFrontmatterBlock, taskSettings, taskNotesEnabled, taskNotesPlugin, taskNotesApi, taskNotesSettings, taskNotesCapability, taskNotesGetTask, taskNotesReadResult, normalizeTaskNotesRead, taskNotesFreshSettings, taskNotesWithTimeout, taskNotesNextReadToken, taskNotesReadIsCurrent, taskNotesCardState, populateTaskNotesMenu, syncTaskNotesRuntime, scheduleTaskNotesRuntime, clearTaskNotesRuntime, reconnectTaskNotes, taskNotesDiagnosticText, waitTaskNotesTask, isTaskNote, taskTitle, taskTitleProp, taskTemplatePatch, taskTemplatePath, templateMarkdownFiles, askTaskTitle, DEFAULT_TASK_COLOR };\n  var _onload = PLUGIN_PROTO.onload");
assert.notEqual(instrumented, source);
const context = { module: { exports: { default: class { onload() {} onunload() {} } } },
  require(name) { if (name === "obsidian") return obsidian; return require(name); },
  console, globalThis: null, setTimeout, clearTimeout, setInterval, clearInterval };
context.globalThis = context;
vm.runInNewContext(instrumented, context, { filename: "blg-pin-board.js" });
const api = context.__BLG_PINBOARD, pure = context.__BLG_PINBOARD_TEST;
assert.deepEqual(Object.keys(api), ["addPinMenu", "isPinned", "pin", "unpin", "openBoard", "closeBoard", "boardState", "focusCard", "fitBoard", "layoutButtons"]);

/* ---------- normalizeState ---------- */
{
  const st = pure.normalizeState(null);
  assert.equal(st.version, 1);
  assert.equal(st.camera, null);
  assert.equal(st.nextZ, 1);
  assert.deepEqual(Object.keys(st.cards), []);
}
{
  const st = pure.normalizeState({ version: 9, camera: { x: "a", y: 1, z: 2 }, nextZ: 99,
    cards: { "a.md": { x: 10, y: 20, z: 3 }, "b.md": { x: NaN, y: 0, z: 1 }, "c.md": "junk", "d.md": { x: 1, y: 2, z: 0 } } });
  assert.equal(st.camera, null);
  assert.equal(JSON.stringify(st.cards["a.md"]), JSON.stringify({ x: 10, y: 20, z: 3 }));
  assert.ok(!("b.md" in st.cards) && !("c.md" in st.cards));
  assert.equal(st.cards["d.md"].z, 1);
  assert.equal(st.nextZ, 4);
}
{
  const st = pure.normalizeState({ camera: { x: 5, y: 6, z: 99 }, cards: {} });
  assert.equal(st.camera.z, 4); // clamp
}
{
  const st = pure.normalizeState({
    boardColor: "#A1B2C3",
    cards: { "a.md": { x: 1, y: 2, z: 3, color: "#FF00AA" }, "b.md": { x: 4, y: 5, z: 6, color: "red" } },
    edgeStyles: {
      ["a.md\0b.md"]: { color: "#00FFCC", dash: "solid" },
      ["b.md\0a.md"]: { color: "nope", dash: "dash" },
      bad: { color: "#ffffff", dash: "solid" }
    }
  });
  assert.equal(st.boardColor, "#a1b2c3");
  assert.equal(JSON.stringify(st.cards["a.md"]), JSON.stringify({ x: 1, y: 2, z: 3, color: "#ff00aa" }));
  assert.equal(JSON.stringify(st.cards["b.md"]), JSON.stringify({ x: 4, y: 5, z: 6 }));
  assert.equal(JSON.stringify(st.edgeStyles), JSON.stringify({ ["a.md\0b.md"]: { color: "#00ffcc", dash: "solid" }, ["b.md\0a.md"]: { dash: "dash" } }));
}

/* ---------- relaciones y campos visibles ---------- */
{
  assert.equal(pure.normalizeColor("#A1B2C3"), "#a1b2c3");
  assert.equal(pure.normalizeColor("red"), null);
  assert.equal(pure.edgeKey("a.md", "b.md"), "a.md\0b.md");
  assert.equal(JSON.stringify(pure.relationPairs(["a.md", "b.md"])), JSON.stringify([["a.md", "b.md"]]));
  assert.equal(JSON.stringify(pure.relationPairs(["a.md", "b.md", "c.md"], "parent")), JSON.stringify([["a.md", "b.md"], ["a.md", "c.md"]]));
  assert.equal(JSON.stringify(pure.relationPairs(["a.md", "b.md", "c.md"], "chain")), JSON.stringify([["a.md", "b.md"], ["b.md", "c.md"]]));
  assert.equal(JSON.stringify(pure.tooltipFieldNames({ tooltipProps: ["status", "aliases"] })), JSON.stringify(["status", "aliases"]));
  assert.equal(JSON.stringify(pure.tooltipFieldNames({ tooltipProps: [] })), JSON.stringify(["aliases"]));
  const fm = { alias: "Alias singular", status: "lectura", tags: ["a", "", null, "b"], empty: "" };
  assert.equal(JSON.stringify(pure.frontmatterValues(fm, "aliases")), JSON.stringify(["Alias singular"]));
  assert.equal(JSON.stringify(pure.frontmatterValues(fm, "tags")), JSON.stringify(["a", "b"]));
  assert.equal(JSON.stringify(pure.frontmatterValues(fm, "empty")), JSON.stringify([]));
  assert.equal(pure.formatMtime(0, "es"), "—");
  assert.ok(pure.formatMtime(Date.UTC(2026, 0, 2, 3, 4), "es").length > 4);
  assert.equal(pure.dateColor({ pinDateColor: "#A1B2C3" }), "#a1b2c3");
  assert.ok(pure.dateFont({ pinDateFont: "  Ink Free  " }).includes("Ink Free"));
}

/* ---------- migrateRename: archivo exacto y carpeta completa ---------- */
{
  const st = { cards: { "a/Uno.md": { x: 1, y: 2, z: 1 }, "a/sub/Dos.md": { x: 3, y: 4, z: 2 }, "b/Tres.md": { x: 5, y: 6, z: 3 } } };
  assert.equal(pure.migrateRename(st, "a/Uno.md", "a/Uno-renombrada.md"), true);
  assert.equal(JSON.stringify(st.cards["a/Uno-renombrada.md"]), JSON.stringify({ x: 1, y: 2, z: 1 }));
  assert.ok(!("a/Uno.md" in st.cards));
  assert.equal(pure.migrateRename(st, "a", "z"), true); // carpeta: migra TODOS los descendientes
  assert.deepEqual(Object.keys(st.cards).sort(), ["b/Tres.md", "z/Uno-renombrada.md", "z/sub/Dos.md"]);
  assert.equal(pure.migrateRename(st, "inexistente", "x"), false);
}

/* ---------- deriveEdges: solo costuras entre notas AMBAS fijadas ---------- */
{
  const sewing = { "a.md": ["b.md", "c.md"], "b.md": new Set(["a.md"]), "c.md": ["a.md"], "d.md": ["c.md"] };
  const edges = pure.deriveEdges(["a.md", "b.md", "c.md"], p => sewing[p]);
  assert.equal(JSON.stringify(edges), JSON.stringify([
    { from: "a.md", to: "b.md" },
    { from: "a.md", to: "c.md" },
    { from: "b.md", to: "a.md" },
    { from: "c.md", to: "a.md" }
  ]));
  // "d.md" no está fijada: sus costuras no aparecen
  assert.ok(!edges.some(e => e.from === "d.md" || e.to === "d.md"));
  // auto-costura ignorada
  const self = pure.deriveEdges(["a.md"], () => ["a.md"]);
  assert.equal(self.length, 0);
  // destino duplicado en la lista de costura no duplica la arista
  const dup = pure.deriveEdges(["a.md", "b.md"], () => ["b.md", "b.md"]);
  assert.equal(dup.length, 1);
}

/* ---------- findSpot: nunca solapa y es determinista ---------- */
{
  const existing = [{ x: 0, y: 0, w: 220, h: 150 }];
  const spot = pure.findSpot(existing, { x: 110, y: 75 }, 220, 150, 26);
  assert.ok(!pure.rectsOverlap(spot.x, spot.y, 220, 150, 0, 0, 220, 150, 26));
  const again = pure.findSpot(existing, { x: 110, y: 75 }, 220, 150, 26);
  assert.equal(JSON.stringify(spot), JSON.stringify(again));
  const free = pure.findSpot([], { x: 400, y: 300 }, 220, 150, 26);
  assert.ok(Math.abs(free.x - (400 - 110)) <= 246 && Math.abs(free.y - (300 - 75)) <= 176);
}

/* ---------- fitCamera ---------- */
{
  const one = pure.fitCamera([{ x: 100, y: 50, w: 220, h: 150 }], { w: 800, h: 600 }, 60);
  assert.ok(one.z <= 1.25 && one.z >= 0.2);
  const cx = (one.x + one.z * (100 + 110)), cy = (one.y + one.z * (50 + 75));
  assert.ok(Math.abs(cx - 400) < 1e-9 && Math.abs(cy - 300) < 1e-9, "card centrada");
  const empty = pure.fitCamera([], { w: 800, h: 600 }, 60);
  assert.equal(JSON.stringify(empty), JSON.stringify({ x: 400, y: 300, z: 1 }));
  const wide = pure.fitCamera([{ x: 0, y: 0, w: 220, h: 150 }, { x: 5000, y: 0, w: 220, h: 150 }], { w: 800, h: 600 }, 60);
  assert.equal(wide.z, 0.2); // clamp inferior
}

/* Entrar a la pizarra siempre abre en vista general. La cámara persistida
   sirve para serializar el estado, pero ya no decide la entrada: si se
   restaurara, una salida durante el enfoque de una tarjeta reabriría allí. */
{
  const enterAt = source.indexOf("    function enter() {");
  const fitAt = source.indexOf("      cancelCamAnim();\n      var f = fitCamera(cardRects(), viewport(), 70);\n      setCam(f.x, f.y, f.z); saveCamSoon();", enterAt);
  assert.ok(enterAt >= 0 && fitAt > enterAt, "enter cancels any stale camera tween and fits every card");
  assert.ok(!source.includes("if (state.camera) setCam(state.camera.x, state.camera.y, state.camera.z);"),
    "enter must not restore the camera of the last reviewed card");
}

/* ---------- anchorPan: el punto del mundo bajo el cursor no se mueve ---------- */
{
  const pan = { x: 50, y: -30 }, z0 = 0.8, z1 = 1.4, ax = 300, ay = 200;
  const p1 = pure.anchorPan(pan, z0, z1, ax, ay);
  const mx = (ax - pan.x) / z0, my = (ay - pan.y) / z0;
  assert.ok(Math.abs(ax - (p1.x + mx * z1)) < 1e-9 && Math.abs(ay - (p1.y + my * z1)) < 1e-9);
}

/* ---------- focusCam: primer clic = centrar + zoom-in solo si está lejos ---------- */
{
  const vp = { w: 800, h: 600 }, rect = { x: 100, y: 50, w: 220, h: 150 };
  // Lejos (z<0.8): acerca a 1.1 para leer
  const far = pure.focusCam(rect, vp, 0.3);
  assert.equal(far.z, 1.1);
  // Siempre centra: cam + z·centro = centro del viewport
  const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
  assert.ok(Math.abs(far.x + far.z * cx - 400) < 1e-9 && Math.abs(far.y + far.z * cy - 300) < 1e-9);
  // Cerca y legible (0.8–2): NO hace zoom in, solo centra
  const near = pure.focusCam(rect, vp, 1.3);
  assert.equal(near.z, 1.3);
  // Muy cerca (z>2): aleja a un encuadre legible
  const huge = pure.focusCam(rect, vp, 3);
  assert.equal(huge.z, 1.5);
  // Panel estrecho: nunca deja la tarjeta recortada (encuadre mínimo)
  const tiny = pure.focusCam(rect, { w: 260, h: 600 }, 0.3);
  assert.ok(tiny.z <= (260 - 80) / 220 + 1e-9 && tiny.z >= 0.2);
  assert.ok(Math.abs(tiny.x + tiny.z * cx - 130) < 1e-9);
}

/* ---------- previewText ---------- */
{
  const md = "---\ntags: [x]\nsewing: [[Otra]]\n---\n# Título\n\nTexto con [[Nota|alias]], [[Simple]] y [enlace](http://x).\n\n- [ ] tarea\n> cita\n**negrita** y _cursiva_ `codigo`.\n\n```js\nvar no=1;\n```";
  const t = pure.previewText(md, 400);
  assert.ok(!t.includes("---") && !t.includes("tags"), "sin frontmatter");
  assert.ok(t.includes("alias") && t.includes("Simple") && t.includes("enlace"), "wikilinks y enlaces a texto");
  assert.ok(!t.includes("[["), "sin corchetes");
  assert.ok(!t.includes("#") && !t.includes("var no"), "sin marcador de encabezado ni código");
  assert.ok(t.includes("tarea") && t.includes("cita"), "listas y citas conservan su texto");
  assert.ok(t.includes("negrita") && t.includes("cursiva"), "énfasis sin asteriscos");
  const long = pure.previewText("a ".repeat(300), 100);
  assert.ok(long.length <= 100 && long.endsWith("…"));
}

/* ---------- sewCurve / borderPoint / folderOf ---------- */
{
  assert.equal(pure.sewCurve(0, 0, 100, 50), "M0,0 C50,0 50,50 100,50");
  const p = pure.borderPoint(0, 0, 100, 50, 200, 0);
  assert.ok(Math.abs(p.x - 54) < 1e-9 && Math.abs(p.y) < 1e-9, "borde derecho con margen");
  assert.equal(pure.folderOf("a/b/Nota.md"), "a/b");
  assert.equal(pure.folderOf("Nota.md"), "");
}

/* ---------- TaskNotes: detección, plantilla y título (puras) ---------- */
{
  const tnSettings = { taskIdentificationMethod: "tag", taskTag: "Pendiente", defaultTaskStatus: "open", defaultTaskPriority: "normal" };
  assert.equal(pure.isTaskNote(null, { path: "docs/Tarea.md" }, { tags: ["Pendiente"] }, null, tnSettings), true, "tag exacto detecta tarea");
  assert.equal(pure.isTaskNote(null, { path: "docs/Tarea.md" }, { tags: ["pendiente/urgente"] }, null, tnSettings), true, "subtag y case-insensitive");
  assert.equal(pure.isTaskNote(null, { path: "docs/Nota.md" }, { tags: ["pendienteza"] }, null, tnSettings), false, "un prefijo distinto no es el tag");
  assert.equal(pure.isTaskNote(null, { path: "docs/Query.base" }, { tags: ["Pendiente"] }, null, tnSettings), false, "una .base nunca es tarea");
  assert.equal(pure.isTaskNote(null, { path: "docs/Tarea.md" }, { tipo: "task" }, null,
    { taskIdentificationMethod: "property", taskPropertyName: "tipo", taskPropertyValue: "task" }), true, "identificación por propiedad");
  assert.equal(pure.isTaskNote(null, { path: "docs/Tarea.md" }, { tipo: null }, null,
    { taskIdentificationMethod: "property", taskPropertyName: "tipo", taskPropertyValue: "" }), true, "propiedad presente con valor vacío también identifica");
  assert.equal(pure.isTaskNote(null, { path: "docs/Tarea.md" }, { tipo: ["otro", "task"] }, null,
    { taskIdentificationMethod: "property", taskPropertyName: "tipo", taskPropertyValue: "task" }), true, "una propiedad multivalor coincide por elemento");

  assert.equal(pure.taskTitle({ title: "  Revisar informe  " }, { basename: "Tarea" }), "Revisar informe", "la caché de TaskNotes manda");
  assert.equal(pure.taskTitle(null, { basename: "Tarea" }, { title: "  Mi tarea  " }), "Mi tarea", "frontmatter title es el siguiente fallback");
  assert.equal(pure.taskTitle(null, { basename: "Tarea" }, { title: null }), "Tarea", "title nulo cae al basename");
  assert.equal(pure.taskTitleProp({}, {}), null, "sin title en ninguna: no se pregunta");
  assert.equal(JSON.stringify(pure.taskTitleProp({}, { title: null })), JSON.stringify({ prefill: "" }), "title nulo en plantilla: se pregunta");
  assert.equal(JSON.stringify(pure.taskTitleProp({ title: "Mi tarea" }, {})), JSON.stringify({ prefill: "Mi tarea" }), "title de la nota se prefiere como prefill");

  const patch = pure.taskTemplatePatch(
    { status: "in-progress", tags: ["Personal"] },
    { status: "open", priority: "high", icon: "alarm", tags: ["Admin", "personal"] },
    tnSettings);
  assert.equal(JSON.stringify(patch), JSON.stringify({ priority: "high", icon: "alarm", tags: ["Personal", "Admin", "Pendiente"] }),
    "anexa huecos, fusiona tags sin duplicar y añade el identificador Pendiente");
  assert.equal(pure.taskTemplatePatch(
    { tags: ["Pendiente"], done: false, count: 0, note: "" },
    { done: true, count: 5, note: "relleno", sewing: ["[[X]]"] },
    tnSettings), null, "valores existentes se conservan y sewing jamás se copia");
  assert.equal(pure.taskTemplatePatch({ tags: ["Pendiente"] }, {}, tnSettings), null, "ya era tarea y no hay propiedades nuevas: no toca el archivo");
  assert.equal(JSON.stringify(pure.taskTemplatePatch(
    {}, { title: null }, tnSettings)),
    JSON.stringify({ title: null, tags: ["Pendiente"] }), "la plantilla actual anexa title y Pendiente");
  assert.equal(JSON.stringify(pure.taskTemplatePatch(
    { tag: ["Personal"] }, { tags: ["Admin"] }, tnSettings)),
    JSON.stringify({ tag: ["Personal", "Admin", "Pendiente"] }), "la fusión respeta la propiedad tag singular");
  assert.equal(JSON.stringify(pure.taskTemplatePatch(
    { tags: null }, {}, tnSettings)),
    JSON.stringify({ tags: ["Pendiente"] }), "tags nulo se rellena con el identificador");
  assert.equal(JSON.stringify(pure.taskTemplatePatch(
    {}, { area: "Casa" },
    { taskIdentificationMethod: "property", taskPropertyName: "tipo", taskPropertyValue: "task" })),
    JSON.stringify({ area: "Casa", tipo: "task" }), "método property: anexa propiedades e identificador");

  assert.equal(pure.taskTemplatePath("Templater/Tpl TaskNotes"), "Templater/Tpl TaskNotes.md");
  assert.equal(pure.taskTemplatePath("[[Templater/Tpl TaskNotes.md]]"), "Templater/Tpl TaskNotes.md");
  const parsed = pure.parseFrontmatterBlock("---\ntitle:\nstatus: open\n---\n\n# Cuerpo\nTexto");
  assert.equal(JSON.stringify(parsed.frontmatter), JSON.stringify({ title: null, status: "open" }));
  assert.ok(parsed.body.includes("# Cuerpo"));
  const tplApp = { vault: { getMarkdownFiles: () => [
    { path: "Templater/Tpl TaskNotes.md" }, { path: "Templater/Sub/Diaria.md" },
    { path: "Otras/Nota.md" }, { path: "TemplaterX/Fuera.md" }, { path: "Raiz.md" }
  ] } };
  assert.equal(JSON.stringify(pure.templateMarkdownFiles(tplApp, "templater/")),
    JSON.stringify(["Templater/Sub/Diaria.md", "Templater/Tpl TaskNotes.md"]), "solo la carpeta y subcarpetas, sin distinguir mayúsculas");
  assert.equal(JSON.stringify(pure.templateMarkdownFiles(tplApp, "")), JSON.stringify([]), "sin carpeta configurada no lista toda la bóveda");

  const defaults = pure.taskSettings({});
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.color, pure.DEFAULT_TASK_COLOR);
  const tnEnabledSet = new Set(["tasknotes"]);
  const tnPlugin = { settings: { taskTag: "task" } };
  const mkPl = () => ({ app: { plugins: { enabledPlugins: tnEnabledSet,
    getPlugin: id => tnEnabledSet.has(id) ? tnPlugin : undefined, plugins: {} } } });
  assert.equal(pure.taskNotesEnabled(mkPl()), true, "enabledPlugins habilita");
  tnEnabledSet.delete("tasknotes");
  assert.equal(pure.taskNotesEnabled(mkPl()), false, "desactivado no cuenta");
  const bpmPl = { app: { plugins: { enabledPlugins: new Set(["better-plugins-manager"]),
    plugins: { tasknotes: tnPlugin }, getPlugin: id => id === "tasknotes" ? tnPlugin : undefined } } };
  assert.equal(pure.taskNotesEnabled(bpmPl), true, "Better Plugins Manager: la instancia cargada habilita");
  assert.equal(pure.taskNotesPlugin(bpmPl), tnPlugin, "devuelve la instancia cargada");
}

/* ---------- inserción en el menú cxttap del bundle ---------- */
assert.ok(bundle.includes("/* BLG-PIN: Fijar en pizarra */if(!this.plugin.session&&globalThis.__BLG_PINBOARD)globalThis.__BLG_PINBOARD.addPinMenu(s,{plugin:this.plugin,view:this,file:i});"),
  "bundle carries the pin menu insertion");
{
  const start = bundle.indexOf('this.cy.on("cxttap","node",a=>{');
  const endMarker = 's.showAtPosition({x:u.clientX,y:u.clientY})})';
  const end = bundle.indexOf(endMarker, start) + endMarker.length;
  assert.ok(start >= 0 && end >= start);
  const file = new TFile("docs/Nota.md", new TFolder("docs"));
  let callback, pinCalls = [];
  const items = [];
  const Menu = class { addItem(fn) { const item = {
    setTitle() { return this; }, setIcon() { return this; }, onClick() { return this; }
  }; fn(item); items.push(item); } showAtPosition() {} };
  const cy = { on(name, selector, fn) { assert.equal(name, "cxttap"); callback = fn; } };
  const plugin = { session: null, bookmark: null, aiClient: null,
    app: { vault: { getAbstractFileByPath: p => (p === file.path ? file : null) } } };
  const scope = { Oe: { TFile, Menu }, L: key => key,
    __BLG_DROPS: { resolveFile: () => null, addMoveToMenu: () => {} },
    __BLG_PINBOARD: { addPinMenu(menu, opts) { pinCalls.push(opts); } } };
  const install = vm.runInNewContext(`(function(){${bundle.slice(start, end)}})`, scope);
  install.call({ cy, app: plugin.app, plugin, currentPath: null });
  callback({ target: { id: () => file.path }, originalEvent: { clientX: 1, clientY: 1 } });
  assert.equal(pinCalls.length, 1, "addPinMenu invoked from the shared menu");
  assert.equal(pinCalls[0].file, file);
  assert.equal(pinCalls[0].plugin, plugin);
}

/* ---------- addPinMenu alterna fijar/desfijar y respeta la sesión ---------- */
{
  const pluginOn = { session: null, settings: { pinBoard: { version: 1, cards: { "docs/Nota.md": { x: 0, y: 0, z: 1 } } } } };
  assert.equal(api.isPinned(pluginOn, "docs/Nota.md"), true);
  assert.equal(api.isPinned(pluginOn, "docs/Otra.md"), false);
  const titles = [];
  const menu = { addItem(fn) { const item = {
    setIcon() { return this; }, setTitle(t) { titles.push(t); return this; }, onClick() { return this; }
  }; fn(item); } };
  api.addPinMenu(menu, { plugin: pluginOn, file: new TFile("docs/Nota.md", new TFolder("docs")) });
  assert.equal(JSON.stringify(titles), JSON.stringify(["ctxUnpinNote"]));
  const session = { session: { tag: "x" }, settings: {} };
  api.addPinMenu(menu, { plugin: session, file: new TFile("docs/Nota.md", new TFolder("docs")) });
  assert.equal(titles.length, 1, "sin entrada durante la sesión de costura");
}

/* ---------- API de acciones para el MCP (sin DOM) ---------- */
(async () => {
  /* Plugin mínimo: settings + vault + metadataCache en memoria. */
  function fakePlugin() {
    const files = new Map(), fm = new Map();
    const p = {
      settings: {}, _blgPin: null,
      async saveData() {},
      app: {
        vault: { getAbstractFileByPath: path => files.get(path) || null },
        metadataCache: {
          getFileCache: f => (fm.has(f.path) ? { frontmatter: fm.get(f.path) } : null),
          getFirstLinkpathDest: lt => {
            for (const f of files.values()) if (f.basename === lt || f.path === lt) return f;
            return null;
          }
        }
      },
      _add(path, frontmatter) {
        const f = new TFile(path, null);
        files.set(path, f);
        if (frontmatter) fm.set(path, frontmatter);
        return f;
      },
      _remove(path) { files.delete(path); fm.delete(path); }
    };
    return p;
  }

  /* boardState: tarjetas ordenadas por z, aristas de costura y estilos. */
  {
    const plugin = fakePlugin();
    const a = plugin._add("docs/A.md", { sewing: ["[[B]]"] });
    const b = plugin._add("docs/B.md");
    api.pin(plugin, a);
    api.pin(plugin, b);
    api.pin(plugin, a); // duplicado: no duplica ni mueve
    const st1 = api.boardState(plugin);
    assert.equal(st1.pinnedCount, 2);
    assert.equal(st1.active, false, "sin panel adjunto la pizarra no está activa");
    /* Los objetos vienen del realm vm: comparar serializados, no por prototipo. */
    assert.equal(JSON.stringify(st1.selected), "[]");
    assert.equal(JSON.stringify(st1.cards.map(c => c.path)), JSON.stringify(["docs/A.md", "docs/B.md"]), "orden por z de llegada");
    assert.ok(st1.cards.every(c => c.available));
    assert.equal(JSON.stringify(st1.edges), JSON.stringify([{ from: "docs/A.md", to: "docs/B.md", color: null, dash: "dash" }]));
    assert.equal(st1.camera, null);
    // estilo de arista persistido se refleja en el estado
    plugin.settings.pinBoard.edgeStyles["docs/A.md\0docs/B.md"] = { color: "#FF00AA", dash: "solid" };
    const st2 = api.boardState(plugin);
    assert.equal(JSON.stringify(st2.edges), JSON.stringify([{ from: "docs/A.md", to: "docs/B.md", color: "#ff00aa", dash: "solid" }]));
    // color de tarjeta normalizado; nota borrada → tarjeta no disponible y sin aristas
    plugin.settings.pinBoard.cards["docs/A.md"].color = "#FF00AA";
    plugin._remove("docs/B.md");
    const st3 = api.boardState(plugin);
    assert.equal(st3.cards.find(c => c.path === "docs/A.md").color, "#ff00aa");
    assert.equal(st3.cards.find(c => c.path === "docs/B.md").available, false);
    assert.equal(st3.edges.length, 0, "sin costuras hacia notas inexistentes");
    // unpin de una tarjeta cuya nota ya no existe: limpia también sus estilos
    api.unpin(plugin, "docs/B.md");
    const st4 = api.boardState(plugin);
    assert.equal(st4.pinnedCount, 1);
    assert.equal(Object.keys(plugin.settings.pinBoard.edgeStyles).length, 0);
    api.unpin(plugin, "docs/B.md"); // idempotente
    assert.equal(api.boardState(plugin).pinnedCount, 1);
  }

  /* pin persiste en settings.pinBoard vía saveData (sin pasar por saveSettings). */
  {
    const plugin = fakePlugin();
    let saves = 0;
    plugin.saveData = async () => { saves++; };
    api.pin(plugin, plugin._add("docs/A.md"));
    assert.ok(saves >= 1, "pin persiste con saveData");
    const raw = plugin.settings.pinBoard;
    assert.equal(raw.version, 1);
    assert.ok(raw.cards["docs/A.md"] && typeof raw.cards["docs/A.md"].x === "number" && raw.cards["docs/A.md"].z === 1);
    api.pin(plugin, plugin._add("docs/B.md"));
    assert.equal(plugin.settings.pinBoard.cards["docs/B.md"].z, 2, "nextZ crece");
  }

  /* Seguridad sin panel adjunto: nada explota y los retornos son falsos. */
  {
    const plugin = fakePlugin();
    assert.equal(api.closeBoard(plugin), true, "closeBoard sin pizarra no falla");
    assert.equal(api.focusCard(plugin, "docs/A.md"), false, "focus sin panel = false");
    assert.equal(api.fitBoard(plugin), false, "fit sin panel = false");
    assert.equal(await api.openBoard(null), false, "openBoard sin plugin = false");
    const noPanel = fakePlugin();
    noPanel.activateView = async () => {};
    assert.equal(await api.openBoard(noPanel, 0), false, "openBoard sin panel = false (sin espera)");
    assert.equal(api.boardState(null), null, "boardState sin plugin = null");
  }

  /* Contrato del modal de título: aceptar resuelve antes de close; cancelar
     o ESC/onClose resuelve null para no tocar la nota. */
  {
    function fakeModalOe() {
      const modals = [];
      function mkEl(tag, opts = {}) {
        const el = { tag, opts, style: {}, listeners: {}, children: [], value: "",
          setText(v) { this.text = v; },
          addEventListener(ev, fn) { this.listeners[ev] = fn; },
          createEl(t, o) { const c = mkEl(t, o); this.children.push(c); return c; },
          createDiv(o) { return this.createEl("div", o); },
          focus() {}, select() {} };
        return el;
      }
      class Modal {
        constructor(app) {
          this.app = app; this.titleEl = mkEl("div"); this.contentEl = mkEl("div"); this.onClose = null;
          modals.push(this);
        }
        open() {}
        close() { if (this.onClose) this.onClose(); }
      }
      return { Modal, modals };
    }
    const OeModal = fakeModalOe();
    const file = new TFile("docs/Nota.md", new TFolder("docs"));
    const accepted = pure.askTaskTitle(OeModal, {}, file, "Prefill");
    let m = OeModal.modals[0];
    m.contentEl.children[0].listeners.keydown({ key: "Enter", preventDefault() {} });
    assert.equal(await accepted, "Prefill", "Enter acepta el prefill aunque close dispare onClose");

    const useNote = pure.askTaskTitle(OeModal, {}, file, "Otro");
    m = OeModal.modals[1];
    m.contentEl.children[1].children[1].listeners.click();
    assert.equal(await useNote, "Nota", "el botón usa el basename de la nota");

    const cancelled = pure.askTaskTitle(OeModal, {}, file, "No guardar");
    m = OeModal.modals[2];
    m.contentEl.children[1].children[2].listeners.click();
    assert.equal(await cancelled, null, "cancelar resuelve null");
  }

  /* Runtime API v1: settings y tareas salen solo del contrato público. */
  {
    function fixture(task = null) {
      const listeners = new Map();
      const settings = { taskIdentificationMethod: "tag", taskTag: "Pendiente", defaultTaskStatus: "open" };
      const capabilities = new Set(["settings.snapshot", "tasks.read", "ui.task-menu", "lifecycle.events"]);
      let reads = 0;
      const api = {
        apiVersion: 1,
        hasCapability: name => capabilities.has(name),
        settings: { snapshot: () => settings },
        tasks: { getByPath: async path => { reads++; return task && task.path === path ? task : null; } },
        ui: { taskMenu: { populate: async menu => { if (menu && typeof menu.addItem === "function") menu.addItem(() => {}); } } },
        lifecycle: {
          on(name, fn) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(fn);
            return { name, fn };
          },
          off(ref) { if (ref && listeners.has(ref.name)) listeners.get(ref.name).delete(ref.fn); }
        },
        emit(name, payload = {}) {
          for (const fn of Array.from(listeners.get(name) || [])) fn(payload);
        },
        listenerCount(name) { return (listeners.get(name) || new Set()).size; },
        allListeners() { return Array.from(listeners.values()).reduce((n, set) => n + set.size, 0); },
        reads: () => reads
      };
      return { api, settings, capabilities,
        setTask(value) { task = value; } };
    }
    function runtimePlugin(api) {
      const events = [];
      const tn = { api,
        /* Si alguno de estos internals se usa, la prueba falla o da un valor incorrecto. */
        settings: { taskIdentificationMethod: "property", taskPropertyName: "incorrecto" },
        cacheManager: { getCachedTaskInfoSync() { throw new Error("private cache access"); } }
      };
      const registry = { enabledPlugins: new Set(["tasknotes"]), plugins: { tasknotes: tn },
        getPlugin(id) { return this.plugins[id]; } };
      const plugin = { app: { plugins: registry }, _blgPin: { taskNotesUpdate: ev => events.push(ev) } };
      return { plugin, tn, registry, events };
    }

    const task = { path: "docs/Tarea.md", title: "Tarea pública" };
    const f = fixture(task), p = runtimePlugin(f.api);
    assert.equal(pure.taskNotesApi(p.plugin), f.api, "API v1 aceptada");
    assert.equal(pure.taskNotesSettings(p.plugin).taskTag, "Pendiente", "snapshot público prevalece; tn.settings no se lee");
    assert.equal(pure.taskNotesSettings({ app: { plugins: { getPlugin: () => ({ api: { apiVersion: 2 } }) } } }), null,
      "una major distinta queda fuera de compatibilidad");
    assert.equal((await pure.taskNotesGetTask(f.api, task.path)).title, "Tarea pública", "getByPath resuelve el DTO");
    assert.equal(f.api.reads(), 1);
    const legacy = { ...f.api, tasks: { get: async path => path === task.path ? task : null } };
    assert.equal((await pure.taskNotesGetTask(legacy, task.path)).path, task.path, "fallback 5.x a tasks.get");
    f.capabilities.delete("tasks.read");
    assert.equal(await pure.taskNotesGetTask(f.api, task.path), null, "sin tasks.read no se consulta la API");
    f.capabilities.add("tasks.read");
    assert.ok(!/tn\.cacheManager|tn\.settings/.test(source), "la integración no conserva accesos a internals");

    assert.equal(pure.syncTaskNotesRuntime(p.plugin), f.api, "primer enlace del runtime");
    assert.equal(f.api.listenerCount("ready"), 1);
    assert.equal(p.events.length, 1, "el enlace inicial refresca las tarjetas");
    f.api.emit("settings.changed");
    assert.equal(p.events.at(-1).path, "", "settings.changed refresca el conjunto");
    f.api.emit("cache.changed", { filePath: task.path });
    assert.equal(p.events.at(-1).path, task.path, "cache.changed refresca solo la ruta afectada");

    p.plugin._blgPin.taskNotesUpdate = ev => {
      p.events.push(ev);
      if (ev.unloading) pure.scheduleTaskNotesRuntime(p.plugin, false);
    };
    f.api.emit("unloading");
    assert.equal(p.plugin._blgPin.taskNotesApi, null, "unloading desecha la instancia");
    assert.equal(p.events.at(-1).unloading, true, "la descarga solicita reconexión");
    assert.equal(f.api.allListeners(), 0, "todas las suscripciones antiguas se cancelan");
    assert.equal(pure.syncTaskNotesRuntime(p.plugin), null, "la API que se está descargando no se reutiliza");

    const next = fixture(null);
    setTimeout(() => { p.registry.plugins.tasknotes = { api: next.api }; }, 20);
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(p.plugin._blgPin.taskNotesApi, next.api, "el scheduler enlaza la instancia nueva sin recargar BLG");
    next.settings.taskTag = "TareaNueva";
    assert.equal(pure.taskNotesSettings(p.plugin).taskTag, "TareaNueva", "la nueva instancia aporta su snapshot");
    pure.clearTaskNotesRuntime(p.plugin);
    assert.equal(next.api.allListeners(), 0, "cleanup también cancela la instancia nueva");

    const delayed = fixture(null), dp = runtimePlugin(delayed.api);
    const waiting = pure.waitTaskNotesTask(dp.plugin, task.path, 250);
    setTimeout(() => { delayed.setTask(task); delayed.api.emit("cache.changed", { filePath: task.path }); }, 10);
    assert.equal((await waiting).title, "Tarea pública", "la conversión espera una lectura real tras cache.changed");
    assert.equal(delayed.api.allListeners(), 0, "la espera de verificación limpia sus listeners");

    /* Reconexión manual: un intento, sondas de lectura y cero duplicados. */
    const good = fixture(task), manual = runtimePlugin(good.api);
    manual.plugin.manifest = { version: "3.2.2" };
    manual.plugin.app.vault = { getMarkdownFiles: () => [{ path: task.path }] };
    manual.registry.manifests = { tasknotes: { version: "5.1.1" } };
    let retryFired = false;
    manual.plugin._blgPin.taskNotesRetryTimer = setTimeout(() => { retryFired = true; }, 5);
    const connected = await pure.reconnectTaskNotes(manual.plugin);
    assert.equal(connected.ok, true, "el comando enlaza la API válida");
    assert.equal(connected.stage, "connected");
    assert.equal(connected.readProbe, "ok", "la sonda de tarea es de lectura");
    assert.equal(connected.taskNotesVersion, "5.1.1");
    assert.equal(good.api.listenerCount("ready"), 1);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(retryFired, false, "el intento manual cancela el reintento pendiente");
    const repeated = await pure.reconnectTaskNotes(manual.plugin);
    assert.equal(repeated.ok, true);
    assert.equal(good.api.listenerCount("ready"), 1, "repetir el comando no duplica listeners");
    assert.equal(good.api.allListeners(), 5, "solo las cinco suscripciones del contrato");

    function pinnedFixture(api, frontmatter) {
      const fixturePlugin = runtimePlugin(api);
      const pinnedFile = { path: task.path, basename: "Tarea", extension: "md" };
      fixturePlugin.plugin.settings = { pinTasksEnabled: true, pinBoard: { cards: { [task.path]: { x: 0, y: 0, z: 1 } } } };
      fixturePlugin.plugin.app.vault = {
        getMarkdownFiles: () => [{ path: "otra.md" }],
        getAbstractFileByPath: path => path === task.path ? pinnedFile : null
      };
      fixturePlugin.plugin.app.metadataCache = { getFileCache: () => ({ frontmatter }) };
      return fixturePlugin;
    }
    const pendingApi = fixture(null), pendingPlugin = pinnedFixture(pendingApi.api, { tags: ["Pendiente"] });
    const pendingReport = await pure.reconnectTaskNotes(pendingPlugin.plugin);
    assert.equal(pendingReport.ok, true);
    assert.equal(pendingReport.stage, "degraded", "una tarjeta sin indexar no produce éxito pleno");
    assert.equal(pendingReport.cardSummary.cachePending, 1);
    assert.equal(pendingReport.menuProbe, "cache-pending");
    assert.ok(pendingReport.degraded.includes("cache-pending:1"));

    const ordinaryApi = fixture(null), ordinaryPlugin = pinnedFixture(ordinaryApi.api, { tags: ["otra"] });
    const ordinaryReport = await pure.reconnectTaskNotes(ordinaryPlugin.plugin);
    assert.equal(ordinaryReport.cardSummary.convertible, 1, "la validación confirma que Convertir en tarea está disponible");
    assert.equal(ordinaryReport.cardSummary.cachePending, 0);
    assert.equal(ordinaryReport.stage, "connected");

    const menuApi = fixture(task), menuPlugin = pinnedFixture(menuApi.api, { tags: ["Pendiente"] });
    menuApi.api.ui.taskMenu.populate = async () => { throw Object.assign(new Error("Task not found"), { code: "task_not_found" }); };
    const menuReport = await pure.reconnectTaskNotes(menuPlugin.plugin);
    assert.equal(menuReport.cardSummary.recognized, 1);
    assert.equal(menuReport.menuProbe, "error", "el menú se valida sobre una tarea fijada real");
    assert.ok(menuReport.degraded.includes("ui.task-menu"));
    assert.equal(menuReport.stage, "degraded");

    const emptyMenuApi = fixture(task), emptyMenuPlugin = pinnedFixture(emptyMenuApi.api, { tags: ["Pendiente"] });
    emptyMenuApi.api.ui.taskMenu.populate = async () => {};
    const emptyMenuReport = await pure.reconnectTaskNotes(emptyMenuPlugin.plugin);
    assert.equal(emptyMenuReport.menuProbe, "empty", "resolver sin añadir acciones no valida el menú");
    assert.equal(emptyMenuReport.stage, "degraded");
    assert.ok(emptyMenuReport.degraded.includes("ui.task-menu"));

    const cardsApi = fixture(null), cardsPlugin = pinnedFixture(cardsApi.api, { tags: ["Pendiente"] });
    cardsApi.api.tasks.getByPath = async path => {
      if (path === task.path) throw new Error("card read failed");
      return null;
    };
    const cardsFailure = await pure.reconnectTaskNotes(cardsPlugin.plugin);
    assert.equal(cardsFailure.ok, false, "si todas las tarjetas fallan, el comando aborta");
    assert.equal(cardsFailure.stage, "cards");
    assert.equal(cardsFailure.cardSummary.errors, 1);
    assert.equal(cardsApi.api.allListeners(), 0, "el fallo de tarjetas no enlaza una runtime parcial");

    const incompatible = fixture(null), bad = runtimePlugin({ ...incompatible.api, apiVersion: 2 });
    const rejected = await pure.reconnectTaskNotes(bad.plugin);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.stage, "api", "una major incompatible aborta antes de enlazar");
    assert.equal(incompatible.api.allListeners(), 0, "el fallo no deja listeners parciales");

    const noRead = fixture(null), noReadPlugin = runtimePlugin(noRead.api);
    noRead.capabilities.delete("tasks.read");
    const missingRead = await pure.reconnectTaskNotes(noReadPlugin.plugin);
    assert.equal(missingRead.stage, "tasks.read");
    assert.equal(noRead.api.allListeners(), 0, "sin tasks.read no se enlaza parcialmente");

    const stale = fixture(null), stalePlugin = runtimePlugin(stale.api);
    stalePlugin.plugin._blgPin.taskNotesUnloading = stale.api;
    const unloading = await pure.reconnectTaskNotes(stalePlugin.plugin);
    assert.equal(unloading.stage, "unloading", "no se reutiliza una API que está descargándose");
    assert.equal(stale.api.allListeners(), 0);

    const throws = fixture(null), throwsPlugin = runtimePlugin(throws.api);
    throwsPlugin.plugin.app.vault = { getMarkdownFiles: () => [{ path: task.path }] };
    throws.api.tasks.getByPath = async () => { throw new Error("read failed"); };
    const readFailure = await pure.reconnectTaskNotes(throwsPlugin.plugin);
    assert.equal(readFailure.stage, "tasks.read");
    assert.equal(readFailure.error, "read failed");
    assert.equal(throws.api.allListeners(), 0, "una sonda fallida aborta sin suscribirse");

    const report = pure.taskNotesDiagnosticText(readFailure);
    assert.ok(report.includes("TaskNotes, su directorio instalado y su repositorio son SOLO LECTURA"));
    assert.ok(report.includes("operación abortada"));
    assert.ok(!report.includes(task.path), "el informe no expone rutas de notas");
  }

  /* Regresiones 5.2: API conectada no equivale a tarjeta indexada ni menú usable. */
  {
    const file = { path: "Tasks/Pendiente.md", basename: "Pendiente", extension: "md" };
    const settings = { taskIdentificationMethod: "tag", taskTag: "Pendiente" };
    const missingRead = { status: "not-cached", task: null, error: "", code: "" };
    const pending = pure.taskNotesCardState(file, { tags: ["Pendiente"] }, missingRead, settings, true);
    assert.equal(pending.isTask, true, "el frontmatter conserva la tarea aunque la caché no la tenga");
    assert.equal(pending.status, "cache-pending");
    assert.equal(pending.canConvert, false, "una tarea pendiente de caché no se ofrece como convertible");
    const convertible = pure.taskNotesCardState(file, { tags: ["otra"] }, missingRead, settings, true);
    assert.equal(convertible.isTask, false);
    assert.equal(convertible.canConvert, true, "una nota ordinaria conserva Convertir en tarea");
    const failed = pure.taskNotesCardState(file, {}, { status: "error", task: null, error: "boom" }, settings, true);
    assert.equal(failed.status, "error");
    assert.equal(failed.canConvert, false, "un error de lectura no se confunde con una nota convertible");

    const verifiedDto = { path: file.path, title: "Tarea verificada", status: "open" };
    const normalizedDto = pure.normalizeTaskNotesRead(verifiedDto);
    assert.equal(normalizedDto.status, "connected");
    assert.equal(normalizedDto.task, verifiedDto, "un DTO con status open no se confunde con un readResult");
    const freshApi = { hasCapability: () => true, settings: { snapshot: () => { throw new Error("snapshot failed"); } } };
    assert.equal(pure.taskNotesFreshSettings(freshApi), null, "un snapshot fresco fallido nunca autoriza una escritura");
    assert.deepEqual(pure.taskNotesFreshSettings({ hasCapability: () => true, settings: { snapshot: () => settings } }), settings);

    const timed = await pure.taskNotesWithTimeout(new Promise(() => {}), 5, { status: "error", code: "timeout" });
    assert.equal(timed.code, "timeout", "una promesa bloqueada se convierte en degradación acotada");
    const readOwner = {};
    const oldToken = pure.taskNotesNextReadToken(readOwner);
    const currentToken = pure.taskNotesNextReadToken(readOwner);
    assert.equal(pure.taskNotesReadIsCurrent(readOwner, oldToken), false, "una lectura antigua queda invalidada");
    assert.equal(pure.taskNotesReadIsCurrent(readOwner, currentToken), true);

    function menuMock() {
      return { items: [],
        addItem(fn) { const item = { setTitle() { return this; }, setIcon() { return this; }, onClick() { return this; } }; fn(item); this.items.push(item); },
        addSeparator() { this.items.push({ separator: true }); } };
    }
    const onUpdate = () => {};
    const apiMenu = { hasCapability: name => name === "ui.task-menu",
      ui: { taskMenu: { populate: async () => { throw Object.assign(new Error("Task not found"), { code: "task_not_found" }); } } } };
    const fallbackMenu = menuMock();
    let fallbackSource = "";
    const fallbackApp = { workspace: { trigger(name, menu, f, source) {
      assert.equal(name, "file-menu"); assert.equal(f, file); fallbackSource = source; menu.addItem(() => {});
    } } };
    const fallback = await pure.populateTaskNotesMenu(fallbackApp, apiMenu, fallbackMenu, file, onUpdate);
    assert.equal(fallback.populated, true, "file-menu rescata las acciones cuando populate rechaza la tarea");
    assert.equal(fallback.status, "cache-pending");
    assert.equal(fallbackSource, "better-local-graph");
    assert.equal(fallbackMenu.items.length, 1);

    const directMenu = menuMock();
    const directApi = { hasCapability: () => true, ui: { taskMenu: { populate: async menu => menu.addItem(() => {}) } } };
    let fallbackCalled = false;
    const direct = await pure.populateTaskNotesMenu({ workspace: { trigger() { fallbackCalled = true; } } }, directApi, directMenu, file, onUpdate);
    assert.equal(direct.status, "connected");
    assert.equal(direct.populated, true);
    assert.equal(fallbackCalled, false, "el fallback no duplica un menú API ya poblado");

    const empty = await pure.populateTaskNotesMenu({ workspace: { trigger() {} } }, null, menuMock(), file, onUpdate);
    assert.equal(empty.populated, false, "si ningún contrato aporta acciones se informa del estado");
  }

  console.log("test-pin-board: all checks passed");
})().catch(e => { console.error(e); process.exit(1); });
