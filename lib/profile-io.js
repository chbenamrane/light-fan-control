// Export / import des profils (modes + profils de lighting) dans un fichier JSON,
// pour échanger les réglages entre PC.
const FORMAT = 'light-fan-control-profiles';
const VERSION = 1;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_MODES = 100;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SLOT_RE = /^p[1-3]$/;
const FAN_MODES = ['auto', 'manual', 'curve'];
const LED_KINDS = ['keep', 'color', 'off', 'custom', 'effect'];
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

const copy = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

class ProfileFileError extends Error {}
const fail = (msg) => { throw new ProfileFileError(msg); };

// Copie profonde limitée à du JSON pur, sans clés dangereuses.
function clean(value, depth = 0) {
  if (depth > 12) fail('Fichier invalide : structure trop profonde.');
  if (Array.isArray(value)) return value.map((v) => clean(v, depth + 1));
  if (isObj(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!FORBIDDEN.has(k)) out[k] = clean(v, depth + 1);
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) fail('Fichier invalide : nombre non valide.');
  return value;
}

function str(v, label, max, { required = false } = {}) {
  if (v === undefined || v === null || v === '') { if (required) fail(`${label} manquant.`); return ''; }
  if (typeof v !== 'string') fail(`${label} doit être un texte.`);
  const s = v.trim().slice(0, max);
  if (required && !s) fail(`${label} manquant.`);
  return s;
}

function checkMode(m, i) {
  const where = `Mode n°${i + 1}`;
  if (!isObj(m)) fail(`${where} : format invalide.`);
  if (typeof m.id !== 'string' || !ID_RE.test(m.id)) fail(`${where} : identifiant invalide.`);
  const out = { id: m.id, name: str(m.name, `${where} : nom`, 30, { required: true }), shortcut: str(m.shortcut, `${where} : raccourci`, 60) };
  if (m.fans !== undefined) {
    if (!isObj(m.fans)) fail(`${where} : ventilateurs invalides.`);
    out.fans = {};
    for (const [fid, f] of Object.entries(m.fans)) {
      if (FORBIDDEN.has(fid)) continue;
      if (!isObj(f)) fail(`${where} : ventilateur « ${fid} » invalide.`);
      if (f.mode !== undefined && !FAN_MODES.includes(f.mode)) fail(`${where} : mode de ventilateur « ${f.mode} » inconnu.`);
      if (f.pct !== undefined && !(typeof f.pct === 'number' && f.pct >= 0 && f.pct <= 100)) fail(`${where} : vitesse hors de 0–100 %.`);
      if (f.curveId !== undefined && typeof f.curveId !== 'string') fail(`${where} : courbe invalide.`);
      const fan = { mode: f.mode ?? 'auto', allowStop: !!f.allowStop };
      if (f.pct !== undefined) fan.pct = f.pct;
      if (f.curveId !== undefined) fan.curveId = f.curveId;
      out.fans[fid] = fan;
    }
  }
  if (m.rules !== undefined) {
    if (!isObj(m.rules)) fail(`${where} : règles invalides.`);
    out.rules = Object.fromEntries(Object.entries(m.rules).filter(([k]) => !FORBIDDEN.has(k)).map(([k, v]) => [k, !!v]));
  }
  if (m.curves !== undefined) {
    if (!Array.isArray(m.curves) || m.curves.length > 100) fail(`${where} : courbes invalides.`);
    for (const c of m.curves) {
      if (!isObj(c) || typeof c.id !== 'string' || !Array.isArray(c.points) || c.points.length > 50
        || !c.points.every((p) => isObj(p) && Number.isFinite(p.t) && Number.isFinite(p.p))) fail(`${where} : courbe invalide.`);
    }
    out.curves = clean(m.curves);
  }
  if (m.ruleDefinitions !== undefined) {
    if (!Array.isArray(m.ruleDefinitions) || m.ruleDefinitions.length > 200 || !m.ruleDefinitions.every((r) => isObj(r) && typeof r.id === 'string')) fail(`${where} : règles invalides.`);
    out.ruleDefinitions = clean(m.ruleDefinitions);
  }
  if (m.led !== undefined) {
    if (!isObj(m.led) || (m.led.kind !== undefined && !LED_KINDS.includes(m.led.kind))) fail(`${where} : éclairage invalide.`);
    out.led = clean(m.led);
  }
  if (m.ledProfile !== undefined) {
    if (typeof m.ledProfile !== 'string' || !SLOT_RE.test(m.ledProfile)) fail(`${where} : profil lighting invalide.`);
    out.ledProfile = m.ledProfile;
  }
  return out;
}

function checkProfile(p, i) {
  const where = `Profil lighting n°${i + 1}`;
  if (!isObj(p)) fail(`${where} : format invalide.`);
  if (typeof p.id !== 'string' || !SLOT_RE.test(p.id)) fail(`${where} : emplacement invalide (p1 à p3 attendus).`);
  if (p.led !== null && p.led !== undefined && (!isObj(p.led) || (p.led.kind !== undefined && !LED_KINDS.includes(p.led.kind)))) fail(`${where} : éclairage invalide.`);
  return { id: p.id, name: str(p.name, `${where} : nom`, 30) || p.id, shortcut: str(p.shortcut, `${where} : raccourci`, 60), led: p.led ? clean(p.led) : null };
}

function unique(list, label) {
  const seen = new Set();
  for (const x of list) { if (seen.has(x.id)) fail(`${label} en double dans le fichier : « ${x.id} ».`); seen.add(x.id); }
}

// Contenu du fichier d'export. `cfg` doit déjà avoir ses modes initialisés (courbes/règles par mode).
function exportProfiles(cfg, appVersion = '') {
  return {
    format: FORMAT, version: VERSION, exportedAt: new Date().toISOString(), app: appVersion,
    modes: copy(cfg.modes || []), ledProfiles: copy(cfg.ledProfiles || []),
  };
}

// Valide le texte d'un fichier et renvoie { modes, ledProfiles } normalisés, ou lève ProfileFileError.
function parseProfiles(text) {
  if (typeof text !== 'string' || !text.trim()) fail('Le fichier est vide.');
  if (text.length > MAX_BYTES) fail('Le fichier est trop volumineux.');
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { fail('Le fichier n\'est pas un JSON valide.'); }
  if (!isObj(data) || data.format !== FORMAT) fail('Ce fichier n\'est pas un export de profils Light/Fan Control.');
  if (!Number.isInteger(data.version) || data.version < 1) fail('Version du fichier invalide.');
  if (data.version > VERSION) fail('Ce fichier vient d\'une version plus récente de l\'application. Mettez l\'application à jour.');
  const rawModes = data.modes ?? [], rawProfiles = data.ledProfiles ?? [];
  if (!Array.isArray(rawModes) || !Array.isArray(rawProfiles)) fail('Listes de profils invalides.');
  if (rawModes.length > MAX_MODES || rawProfiles.length > 3) fail('Trop de profils dans le fichier.');
  if (!rawModes.length && !rawProfiles.length) fail('Le fichier ne contient aucun profil.');
  const modes = rawModes.map(checkMode), ledProfiles = rawProfiles.map(checkProfile);
  unique(modes, 'Mode'); unique(ledProfiles, 'Profil lighting');
  return { modes, ledProfiles };
}

const norm = (s) => String(s || '').trim().toLowerCase();

// Cherche le doublon existant : même id d'abord, sinon même nom.
function findModeDuplicate(cfg, m) {
  return cfg.modes.find((x) => x.id === m.id) || cfg.modes.find((x) => norm(x.name) === norm(m.name));
}

// Résumé affiché avant l'import : ce qui sera ajouté et ce qui existe déjà.
function previewImport(cfg, imported) {
  const modes = imported.modes.map((m) => ({ id: m.id, name: m.name, duplicate: !!findModeDuplicate(cfg, m) }));
  const ledProfiles = imported.ledProfiles.map((p) => ({ id: p.id, name: p.name, duplicate: !!(cfg.ledProfiles || []).some((x) => x.id === p.id) }));
  return { modes, ledProfiles, duplicates: modes.filter((m) => m.duplicate).length + ledProfiles.filter((p) => p.duplicate).length };
}

const mergeById = (a = [], b = []) => { const out = copy(a); for (const x of b) { const i = out.findIndex((y) => y.id === x.id); if (i < 0) out.push(copy(x)); else out[i] = copy(x); } return out; };

// Applique l'import sur cfg. strategy : 'merge' (complète le doublon avec le fichier) ou 'replace' (le remplace entièrement).
// Les éléments sans doublon sont toujours ajoutés. Renvoie le détail pour l'interface.
function applyImport(cfg, imported, strategy) {
  if (!['merge', 'replace'].includes(strategy)) fail('Choix d\'import invalide.');
  cfg.modes ||= []; cfg.ledProfiles ||= [];
  const result = { added: 0, updated: 0, touchedModeIds: [], shortcutsCleared: [] };

  const taken = (sc, self) => [...cfg.modes, ...cfg.ledProfiles].some((x) => x !== self && x.shortcut && norm(x.shortcut) === norm(sc));
  const claimShortcut = (item, self) => {
    if (item.shortcut && taken(item.shortcut, self)) { result.shortcutsCleared.push(item.name); item.shortcut = ''; }
  };

  for (const m of imported.modes) {
    const existing = findModeDuplicate(cfg, m);
    if (!existing) {
      const created = copy(m); claimShortcut(created, null); cfg.modes.push(created);
      result.added++; result.touchedModeIds.push(created.id); continue;
    }
    const next = strategy === 'replace' ? { ...copy(m), id: existing.id } : {
      ...existing, ...copy(m), id: existing.id,
      fans: { ...(existing.fans || {}), ...copy(m.fans || {}) },
      rules: { ...(existing.rules || {}), ...copy(m.rules || {}) },
      curves: mergeById(existing.curves, m.curves),
      ruleDefinitions: mergeById(existing.ruleDefinitions, m.ruleDefinitions),
    };
    if (!next.ledProfile) delete next.ledProfile;
    claimShortcut(next, existing);
    cfg.modes[cfg.modes.indexOf(existing)] = next;
    result.updated++; result.touchedModeIds.push(existing.id);
  }

  for (const p of imported.ledProfiles) {
    const i = cfg.ledProfiles.findIndex((x) => x.id === p.id);
    if (i < 0) { const created = copy(p); claimShortcut(created, null); cfg.ledProfiles.push(created); result.added++; continue; }
    const existing = cfg.ledProfiles[i];
    const next = strategy === 'replace' ? copy(p) : { ...existing, ...copy(p), led: p.led ? copy(p.led) : existing.led };
    claimShortcut(next, existing);
    cfg.ledProfiles[i] = next; result.updated++;
  }
  return result;
}

module.exports = { FORMAT, VERSION, MAX_BYTES, ProfileFileError, exportProfiles, parseProfiles, previewImport, applyImport };
