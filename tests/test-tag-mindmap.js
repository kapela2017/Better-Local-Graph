/* Node-only contract checks for Shift+click sewing in the tag mindmap. No vault writes. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "blg-tag-mindmap.js"), "utf8");
const bundle = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");

/* Paridad: el módulo va incrustado antes de la pizarra. */
const mmMarker = "/* ============================================================\n   Better Local Graph — Mapa mental de tags con markmap (inyectado)";
const pinMarker = "/* ============================================================\n   Better Local Graph — Pizarra de notas fijadas";
const mmIdx = bundle.indexOf(mmMarker), pinIdx = bundle.indexOf(pinMarker);
assert.ok(mmIdx >= 0 && pinIdx > mmIdx, "mindmap module embedded before pin board");
assert.equal(bundle.slice(mmIdx, pinIdx), source);

/* El guard retorna tras exponer los helpers cuando Obsidian no está disponible. */
const context = {
  module: { exports: { default: class {} } },
  require(name) { if (name === "obsidian") throw new Error("outside Obsidian"); return require(name); },
  console,
  globalThis: null
};
context.globalThis = context;
vm.runInNewContext(source, context, { filename: "blg-tag-mindmap.js" });
const step = context.__BLG_MM_TEST.sewSelectionStep;
assert.equal(typeof step, "function");

/* Primer Shift+click: conserva padre y nodo; segundo: propone padre→hija. */
{
  const first = step(null, { path: "notas/Padre.md", tag: "proyecto/padre", nodeKey: "nodo-padre" });
  assert.equal(first.error, null);
  assert.equal(first.pair, null);
  assert.equal(first.pending.path, "notas/Padre.md");
  assert.equal(first.pending.tag, "proyecto/padre");
  assert.equal(first.pending.nodeKey, "nodo-padre");

  const second = step(first.pending, { path: "notas/Hija.md", tag: "proyecto/hija", nodeKey: "nodo-hija" });
  assert.equal(second.error, null);
  assert.equal(second.pending, null);
  assert.equal(second.pair.parent.path, "notas/Padre.md");
  assert.equal(second.pair.child.path, "notas/Hija.md");
  assert.equal(second.pair.child.nodeKey, "nodo-hija");
}

/* Auto-costura e inválidos no producen un par. */
{
  const pending = step(null, { path: "Misma.md", nodeKey: "n1" }).pending;
  const same = step(pending, { path: "Misma.md", nodeKey: "n1" });
  assert.equal(same.error, "same");
  assert.equal(same.pending, null);
  assert.equal(same.pair, null);

  for (const invalid of [null, {}, { path: "" }, { path: 7 }]) {
    const result = step(pending, invalid);
    assert.equal(result.error, "invalid");
    assert.equal(result.pending, pending);
    assert.equal(result.pair, null);
  }
}

/* Contrato del handler: Shift+click sale antes de cualquier openPath. */
const clickStart = source.indexOf('svg.addEventListener("click", function (e) {');
const clickEnd = source.indexOf('svg.addEventListener("contextmenu"', clickStart);
assert.ok(clickStart >= 0 && clickEnd > clickStart, "mindmap click handler found");
const clickHandler = source.slice(clickStart, clickEnd);
const shiftIdx = clickHandler.indexOf("if (e.shiftKey)");
const openIdx = clickHandler.indexOf("self.openPath(files[0])");
assert.ok(shiftIdx >= 0 && openIdx > shiftIdx, "Shift branch precedes normal open");
assert.match(clickHandler, /if \(e\.shiftKey\) \{\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);/);
assert.match(clickHandler, /pickSewNote\(files, g\);\s*return; \/\/ Shift\+clic propone una costura; nunca abre la nota\./);
assert.match(clickHandler, /if \(files\.length === 1\) \{ self\.openPath\(files\[0\]\); self\.close\(\); return; \}/);

/* Escritura y refresco delegados a las funciones existentes. */
assert.match(source, /self\.plugin\.coserInmediata\(pf, cf\)/);
assert.match(source, /self\.plugin\.settings\.mmShowSewing = true/);
assert.match(source, /if \(self\.mm\) \{ updSewBtn\(\); self\._scheduleRebuild\(\); \}/);
assert.match(source, /this\.modalEl\.addEventListener\("keydown", this\._sewKeyHandler, true\)/);
assert.match(source, /this\.modalEl\.removeEventListener\("keydown", this\._sewKeyHandler, true\)/);

/* Todas las cadenas nuevas existen en español e inglés. */
for (const key of ["sewPickParent", "sewPickChild", "sewParentSelected", "sewSameNote",
  "sewPickCancelled", "sewConfirmTitle", "sewConfirmBody", "sewCreate", "sewMissing", "sewError"]) {
  assert.equal(source.split(`${key}:`).length - 1, 2, `${key} exists in es and en`);
}

console.log("test-tag-mindmap.js: ok");
