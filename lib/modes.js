const { resolveEffect } = require('./rgb');

// Copies indépendantes : les changements d'un mode ne modifient pas les autres.
const copy = (value) => JSON.parse(JSON.stringify(value));

function captureFans(cfg, fans) {
  const ids = new Set([...Object.keys(cfg.fans), ...fans.filter((f) => f.controllable).map((f) => f.id)]);
  return Object.fromEntries([...ids].map((id) => {
    const { mode = 'auto', pct, curveId, allowStop = false } = cfg.fans[id] || {};
    return [id, { mode, pct, curveId, allowStop }];
  }));
}

function initializeModes(cfg) {
  for (const m of cfg.modes) {
    m.curves ??= copy(cfg.curves);
    m.ruleDefinitions ??= cfg.rules.map((r) => ({ ...copy(r), enabled: m.rules?.[r.id] ?? r.enabled }));
  }
}

function saveActiveMode(cfg, fans, sections) {
  const m = cfg.modes.find((x) => x.id === cfg.activeMode);
  if (!m) return;
  if (sections.includes('fans')) m.fans = captureFans(cfg, fans);
  if (sections.includes('curves')) m.curves = copy(cfg.curves);
  if (sections.includes('rules')) {
    m.ruleDefinitions = copy(cfg.rules);
    m.rules = Object.fromEntries(cfg.rules.map((r) => [r.id, !!r.enabled]));
  }
  if (sections.includes('led')) m.led = copy(cfg.led);
}

// --- Profils de lighting (3 emplacements librement configurables) ---
const PROFILE_COUNT = 3;
function ensureProfiles(cfg) {
  if (!Array.isArray(cfg.ledProfiles)) cfg.ledProfiles = [];
  for (let i = 0; i < PROFILE_COUNT; i++) {
    const id = 'p' + (i + 1);
    if (!cfg.ledProfiles.some((p) => p.id === id)) cfg.ledProfiles.push({ id, name: 'Profil ' + (i + 1), shortcut: '', led: i === 0 ? copy(cfg.led) : null });
  }
  cfg.ledProfiles = cfg.ledProfiles.filter((p) => /^p[1-3]$/.test(p.id)).sort((a, b) => a.id.localeCompare(b.id));
  if (!cfg.ledProfiles.some((p) => p.id === cfg.activeLedProfile)) cfg.activeLedProfile = 'p1';
}

// Après une modification LED : le profil actif et le mode actif mémorisent l'état.
function syncProfile(cfg) {
  ensureProfiles(cfg);
  const p = cfg.ledProfiles.find((x) => x.id === cfg.activeLedProfile);
  p.led = copy(cfg.led);
  const m = cfg.modes.find((x) => x.id === cfg.activeMode);
  if (m) m.ledProfile = p.id;
}

// Bascule vers un profil : renvoie le profil, ou null s'il n'existe pas.
function selectProfile(cfg, id) {
  ensureProfiles(cfg);
  const p = cfg.ledProfiles.find((x) => x.id === id);
  if (!p) return null;
  if (!p.led) p.led = copy(cfg.led);
  cfg.led = copy(p.led);
  cfg.activeLedProfile = p.id;
  const m = cfg.modes.find((x) => x.id === cfg.activeMode);
  if (m) { m.ledProfile = p.id; m.led = copy(cfg.led); }
  return p;
}

// Éclairage à appliquer pour un mode : son profil mémorisé, sinon son réglage LED d'origine.
function modeLed(cfg, m) {
  const p = m.ledProfile && cfg.ledProfiles?.find((x) => x.id === m.ledProfile);
  return p?.led || m.led;
}

function restoreMode(cfg, m) {
  const ids = new Set([...Object.keys(cfg.fans), ...Object.keys(m.fans || {})]);
  for (const id of ids) {
    const { mode = 'auto', pct, curveId, allowStop = false } = m.fans?.[id] || {};
    cfg.fans[id] = { ...cfg.fans[id], mode, pct, curveId, allowStop };
  }
  if (m.curves) cfg.curves = copy(m.curves);
  if (m.ruleDefinitions) cfg.rules = copy(m.ruleDefinitions);
  else for (const r of cfg.rules) if (m.rules && r.id in m.rules) r.enabled = m.rules[r.id];
  const profile = m.ledProfile && cfg.ledProfiles?.find((x) => x.id === m.ledProfile);
  if (profile) {
    cfg.activeLedProfile = profile.id;
    if (profile.led) cfg.led = copy(profile.led);
  } else if (m.led?.kind !== 'keep' && m.led) cfg.led = {
    color: copy(cfg.led.color), brightness: cfg.led.brightness, ...copy(m.led),
  };
  cfg.activeMode = m.id;
}

// Mémorise les couleurs par LED et les effets par périphérique, sans journal infini.
function recordLed(cfg, devices, { targets, kind, color, brightness = 1, mode, speed }) {
  const previous = cfg.led;
  const led = previous.kind === 'custom' ? copy(previous) : {
    ...copy(previous), kind: 'custom', base: { ...copy(previous), kind: previous.kind || 'keep' }, devices: {},
  };
  for (const t of targets || devices.map((d) => ({ deviceId: d.deviceId }))) {
    const d = devices.find((x) => t.deviceKey ? x.key === t.deviceKey : x.deviceId === t.deviceId);
    if (!d || (kind === 'effect' && !resolveEffect(d, mode))) continue;
    const state = led.devices[d.key || d.deviceId] ||= { colors: {}, deviceKey: d.key };
    if (kind === 'effect') { state.mode = mode; state.speed = speed; state.effectLedIds = t.ledIds; }
    else {
      delete state.mode; delete state.speed; delete state.effectLedIds;
      const ids = t.ledIds ?? d.leds.map((_, i) => i);
      for (const id of ids) state.colors[id] = { color: copy(kind === 'off' ? { r: 0, g: 0, b: 0 } : color), brightness };
    }
  }
  if (kind === 'color') { led.color = copy(color); led.brightness = brightness; }
  cfg.led = led;
}

async function applyLed(rgb, led) {
  if (!led || led.kind === 'keep') return;
  const all = rgb.devices.map((d) => ({ deviceId: d.deviceId }));
  if (led.kind === 'off') return rgb.off();
  if (led.kind === 'color') return rgb.setColor(all, led.color, led.brightness ?? 1);
  if (led.kind !== 'custom') return;
  await applyLed(rgb, led.base);
  for (const [id, state] of Object.entries(led.devices || {})) {
    const device = rgb.devices.find((d) => state.deviceKey ? d.key === state.deviceKey : d.deviceId === +id);
    if (!device) continue;
    const target = { deviceId: device.deviceId };
    if (device.key) target.deviceKey = device.key;
    const groups = new Map();
    for (const [index, value] of Object.entries(state.colors)) {
      const key = JSON.stringify(value);
      if (!groups.has(key)) groups.set(key, { ...value, ledIds: [] });
      groups.get(key).ledIds.push(+index);
    }
    for (const v of groups.values()) await rgb.setColor([{ ...target, ledIds: v.ledIds }], v.color, v.brightness);
    if (state.mode) await rgb.setMode([state.effectLedIds ? { ...target, ledIds: state.effectLedIds } : target], state.mode, state.speed);
  }
}

module.exports = { ensureProfiles, syncProfile, selectProfile, modeLed, copy, captureFans, initializeModes, saveActiveMode, restoreMode, recordLed, applyLed };
