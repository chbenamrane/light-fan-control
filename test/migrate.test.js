const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { migrateConfig } = require('../lib/migrate');

test('les réglages de Light Control sont repris une seule fois sans toucher à l’ancien dossier', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'lfc-migrate-'));
  const oldFile = path.join(appData, 'Light Control', 'config.json');
  const userData = path.join(appData, 'Light-Fan Control');
  assert.equal(migrateConfig(appData, userData), null);
  fs.mkdirSync(path.dirname(oldFile));
  fs.writeFileSync(oldFile, '{"settings":{"autostart":true}}');
  assert.deepEqual(migrateConfig(appData, userData), { settings: { autostart: true } });
  fs.writeFileSync(path.join(userData, 'config.json'), '{"settings":{}}');
  assert.equal(migrateConfig(appData, userData), null);
  assert.equal(fs.readFileSync(oldFile, 'utf8'), '{"settings":{"autostart":true}}');
  fs.rmSync(appData, { recursive: true, force: true });
});
