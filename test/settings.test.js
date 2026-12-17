const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Store } = require('../lib/store');
const { Engine } = require('../lib/engine');
const { initializeModes } = require('../lib/modes');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'light-fan-control-test-'));
  const store = new Store(dir);
  t.after(() => { store.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  const handlers = new Map(), calls = [], notifications = [], dialogResults = { save: null, open: null };
  const hw = { state: { fans: [{ id: 'cpu', controllable: true }, { id: 'case', controllable: true }] },
    autoFan: (id) => calls.push(['auto', id]), setFan: (id, pct) => calls.push(['fan', id, pct]) };
  const rgb = { devices: [{ deviceId: 0, leds: [{}, {}], modes: [{ name: 'Rainbow' }] }, { deviceId: 1, leds: [{}], modes: [] }],
    setColor: async (...args) => { calls.push(['color', ...args]); },
    setMode: async (...args) => { calls.push(['effect', ...args]); },
    off: async (...args) => { calls.push(['off', ...args]); }, list: () => ({ devices: rgb.devices }) };
  const engine = new Engine({ store, hardware: hw, rgb });
  class Notification { static isSupported() { return true; } constructor(n) { this.n = n; } show() { notifications.push(this.n); } }
  const electron = { app: { getVersion: () => '1.0.8', requestSingleInstanceLock: () => true, on() {}, whenReady: () => ({ then() {} }) },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog: { showSaveDialog: async () => dialogResults.save, showOpenDialog: async () => dialogResults.open }, globalShortcut: { unregisterAll() {}, register: () => true }, Notification };
  const source = path.join(__dirname, '..', 'main.js'), localRequire = createRequire(source);
  const context = vm.createContext({ require: (name) => name === 'electron' ? electron : localRequire(name),
    process: { argv: [], env: {}, platform: 'win32' }, console, setTimeout, clearTimeout, __dirname: path.dirname(source),
    fixture: { store, hw, rgb, engine } });
  vm.runInContext(fs.readFileSync(source, 'utf8') + '\n({ store, hw, rgb, engine } = fixture); registerIpc();', context);
  const invoke = (name, value) => handlers.get(name)(null, value);
  return { store, hw, rgb, engine, calls, notifications, dialogResults, invoke, dir, migrateRadeonFans: vm.runInContext('migrateRadeonFans', context) };
}

test('les modifications du mode actif survivent aux bascules et à la relecture du disque', async (t) => {
  const { store, invoke, dir, calls } = setup(t);
  const a = await invoke('mode:save', { name: 'Travail', ledKind: 'custom' });
  const b = await invoke('mode:save', { name: 'Gaming', ledKind: 'custom' });
  await invoke('mode:apply', { id: a.id });
  await invoke('fan:set', { ids: ['cpu', 'case'], mode: 'manual', pct: 37 });
  await invoke('fan:meta', { id: 'cpu', allowStop: true });
  const curves = structuredClone(store.get().curves); curves[0].points[0].p = 11;
  await invoke('cfg:patch', { curves, rules: [{ id: 'hot', enabled: true, value: 60, then: [] }] });
  await invoke('rgb:color', { targets: [{ deviceId: 0, ledIds: [0] }], color: { r: 100, g: 50, b: 0 }, brightness: 0.4 });
  await invoke('rgb:mode', { targets: [{ deviceId: 0 }], mode: 'Rainbow', speed: 0.8 });
  await invoke('rgb:off', { targets: [{ deviceId: 1 }] });
  await invoke('mode:apply', { id: b.id });
  assert.equal(store.get().fans.cpu.mode, 'auto');
  assert.equal(store.get().fans.cpu.allowStop, false);
  assert.equal(store.get().curves[0].points[0].p, 0);
  assert.deepEqual(store.get().rules, []);
  await invoke('fan:set', { ids: ['cpu'], mode: 'manual', pct: 75 });
  calls.length = 0;
  await invoke('mode:apply', { id: a.id });
  assert.equal(store.get().fans.cpu.pct, 37);
  assert.equal(store.get().fans.case.pct, 37);
  assert.equal(store.get().fans.cpu.allowStop, true);
  assert.equal(store.get().curves[0].points[0].p, 11);
  assert.equal(store.get().rules[0].value, 60);
  assert.ok(calls.some((c) => c[0] === 'effect' && c[2] === 'Rainbow' && c[3] === 0.8));
  assert.ok(calls.some((c) => c[0] === 'color' && c[1][0].deviceId === 1 && c[2].r === 0));
  assert.equal(store.get().led.brightness, 0.4);
  store.flush();
  const reloaded = new Store(dir);
  assert.deepEqual(reloaded.get(), JSON.parse(JSON.stringify(store.get())));
});

test('les notifications sont désactivées par défaut et leur option persiste', async (t) => {
  const { store, invoke, notifications, dir } = setup(t);
  const mode = await invoke('mode:save', { name: 'Travail' });
  await invoke('mode:apply', { id: mode.id });
  assert.equal(notifications.length, 0);
  await invoke('cfg:patch', { settings: { notificationsEnabled: true } });
  await invoke('mode:apply', { id: mode.id });
  assert.equal(notifications.length, 1);
  await invoke('cfg:patch', { settings: { notificationsEnabled: false } });
  await invoke('mode:apply', { id: mode.id });
  assert.equal(notifications.length, 1);
  store.flush(); assert.equal(new Store(dir).get().settings.notificationsEnabled, false);
});

test('masquer reste global et réversible sans retirer la sécurité thermique', async (t) => {
  const { store, invoke, engine, calls, hw, dir } = setup(t);
  const a = await invoke('mode:save', { name: 'A' });
  await invoke('mode:apply', { id: a.id });
  await invoke('fan:set', { ids: ['cpu'], mode: 'manual', pct: 30 });
  await invoke('fan:meta', { id: 'cpu', hidden: true, label: 'CPU renommé' });
  await invoke('mode:apply', { id: a.id });
  assert.equal(store.get().fans.cpu.hidden, true);
  assert.equal(store.get().fans.cpu.label, 'CPU renommé');
  engine.tick({ cpu: { temp: 95 }, gpu: { temp: 50 }, fans: hw.state.fans });
  assert.ok(calls.some((c) => c[0] === 'fan' && c[1] === 'cpu' && c[2] === 100));
  assert.equal(store.get().modes[0].fans.cpu.pct, 30);
  store.flush(); assert.equal(new Store(dir).get().fans.cpu.hidden, true);
  await invoke('fan:meta', { id: 'cpu', hidden: false });
  assert.equal(store.get().fans.cpu.hidden, false);
});

test('une ancienne Radeon masquée redevient visible une seule fois à la détection ADLX', async (t) => {
  const { store, invoke, migrateRadeonFans } = setup(t);
  const id = '/gpu-amd/0/control/0';
  store.get().fans[id] = { mode: 'auto', hidden: true, label: 'Radeon' };
  migrateRadeonFans([{ id, backend: 'ADLX' }]);
  assert.equal(store.get().fans[id].hidden, false);
  assert.equal(store.get().fans[id].label, 'Radeon');
  await invoke('fan:meta', { id, hidden: true });
  migrateRadeonFans([{ id, backend: 'ADLX' }]);
  assert.equal(store.get().fans[id].hidden, true);
});

test('les commandes LED et les bascules rapides restent dans leur mode', async (t) => {
  const { store, invoke, rgb } = setup(t);
  const a = await invoke('mode:save', { name: 'A' });
  const b = await invoke('mode:save', { name: 'B' });
  await invoke('mode:apply', { id: a.id });
  rgb.setColor = () => new Promise((resolve) => setTimeout(resolve, 15));
  await Promise.all([
    invoke('rgb:color', { targets: [{ deviceId: 0 }], color: { r: 9, g: 8, b: 7 }, brightness: 0.3 }),
    invoke('mode:apply', { id: b.id }),
    invoke('fan:set', { ids: ['case'], mode: 'manual', pct: 68 }),
  ]);
  const [ma, mb] = store.get().modes;
  assert.equal(ma.led.devices[0].colors[0].color.r, 9);
  assert.equal(ma.fans.case.mode, 'auto');
  assert.equal(mb.fans.case.pct, 68);
  assert.equal(mb.led.kind, 'keep');
});

test('migration des anciens modes et conservation des ventilateurs déconnectés', async (t) => {
  const { store, invoke } = setup(t), cfg = store.get();
  cfg.fans.absent = { mode: 'manual', pct: 42 };
  cfg.rules = [{ id: 'r', enabled: true }];
  cfg.modes = [{ id: 'old', rules: { r: false }, fans: { absent: { mode: 'manual', pct: 42 } }, led: { kind: 'off' } }];
  initializeModes(cfg);
  await invoke('mode:apply', { id: 'old' });
  assert.equal(cfg.rules[0].enabled, false);
  await invoke('fan:set', { ids: ['cpu'], mode: 'manual', pct: 45 });
  assert.equal(cfg.modes[0].fans.absent.pct, 42);
  await invoke('cfg:patch', { settings: { notificationsEnabled: true } });
  assert.equal(cfg.modes[0].led.kind, 'off');
});

test('renommer un mode conserve son éclairage même si un autre mode est actif', async (t) => {
  const { store, invoke } = setup(t);
  const a = await invoke('mode:save', { name: 'A', ledKind: 'color' });
  const saved = structuredClone(store.get().modes[0].led);
  const b = await invoke('mode:save', { name: 'B' });
  await invoke('mode:apply', { id: b.id });
  await invoke('rgb:color', { targets: [{ deviceId: 0 }], color: { r: 255, g: 0, b: 0 }, brightness: 0.2 });
  await invoke('mode:save', { id: a.id, name: 'A renommé' });
  assert.deepEqual(structuredClone(store.get().modes[0].led), saved);
  await invoke('mode:save', { id: a.id, name: 'A renommé', ledKind: 'custom' });
  assert.deepEqual(structuredClone(store.get().modes[0].led), saved);
});

test('un ancien mode ne récupère pas les ventilateurs et les effets LED du mode précédent', async (t) => {
  const { store, invoke, calls } = setup(t), cfg = store.get();
  cfg.modes.push({ id: 'old', name: 'Ancien', fans: { cpu: { mode: 'manual', pct: 35 } }, led: { kind: 'off' } });
  const recent = await invoke('mode:save', { name: 'Récent' });
  await invoke('mode:apply', { id: recent.id });
  await invoke('fan:set', { ids: ['case'], mode: 'manual', pct: 70 });
  await invoke('fan:meta', { id: 'cpu', allowStop: true, hidden: true });
  await invoke('rgb:mode', { targets: [{ deviceId: 0 }], mode: 'Rainbow', speed: 0.7 });
  calls.length = 0;
  await invoke('mode:apply', { id: 'old' });
  assert.equal(cfg.fans.case.mode, 'auto');
  assert.ok(calls.some((c) => c[0] === 'auto' && c[1] === 'case'));
  assert.equal(cfg.fans.cpu.allowStop, false);
  assert.equal(cfg.fans.cpu.hidden, true);
  assert.equal(cfg.led.kind, 'off');
  assert.equal(cfg.led.devices, undefined);
});

test('3 profils de lighting : bascule et mémorisation par mode', async (t) => {
  const { store, invoke, calls } = setup(t);
  const a = await invoke('mode:save', { name: 'Travail', ledKind: 'custom' });
  const b = await invoke('mode:save', { name: 'Gaming', ledKind: 'custom' });
  assert.equal(store.get().ledProfiles.length, 3);
  await invoke('mode:apply', { id: a.id });
  await invoke('profile:save', { id: 'p2', name: 'Nuit', shortcut: 'Ctrl+Alt+F2' });
  await invoke('profile:apply', { id: 'p2' });
  await invoke('rgb:color', { targets: [{ deviceId: 0 }], color: { r: 255, g: 0, b: 0 }, brightness: 1 });
  await invoke('mode:apply', { id: b.id });
  await invoke('profile:apply', { id: 'p3' });
  await invoke('rgb:color', { targets: [{ deviceId: 0 }], color: { r: 0, g: 255, b: 0 }, brightness: 1 });
  calls.length = 0;
  await invoke('mode:apply', { id: a.id });
  assert.equal(store.get().activeLedProfile, 'p2');
  assert.equal(store.get().led.color.r, 255);
  assert.ok(calls.some((c) => c[0] === 'color'));
  await invoke('mode:apply', { id: b.id });
  assert.equal(store.get().activeLedProfile, 'p3');
  assert.equal(store.get().led.color.g, 255);
});

test('export puis import des profils entre deux PC, avec fusion ou remplacement des doublons', async (t) => {
  const pc1 = setup(t), pc2 = setup(t);
  const a = await pc1.invoke('mode:save', { name: 'Travail', shortcut: 'Ctrl+Alt+1', ledKind: 'custom' });
  await pc1.invoke('mode:apply', { id: a.id });
  await pc1.invoke('fan:set', { ids: ['cpu'], mode: 'manual', pct: 42 });
  await pc1.invoke('profile:save', { id: 'p2', name: 'Nuit', shortcut: '' });
  const file = path.join(pc1.dir, 'export.json');
  pc1.dialogResults.save = { canceled: false, filePath: file };
  const exported = await pc1.invoke('profiles:export');
  assert.equal(exported.error, undefined); assert.equal(exported.modes, 1);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(data.modes[0].fans.cpu.pct, 42);
  assert.ok(data.modes[0].curves.length && Array.isArray(data.modes[0].ruleDefinitions));

  // PC 2 : un mode du même nom mais d'un autre id et un autre réglage.
  const local = await pc2.invoke('mode:save', { name: 'travail', ledKind: 'keep' });
  pc2.dialogResults.open = { canceled: false, filePaths: [file] };
  const picked = await pc2.invoke('profiles:import:pick');
  assert.ok(picked.preview.duplicates >= 1);
  assert.equal(picked.preview.modes[0].duplicate, true);
  const res = await pc2.invoke('profiles:import:apply', { strategy: 'replace' });
  assert.equal(res.updated >= 1, true);
  const modes = pc2.store.get().modes;
  assert.equal(modes.length, 1);
  assert.equal(modes[0].id, local.id);
  assert.equal(modes[0].fans.cpu.pct, 42);
  assert.equal(modes[0].shortcut, 'Ctrl+Alt+1');
  assert.equal(pc2.store.get().ledProfiles.find((p) => p.id === 'p2').name, 'Nuit');
});

test('un fichier d\'import invalide est refusé sans toucher à la configuration', async (t) => {
  const { store, invoke, dialogResults, dir } = setup(t);
  await invoke('mode:save', { name: 'Gaming', ledKind: 'keep' });
  const before = JSON.stringify(store.get());
  const bad = path.join(dir, 'bad.json');
  for (const content of ['pas du json', '{"format":"autre"}', JSON.stringify({ format: 'light-fan-control-profiles', version: 1, modes: [{ id: 'x', name: 'X', fans: { cpu: { mode: 'turbo' } } }] })]) {
    fs.writeFileSync(bad, content);
    dialogResults.open = { canceled: false, filePaths: [bad] };
    const r = await invoke('profiles:import:pick');
    assert.ok(r.error, content);
    assert.equal((await invoke('profiles:import:apply', { strategy: 'merge' })).error, 'Aucun fichier à importer.');
  }
  assert.equal(JSON.stringify(store.get()), before);
});
