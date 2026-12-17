const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, shell, globalShortcut, Notification, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { Hardware } = require('./lib/hardware');
const { Rgb, calibration } = require('./lib/rgb');
const { Store } = require('./lib/store');
const { Engine } = require('./lib/engine');
const { migrateConfig } = require('./lib/migrate');
const profileIo = require('./lib/profile-io');
const { copy, captureFans: snapshotFans, initializeModes, saveActiveMode, restoreMode, recordLed, applyLed, ensureProfiles, syncProfile, selectProfile, modeLed } = require('./lib/modes');

const MOCK = process.argv.includes('--mock') || process.env.LC_MOCK === '1';
const HIDDEN = process.argv.includes('--hidden');
const TASK = 'LightControlAutostart';
const resourcesDir = app.isPackaged ? process.resourcesPath : __dirname;

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win, tray, quitting = false, rebuildTray = () => {};
let store, hw, rgb, engine;
const events = [];
let changes = Promise.resolve();
function enqueueChange(fn) {
  const next = changes.then(fn);
  changes = next.catch((e) => pushEvent({ type: 'warn', msg: `Modification impossible : ${e.message}` }));
  return next;
}

function pushEvent(e) {
  const ev = { ...e, at: Date.now() }; events.unshift(ev); events.length = Math.min(events.length, 60);
  send('event', ev);
}
// Journal de diagnostic (userData/diag.log) : températures lues, mode et consigne de chaque ventilateur, une ligne toutes les 3 s.
let lastDiag = 0;
function diag(snap) {
  const now = Date.now(); if (now - lastDiag < 3000) return; lastDiag = now;
  try {
    const file = path.join(app.getPath('userData'), 'diag.log');
    try { if (fs.statSync(file).size > 1e6) fs.renameSync(file, file + '.old'); } catch {}
    const r = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
    const fans = snap.fans.filter((f) => f.controllable).map((f) => ({
      n: (store.get().fans[f.id]?.label || f.name), cfg: store.get().fans[f.id]?.mode || 'auto', temp: r(f.temp), pct: r(f.pct), rpm: f.rpm, hw: f.mode, target: engine.status.targets[f.id] ?? null,
    }));
    fs.appendFileSync(file, JSON.stringify({ t: new Date(now).toISOString(), cpu: r(snap.cpu.temp), gpu: r(snap.gpu.temp), gpuHot: r(snap.gpu.hotspot), gpuLoad: r(snap.gpu.load), safety: engine.safety, mock: hw.mock, fans }) + '\n');
  } catch {}
}
function send(ch, ...a) { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); }

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 980, minHeight: 640, show: false,
    backgroundColor: '#0b0e14', title: 'Light/Fan Control', autoHideMenuBar: true,
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#0b0e14', symbolColor: '#aab4c5', height: 38 },
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.removeMenu();
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => { if (!(HIDDEN && store.get().settings.startMinimized)) win.show(); });
  const shotDir = (process.argv.find((a) => a.startsWith('--shot=')) || '').slice(7);
  if (shotDir) {
    global.__errs = [];
    win.webContents.on('console-message', (_e, ...a) => { global.__errs.push(JSON.stringify(a.length === 1 ? a[0] : a[1])); });
    win.webContents.once('did-finish-load', () => runShots(shotDir).catch((e) => {
      require('fs').mkdirSync(shotDir, { recursive: true });
      require('fs').writeFileSync(path.join(shotDir, 'errors.txt'), [String(e), ...global.__errs].join(require('os').EOL));
      app.quit();
    }));
  }
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

async function runShots(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const errs = global.__errs;
  win.show(); await wait(process.env.LC_TEST ? 14000 : 3500);
  for (const p of ['dash', 'modes', 'fans', 'curves', 'leds', 'rules', 'hw', 'settings']) {
    await win.webContents.executeJavaScript(`document.querySelector('[data-page=${p}]').click()`);
    if (p === 'modes' && MOCK) { await win.webContents.executeJavaScript(`document.querySelector('#mStarter').click()`); await wait(1200); await win.webContents.executeJavaScript(`document.querySelectorAll('.mact')[2].click()`); await wait(800); const c = await win.webContents.executeJavaScript(`api.invoke('init').then((d) => JSON.stringify({ active: d.cfg.activeMode, names: d.cfg.modes.map((x) => x.name + ':' + x.shortcut), led: d.rgb.devices.length }))`); global.__dbg2 = c; }
    if (p === 'fans' && MOCK) { await wait(1200); global.__dbg = 'pagefans=' + await win.webContents.executeJavaScript(`!!document.querySelector('#groupBar')`); await win.webContents.executeJavaScript(`document.querySelector('.fcard[data-id]').click(); document.querySelectorAll('.fcard')[1].click(); document.querySelector('#gNew').click(); document.querySelector('#gName').value='Boîtier'; document.querySelector('#gOk').click()`); await wait(800); global.__dbg += ' | groupBar=' + JSON.stringify(await win.webContents.executeJavaScript(`document.querySelector('#groupBar').innerText`)); }
    if (p === 'fans') await win.webContents.executeJavaScript(`document.querySelector('#selAll').click()`);
    if (p === 'rules' && MOCK) await win.webContents.executeJavaScript(`document.querySelector('#exRule').click()`);
    await wait(900); win.webContents.invalidate(); await wait(400);
    fs.writeFileSync(path.join(dir, p + '.png'), (await win.webContents.capturePage()).toPNG());
  }
  let extra = '';
  if (process.env.LC_TEST) {
    const f = hw.state.fans.find((x) => /#3$/.test(x.name)) || hw.state.fans.find((x) => x.controllable);
    const before = { pct: f.pct, rpm: f.rpm }; setFans([f.id], { mode: 'manual', pct: 55 }); await wait(5000);
    const mid = hw.state.fans.find((x) => x.id === f.id); setFans([f.id], { mode: 'auto' }); await wait(3000);
    const after = hw.state.fans.find((x) => x.id === f.id);
    extra = `\nTEST ${f.name}: avant ${JSON.stringify(before)} -> manuel55 ${JSON.stringify({ pct: mid.pct, rpm: mid.rpm, mode: mid.mode })} -> auto ${JSON.stringify({ pct: after.pct, rpm: after.rpm, mode: after.mode })}\nCPU ${JSON.stringify(hw.state.cpu)} GPU ${JSON.stringify(hw.state.gpu)} mock=${hw.mock} rgb=${JSON.stringify(rgb.status)} devices=${rgb.devices.map((d) => d.name + ':' + d.leds.length).join(',')}`;
  }
  fs.writeFileSync(path.join(dir, 'errors.txt'), (errs.join('\n') || 'aucune erreur console') + extra + '\nDBG ' + (global.__dbg || '') + '\nMODES ' + (global.__dbg2 || ''));
  quitting = true; app.quit();
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  tray = new Tray(img);
  tray.setToolTip('Light/Fan Control');
  rebuildTray = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir Light/Fan Control', click: showWin },
    { type: 'separator' },
    ...modeMenuItems(),
    ...profileMenuItems(),
    { label: 'Tous les ventilateurs en automatique', click: () => enqueueChange(() => setFans(allFanIds(), { mode: 'auto' })) },
    { label: 'Éteindre toutes les LED', click: () => enqueueChange(() => changeLed({ kind: 'off' })) },
    { type: 'separator' },
    { label: 'Quitter', click: () => { quitting = true; app.quit(); } },
  ]));
  rebuildTray();
  tray.on('click', showWin);
}
/* ---------- modes (Travail / Gaming / Veille…) et raccourcis ---------- */
function modeMenuItems() {
  const cfg = store.get(); if (!cfg.modes.length) return [];
  return [{ label: 'Modes', enabled: false }, ...cfg.modes.map((m) => ({ label: m.name + (m.shortcut ? `   (${m.shortcut})` : ''), type: 'radio', checked: cfg.activeMode === m.id, click: () => enqueueChange(() => applyMode(m.id)) })), { type: 'separator' }];
}
function profileMenuItems() {
  const cfg = store.get(); ensureProfiles(cfg);
  return [{ label: 'Profils lighting', enabled: false }, ...cfg.ledProfiles.map((p) => ({ label: p.name + (p.shortcut ? `   (${p.shortcut})` : ''), type: 'radio', checked: cfg.activeLedProfile === p.id, click: () => enqueueChange(() => applyLedProfile(p.id)) })), { type: 'separator' }];
}
async function applyLedProfile(id) {
  const cfg = store.get();
  const p = selectProfile(cfg, id); if (!p) return;
  store.save(); send('config', cfg); rebuildTray();
  await applyLed(rgb, cfg.led);
  send('rgb', rgb.list());
  pushEvent({ type: 'info', msg: `Profil lighting « ${p.name} » activé` });
}
function captureFans() {
  return snapshotFans(store.get(), hw.state.fans);
}
function captureRules() { const o = {}; for (const r of store.get().rules) o[r.id] = !!r.enabled; return o; }

async function applyMode(id) {
  const cfg = store.get(); const m = cfg.modes.find((x) => x.id === id); if (!m) return;
  initializeModes(cfg); ensureProfiles(cfg);
  restoreMode(cfg, m);
  for (const [fid, fc] of Object.entries(cfg.fans)) {
    if (!hw.state.fans.some((f) => f.id === fid && f.controllable)) continue;
    if (fc.mode === 'auto') hw.autoFan(fid);
    engine.invalidate(fid);
  }
  cfg.activeMode = id; store.save(); engine.invalidate();
  send('config', cfg); rebuildTray();
  await applyLed(rgb, modeLed(cfg, m));
  send('rgb', rgb.list());
  pushEvent({ type: 'info', msg: `Mode « ${m.name} » activé` });
  if (cfg.settings.notificationsEnabled && Notification.isSupported()) new Notification({ title: 'Light/Fan Control', body: `Mode « ${m.name} » activé`, silent: true }).show();
}

function registerShortcuts() {
  globalShortcut.unregisterAll(); const failed = [];
  for (const m of store.get().modes) {
    if (!m.shortcut) continue;
    try { if (!globalShortcut.register(m.shortcut, () => enqueueChange(() => applyMode(m.id)))) failed.push(m.name); } catch { failed.push(m.name); }
  }
  ensureProfiles(store.get());
  for (const p of store.get().ledProfiles) {
    if (!p.shortcut) continue;
    try { if (!globalShortcut.register(p.shortcut, () => enqueueChange(() => applyLedProfile(p.id)))) failed.push(p.name); } catch { failed.push(p.name); }
  }
  return failed;
}

function showWin() {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
function allFanIds() { return hw.state.fans.filter((f) => f.controllable).map((f) => f.id); }

function migrateRadeonFans(fans) {
  const cfg = store.get();
  let changed = false;
  for (const fan of fans) {
    if (fan.backend !== 'ADLX' || !fan.id.startsWith('/gpu-amd/')) continue;
    const previous = cfg.fans[fan.id];
    if (previous?.backend === 'ADLX') continue;
    // The previous AMD entry could read RPM but its legacy control often failed.
    // Show the newly controllable entry once, then honor visibility changes.
    cfg.fans[fan.id] = { mode: 'auto', ...previous, backend: 'ADLX', hidden: false };
    changed = true;
  }
  if (changed) { store.save(); send('config', cfg); }
}

function setFans(ids, { mode, pct, curveId }) {
  const cfg = store.get();
  for (const id of ids) {
    if (mode === 'auto') { cfg.fans[id] = { ...(cfg.fans[id] || {}), mode: 'auto' }; hw.autoFan(id); }
    else if (mode === 'manual') cfg.fans[id] = { ...(cfg.fans[id] || {}), mode: 'manual', pct };
    else if (mode === 'curve') cfg.fans[id] = { ...(cfg.fans[id] || {}), mode: 'curve', curveId };
    engine.invalidate(id);
  }
  saveActiveMode(cfg, hw.state.fans, ['fans']); store.save();
  send('config', cfg);
}

async function changeLed(action) {
  const cfg = store.get();
  let result;
  if (action.kind === 'off') result = await rgb.off(action.targets);
  else if (action.kind === 'effect') result = await rgb.setMode(action.targets, action.mode, action.speed);
  else result = await rgb.setColor(action.targets, action.color, action.brightness);
  const devices = result ? rgb.devices.filter((d) => result.applied.includes(d.deviceId)) : rgb.devices;
  if (devices.length) {
    recordLed(cfg, devices, action); syncProfile(cfg);
    saveActiveMode(cfg, hw.state.fans, ['led']); store.save(); send('config', cfg);
  }
  if (result?.errors.length) pushEvent({ type: 'warn', msg: result.errors.join(' · ') });
  send('rgb', rgb.list());
  return result || { errors: [] };
}

// Démarrage avec Windows : tâche planifiée (niveau le plus élevé) car l'application demande les droits administrateur.
function autostartExe() { return app.isPackaged ? [process.execPath, ['--hidden']] : [process.execPath, [__dirname, '--hidden']]; }
function setAutostart(on) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(false);
    if (!on) return execFile('schtasks', ['/Delete', '/TN', TASK, '/F'], () => resolve(true));
    const [exe, args] = autostartExe();
    const tr = `"${exe}" ${args.map((a) => `"${a}"`).join(' ')}`;
    execFile('schtasks', ['/Create', '/TN', TASK, '/TR', tr, '/SC', 'ONLOGON', '/RL', 'HIGHEST', '/F', '/DELAY', '0000:15'], (err) => {
      if (err) { // sans droits admin : repli sur la clé Run de l'utilisateur
        app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
      }
      resolve(true);
    });
  });
}
function queryAutostart() {
  return new Promise((resolve) => execFile('schtasks', ['/Query', '/TN', TASK], (err) => resolve(!err || app.getLoginItemSettings().openAtLogin)));
}

function registerIpc() {
  const change = (channel, handler) => ipcMain.handle(channel, (...args) => enqueueChange(() => handler(...args)));
  ipcMain.handle('init', async () => ({
    cfg: store.get(), snap: hw.snapshot(), rgb: rgb.list(), events, mock: MOCK || hw.mock,
    autostart: await queryAutostart(), version: app.getVersion(),
  }));
  ipcMain.handle('hardware:inventory', () => ({ hardware: hw.state.hardware, sensors: hw.state.sensors, mock: hw.mock, reason: hw.mockReason }));
  change('fan:set', (_e, { ids, mode, pct, curveId }) => { setFans(ids, { mode, pct, curveId }); return true; });
  change('mode:apply', async (_e, { id }) => { await applyMode(id); return true; });
  change('mode:delete', (_e, { id }) => {
    const cfg = store.get(); cfg.modes = cfg.modes.filter((x) => x.id !== id); if (cfg.activeMode === id) cfg.activeMode = null;
    store.save(); registerShortcuts(); rebuildTray(); send('config', cfg); return true;
  });
  change('mode:save', (_e, { id, name, shortcut, ledKind, capture }) => {
    const cfg = store.get(); let m = id && cfg.modes.find((x) => x.id === id);
    if (!m) { m = { id: Math.random().toString(36).slice(2, 9) }; cfg.modes.push(m); capture = true; }
    m.name = String(name || 'Mode').slice(0, 30); m.shortcut = shortcut || '';
    const kind = ledKind ?? m.led?.kind ?? 'keep';
    if (kind === 'custom') {
      // Un simple changement de nom ne doit jamais capturer un autre mode.
      const source = capture || !m.led ? cfg.led : m.led;
      m.led = copy({ ...source, kind: source.kind || 'color' });
    } else if (capture || !m.led || kind !== m.led.kind) {
      m.led = { kind, color: copy(cfg.led.color), brightness: cfg.led.brightness };
    }
    ensureProfiles(cfg);
    if (kind === 'custom') m.ledProfile = cfg.activeLedProfile; else delete m.ledProfile;
    if (capture) { m.fans = captureFans(); m.rules = captureRules(); m.curves = copy(cfg.curves); m.ruleDefinitions = copy(cfg.rules); }
    store.save(); const failed = registerShortcuts(); rebuildTray(); send('config', cfg);
    return { id: m.id, failed };
  });
  change('profile:apply', async (_e, { id }) => { await applyLedProfile(id); return true; });
  change('profile:save', (_e, { id, name, shortcut }) => {
    const cfg = store.get(); ensureProfiles(cfg); const p = cfg.ledProfiles.find((x) => x.id === id); if (!p) return { failed: [] };
    p.name = String(name || p.name).slice(0, 30); p.shortcut = shortcut || '';
    store.save(); const failed = registerShortcuts(); rebuildTray(); send('config', cfg);
    return { failed };
  });
  ipcMain.handle('fan:identify', (_e, { id }) => { engine.ident.set(id, Date.now() + 8000); engine.invalidate(id); return true; });
  change('fan:meta', (_e, { id, label, allowStop, hidden }) => {
    const cfg = store.get(); const c = cfg.fans[id] = { mode: 'auto', ...(cfg.fans[id] || {}) };
    if (label !== undefined) c.label = String(label).slice(0, 40);
    if (allowStop !== undefined) c.allowStop = !!allowStop;
    if (hidden !== undefined) c.hidden = !!hidden;
    if (allowStop !== undefined) saveActiveMode(cfg, hw.state.fans, ['fans']);
    store.save(); engine.invalidate(id); send('config', cfg); return true;
  });
  change('cfg:patch', (_e, partial) => {
    const cfg = store.get();
    initializeModes(cfg);
    if (partial.settings) partial.settings = { ...cfg.settings, ...partial.settings };
    store.patch(partial); saveActiveMode(cfg, hw.state.fans, Object.keys(partial)); store.save(); engine.invalidate(); send('config', cfg); return cfg;
  });
  ipcMain.handle('autostart:set', async (_e, on) => { await setAutostart(on); store.patch({ settings: { ...store.get().settings, autostart: on } }); return queryAutostart(); });
  ipcMain.handle('rgb:list', () => rgb.list());
  change('rgb:rescan', () => rgb.rescan());
  change('rgb:color', (_e, action) => changeLed({ ...action, kind: 'color' }));
  change('rgb:mode', (_e, action) => changeLed({ ...action, kind: 'effect' }));
  change('rgb:off', (_e, action) => changeLed({ ...action, kind: 'off' }));
  change('rgb:calibrate', async (_e, { deviceKey, zoneId, order, gains }) => {
    const device = rgb.devices.find((d) => d.key === deviceKey);
    const zone = device?.zones.find((z) => z.id === zoneId);
    if (!zone) return { errors: ['Zone RGB déconnectée'] };
    const cfg = store.get();
    const zones = cfg.ledCalibration[deviceKey] ||= {};
    const previous = zones[zone.name];
    zones[zone.name] = calibration({ order, gains });
    const result = await rgb.calibrate({ deviceKey });
    if (result.errors.length) {
      if (previous) zones[zone.name] = previous;
      else delete zones[zone.name];
    } else {
      store.save();
      engine.invalidateLed();
      send('config', cfg);
      send('rgb', rgb.list());
    }
    return result;
  });
  // Export / import des profils (modes + profils de lighting) pour échanger les réglages entre PC.
  let pendingImport = null;
  ipcMain.handle('profiles:export', async () => {
    const cfg = store.get(); initializeModes(cfg); ensureProfiles(cfg);
    const r = await dialog.showSaveDialog(win, { title: 'Exporter les profils', defaultPath: 'light-fan-control-profils.json', filters: [{ name: 'Profils Light/Fan Control', extensions: ['json'] }] });
    if (r.canceled || !r.filePath) return { canceled: true };
    try { fs.writeFileSync(r.filePath, JSON.stringify(profileIo.exportProfiles(cfg, app.getVersion()), null, 2)); }
    catch (e) { return { error: `Écriture impossible : ${e.message}` }; }
    return { path: r.filePath, modes: cfg.modes.length, ledProfiles: cfg.ledProfiles.length };
  });
  ipcMain.handle('profiles:import:pick', async () => {
    pendingImport = null;
    const r = await dialog.showOpenDialog(win, { title: 'Importer des profils', properties: ['openFile'], filters: [{ name: 'Profils Light/Fan Control', extensions: ['json'] }] });
    if (r.canceled || !r.filePaths?.length) return { canceled: true };
    try {
      if (fs.statSync(r.filePaths[0]).size > profileIo.MAX_BYTES) return { error: 'Le fichier est trop volumineux.' };
      const cfg = store.get(); initializeModes(cfg); ensureProfiles(cfg);
      pendingImport = profileIo.parseProfiles(fs.readFileSync(r.filePaths[0], 'utf8'));
      return { preview: profileIo.previewImport(cfg, pendingImport) };
    } catch (e) { return { error: e instanceof profileIo.ProfileFileError ? e.message : `Lecture impossible : ${e.message}` }; }
  });
  change('profiles:import:apply', async (_e, { strategy }) => {
    if (!pendingImport) return { error: 'Aucun fichier à importer.' };
    const cfg = store.get(); initializeModes(cfg); ensureProfiles(cfg);
    let result;
    try { result = profileIo.applyImport(cfg, pendingImport, strategy); } catch (e) { return { error: e.message }; }
    pendingImport = null;
    initializeModes(cfg); ensureProfiles(cfg);
    result.failed = registerShortcuts(); rebuildTray(); store.save(); send('config', cfg);
    // Le mode actif vient d'être modifié par le fichier : on réapplique son contenu.
    if (cfg.activeMode && result.touchedModeIds.includes(cfg.activeMode)) await applyMode(cfg.activeMode);
    return result;
  });
  ipcMain.handle('app:quit', () => { quitting = true; app.quit(); });
}

app.on('second-instance', showWin);

app.whenReady().then(async () => {
  const migrated = migrateConfig(app.getPath('appData'), app.getPath('userData'));
  store = new Store(app.getPath('userData'));
  // La tâche de démarrage vise l'ancien exécutable : la recréer après le changement de nom.
  if (app.isPackaged && migrated?.settings?.autostart) setAutostart(true);
  initializeModes(store.get()); ensureProfiles(store.get());
  hw = new Hardware({ resourcesDir, mock: MOCK });
  rgb = new Rgb({ resourcesDir, mock: MOCK, getCalibration: () => store.get().ledCalibration });
  engine = new Engine({ store, hardware: hw, rgb, onEvent: pushEvent });
  registerIpc();
  createWindow();
  createTray();
  registerShortcuts();

  let n = 0;
  hw.on('snapshot', (snap) => {
    migrateRadeonFans(snap.fans);
    try { engine.tick(snap); } catch (e) { console.error('engine', e); }
    diag(snap);
    send('snapshot', { ...snap, engine: { rules: engine.status.rules, targets: engine.status.targets, safety: engine.safety } });
    if (++n % 3 === 0 && tray) tray.setToolTip(`Light/Fan Control\nCPU ${snap.cpu.temp != null ? Math.round(snap.cpu.temp) + ' °C' : '—'}  ·  GPU ${snap.gpu.temp != null ? Math.round(snap.gpu.temp) + ' °C' : '—'}`);
  });
  hw.on('hello', (m) => { if (m.mock) pushEvent({ type: 'warn', msg: `Mode simulation : ${hw.mockReason || ''}` }); });
  hw.on('warning', (message) => pushEvent({ type: 'warn', msg: message }));
  hw.start();
  rgb.onChange = () => send('rgb', rgb.list());
  rgb.start().then((st) => {
    send('rgb', rgb.list());
    if (!st.ok) pushEvent({ type: 'warn', msg: `LED : ${st.message}` });
  });
});

app.on('before-quit', () => {
  quitting = true;
  try { globalShortcut.unregisterAll(); } catch {}
  try { hw.autoAll(); } catch {}
  try { store.flush(); } catch {}
  try { hw.stop(); } catch {}
  try { rgb.stop(); } catch {}
});
app.on('window-all-closed', () => { /* reste dans la zone de notification */ });
