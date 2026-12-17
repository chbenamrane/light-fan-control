const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../lib/store');
const { migrateConfig } = require('../lib/migrate');
const { ensureProfiles, initializeModes } = require('../lib/modes');
const pkg = require('../package.json');

test('le nom du produit et l\'appId (donc le dossier userData) ne changent pas, et la désinstallation garde les données', () => {
  assert.equal(pkg.build.productName, 'Light-Fan Control');
  assert.equal(pkg.productName, 'Light-Fan Control');
  assert.equal(pkg.build.appId, 'com.lightcontrol.app');
  assert.notEqual(pkg.build.nsis.deleteAppDataOnUninstall, true);
  const nsh = fs.readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8');
  assert.doesNotMatch(nsh, /RMDir|\$APPDATA|\$LOCALAPPDATA/);
});

test('une configuration d\'une ancienne version conserve modes et profils modifiés', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lfc-upgrade-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = {
    settings: { autostart: true }, fans: { cpu: { mode: 'manual', pct: 55, label: 'Mon CPU' } },
    modes: [{ id: 'm1', name: 'Gaming', shortcut: 'Ctrl+Alt+2', fans: { cpu: { mode: 'manual', pct: 55 } }, led: { kind: 'color', color: { r: 1, g: 2, b: 3 } } }],
    ledProfiles: [{ id: 'p2', name: 'Ma couleur', shortcut: '', led: { kind: 'color', color: { r: 9, g: 9, b: 9 } } }], activeLedProfile: 'p2',
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(old));
  const cfg = new Store(dir).get();
  initializeModes(cfg); ensureProfiles(cfg);
  assert.equal(cfg.modes[0].name, 'Gaming');
  assert.equal(cfg.modes[0].fans.cpu.pct, 55);
  assert.equal(cfg.fans.cpu.label, 'Mon CPU');
  assert.equal(cfg.settings.autostart, true);
  assert.equal(cfg.settings.safetyEnabled, true); // nouveau réglage par défaut ajouté
  assert.equal(cfg.activeLedProfile, 'p2');
  const p2 = cfg.ledProfiles.find((p) => p.id === 'p2');
  assert.equal(p2.name, 'Ma couleur'); assert.equal(p2.led.color.r, 9);
});

test('la reprise de l\'ancien dossier n\'écrase jamais une configuration existante', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lfc-mig-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appData = path.join(root, 'appdata'), userData = path.join(appData, 'Light-Fan Control');
  fs.mkdirSync(path.join(appData, 'Light Control'), { recursive: true }); fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(appData, 'Light Control', 'config.json'), '{"modes":[{"id":"old"}]}');
  fs.writeFileSync(path.join(userData, 'config.json'), '{"modes":[{"id":"current"}]}');
  assert.equal(migrateConfig(appData, userData), null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8')).modes[0].id, 'current');
});
