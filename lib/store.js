// Configuration persistante (JSON dans userData).
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  settings: { autostart: false, startMinimized: true, closeToTray: true, safetyTemp: 88, safetyEnabled: true, notificationsEnabled: false },
  // fans : { [fanId]: { mode: 'auto'|'manual'|'curve', pct, curveId, label } }
  fans: {},
  curves: [
    {
      id: 'silencieux', name: 'Silencieux', source: 'max', enabled: true, hysteresis: 2,
      points: [{ t: 30, p: 0 }, { t: 50, p: 0 }, { t: 60, p: 40 }, { t: 75, p: 70 }, { t: 85, p: 100 }],
    },
    {
      id: 'equilibre', name: 'Équilibré', source: 'max', enabled: true, hysteresis: 2,
      points: [{ t: 30, p: 25 }, { t: 50, p: 40 }, { t: 65, p: 65 }, { t: 80, p: 100 }],
    },
  ],
  // règle : si <source> <op> <valeur> alors <actions> sinon <actions sinon>
  rules: [],
  groups: [], // groupes de ventilateurs : { id, name, members:[fanId...] }
  // modes : { id, name, shortcut, fans:{id:{mode,pct,curveId}}, rules:{id:bool}, led:{kind:'keep'|'color'|'off',color,brightness} }
  modes: [],
  activeMode: null,
  led: { color: { r: 0, g: 140, b: 255 }, brightness: 1 },
  ledCalibration: {},
};

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    this.data = JSON.parse(JSON.stringify(DEFAULTS));
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const k of Object.keys(saved)) {
        this.data[k] = (typeof saved[k] === 'object' && !Array.isArray(saved[k]) && saved[k] !== null)
          ? { ...this.data[k], ...saved[k] } : saved[k];
      }
    } catch { /* première exécution */ }
  }
  get() { return this.data; }
  patch(partial) { Object.assign(this.data, partial); this.save(); return this.data; }
  save() {
    clearTimeout(this._t);
    this._t = setTimeout(() => {
      try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch (e) { console.error('save', e); }
    }, 300);
  }
  flush() { clearTimeout(this._t); try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch (e) { console.error('save', e); } }
}

module.exports = { Store, DEFAULTS };
