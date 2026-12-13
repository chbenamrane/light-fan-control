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

function restoreMode(cfg, m) {
  const ids = new Set([...Object.keys(cfg.fans), ...Object.keys(m.fans || {})]);
  for (const id of ids) {
    const { mode = 'auto', pct, curveId, allowStop = false } = m.fans?.[id] || {};
    cfg.fans[id] = { ...cfg.fans[id], mode, pct, curveId, allowStop };
  }
  if (m.curves) cfg.curves = copy(m.curves);
  if (m.ruleDefinitions) cfg.rules = copy(m.ruleDefinitions);
  else for (const r of cfg.rules) if (m.rules && r.id in m.rules) r.enabled = m.rules[r.id];
  if (m.led?.kind !== 'keep' && m.led) cfg.led = {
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

module.exports = { copy, captureFans, initializeModes, saveActiveMode, restoreMode, recordLed, applyLed };
