const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('openrgb-sdk');
const { Rgb } = require('../lib/rgb');
const { Hardware } = require('../lib/hardware');
const { Engine } = require('../lib/engine');
const { DEFAULTS } = require('../lib/store');

function rgbFixture() {
  const rgb = new Rgb({});
  const mode = (id, name, colorMode = 1, options = {}) => ({
    id, name, colorMode, value: id, flags: 0, flagList: [], speedMin: 0, speedMax: 0,
    brightnessMin: 0, brightnessMax: 0, speed: 0, brightness: 0, colorMin: 0, colorMax: 0,
    direction: 0, colors: [], ...options,
  });
  const board = {
    deviceId: 0, vendor: 'ASRock', name: 'ASRock B760M Pro RS', description: 'ASRock Polychrome USB Device',
    activeMode: 1, modes: [mode(0, 'Static'), mode(1, 'Direct'), mode(2, 'Breathing', 1, { flags: 1, flagList: ['speed'], speedMin: 255, speedMax: 0, speed: 128 })],
    zones: [{ id: 0, name: 'Header', ledsCount: 2 }, { id: 1, name: 'PCB', ledsCount: 1 }],
    leds: [{}, {}, {}], colors: Array(3).fill({ red: 0, green: 0, blue: 0 }),
  };
  const gpu = {
    deviceId: 1, vendor: 'Gigabyte', name: 'Radeon', activeMode: 0,
    modes: [mode(0, 'Direct'), mode(1, 'Pulse'), mode(2, 'Color Cycle', 0)],
    zones: [{ id: 0, name: 'Fan', ledsCount: 1 }], leds: [{}], colors: [{ red: 0, green: 0, blue: 0 }],
  };
  rgb._load([board, gpu]);
  rgb.status = { ok: true };
  const writes = [];
  rgb.client = {
    protocolVersion: 4,
    updateLeds: (id, colors) => writes.push({ id, colors }),
    sendMessage: (command, payload, id) => writes.push({ command, payload, id }),
  };
  return { rgb, board, writes };
}

test('le mode statique ASRock et le mode Direct gèrent séparément la permutation du PCB', async () => {
  const { rgb, writes } = rgbFixture();
  await rgb.setColor([{ deviceId: 0 }], { r: 200, g: 20, b: 10 });
  assert.equal(rgb.devices[0].activeMode, 0);
  assert.deepEqual(writes[0].colors[2], { red: 200, green: 20, blue: 10 });
  await rgb.setColor([{ deviceId: 0, ledIds: [0] }], { r: 0, g: 0, b: 255 });
  assert.equal(rgb.devices[0].activeMode, 1);
  assert.deepEqual(writes.at(-2).colors[1], { red: 200, green: 20, blue: 10 });
  assert.deepEqual(writes.at(-2).colors[2], { red: 20, green: 200, blue: 10 });
  assert.deepEqual(rgb.list().devices[0].colors[2], { red: 200, green: 20, blue: 10 });
});

test('un effet commun utilise les noms natifs et transmet aussi une vitesse de zéro', async () => {
  const { rgb, board, writes } = rgbFixture();
  const result = await rgb.setMode([{ deviceId: 0 }, { deviceId: 1 }], 'Breathing', 1);
  assert.deepEqual(result, { applied: [0, 1], errors: [] });
  assert.equal(rgb.devices[1].activeMode, 1);
  assert.ok(writes.some((w) => w.id === 1 && w.colors?.[0].blue > 0));
  const sdk = new Client('test', 6742, '127.0.0.1');
  sdk.protocolVersion = 4;
  sdk.getControllerData = async () => ({ modes: board.modes.map((m) => ({ ...m, speed: 0 })) });
  let expected;
  sdk.sendMessage = (command, payload, id) => { expected = { command, payload, id }; };
  await sdk.updateMode(0, 2);
  assert.deepEqual(writes.find((w) => w.id === 0 && w.command), expected);
  const unsupported = await rgb.setMode([{ deviceId: 1 }], 'Music', 0.5);
  assert.deepEqual(unsupported.applied, []);
  assert.match(unsupported.errors[0], /Radeon.*Music/);
});

test('le ventilateur ADLX utilise son capteur RPM et retourne au pilote si sa température disparaît', () => {
  const hw = new Hardware({ mock: true });
  hw._ingest([
    { i: 'second-rpm', n: 'GPU Fan', h: 'Radeon', hid: 'second', ht: 'GpuAmd', t: 'Fan', v: 900 },
    { i: 'first-rpm', n: 'GPU Fan', h: 'Radeon', hid: 'first', ht: 'GpuAmd', t: 'Fan', v: 0 },
    { i: 'first-ctl', n: 'GPU Fan', h: 'Radeon', hid: 'first', ht: 'GpuAmd', t: 'Control', ctl: true, backend: 'ADLX', min: 30, temp: 48 },
  ]);
  const fan = hw.state.fans.find((f) => f.id === 'first-ctl');
  assert.equal(fan.rpm, 0);
  assert.equal(fan.rpmId, 'first-rpm');
  const cfg = structuredClone(DEFAULTS);
  cfg.fans[fan.id] = { mode: 'manual', pct: 25 };
  const calls = [];
  hw.setFan = (id, pct) => calls.push([id, pct]);
  hw.autoFan = (id) => calls.push([id, 'auto']);
  const engine = new Engine({ store: { get: () => cfg }, hardware: hw, rgb: { devices: [] } });
  engine.tick(hw.snapshot());
  engine.invalidate();
  fan.temp = null;
  engine.tick(hw.snapshot());
  assert.deepEqual(calls, [[fan.id, 30], [fan.id, 'auto']]);
});
