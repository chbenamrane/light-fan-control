const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DEFAULTS } = require('../lib/store');

// DOM minimal en mémoire : aucune fenêtre Electron, aucun accès au matériel.
function setup() {
  const nodes = new Map(), calls = [];
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { innerHTML: '', textContent: '', value: '', children: [], clientWidth: 0,
      style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
      addEventListener() {}, append(child) { this.children.push(child); }, remove() {},
      querySelector: (s) => node(id + ' ' + s), querySelectorAll: () => [] });
    return nodes.get(id);
  };
  const cfg = structuredClone(DEFAULTS);
  cfg.fans.secret = { hidden: true, label: 'Ventilateur caché' };
  cfg.fans.offline = { hidden: true, label: 'Absent' };
  const snap = { cpu: {}, gpu: {}, fans: [
    { id: 'secret', rpmId: 'secret-rpm', name: 'Secret', controllable: true },
    { id: 'visible', name: 'Visible', controllable: true },
  ] };
  const inventory = { hardware: [], sensors: [
    { i: 'secret', h: 'Carte mère', n: 'Contrôle caché', t: 'Control' },
    { i: 'secret-rpm', h: 'Carte mère', n: 'Vitesse cachée', t: 'Fan' },
    { i: 'visible', h: 'Carte mère', n: 'Visible', t: 'Fan' },
  ] };
  const context = vm.createContext({ console, setTimeout: () => {}, addEventListener() {}, devicePixelRatio: 1,
    document: { querySelector: node, querySelectorAll: () => [], createElement: () => node('toast') },
    api: { invoke: async (channel, args) => { calls.push([channel, structuredClone(args)]); return channel === 'hardware:inventory' ? inventory : true; } },
    fixture: { cfg, snap } });
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf('(async function init()')) + '\nObject.assign(S, fixture);', context);
  return { run: (code) => vm.runInContext(code, context), node, calls };
}

test('les ventilateurs masqués disparaissent des vues et peuvent être rétablis dans Réglages', async () => {
  const { run, node, calls } = setup();
  run("S.page = 'fans'; S.sel.add('secret'); pages.fans.render(); pages.fans.update();");
  assert.doesNotMatch(node('#fanGrid').innerHTML, /Ventilateur caché/);
  assert.match(node('#fanGrid').innerHTML, /Visible/);
  assert.equal(run('S.sel.size'), 0);
  assert.equal(run("visibleMembers({members:['secret','visible']}).join(',')"), 'visible');
  run("S.page = 'dash'; pages.dash.render(); pages.dash.update();");
  assert.doesNotMatch(node('#dashFans').innerHTML, /Ventilateur caché/);
  run("S.page = 'curves'; pages.curves.chips();");
  assert.doesNotMatch(node('#cFans').innerHTML, /Ventilateur caché/);
  await run("S.page = 'hw'; pages.hw.render();");
  assert.doesNotMatch(node('#hwBody').innerHTML, /Contrôle caché|Vitesse cachée/);
  assert.match(node('#hwBody').innerHTML, /Visible/);
  run("S.page = 'settings'; pages.settings.render();");
  assert.match(node('#fanVisibility').innerHTML, /Ventilateur caché/);
  assert.match(node('#fanVisibility').innerHTML, /Absent/);
  assert.match(node('#fanVisibility').innerHTML, /Rétablir/);
  node('#fanVisibility').onclick({ target: { closest: () => ({ dataset: { visibility: 'secret', hidden: 'false' } }) } });
  assert.deepEqual(calls.at(-1), ['fan:meta', { id: 'secret', hidden: false }]);
  run("S.cfg.fans.secret.hidden = false; S.page = 'fans'; pages.fans.render(); pages.fans.update();");
  assert.match(node('#fanGrid').innerHTML, /Ventilateur caché/);
});

test('les notifications temporaires suivent le réglage et disparaissent à sa désactivation', () => {
  const { run, node, calls } = setup();
  run("toast('silencieux');"); assert.equal(node('#toasts').children.length, 0);
  run("S.cfg.settings.notificationsEnabled = true; toast('visible');"); assert.equal(node('#toasts').children.length, 1);
  run('pages.settings.render();');
  node('#toasts').innerHTML = 'notification';
  node('#sNotifications').onchange({ target: { checked: false } });
  assert.equal(node('#toasts').innerHTML, '');
  assert.deepEqual(calls.at(-1), ['cfg:patch', { settings: { notificationsEnabled: false } }]);
});

test('plusieurs éditions de courbe restent enregistrées après les retours de configuration', () => {
  const { run, node, calls } = setup();
  run("S.curveId = S.cfg.curves[0].id; pages.curves.bind = () => {}; pages.curves.draw = () => {}; pages.curves.editor();");
  node('#cName').oninput({ target: { value: 'Premier nom' } });
  run('S.cfg = JSON.parse(JSON.stringify(S.cfg));');
  node('#cName').oninput({ target: { value: 'Deuxième nom' } });
  node('#cHyst').onchange({ target: { value: '4' } });
  assert.equal(calls.at(-1)[1].curves[0].name, 'Deuxième nom');
  assert.equal(calls.at(-1)[1].curves[0].hysteresis, 4);
});
