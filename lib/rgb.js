const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const { Client } = require('openrgb-sdk');

const PORT = 6742;
const UPDATE_MODE = 1101;
const BLACK = { red: 0, green: 0, blue: 0 };
const CHANNELS = ['red', 'green', 'blue'];
const ORDERS = ['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'];
const EFFECTS = [
  { name: 'Breathing', label: 'Respiration', aliases: ['breathing', 'pulse', 'breath'] },
  { name: 'Flash', label: 'Clignotement', aliases: ['flash', 'flashing', 'strobe', 'blink'] },
  { name: 'Color Cycle', label: 'Cycle multicolore', aliases: ['color cycle', 'spectrum cycle', 'rainbow cycle', 'cycling'] },
  { name: 'Rainbow', label: 'Arc-en-ciel', aliases: ['rainbow'], fallback: ['color cycle', 'spectrum cycle', 'rainbow cycle'] },
  { name: 'Wave', label: 'Vague', aliases: ['wave', 'rainbow wave'] },
];
const normalize = (s) => String(s || '').trim().toLowerCase().replace(/[-_\s]+/g, ' ');
const fixed = (m) => /^(direct|custom|static|solid|steady|off)$/i.test(m.name);
const clamp = (n, min, max, fallback) => Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
const byte = (n) => Math.round(clamp(n, 0, 255, 0));
const includes = (mode, flag) => mode?.flagList?.includes(flag);
const equal = (a, b) => a.red === b.red && a.green === b.green && a.blue === b.blue;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveEffect(device, name) {
  const key = normalize(name);
  const effect = EFFECTS.find((e) => e.aliases.includes(key));
  const names = effect ? [...effect.aliases, ...(effect.fallback || [])] : [key];
  const exact = device.modes.find((m) => normalize(m.name) === key);
  if (exact) return exact;
  for (const alias of names) {
    const mode = device.modes.find((m) => normalize(m.name) === alias);
    if (mode) return mode;
  }
}

function commonEffects(devices) {
  if (!devices.length) return [];
  const candidates = new Map(EFFECTS.map((effect) => [effect.name, effect.label]));
  for (const device of devices) {
    for (const m of device.modes) {
      if (!fixed(m) && !EFFECTS.some((e) => e.aliases.includes(normalize(m.name)))) candidates.set(m.name, m.name);
    }
  }
  return [...candidates].flatMap(([name, label]) => {
    const modes = devices.map((d) => resolveEffect(d, name));
    return modes.every(Boolean) ? [{ name, label, speed: modes.some((m) => includes(m, 'speed') && m.speedMin !== m.speedMax) }] : [];
  });
}

function calibration(value = {}) {
  return {
    order: ORDERS.includes(value.order) ? value.order : 'RGB',
    gains: CHANNELS.map((_, i) => clamp(value.gains?.[i], 0, 2, 1)),
  };
}

function encodeColor(c, adjustment) {
  const { order, gains } = adjustment;
  const values = CHANNELS.map((channel, i) => byte(c[channel] * gains[i]));
  return Object.fromEntries(CHANNELS.map((channel, i) => [channel, values['RGB'.indexOf(order[i])]]));
}

function decodeColor(c, adjustment) {
  const { order, gains } = adjustment;
  return Object.fromEntries(CHANNELS.map((channel, i) => [channel, byte(c[CHANNELS[order.indexOf('RGB'[i])]] / gains[i])]));
}

function modeColor(device, mode, color, index) {
  // On the B760M Pro RS, OpenRGB clears the firmware's red/green swap in
  // Direct mode. The PCB zone still uses its configured channel ordering.
  const pcb = device.directSwap;
  if (pcb && mode?.name === 'Direct' && index >= pcb.start && index < pcb.start + pcb.ledsCount) {
    return { red: color.green, green: color.red, blue: color.blue };
  }
  return color;
}

function portOpen() {
  return new Promise((resolve) => {
    const socket = net.connect(PORT, '127.0.0.1');
    socket.setTimeout(1000);
    const done = (open) => { socket.destroy(); resolve(open); };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

// openrgb-sdk 0.6 ignores numeric overrides of 0 and reads the controller again
// for each mode update. Use the mode already advertised by the server and write
// the SDK's UPDATE_MODE packet, including valid zero values.
function modePacket(mode, protocol) {
  const name = Buffer.from(mode.name + '\0', 'utf8');
  const hasBrightness = protocol >= 3;
  const fields = [mode.value, mode.flags, mode.speedMin, mode.speedMax];
  if (hasBrightness) fields.push(mode.brightnessMin, mode.brightnessMax);
  fields.push(mode.colorMin, mode.colorMax, mode.speed);
  if (hasBrightness) fields.push(mode.brightness);
  fields.push(mode.direction, mode.colorMode);
  const colors = mode.colors || [];
  const packet = Buffer.alloc(12 + name.length + fields.length * 4 + colors.length * 4);
  packet.writeUInt32LE(packet.length);
  packet.writeUInt32LE(mode.id, 4);
  packet.writeUInt16LE(name.length, 8);
  name.copy(packet, 10);
  let offset = 10 + name.length;
  for (const value of fields) { packet.writeUInt32LE(value >>> 0, offset); offset += 4; }
  packet.writeUInt16LE(colors.length, offset);
  offset += 2;
  for (const c of colors) {
    packet[offset] = c.red;
    packet[offset + 1] = c.green;
    packet[offset + 2] = c.blue;
    offset += 4;
  }
  return packet;
}

class Rgb {
  constructor({ resourcesDir, mock, getCalibration = () => ({}) }) {
    this.resourcesDir = resourcesDir;
    this.mock = !!mock;
    this.getCalibration = getCalibration;
    this.devices = [];
    this.status = { ok: false, message: 'Non démarré' };
    this.queue = Promise.resolve();
    this.revision = 0;
  }

  _enqueue(fn) {
    const result = this.queue.then(fn);
    this.queue = result.catch(() => {});
    return result;
  }

  async start() {
    return this._enqueue(async () => {
      if (this.mock) {
        this._mockStart();
        return this.status;
      }
      try {
        if (!(await portOpen())) {
          const exe = path.join(this.resourcesDir, 'vendor', 'openrgb', 'OpenRGB.exe');
          if (!fs.existsSync(exe)) throw new Error('OpenRGB.exe introuvable');
          this.proc = spawn(exe, ['--server', '--startminimized', '--noautoconnect'], { cwd: path.dirname(exe), windowsHide: true, stdio: 'ignore' });
          let spawnError;
          this.proc.on('error', (e) => { spawnError = e; });
          this.proc.once('exit', () => { this.proc = null; });
          for (let i = 0; i < 40 && !this.stopped && !spawnError && this.proc && !(await portOpen()); i++) await wait(500);
          if (spawnError) throw spawnError;
        }
        if (this.stopped) return this.status;
        await this._connect();
        await this._refresh();
        this._watch();
      } catch (e) { this._error(e); }
      return this.status;
    });
  }

  async _connect() {
    if (this.client?.isConnected && this.status.ok) return;
    this.client?.disconnect();
    const client = new Client('Light/Fan Control', PORT, '127.0.0.1', { forceProtocolVersion: 4 });
    this.client = client;
    client.on('error', (e) => { if (this.client === client && !this.stopped) this._error(e); });
    client.on('disconnect', () => {
      if (this.client === client && !this.stopped) this._error(new Error('Connexion à OpenRGB interrompue'));
    });
    client.on('deviceListUpdated', () => {
      if (this.client === client && !this.scanning && !this.stopped) this._watch();
    });
    await client.connect(5000);
  }

  _error(error) {
    this.status = { ok: false, message: error.message };
    this.onChange?.();
  }

  _watch() {
    clearTimeout(this.watchTimer);
    let tries = 0;
    const tick = () => this._enqueue(async () => {
      if (this.stopped || !this.status.ok) return;
      try {
        const count = await this._request(() => this.client.getControllerCount());
        if (count !== this.devices.length) {
          await this._refresh();
          this.onChange?.();
        }
        if (++tries < 25) this.watchTimer = setTimeout(tick, 1500);
      } catch (e) { this._error(e); }
    });
    this.watchTimer = setTimeout(tick, 1500);
    this.watchTimer.unref?.();
  }

  async _request(read) {
    let timeout;
    try {
      return await Promise.race([read(), new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('OpenRGB ne répond pas')), 7000);
      })]);
    } catch (e) {
      this.client?.disconnect();
      throw e;
    } finally { clearTimeout(timeout); }
  }

  _mockStart() {
    const display = (deviceId, name, vendor, type, zones, effects) => {
      const modes = [{ id: 0, name: 'Direct', colorMode: 1 }, { id: 1, name: 'Static', colorMode: 1 },
        ...effects.map((effect, i) => ({ id: i + 2, name: effect, colorMode: 1, flagList: ['speed'], speedMin: 0, speedMax: 6 }))];
      const leds = zones.flatMap((z) => Array.from({ length: z.ledsCount }, (_, i) => ({ name: z.name + ' ' + (i + 1) })));
      return { deviceId, name, vendor, type, zones, modes, activeMode: 0, leds, colors: leds.map(() => ({ red: 0, green: 120, blue: 255 })) };
    };
    this._load([
      display(0, 'Simulation carte mère', 'ASRock', 0, [{ id: 0, name: 'RGB Header 1', ledsCount: 3 }, { id: 1, name: 'PCB', ledsCount: 3 }], ['Breathing', 'Rainbow', 'Strobe', 'Spectrum Cycle', 'Wave']),
      display(1, 'Simulation Radeon', 'Gigabyte', 2, [{ id: 0, name: 'Ventilateurs', ledsCount: 3 }, { id: 1, name: 'Logo', ledsCount: 1 }], ['Pulse', 'Color Cycle', 'Flash', 'Wave']),
    ]);
    this.status = { ok: true, message: 'Simulation (2 périphériques)' };
  }

  _load(devices) {
    this.devices = devices.map((d) => {
      const key = JSON.stringify([d.vendor, d.name, d.serial || d.location || '']);
      let start = 0;
      const zones = (d.zones.length ? d.zones : [{ id: 0, name: 'LED', ledsCount: d.leds.length }]).map((z) => {
        const result = { id: z.id, name: z.name, ledsCount: z.ledsCount, start };
        start += z.ledsCount;
        return result;
      });
      const device = { deviceId: d.deviceId, key, name: d.name, vendor: d.vendor, type: d.type, description: d.description,
        activeMode: d.activeMode, modes: d.modes, zones, leds: d.leds };
      if (d.description === 'ASRock Polychrome USB Device' && d.name === 'ASRock B760M Pro RS') {
        device.directSwap = zones.find((z) => z.name === 'PCB');
      }
      device.adjustments = this._adjustments(device);
      device.rawColors = d.leds.map((_, i) => d.colors?.[i] || BLACK);
      const active = device.modes.find((m) => m.id === device.activeMode);
      device.colors = device.rawColors.map((c, i) => decodeColor(modeColor(device, active, c, i), device.adjustments[i]));
      return device;
    });
    this.revision++;
  }

  _adjustments(device) {
    const saved = this.getCalibration()?.[device.key] || {};
    const adjustments = device.leds.map(() => calibration());
    for (const z of device.zones) adjustments.fill(calibration(saved[z.name]), z.start, z.start + z.ledsCount);
    return adjustments;
  }

  async _refresh() {
    this._load(await this._request(() => this.client.getAllControllerData()));
    this.status = { ok: true, message: `${this.devices.length} périphérique(s) RGB` };
  }

  rescan() {
    return this._enqueue(async () => {
      if (this.mock) return this.list();
      this.scanning = true;
      try {
        await this._connect();
        this.client.requestRescan();
        await wait(1500);
        await this._refresh();
        this._watch();
      } catch (e) { this._error(e); }
      finally { this.scanning = false; }
      return this.list();
    });
  }

  list() {
    // Renderer only needs mode names and the effective speed ranges.
    const devices = this.devices.map(({ adjustments, directSwap, rawColors, ...d }) => ({
      ...d, modes: d.modes.map(({ id, name }) => ({ id, name })),
      effects: commonEffects([d]),
    }));
    return { status: this.status, devices };
  }

  _device(target) {
    return this.devices.find((d) => target.deviceKey ? d.key === target.deviceKey : d.deviceId === target.deviceId);
  }

  _run(targets, fn) {
    return this._enqueue(async () => {
      const result = { applied: [], errors: [] };
      if (!this.status.ok) return { ...result, errors: [this.status.message] };
      for (const target of targets || this.devices.map((d) => ({ deviceId: d.deviceId }))) {
        const device = this._device(target);
        if (!device) { result.errors.push('Périphérique RGB déconnecté'); continue; }
        try { fn(device, target); result.applied.push(device.deviceId); }
        catch (e) { result.errors.push(`${device.name} — ${e.message}`); }
      }
      return result;
    });
  }

  _setMode(device, mode) {
    if (!this.mock) this.client.sendMessage(UPDATE_MODE, modePacket(mode, this.client.protocolVersion), device.deviceId);
    device.activeMode = mode.id;
  }

  _writeColors(device, colors, mode) {
    const next = mode || device.modes.find((m) => m.id === device.activeMode);
    const raw = colors.map((c, i) => modeColor(device, next, encodeColor(c, device.adjustments[i]), i));
    if (raw.some((c, i) => !equal(c, device.rawColors[i]))) {
      if (!this.mock) this.client.updateLeds(device.deviceId, raw);
      device.rawColors = raw;
    }
    if (mode) this._setMode(device, mode);
    device.colors = colors;
  }

  setColor(targets, color, brightness = 1) {
    const level = clamp(brightness, 0, 1, 1);
    const picked = { red: byte(color.r * level), green: byte(color.g * level), blue: byte(color.b * level) };
    return this._run(targets, (d, t) => {
      const ids = t.ledIds ?? d.leds.map((_, i) => i);
      if (!ids.length) throw new Error('Aucune LED sélectionnée');
      const colors = d.colors.slice();
      for (const i of ids) if (Number.isInteger(i) && i >= 0 && i < colors.length) colors[i] = picked;
      this._setFixed(d, colors);
    });
  }

  _setFixed(d, colors) {
    const direct = d.modes.find((m) => /^(direct|custom)$/i.test(m.name) && m.colorMode === 1);
    const still = d.modes.find((m) => /^(static|solid|steady)$/i.test(m.name) && m.colorMode === 1);
    const uniform = d.zones.every((z) => colors.slice(z.start, z.start + z.ledsCount).every((c) => equal(c, colors[z.start])));
    const polychromeUsb = d.description === 'ASRock Polychrome USB Device';
    // Polychrome disables the firmware's channel swap in Direct mode.
    const fixedMode = polychromeUsb && uniform ? still || direct : direct || still;
    if (!fixedMode) {
      const oneColor = colors[0] || BLACK;
      const allSame = colors.every((c) => equal(c, oneColor));
      const off = d.modes.find((m) => /^off$/i.test(m.name));
      const palette = d.modes.find((m) => /^(static|solid|steady)$/i.test(m.name) && includes(m, 'modeSpecificColor'));
      if (allSame && off && equal(oneColor, BLACK)) this._setMode(d, off);
      else if (allSame && palette) {
        const raw = encodeColor(oneColor, d.adjustments[0] || calibration());
        const count = Math.min(palette.colorMax || 1, Math.max(palette.colorMin, 1));
        this._setMode(d, { ...palette, colorMode: 2, colors: Array(count).fill(raw),
          brightness: includes(palette, 'brightness') ? palette.brightnessMax : palette.brightness });
      } else throw new Error('Couleur par LED indisponible');
      d.colors = colors;
      d.effect = null;
      return;
    }
    if (polychromeUsb && !uniform && !direct) throw new Error('Couleur individuelle indisponible sur cette zone');
    const mode = { ...fixedMode, brightness: includes(fixedMode, 'brightness') ? fixedMode.brightnessMax : fixedMode.brightness };
    this._writeColors(d, colors, d.activeMode === mode.id && mode.brightness === fixedMode.brightness && !d.effect ? null : mode);
    fixedMode.brightness = mode.brightness;
    d.effect = null;
  }

  setMode(targets, name, speed) {
    return this._run(targets, (d, t) => {
      const native = resolveEffect(d, name);
      if (!native) throw new Error(`Effet « ${name} » indisponible`);
      const mode = { ...native };
      if (Number.isFinite(speed) && includes(mode, 'speed')) {
        mode.speed = Math.round(mode.speedMin + (mode.speedMax - mode.speedMin) * clamp(speed, 0, 1, 0.5));
      }
      if (includes(mode, 'brightness') && mode.brightness <= mode.brightnessMin) mode.brightness = mode.brightnessMax;
      if (mode.colorMode === 1) {
        const selected = new Set(t.ledIds ?? d.leds.map((_, i) => i));
        const visible = d.colors.find((c) => !equal(c, BLACK)) || { red: 0, green: 140, blue: 255 };
        const colors = d.colors.map((c, i) => selected.has(i) && equal(c, BLACK) ? visible : c);
        this._writeColors(d, colors, mode);
      } else if (mode.colorMode === 2 && (!mode.colors.length || mode.colors.every((c) => equal(c, BLACK)))) {
        const palette = d.colors.filter((c) => !equal(c, BLACK));
        const colors = palette.length ? palette : [{ red: 0, green: 140, blue: 255 }, { red: 120, green: 40, blue: 255 }];
        mode.colors = Array.from({ length: Math.max(mode.colorMin, Math.min(mode.colorMax || 1, colors.length)) }, (_, i) => colors[i % colors.length]);
        this._setMode(d, mode);
      } else this._setMode(d, mode);
      Object.assign(native, mode);
      d.effect = { name, speed };
    });
  }

  off(targets) { return this.setColor(targets, { r: 0, g: 0, b: 0 }); }

  calibrate(target) {
    return this._run([target], (d) => {
      const previous = d.adjustments;
      d.adjustments = this._adjustments(d);
      try {
        const active = d.modes.find((m) => m.id === d.activeMode);
        if (active?.colorMode === 1 && !fixed(active)) this._writeColors(d, d.colors);
        else if (!active || fixed(active)) this._setFixed(d, d.colors);
      } catch (e) { d.adjustments = previous; throw e; }
    });
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.watchTimer);
    try { this.client?.disconnect(); } catch {}
    if (this.proc) { try { this.proc.kill(); } catch {} }
  }
}

module.exports = { Rgb, resolveEffect, calibration };
