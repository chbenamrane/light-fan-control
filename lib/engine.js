// Moteur : courbes de ventilation + règles "si... alors...".
// Priorité par ventilateur : sécurité > règle active > courbe / manuel / auto.

function sourceValue(source, snap) {
  const c = snap.cpu && snap.cpu.temp, g = snap.gpu && snap.gpu.temp;
  const vals = [c, g].filter((v) => v != null);
  if (source === 'cpu') return c ?? null;
  if (source === 'gpu') return g ?? null;
  if (!vals.length) return null;
  if (source === 'avg') return vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.max(...vals); // 'max' (le plus chaud des deux) et valeur par défaut
}

function curvePct(points, t) {
  const pts = [...points].sort((a, b) => a.t - b.t);
  if (!pts.length) return 0;
  if (t <= pts[0].t) return pts[0].p;
  if (t >= pts[pts.length - 1].t) return pts[pts.length - 1].p;
  for (let i = 1; i < pts.length; i++) {
    if (t <= pts[i].t) {
      const a = pts[i - 1], b = pts[i];
      return a.p + ((b.p - a.p) * (t - a.t)) / (b.t - a.t || 1);
    }
  }
  return pts[pts.length - 1].p;
}

function cmp(op, v, ref) {
  switch (op) {
    case '>': return v > ref; case '>=': return v >= ref;
    case '<': return v < ref; case '<=': return v <= ref;
    default: return false;
  }
}

class Engine {
  constructor({ store, hardware, rgb, onEvent }) {
    this.store = store; this.hw = hardware; this.rgb = rgb; this.onEvent = onEvent || (() => {});
    this.ruleState = new Map();   // ruleId -> bool (actif)
    this.lastSent = new Map();    // fanId -> { pct, at }
    this.overridden = new Set();
    this.curveState = new Map();  // fanId -> dernière valeur appliquée (hystérésis)
    this.safety = false;
    this.ident = new Map();       // fanId -> timestamp de fin (test « Identifier » : 100 %)
    this.status = { rules: {}, targets: {} };
  }

  tick(snap) {
    const cfg = this.store.get();
    const fanCfg = cfg.fans;
    const t = { cpu: snap.cpu.temp, gpu: snap.gpu.temp };
    const maxT = Math.max(t.cpu ?? -1, t.gpu ?? -1, ...snap.fans.map((f) => f.temp ?? -1));
    const hotspot = Math.max(snap.gpu.hotspot ?? -1, ...snap.fans.map((f) => f.hotspot ?? -1));

    // 1. sécurité thermique
    const st = cfg.settings;
    const wasSafety = this.safety;
    const margin = wasSafety ? 5 : 0;
    const hotspotLimit = Math.min(105, st.safetyTemp + 15);
    const hotspotAlert = hotspot >= hotspotLimit - margin;
    this.safety = !!st.safetyEnabled && (maxT >= st.safetyTemp - margin || hotspotAlert);
    if (this.safety !== wasSafety) this.onEvent({ type: this.safety ? 'warn' : 'info', msg: this.safety ? `Sécurité : ${(hotspotAlert ? hotspot : maxT).toFixed(0)}°C, ventilateurs à 100 %` : 'Sécurité levée, retour au fonctionnement normal' });

    // 2. règles actives (avec hystérésis de 2°)
    const wanted = new Map(); // fanId -> pct demandé par règle
    const ledActions = [];
    for (const r of cfg.rules) {
      if (!r.enabled) { this.ruleState.delete(r.id); continue; }
      const v = sourceValue(r.source, snap);
      if (v == null) continue;
      const was = this.ruleState.get(r.id) || false;
      const h = 2;
      let on;
      if (['>', '>='].includes(r.op)) on = was ? v >= r.value - h : cmp(r.op, v, r.value);
      else on = was ? v <= r.value + h : cmp(r.op, v, r.value);
      if (on !== was) this.onEvent({ type: 'info', msg: `Règle « ${r.name} » ${on ? 'déclenchée' : 'terminée'} (${v.toFixed(0)}°C)` });
      this.ruleState.set(r.id, on);
      this.status.rules[r.id] = on;
      for (const a of (on ? r.then : r.else) || []) {
        if (a.type === 'fan') for (const id of a.fanIds || []) wanted.set(id, a.pct);
        else if (a.type === 'led') ledActions.push({ key: `${r.id}:${on}`, ...a });
      }
    }

    // 3. ventilateurs
    for (const fan of snap.fans) {
      if (!fan.controllable) continue;
      const fc = fanCfg[fan.id] || { mode: 'auto' };
      let target = null; // null = laisser la carte gérer
      if (this.safety) target = 100;
      else if ((this.ident.get(fan.id) || 0) > Date.now()) target = 100;
      else if (fan.backend === 'ADLX' && !Number.isFinite(fan.temp)) target = null;
      else if (wanted.has(fan.id)) target = wanted.get(fan.id);
      else if (fc.mode === 'manual') target = fc.pct ?? 50;
      else if (fc.mode === 'curve') {
        const curve = cfg.curves.find((c) => c.id === fc.curveId && c.enabled);
        if (curve) {
          const v = sourceValue(curve.source, fan.isGpu ? { ...snap, gpu: { temp: fan.temp } } : snap);
          if (v != null) {
            const prev = this.curveState.get(fan.id);
            // hystérésis : on ne baisse que si la température a reculé de plus de X°
            let eff = v;
            if (prev && v < prev.v && prev.v - v < (curve.hysteresis || 0)) eff = prev.v; else this.curveState.set(fan.id, { v });
            target = curvePct(curve.points, eff);
          }
        }
      }
      this.status.targets[fan.id] = target;
      this._applyFan(fan, target);
    }

    // 4. LED pilotées par règles
    this._applyLed(ledActions);
  }

  // Plancher de sécurité : sans « autoriser l'arrêt », un ventilateur ne descend pas sous 20 %.
  clampPct(id, pct, fan = this.hw.state.fans.find((f) => f.id === id)) {
    const fc = this.store.get().fans[id] || {};
    const stoppable = fc.allowStop && fan?.canStop !== false;
    if (stoppable && !(pct > 0)) return 0;
    const floor = Math.max(fc.allowStop ? 0 : 20, fan?.min ?? 0);
    // Sous le minimum mécanique, une consigne proche de 0 doit arrêter le ventilateur
    // (sinon la courbe « 1 % → 0 % » reste bloquée au minimum puis saute à 0).
    if (stoppable && Number.isFinite(pct) && pct < floor / 2) return 0;
    return Math.min(100, Math.max(floor, Number.isFinite(pct) ? pct : 50));
  }

  _applyFan(fan, target) {
    const last = this.lastSent.get(fan.id);
    if (target == null) {
      if (this.overridden.has(fan.id) || (fan.backend === 'ADLX' && fan.mode === 'Software')) {
        this.hw.autoFan(fan.id);
        this.overridden.delete(fan.id);
      }
      this.lastSent.delete(fan.id);
      return;
    }
    target = Math.round(this.clampPct(fan.id, target, fan));
    const now = Date.now();
    if (last && Math.abs(last.pct - target) < 2 && now - last.at < 10000) return;
    this.hw.setFan(fan.id, target);
    this.overridden.add(fan.id);
    this.lastSent.set(fan.id, { pct: target, at: now });
  }

  _applyLed(actions) {
    if (!actions.length) { this._lastLed = null; return; }
    if (this._ledPending || !this.rgb.devices.length) return;
    const key = JSON.stringify([this.rgb.revision, actions]);
    if (this._lastLed === key) return;
    this._ledPending = Promise.resolve().then(async () => {
      for (const a of actions) {
        const targets = a.targets?.length ? a.targets : this.rgb.devices.map((d) => ({ deviceId: d.deviceId }));
        const result = a.off ? await this.rgb.off(targets) : await this.rgb.setColor(targets, a.color, a.brightness ?? 1);
        if (result?.errors.length) this.onEvent({ type: 'warn', msg: result.errors.join(' · ') });
      }
      this._lastLed = key;
    }).catch((error) => this.onEvent({ type: 'warn', msg: error.message })).finally(() => { this._ledPending = null; });
  }

  invalidateLed() { this._lastLed = null; }

  // Réinitialise le suivi quand l'utilisateur change quelque chose.
  invalidate(fanId) { if (fanId) { this.lastSent.delete(fanId); this.curveState.delete(fanId); } else { this.lastSent.clear(); this.curveState.clear(); this.invalidateLed(); } }
}

module.exports = { Engine, curvePct, sourceValue };
