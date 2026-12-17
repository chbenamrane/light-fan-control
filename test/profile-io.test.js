const test = require('node:test');
const assert = require('node:assert/strict');
const { exportProfiles, parseProfiles, previewImport, applyImport, ProfileFileError } = require('../lib/profile-io');

const mode = (over = {}) => ({ id: 'm1', name: 'Travail', shortcut: 'Ctrl+Alt+1', fans: { cpu: { mode: 'manual', pct: 40, allowStop: false } },
  rules: { r1: true }, curves: [{ id: 'c1', name: 'C', points: [{ t: 30, p: 10 }] }], ruleDefinitions: [{ id: 'r1', enabled: true }], led: { kind: 'keep' }, ...over });
const cfg = (over = {}) => ({ modes: [], ledProfiles: [{ id: 'p1', name: 'Profil 1', shortcut: '', led: null }], ...over });
const file = (obj) => JSON.stringify({ format: 'light-fan-control-profiles', version: 1, ...obj });
const rejects = (text, re) => assert.throws(() => parseProfiles(text), (e) => e instanceof ProfileFileError && re.test(e.message));

test('aller-retour export puis lecture', () => {
  const c = cfg({ modes: [mode()] });
  const parsed = parseProfiles(JSON.stringify(exportProfiles(c, '1.0.8')));
  assert.deepEqual(parsed.modes, c.modes);
  assert.equal(parsed.ledProfiles[0].id, 'p1');
});

test('validation : fichiers refusés', () => {
  rejects('', /vide/);
  rejects('{pas json', /JSON/);
  rejects('{"format":"x"}', /export de profils/);
  rejects(file({ version: 9, modes: [mode()] }), /plus récente/);
  rejects(file({ modes: [] }), /aucun profil/);
  rejects(file({ modes: [mode({ id: 'a b' })] }), /identifiant/);
  rejects(file({ modes: [mode({ name: '' })] }), /nom/);
  rejects(file({ modes: [mode({ fans: { cpu: { mode: 'turbo' } } })] }), /inconnu/);
  rejects(file({ modes: [mode({ fans: { cpu: { mode: 'manual', pct: 500 } } })] }), /0–100/);
  rejects(file({ modes: [mode({ curves: [{ id: 'c', points: [{ t: 'x', p: 1 }] }] })] }), /courbe/);
  rejects(file({ modes: [mode({ led: { kind: 'laser' } })] }), /éclairage/);
  rejects(file({ modes: [mode(), mode()] }), /double/);
  rejects(file({ ledProfiles: [{ id: 'p9', name: 'X' }] }), /emplacement/);
});

test('les clés dangereuses sont supprimées', () => {
  const text = file({ modes: [mode()] }).replace('"led":{"kind":"keep"}', '"led":{"kind":"keep","__proto__":{"polluted":true},"constructor":1}');
  const { modes } = parseProfiles(text);
  assert.equal(Object.prototype.hasOwnProperty.call(modes[0].led, '__proto__'), false);
  assert.equal({}.polluted, undefined);
});

test('import sans doublon : tout est ajouté', () => {
  const c = cfg();
  const imp = parseProfiles(file({ modes: [mode()] }));
  assert.equal(previewImport(c, imp).duplicates, 0);
  const r = applyImport(c, imp, 'merge');
  assert.equal(r.added, 1); assert.equal(c.modes.length, 1);
});

test('doublon par id ou par nom : remplacer écrase, fusionner complète', () => {
  const existing = mode({ id: 'old', name: 'travail ', shortcut: '', fans: { case: { mode: 'auto', allowStop: false } }, rules: { r2: false } });
  const imp = parseProfiles(file({ modes: [mode()] }));
  const c1 = cfg({ modes: [structuredClone(existing)] });
  assert.equal(previewImport(c1, imp).modes[0].duplicate, true);
  applyImport(c1, imp, 'replace');
  assert.equal(c1.modes.length, 1); assert.equal(c1.modes[0].id, 'old');
  assert.deepEqual(Object.keys(c1.modes[0].fans), ['cpu']);

  const c2 = cfg({ modes: [structuredClone(existing)] });
  applyImport(c2, imp, 'merge');
  assert.deepEqual(Object.keys(c2.modes[0].fans).sort(), ['case', 'cpu']);
  assert.deepEqual(c2.modes[0].rules, { r2: false, r1: true });
  assert.equal(c2.modes[0].fans.cpu.pct, 40);

  const byId = cfg({ modes: [mode({ name: 'Autre nom' })] });
  applyImport(byId, imp, 'replace');
  assert.equal(byId.modes.length, 1); assert.equal(byId.modes[0].name, 'Travail');
});

test('un raccourci déjà pris est retiré et le choix invalide refusé', () => {
  const c = cfg({ modes: [mode({ id: 'z', name: 'Autre', shortcut: 'Ctrl+Alt+1' })] });
  const imp = parseProfiles(file({ modes: [mode({ id: 'n', name: 'Nouveau' })] }));
  const r = applyImport(c, imp, 'merge');
  assert.deepEqual(r.shortcutsCleared, ['Nouveau']);
  assert.equal(c.modes.find((m) => m.id === 'n').shortcut, '');
  assert.throws(() => applyImport(c, imp, 'autre'), ProfileFileError);
});

test('profils lighting : l\'emplacement est l\'identité', () => {
  const c = cfg();
  const imp = parseProfiles(file({ ledProfiles: [{ id: 'p1', name: 'Rouge', shortcut: '', led: { kind: 'color', color: { r: 255, g: 0, b: 0 }, brightness: 1 } }, { id: 'p2', name: 'Nuit', led: null }] }));
  assert.equal(previewImport(c, imp).duplicates, 1);
  const r = applyImport(c, imp, 'replace');
  assert.equal(r.updated, 1); assert.equal(r.added, 1);
  assert.equal(c.ledProfiles.find((p) => p.id === 'p1').led.color.r, 255);
});
