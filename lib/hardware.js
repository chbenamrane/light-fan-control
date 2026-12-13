// Gestion du helper capteurs/ventilateurs + mode simulation.
const { spawn } = require('child_process');
const path = require('path');
const EventEmitter = require('events');

function niceName(n, hw) {
  const m = /^Fan #(\d+)$/i.exec(n);
  if (m && /nuvoton|ite|fintek|super/i.test(hw)) return `Ventilateur carte mère #${m[1]}`;
  if (/^GPU Fan$/i.test(n)) return 'Ventilateur GPU';
  return n;
}

// Température de référence du GPU = cœur / « edge ». Jamais le hot spot (jonction), la mémoire,
// les VRM ni la charge : ces capteurs ne représentent pas la température qui pilote la courbe.
const GPU_NOT_CORE = /hot ?spot|junction|memory|mem\b|vram|hbm|vr ?(soc|mem)|vrm|soc|intake|exhaust|board|liquid|load|usage/i;
function pickGpuCore(list) {
  const ok = list.filter((r) => r.t === 'Temperature' && r.v != null && !GPU_NOT_CORE.test(r.n));
  return ok.find((r) => /core|edge/i.test(r.n)) || ok.find((r) => /^gpu( temperature)?$/i.test(r.n.trim())) || ok[0] || null;
}

class Hardware extends EventEmitter {
  constructor({ resourcesDir, mock }) {
    super();
    this.resourcesDir = resourcesDir;
    this.forceMock = !!mock;
    this.mock = false;
    this.proc = null;
    this.state = { cpu: {}, gpu: {}, fans: [], hardware: [], sensors: [] };
    this.admin = false;
    this.lastError = null;
    this.timer = null;
    this.manual = new Map(); // id -> pct (état en mode simulation)
  }

  start() {
    if (this.forceMock) return this._startMock('Mode simulation demandé');
    const script = path.join(this.resourcesDir, 'helper', 'hw.ps1');
    const lib = path.join(this.resourcesDir, 'vendor', 'lhm');
    this.proc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Lib', lib], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = '';
    this.proc.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line) this._onLine(line);
      }
    });
    this.proc.stderr.on('data', (d) => { this.lastError = d.toString().slice(0, 400); });
    this.proc.on('error', (e) => { if (!this.stopping && !this.mock) this._startMock(e.message); });
    this.proc.on('exit', (code) => {
      this.proc = null;
      if (!this.stopping && !this.mock) this._startMock(this.lastError || `Le lecteur de capteurs s'est arrêté (code ${code}). Lancez l'application en administrateur.`);
    });
    this.watchdog = setTimeout(() => { if (!this.admin && !this.mock) this._startMock('Aucune donnée reçue des capteurs'); }, 20000);
  }

  _onLine(line) {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.t === 'hello') { this.state.hardware = m.hardware; this.admin = true; this.emit('hello', m); }
    else if (m.t === 'snap') {
      if (m.hardware) this.state.hardware = m.hardware;
      this._ingest(m.s);
    }
    else if (m.t === 'error') { this.lastError = m.message; }
    else if (m.t === 'warn' && this.lastWarning !== m.message) {
      this.lastWarning = m.message;
      this.emit('warning', m.message);
    }
  }

  _startMock(reason) {
    this.mock = true; this.mockReason = reason;
    if (this.proc) { try { this.proc.kill(); } catch {} }
    this.t0 = Date.now();
    this.state.hardware = [
      { name: 'Simulation CPU', type: 'Cpu' }, { name: 'Simulation GPU', type: 'GpuAmd' }, { name: 'Simulation carte mère', type: 'Motherboard' },
    ];
    this.timer = setInterval(() => this._ingest(this._mockRows()), 1000);
    this._ingest(this._mockRows());
    this.emit('hello', { hardware: this.state.hardware, mock: true });
  }

  _mockRows() {
    const t = (Date.now() - this.t0) / 1000;
    const cpu = 38 + 22 * (0.5 + 0.5 * Math.sin(t / 14)) + Math.random() * 2;
    const gpu = 36 + 28 * (0.5 + 0.5 * Math.sin(t / 19 + 1)) + Math.random() * 2;
    const rows = [
      { i: '/mock/cpu/temp/pkg', n: 'CPU Package', h: 'Simulation CPU', ht: 'Cpu', t: 'Temperature', v: +cpu.toFixed(1) },
      { i: '/mock/cpu/load/total', n: 'CPU Total', h: 'Simulation CPU', ht: 'Cpu', t: 'Load', v: Math.round(cpu - 20) },
      { i: '/mock/cpu/power/pkg', n: 'CPU Package', h: 'Simulation CPU', ht: 'Cpu', t: 'Power', v: Math.round(cpu * 1.6) },
      { i: '/mock/gpu/temp/core', n: 'GPU Core', h: 'Simulation GPU', ht: 'GpuAmd', t: 'Temperature', v: +gpu.toFixed(1) },
      { i: '/mock/gpu/temp/hot', n: 'GPU Hot Spot', h: 'Simulation GPU', ht: 'GpuAmd', t: 'Temperature', v: +(gpu + 9).toFixed(1) },
      { i: '/mock/gpu/load/core', n: 'GPU Core', h: 'Simulation GPU', ht: 'GpuAmd', t: 'Load', v: Math.round(gpu - 15) },
      { i: '/mock/gpu/power/pkg', n: 'GPU Package', h: 'Simulation GPU', ht: 'GpuAmd', t: 'Power', v: Math.round(gpu * 3.2) },
    ];
    const fans = [['cpu', 'CPU Fan', 2000], ['sys1', 'Boîtier avant', 1400], ['sys2', 'Boîtier arrière', 1400], ['gpu', 'GPU Fan', 2800]];
    for (const [k, name, max] of fans) {
      const isGpu = k === 'gpu';
      const root = isGpu ? '/mock/gpu' : '/mock/mb';
      const h = isGpu ? 'Simulation GPU' : 'Simulation carte mère';
      const ht = isGpu ? 'GpuAmd' : 'Motherboard';
      const id = `${root}/control/${k}`;
      const pct = this.manual.has(id) ? this.manual.get(id) : 35;
      rows.push({ i: id, n: `${name} (contrôle)`, h, ht, t: 'Control', v: pct, m: this.manual.has(id) ? 'Software' : 'Default', ctl: true,
        ...(isGpu ? { backend: 'ADLX', min: 20, canStop: true, temp: gpu, hotspot: gpu + 9 } : {}) });
      rows.push({ i: `${root}/fan/${k}`, n: name, h, ht, t: 'Fan', v: Math.round(max * pct / 100) });
    }
    return rows;
  }

  _ingest(rows) {
    this.state.sensors = rows;
    const temps = rows.filter((r) => r.t === 'Temperature' && r.v != null);
    const isCpu = (r) => /^Cpu/i.test(r.ht);
    const isGpu = (r) => /^Gpu/i.test(r.ht);
    const pick = (list, prefs) => { for (const p of prefs) { const f = list.find((r) => p.test(r.n)); if (f) return f; } return list[0]; };
    const cpuT = pick(temps.filter(isCpu), [/package/i, /core max/i, /tctl|tdie/i, /cpu/i]);
    const gpuTemps = temps.filter(isGpu);
    const gpuT = pickGpuCore(gpuTemps);
    const sameGpu = (r) => gpuT && (gpuT.hid ? r.hid === gpuT.hid : r.h === gpuT.h);
    const find = (type, hwTest, re) => rows.find((r) => r.t === type && hwTest(r) && re.test(r.n));
    this.state.cpu = {
      name: cpuT ? cpuT.h : null, temp: cpuT ? cpuT.v : null,
      load: (find('Load', isCpu, /total/i) || {}).v ?? null,
      power: (find('Power', isCpu, /package/i) || {}).v ?? null,
    };
    this.state.gpu = {
      name: gpuT ? gpuT.h : null, temp: gpuT ? gpuT.v : null,
      hotspot: (find('Temperature', sameGpu, /hot ?spot|junction/i) || {}).v ?? null,
      load: (find('Load', sameGpu, /core/i) || {}).v ?? null,
      power: (find('Power', sameGpu, /package|board|total/i) || {}).v ?? null,
    };
    this.state.fans = this._buildFans(rows, gpuTemps);
    // Même valeur pour le repère de la courbe et pour le moteur : la température du ventilateur GPU (ADLX) si elle existe.
    const gf = this.state.fans.find((f) => f.isGpu && f.backend === 'ADLX' && Number.isFinite(f.temp));
    if (gf) this.state.gpu.temp = gf.temp;
    this.emit('snapshot', this.snapshot());
  }

  // Associe chaque contrôle (%) à son capteur de vitesse (RPM) quand c'est possible.
  _buildFans(rows, gpuTemps = []) {
    const ctls = rows.filter((r) => r.t === 'Control' && r.ctl);
    const rpms = rows.filter((r) => r.t === 'Fan');
    const num = (s) => { const m = /#?\s*(\d+)\s*(\)|$)/.exec(s); return m ? m[1] : null; };
    const used = new Set();
    const out = [];
    for (const c of ctls) {
      const key = (r) => r.hid || r.h;
      const sameHw = rpms.filter((r) => key(r) === key(c) && !used.has(r.i));
      const base = c.n.replace(/\(contrôle\)/i, '').replace(/control/i, 'fan').trim().toLowerCase();
      const rpm = sameHw.find((r) => r.i === c.rpmId) || sameHw.find((r) => r.n.toLowerCase() === base) || sameHw.find((r) => num(r.n) && num(r.n) === num(c.n)) ||
        (sameHw.length === 1 ? sameHw[0] : null) || sameHw.find((r) => /gpu/i.test(c.n) && /gpu/i.test(r.n));
      if (rpm) used.add(rpm.i);
      const isGpu = /^Gpu/i.test(c.ht);
      const ownTemps = isGpu ? gpuTemps.filter((r) => key(r) === key(c)) : [];
      out.push({ id: c.i, name: niceName(c.n.replace(/\(contrôle\)/i, '').trim(), c.h), hw: c.h, pct: c.v, mode: c.m || 'Default', rpm: rpm ? rpm.v : null, rpmId: rpm ? rpm.i : null, controllable: true,
        isGpu, backend: c.backend, min: c.min, canStop: c.canStop,
        temp: c.temp ?? pickGpuCore(ownTemps)?.v,
        hotspot: c.hotspot ?? ownTemps.find((r) => /hot ?spot|junction/i.test(r.n))?.v });
    }
    for (const r of rpms) if (!used.has(r.i)) out.push({ id: r.i, name: niceName(r.n, r.h), hw: r.h, pct: null, mode: 'ReadOnly', rpm: r.v, rpmId: r.i, controllable: false });
    return out;
  }

  snapshot() {
    return { ...this.state, sensors: undefined, mock: this.mock, mockReason: this.mockReason, admin: this.admin, ts: Date.now() };
  }

  send(msg) { if (this.proc && this.proc.stdin.writable) this.proc.stdin.write(JSON.stringify(msg) + '\n'); }

  setFan(id, pct) {
    pct = Math.max(0, Math.min(100, Math.round(pct)));
    if (this.mock) { this.manual.set(id, pct); return; }
    this.send({ cmd: 'setFan', id, pct });
  }
  autoFan(id) { if (this.mock) { this.manual.delete(id); return; } this.send({ cmd: 'auto', id }); }
  autoAll() { if (this.mock) { this.manual.clear(); return; } this.send({ cmd: 'autoAll' }); }

  stop() {
    this.stopping = true;
    clearInterval(this.timer); clearTimeout(this.watchdog);
    if (this.proc) {
      // A closed stdin also requests orderly restoration if the parent exits.
      if (this.proc.stdin.writable) this.proc.stdin.end(JSON.stringify({ cmd: 'quit' }) + '\n');
    }
  }
}

module.exports = { Hardware };
