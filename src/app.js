'use strict';
/* Light/Fan Control – interface (aucune dépendance) */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const uid = () => Math.random().toString(36).slice(2, 9);

const S = {
  cfg: null, snap: null, rgb: { status: {}, devices: [] }, events: [], page: 'dash', mock: false,
  sel: new Set(), curveId: null, ledSel: new Map(), hist: { cpu: [], gpu: [] }, drag: false, autostart: false,
  led: { mode: '', speed: 0.5 },
};

const SOURCES = { cpu: 'CPU', gpu: 'GPU', max: 'Le plus chaud (CPU ou GPU)', avg: 'Moyenne CPU + GPU' };
const SRC_SHORT = { cpu: 'CPU', gpu: 'GPU', max: 'CPU ou GPU', avg: 'moyenne CPU/GPU' };

function tempColor(t) { if (t == null) return '#556'; if (t < 45) return '#38bdf8'; if (t < 62) return '#4f8cff'; if (t < 75) return '#fbbf24'; return '#f87171'; }
function toast(msg) { if (!S.cfg?.settings.notificationsEnabled) return; const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; $('#toasts').append(d); setTimeout(() => d.remove(), 3200); }
const fmt = (v, d = 0) => (v == null ? '—' : Number(v).toFixed(d));
const saveCfg = (partial) => api.invoke('cfg:patch', partial);
const fanName = (id) => { if (S.cfg.fans[id]?.hidden) return 'Ventilateur masqué'; const f = fans().find((x) => x.id === id); return f ? f.name : id.split('/').slice(-2).join(' '); };
const allFans = () => (S.snap?.fans || []).map((f) => (S.cfg.fans[f.id]?.label ? { ...f, name: S.cfg.fans[f.id].label } : f));
const fans = () => allFans().filter((f) => !S.cfg.fans[f.id]?.hidden);
const ctlFans = () => fans().filter((f) => f.controllable);
const visibleMembers = (g) => g.members.filter((id) => ctlFans().some((f) => f.id === id));
function paintRange(el) { el.style.setProperty('--v', ((el.value - el.min) / (el.max - el.min)) * 100 + '%'); }
function modeOf(f) { const c = S.cfg.fans[f.id]; return !f.controllable ? 'ro' : (c?.mode || 'auto'); }
const MODE_TXT = { auto: 'Automatique', manual: 'Manuel', curve: 'Courbe', ro: 'Lecture seule' };
function modeLabel(f) { const m = modeOf(f); if (m === 'curve') { const c = S.cfg.curves.find((x) => x.id === S.cfg.fans[f.id].curveId); return 'Courbe · ' + (c ? esc(c.name) : '?'); } return MODE_TXT[m]; }

/* ---------- navigation ---------- */
const pages = {};
function go(p) {
  S.page = p; $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.page === p));
  $('#main').scrollTop = 0; pages[p].render(); pages[p].update?.();
}
$('#nav').addEventListener('click', (e) => { const a = e.target.closest('a[data-page]'); if (a) go(a.dataset.page); });
$('#allAuto').onclick = async () => { await api.invoke('fan:set', { ids: allFans().filter((f) => f.controllable).map((f) => f.id), mode: 'auto' }); toast('Ventilateurs remis en automatique'); };

/* ---------- Tableau de bord ---------- */
const RING = 2 * Math.PI * 52;
function ring(id, label, icon) {
  return `<div class="card temp-card" id="${id}">
    <div class="ring"><svg width="120" height="120" viewBox="0 0 120 120"><circle cx="60" cy="60" r="52" fill="none" stroke="#222a3f" stroke-width="9"/>
      <circle class="arc" cx="60" cy="60" r="52" fill="none" stroke="#4f8cff" stroke-width="9" stroke-linecap="round" stroke-dasharray="${RING}" stroke-dashoffset="${RING}" style="transition:stroke-dashoffset .6s,stroke .6s"/></svg>
      <div class="val"><span class="t">—</span><small>°C</small></div></div>
    <div class="grow"><div class="row between"><b>${icon} ${label}</b><span class="muted small name"></span></div>
      <canvas></canvas><div class="kv"><div>Charge<b class="load">—</b></div><div>Puissance<b class="pow">—</b></div><div class="hs-box" style="display:none">Hot spot<b class="hs">—</b></div></div></div></div>`;
}
function drawSpark(cv, data, color) {
  const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight; if (!w) return;
  cv.width = w * dpr; cv.height = h * dpr; const g = cv.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
  if (data.length < 2) return;
  const lo = 20, hi = 100, X = (i) => (i / (120 - 1)) * w, Y = (v) => h - ((clamp(v, lo, hi) - lo) / (hi - lo)) * (h - 6) - 3;
  const off = 120 - data.length;
  const grad = g.createLinearGradient(0, 0, 0, h); grad.addColorStop(0, color + '55'); grad.addColorStop(1, color + '00');
  g.beginPath(); data.forEach((v, i) => (i ? g.lineTo(X(i + off), Y(v)) : g.moveTo(X(i + off), Y(v))));
  g.strokeStyle = color; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
  g.lineTo(X(data.length - 1 + off), h); g.lineTo(X(off), h); g.fillStyle = grad; g.fill();
}
function updRing(sel, d, hist) {
  const el = $(sel); if (!el) return;
  const t = d.temp, col = tempColor(t);
  $('.t', el).textContent = fmt(t); $('.t', el).style.color = col;
  const arc = $('.arc', el); arc.style.stroke = col; arc.style.strokeDashoffset = RING * (1 - clamp((t ?? 0) / 110, 0, 1));
  $('.name', el).textContent = d.name || 'non détecté';
  $('.load', el).textContent = d.load != null ? fmt(d.load) + ' %' : '—'; $('.pow', el).textContent = d.power != null ? fmt(d.power) + ' W' : '—';
  if (d.hotspot != null) { $('.hs-box', el).style.display = ''; $('.hs', el).textContent = fmt(d.hotspot) + ' °C'; }
  drawSpark($('canvas', el), hist, col);
}
function fanCardMini(f) {
  const pct = f.pct ?? (f.rpm ? null : 0);
  return `<div class="card fan"><div class="name"><span class="${f.rpm > 0 ? 'spin' : ''}" style="${f.rpm > 0 ? `animation-duration:${clamp(2.4 - f.rpm / 1500, .25, 2.4)}s` : 'width:16px;height:16px;border-radius:50%;background:#2a3350'}"></span>${esc(f.name)}</div>
    <div class="row between"><div class="rpm mono">${f.rpm != null ? fmt(f.rpm) : '—'}<small> tr/min</small></div><span class="mode ${modeOf(f)}">${modeLabel(f)}</span></div>
    ${pct != null ? `<div class="bar"><i style="width:${clamp(pct, 0, 100)}%"></i></div><div class="muted small">${fmt(pct)} % de puissance · ${esc(f.hw)}</div>` : `<div class="muted small">${esc(f.hw)}</div>`}</div>`;
}
pages.dash = {
  render() {
    $('#main').innerHTML = `<h1>Tableau de bord</h1><div class="sub">Températures et ventilateurs en direct</div><div class="row wrap" id="modeBar" style="margin-bottom:8px"></div><div class="row wrap" id="profBar" style="margin-bottom:14px"></div><div id="alerts"></div>
      <div class="grid g2">${ring('cpuCard', 'Processeur', '🧠')}${ring('gpuCard', 'Carte graphique', '🎮')}</div>
      <h2>Ventilateurs</h2><div class="grid g4" id="dashFans"></div>
      <h2>Journal</h2><div class="card" id="log"></div>`;
  },
  update() {
    const s = S.snap; if (!s || S.page !== 'dash') return;
    $('#modeBar').innerHTML = S.cfg.modes.length ? '<span class="muted small">Mode :</span>' + S.cfg.modes.map((m) => `<span class="chip ${S.cfg.activeMode === m.id ? 'on' : ''}" data-mode="${esc(m.id)}">${esc(m.name)}${m.shortcut ? ` <span class="kbd">${esc(m.shortcut)}</span>` : ''}</span>`).join('') : '<span class="muted small">Aucun mode : créez-en dans l\'onglet Modes (Travail, Gaming, Veille…).</span>';
    $('#profBar').innerHTML = profileBarHtml();
    updRing('#cpuCard', s.cpu, S.hist.cpu); updRing('#gpuCard', s.gpu, S.hist.gpu);
    $('#dashFans').innerHTML = fans().length ? fans().map(fanCardMini).join('') : '<div class="card empty" style="grid-column:1/-1">Aucun ventilateur visible. Les ventilateurs masqués peuvent être rétablis dans Réglages.</div>';
    $('#alerts').innerHTML = (s.engine?.safety ? '<div class="banner hot">🔥 Sécurité thermique active : tous les ventilateurs sont forcés à 100 %.</div>' : '') +
      (S.mock ? `<div class="banner warn">Mode simulation : ${esc(s.mockReason || 'capteurs indisponibles')}. Les valeurs affichées ne sont pas réelles.</div>` : '');
    $('#log').innerHTML = S.events.length ? S.events.slice(0, 8).map((e) => `<div class="event ${e.type}"><time>${new Date(e.at).toLocaleTimeString('fr-FR')}</time><span>${esc(e.msg)}</span></div>`).join('') : '<div class="muted small">Rien à signaler.</div>';
  },
};

$('#main').addEventListener('click', (e) => { const pc = e.target.closest('[data-profile]'); if (pc && pc.classList.contains('chip')) api.invoke('profile:apply', { id: pc.dataset.profile }); const c = e.target.closest('[data-mode]'); if (c && c.classList.contains('chip')) api.invoke('mode:apply', { id: c.dataset.mode }); });

/* ---------- Ventilateurs ---------- */
let fanSig = '';
pages.fans = {
  render() {
    fanSig = '';
    $('#main').innerHTML = `<h1>Ventilateurs</h1><div class="sub">Sélectionnez un, plusieurs ou tous les ventilateurs, puis réglez leur vitesse ou associez-les à une courbe.</div>
      <div class="bulk" id="bulk">
        <label class="row small"><input type="checkbox" id="selAll"> Tout sélectionner</label><span class="badge" id="selCount">0 sélectionné</span>
        <div class="row grow wrap"><input type="range" class="sl" id="bulkSl" min="0" max="100" value="50"><b class="mono" id="bulkVal" style="width:46px">50 %</b>
        <button class="btn primary small" id="bulkApply">Appliquer</button>
        <select id="bulkCurve"></select><button class="btn small" id="bulkCurveApply">Courbe</button>
        <button class="btn small" id="bulkAuto">Auto</button></div></div>
      <div class="row wrap" id="groupBar" style="margin-bottom:14px"></div><div class="grid g4" id="fanGrid"></div>`;
    const sl = $('#bulkSl'); paintRange(sl);
    sl.oninput = () => { $('#bulkVal').textContent = sl.value + ' %'; paintRange(sl); };
    $('#groupBar').addEventListener('click', (e) => {
      const del = e.target.closest('.gdel');
      if (del) { S.cfg.groups = S.cfg.groups.filter((g) => g.id !== del.dataset.gd); saveCfg({ groups: S.cfg.groups }); this.groups(); return; }
      const chip = e.target.closest('[data-g]'); if (chip) { const g = S.cfg.groups.find((x) => x.id === chip.dataset.g); S.sel = new Set(g.members.filter((id) => ctlFans().some((f) => f.id === id))); this.update(true); return; }
      if (e.target.id === 'gNew') {
        if (!S.sel.size) return toast('Sélectionnez d\'abord des ventilateurs');
        const m = $('#modal'), card = $('#modalCard'); card.innerHTML = `<h3>Nouveau groupe</h3><div class="muted small" style="margin-bottom:10px">${S.sel.size} ventilateur(s) : ${[...S.sel].map((i) => esc(fanName(i))).join(', ')}</div><div class="field"><input type="text" id="gName" placeholder="Ex. Boîtier, Radiateur…" maxlength="30"></div><div class="row" style="margin-top:16px;justify-content:flex-end"><button class="btn" id="gNo">Annuler</button><button class="btn primary" id="gOk">Créer</button></div>`;
        m.classList.remove('hidden'); $('#gName').focus();
        const ok = () => { const name = $('#gName').value.trim(); if (!name) return; S.cfg.groups.push({ id: uid(), name, members: [...S.sel] }); saveCfg({ groups: S.cfg.groups }); m.classList.add('hidden'); this.groups(); toast('Groupe « ' + name + ' » créé'); };
        $('#gOk').onclick = ok; $('#gNo').onclick = () => m.classList.add('hidden'); $('#gName').onkeydown = (ev) => { if (ev.key === 'Enter') ok(); if (ev.key === 'Escape') m.classList.add('hidden'); };
      }
    });
    $('#selAll').onchange = (e) => { S.sel = new Set(e.target.checked ? ctlFans().map((f) => f.id) : []); this.update(true); };
    $('#bulkApply').onclick = () => bulk({ mode: 'manual', pct: +sl.value });
    $('#bulkAuto').onclick = () => bulk({ mode: 'auto' });
    $('#bulkCurveApply').onclick = () => bulk({ mode: 'curve', curveId: $('#bulkCurve').value });
    $('#fanGrid').addEventListener('click', (e) => {
      const card = e.target.closest('.fcard'); if (!card || e.target.closest('input[type=range]') || e.target.closest('button') || e.target.closest('label')) return;
      const id = card.dataset.id; S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id); this.update(true);
    });
    $('#fanGrid').addEventListener('input', (e) => {
      if (!e.target.matches('.fsl')) return; const id = e.target.closest('.fcard').dataset.id; S.drag = true;
      paintRange(e.target); $('.fp', e.target.closest('.fcard')).textContent = e.target.value + ' %';
      api.invoke('fan:set', { ids: [id], mode: 'manual', pct: +e.target.value });
    });
    $('#fanGrid').addEventListener('change', (e) => { if (e.target.matches('.fsl')) { S.drag = false; const id = e.target.closest('.fcard').dataset.id; api.invoke('fan:set', { ids: [id], mode: 'manual', pct: +e.target.value }); } });
    $('#fanGrid').addEventListener('change', (e) => { if (e.target.matches('.fstop')) api.invoke('fan:meta', { id: e.target.closest('.fcard').dataset.id, allowStop: e.target.checked }); });
    $('#fanGrid').addEventListener('click', (e) => {
      const b = e.target.closest('.fren'); if (!b) return; const id = b.closest('.fcard').dataset.id; const f = fans().find((x) => x.id === id);
      const m = $('#modal'), card = $('#modalCard'); card.innerHTML = `<h3>Renommer le ventilateur</h3><div class="field"><input type="text" id="rnIn" value="${esc(f.name)}" maxlength="40"></div><div class="row" style="margin-top:16px;justify-content:flex-end"><button class="btn" id="rnNo">Annuler</button><button class="btn primary" id="rnOk">Enregistrer</button></div>`;
      m.classList.remove('hidden'); $('#rnIn').focus(); $('#rnIn').select();
      const ok = async () => { await api.invoke('fan:meta', { id, label: $('#rnIn').value.trim() }); S.cfg.fans[id] = { ...(S.cfg.fans[id] || {}), label: $('#rnIn').value.trim() }; m.classList.add('hidden'); fanSig = ''; this.update(true); };
      $('#rnOk').onclick = ok; $('#rnNo').onclick = () => m.classList.add('hidden'); $('#rnIn').onkeydown = (ev) => { if (ev.key === 'Enter') ok(); if (ev.key === 'Escape') m.classList.add('hidden'); };
    });
    $('#fanGrid').addEventListener('click', (e) => {
      const b = e.target.closest('.fid'); if (!b) return; const id = b.closest('.fcard').dataset.id;
      api.invoke('fan:identify', { id }); toast('Ce ventilateur passe à 100 % pendant 8 s : regardez quel compteur de tr/min monte, ou écoutez.');
      b.disabled = true; let n = 8; b.textContent = n + ' s'; const t = setInterval(() => { n--; if (n <= 0) { clearInterval(t); b.disabled = false; b.textContent = 'Identifier'; } else b.textContent = n + ' s'; }, 1000);
    });
    $('#fanGrid').addEventListener('click', (e) => { const b = e.target.closest('.fauto'); if (b) api.invoke('fan:set', { ids: [b.closest('.fcard').dataset.id], mode: 'auto' }); });
    $('#fanGrid').addEventListener('click', (e) => { const b = e.target.closest('.fhide'); if (b) api.invoke('fan:meta', { id: b.closest('.fcard').dataset.id, hidden: true }); });
  },
  groups() {
    const box = $('#groupBar'); if (!box) return; const ids = new Set(ctlFans().map((f) => f.id));
    box.innerHTML = '<span class="muted small">Groupes :</span>' + (S.cfg.groups || []).map((g) => { const mem = g.members.filter((i) => ids.has(i)); const on = mem.length && mem.length === S.sel.size && mem.every((i) => S.sel.has(i));
      return `<span class="chip ${on ? 'on' : ''}" data-g="${esc(g.id)}" title="Sélectionner ce groupe">${esc(g.name)} <small class="muted">(${mem.length})</small> <b class="gdel" data-gd="${esc(g.id)}" title="Supprimer le groupe" style="margin-left:4px;opacity:.55">×</b></span>`; }).join('') + '<button class="btn small" id="gNew">+ Groupe avec la sélection</button>';
  },
  update(force) {
    if (S.page !== 'fans') return;
    S.sel = new Set([...S.sel].filter((id) => ctlFans().some((f) => f.id === id)));
    const list = fans(); const sig = list.map((f) => [f.id, f.controllable, f.backend, f.canStop]).join('|') + '#' + S.cfg.curves.map((c) => c.id + c.name).join('|');
    if (sig !== fanSig || force === true) {
      if (sig !== fanSig) { fanSig = sig; $('#bulkCurve').innerHTML = S.cfg.curves.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join(''); }
      $('#fanGrid').innerHTML = list.length ? list.map((f) => `<div class="card fan fcard ${S.sel.has(f.id) ? 'sel' : ''}" data-id="${esc(f.id)}" style="cursor:${f.controllable ? 'pointer' : 'default'}">
        <div class="row between"><div class="name">${f.controllable ? `<input type="checkbox" ${S.sel.has(f.id) ? 'checked' : ''} tabindex="-1" style="pointer-events:none">` : ''}${esc(f.name)}</div><span class="mode ${modeOf(f)}" data-k="mode">${modeLabel(f)}</span></div>
        ${f.controllable && f.isGpu ? `<div class="muted small">${esc(f.hw)}${f.backend === 'ADLX' ? ` · Minimum pilote ${f.min} %` : ''}</div>` : ''}
        <div class="row between"><div class="rpm mono" data-k="rpm">${f.rpm != null ? fmt(f.rpm) : '—'}<small> tr/min</small></div><button class="btn small ghost fhide" title="Masquer partout dans Light/Fan Control ; rétablir dans Réglages">Masquer</button></div>
        ${f.controllable ? `<div class="row"><input type="range" class="fsl" min="0" max="100" value="${f.pct ?? 0}"><b class="mono fp" style="width:46px;text-align:right">${fmt(f.pct)} %</b></div>
        <div class="row between"><label class="row small muted" title="${f.isGpu ? 'Le pilote peut maintenir les ventilateurs actifs selon la température.' : 'Sans cette option, la vitesse reste à 20 % minimum.'}"><input type="checkbox" class="fstop" ${S.cfg.fans[f.id]?.allowStop && f.canStop !== false ? 'checked' : ''} ${f.canStop === false ? 'disabled' : ''}>Autoriser 0 %</label><span class="row"><button class="btn small ghost fid" title="Passe ce ventilateur à 100 % pendant 8 s pour le repérer">Identifier</button><button class="btn small ghost fren">✎</button><button class="btn small ghost fauto">Auto</button></span></div>` : `<div class="muted small">${esc(f.hw)} · pas de contrôle disponible</div>`}</div>`).join('')
        : '<div class="card empty" style="grid-column:1/-1">Aucun ventilateur visible.<br>Rétablissez les ventilateurs masqués dans Réglages.</div>';
      $$('.fsl').forEach(paintRange);
    } else {
      for (const f of list) {
        const c = $(`.fcard[data-id="${CSS.escape(f.id)}"]`); if (!c) continue;
        $('[data-k=rpm]', c).innerHTML = `${f.rpm != null ? fmt(f.rpm) : '—'}<small> tr/min</small>`;
        const m = $('[data-k=mode]', c); m.textContent = modeLabel(f); m.className = 'mode ' + modeOf(f);
        const stop = $('.fstop', c); if (stop) stop.checked = f.canStop !== false && !!S.cfg.fans[f.id]?.allowStop;
        const sl = $('.fsl', c); if (sl && !S.drag) { sl.value = f.pct ?? 0; paintRange(sl); $('.fp', c).textContent = fmt(f.pct) + ' %'; }
      }
    }
    this.groups();
    const n = S.sel.size; $('#selCount').textContent = n + ' sélectionné' + (n > 1 ? 's' : '');
    $('#selAll').checked = n > 0 && n === ctlFans().length;
    $$('#bulk .btn,#bulk select').forEach((b) => (b.disabled = n === 0));
  },
};
async function bulk(opts) {
  const ids = [...S.sel]; if (!ids.length) return;
  await api.invoke('fan:set', { ids, ...opts });
  toast(`${ids.length} ventilateur${ids.length > 1 ? 's' : ''} : ${opts.mode === 'manual' ? opts.pct + ' %' : opts.mode === 'auto' ? 'automatique' : 'courbe'}`);
}

/* ---------- Courbes ---------- */
const PRESETS = {
  'Silencieux': [[30, 0], [50, 0], [60, 40], [75, 70], [85, 100]],
  'Équilibré': [[30, 25], [50, 40], [65, 65], [80, 100]],
  'Performance': [[30, 40], [45, 55], [60, 80], [70, 100]],
  'Max': [[20, 100], [100, 100]],
};
const CV = { tMin: 20, tMax: 100, pad: { l: 44, r: 16, t: 14, b: 30 }, hit: -1 };
pages.curves = {
  render() {
    if (!S.curveId || !S.cfg.curves.find((c) => c.id === S.curveId)) S.curveId = S.cfg.curves[0]?.id || null;
    $('#main').innerHTML = `<h1>Courbes de ventilation</h1><div class="sub">Glissez les points : à chaque température correspond une vitesse. 0 % = ventilateur arrêté.</div>
      <div class="curve-wrap"><div><div class="list" id="curveList"></div><button class="btn small" id="newCurve" style="margin-top:10px;width:100%">+ Nouvelle courbe</button></div>
      <div id="curveEd"></div></div>`;
    $('#newCurve').onclick = () => { const c = { id: uid(), name: 'Nouvelle courbe', source: 'max', enabled: true, hysteresis: 2, points: PRESETS['Équilibré'].map(([t, p]) => ({ t, p })) }; S.cfg.curves.push(c); S.curveId = c.id; saveCfg({ curves: S.cfg.curves }); this.render(); this.update(); };
    this.list(); this.editor();
  },
  list() {
    $('#curveList').innerHTML = S.cfg.curves.map((c) => `<div class="item ${c.id === S.curveId ? 'active' : ''}" data-id="${esc(c.id)}"><span>${esc(c.name)}</span><span class="muted small">${SRC_SHORT[c.source]}</span></div>`).join('');
    $$('#curveList .item').forEach((el) => (el.onclick = () => { S.curveId = el.dataset.id; this.list(); this.editor(); }));
  },
  cur() { return S.cfg.curves.find((c) => c.id === S.curveId); },
  editor() {
    const c = this.cur(); const ed = $('#curveEd'); if (!c) { ed.innerHTML = '<div class="card empty">Créez une courbe.</div>'; return; }
    ed.innerHTML = `<div class="card"><div class="row wrap" style="margin-bottom:12px">
        <div class="field grow"><label>Nom</label><input type="text" id="cName" value="${esc(c.name)}"></div>
        <div class="field"><label>Température de référence</label><select id="cSrc">${Object.entries(SOURCES).map(([k, v]) => `<option value="${k}" ${c.source === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="field"><label>Hystérésis (°C)</label><input type="number" id="cHyst" min="0" max="10" step="0.5" value="${c.hysteresis ?? 2}"></div></div>
      <canvas id="curveCanvas"></canvas>
      <div class="row between wrap" style="margin-top:10px"><div class="row wrap"><span class="muted small">Préréglages :</span>${Object.keys(PRESETS).map((p) => `<button class="btn small preset">${p}</button>`).join('')}</div>
        <div class="row"><span class="muted small" id="cHint">Clic : ajouter un point · Double-clic / clic droit : supprimer</span></div></div></div>
      <h2>Ventilateurs utilisant cette courbe</h2><div class="chips" id="cFans"></div>
      <div class="row" style="margin-top:18px"><button class="btn danger small" id="cDel">Supprimer la courbe</button></div>`;
    $('#cName').oninput = (e) => { this.cur().name = e.target.value; saveCfg({ curves: S.cfg.curves }); this.list(); };
    $('#cSrc').onchange = (e) => { this.cur().source = e.target.value; saveCfg({ curves: S.cfg.curves }); this.list(); this.draw(); };
    $('#cHyst').onchange = (e) => { this.cur().hysteresis = +e.target.value; saveCfg({ curves: S.cfg.curves }); };
    $$('.preset').forEach((b) => (b.onclick = () => { this.cur().points = PRESETS[b.textContent].map(([t, p]) => ({ t, p })); saveCfg({ curves: S.cfg.curves }); this.draw(); }));
    $('#cDel').onclick = () => { if (S.cfg.curves.length < 2) return toast('Gardez au moins une courbe'); S.cfg.curves = S.cfg.curves.filter((x) => x.id !== c.id); for (const f of Object.values(S.cfg.fans)) if (f.curveId === c.id) f.mode = 'auto'; S.curveId = S.cfg.curves[0].id; saveCfg({ curves: S.cfg.curves, fans: S.cfg.fans }); this.render(); };
    this.chips(); this.bind(); this.draw();
  },
  chips() {
    const c = this.cur(); const box = $('#cFans'); if (!box) return;
    const list = ctlFans();
    box.innerHTML = list.length ? list.map((f) => `<span class="chip ${S.cfg.fans[f.id]?.mode === 'curve' && S.cfg.fans[f.id].curveId === c.id ? 'on' : ''}" data-id="${esc(f.id)}">${esc(f.name)}</span>`).join('') : '<span class="muted">Aucun ventilateur contrôlable détecté.</span>';
    $$('.chip', box).forEach((ch) => (ch.onclick = async () => { const on = ch.classList.contains('on'); await api.invoke('fan:set', { ids: [ch.dataset.id], mode: on ? 'auto' : 'curve', curveId: c.id }); ch.classList.toggle('on', !on); }));
  },
  geom() { const cv = $('#curveCanvas'); const w = cv.clientWidth, h = cv.clientHeight, p = CV.pad; return { cv, w, h, p, pw: w - p.l - p.r, ph: h - p.t - p.b }; },
  toXY(g, pt) { return [g.p.l + ((pt.t - CV.tMin) / (CV.tMax - CV.tMin)) * g.pw, g.p.t + (1 - pt.p / 100) * g.ph]; },
  fromXY(g, x, y) { return { t: Math.round(clamp(CV.tMin + ((x - g.p.l) / g.pw) * (CV.tMax - CV.tMin), CV.tMin, CV.tMax)), p: Math.round(clamp((1 - (y - g.p.t) / g.ph) * 100, 0, 100)) }; },
  draw() {
    const c = this.cur(); const cv = $('#curveCanvas'); if (!c || !cv) return; const g = this.geom(), dpr = devicePixelRatio || 1;
    cv.width = g.w * dpr; cv.height = g.h * dpr; const x = cv.getContext('2d'); x.scale(dpr, dpr); x.clearRect(0, 0, g.w, g.h);
    x.font = '11px Segoe UI'; x.fillStyle = '#7d889f'; x.strokeStyle = '#1e263a'; x.lineWidth = 1;
    for (let p = 0; p <= 100; p += 25) { const y = g.p.t + (1 - p / 100) * g.ph; x.beginPath(); x.moveTo(g.p.l, y); x.lineTo(g.w - g.p.r, y); x.stroke(); x.textAlign = 'right'; x.fillText(p + '%', g.p.l - 8, y + 4); }
    for (let t = CV.tMin; t <= CV.tMax; t += 10) { const [px] = this.toXY(g, { t, p: 0 }); x.beginPath(); x.moveTo(px, g.p.t); x.lineTo(px, g.p.t + g.ph); x.stroke(); x.textAlign = 'center'; x.fillText(t + '°', px, g.h - 10); }
    const pts = [...c.points].sort((a, b) => a.t - b.t); c.points = pts; if (!pts.length) return;
    const path = () => { x.beginPath(); x.moveTo(...this.toXY(g, { t: CV.tMin, p: pts[0].p })); pts.forEach((pt) => x.lineTo(...this.toXY(g, pt))); x.lineTo(...this.toXY(g, { t: CV.tMax, p: pts[pts.length - 1].p })); };
    path(); x.lineTo(g.p.l + g.pw, g.p.t + g.ph); x.lineTo(g.p.l, g.p.t + g.ph); x.closePath();
    const gr = x.createLinearGradient(0, g.p.t, 0, g.p.t + g.ph); gr.addColorStop(0, 'rgba(79,140,255,.32)'); gr.addColorStop(1, 'rgba(124,92,255,.02)'); x.fillStyle = gr; x.fill();
    path(); x.strokeStyle = '#6ea0ff'; x.lineWidth = 2.5; x.lineJoin = 'round'; x.stroke();
    // température actuelle
    const cur = S.snap ? sourceVal(c.source) : null;
    if (cur != null) {
      const [cx] = this.toXY(g, { t: clamp(cur, CV.tMin, CV.tMax), p: 0 }); const pp = curvePct(pts, cur);
      x.setLineDash([5, 4]); x.strokeStyle = tempColor(cur); x.lineWidth = 1.5; x.beginPath(); x.moveTo(cx, g.p.t); x.lineTo(cx, g.p.t + g.ph); x.stroke(); x.setLineDash([]);
      const [, cy] = this.toXY(g, { t: cur, p: pp }); x.fillStyle = tempColor(cur); x.beginPath(); x.arc(cx, cy, 5, 0, 7); x.fill();
      x.fillStyle = '#e6ebf5'; x.textAlign = cx > g.w - 120 ? 'right' : 'left'; x.fillText(`${cur.toFixed(0)}° → ${pp.toFixed(0)} %`, cx + (cx > g.w - 120 ? -8 : 8), cy - 10);
    }
    pts.forEach((pt, i) => { const [px, py] = this.toXY(g, pt); x.beginPath(); x.arc(px, py, i === CV.hit ? 8 : 6.5, 0, 7); x.fillStyle = '#0e1320'; x.fill(); x.lineWidth = 3; x.strokeStyle = i === CV.hit ? '#fff' : '#7c9dff'; x.stroke(); });
  },
  bind() {
    const cv = $('#curveCanvas'); let drag = -1; const self = this;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const near = (e) => { const g = self.geom(), [mx, my] = pos(e); const c = self.cur(); return c.points.findIndex((pt) => { const [px, py] = self.toXY(g, pt); return Math.hypot(px - mx, py - my) < 12; }); };
    cv.onpointerdown = (e) => {
      if (e.button === 2) return; const c = self.cur(); let i = near(e);
      if (i < 0) { const g = self.geom(), [mx, my] = pos(e); if (mx < g.p.l - 4 || my < g.p.t - 4 || my > g.p.t + g.ph + 4) return; c.points.push(self.fromXY(g, mx, my)); c.points.sort((a, b) => a.t - b.t); i = near(e); if (i < 0) i = c.points.length - 1; }
      drag = i; CV.hit = i; cv.setPointerCapture(e.pointerId); self.draw(); saveCfg({ curves: S.cfg.curves });
    };
    cv.onpointermove = (e) => {
      const c = self.cur();
      if (drag < 0) { const h = near(e); if (h !== CV.hit) { CV.hit = h; self.draw(); } return; }
      const g = self.geom(), [mx, my] = pos(e); const np = self.fromXY(g, mx, my); const pts = c.points;
      const lo = drag > 0 ? pts[drag - 1].t + 1 : CV.tMin, hi = drag < pts.length - 1 ? pts[drag + 1].t - 1 : CV.tMax;
      pts[drag] = { t: clamp(np.t, lo, hi), p: np.p }; self.draw(); saveCfg({ curves: S.cfg.curves });
    };
    cv.onpointerup = () => { if (drag >= 0) { drag = -1; saveCfg({ curves: S.cfg.curves }); } };
    const del = (e) => { e.preventDefault(); const c = self.cur(); const i = near(e); if (i >= 0 && c.points.length > 2) { c.points.splice(i, 1); CV.hit = -1; saveCfg({ curves: S.cfg.curves }); self.draw(); } else if (i >= 0) toast('Une courbe doit garder au moins 2 points'); };
    cv.ondblclick = del; cv.oncontextmenu = del;
  },
  update() { if (S.page === 'curves') this.draw(); },
};
function sourceVal(src) { const c = S.snap.cpu.temp, g = S.snap.gpu.temp, v = [c, g].filter((x) => x != null); if (src === 'cpu') return c; if (src === 'gpu') return g; if (!v.length) return null; return src === 'avg' ? v.reduce((a, b) => a + b) / v.length : Math.max(...v); }
function curvePct(pts, t) { const p = [...pts].sort((a, b) => a.t - b.t); if (t <= p[0].t) return p[0].p; if (t >= p[p.length - 1].t) return p[p.length - 1].p; for (let i = 1; i < p.length; i++) if (t <= p[i].t) return p[i - 1].p + ((p[i].p - p[i - 1].p) * (t - p[i - 1].t)) / (p[i].t - p[i - 1].t || 1); return 0; }
addEventListener('resize', () => { if (S.page === 'curves') pages.curves.draw(); });

/* ---------- LED ---------- */
const SWATCHES = ['#ffffff', '#ff3b30', '#ff9500', '#ffd60a', '#34c759', '#00c7be', '#0a84ff', '#5e5ce6', '#bf5af2', '#ff2d92'];
const hex2rgb = (h) => ({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) });
const rgb2hex = (c) => '#' + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join('');
const ledSelection = (d) => S.ledSel.get(d.key || d.deviceId) || new Set();
function ledTargets() {
  return S.rgb.devices.flatMap((d) => {
    const ids = [...ledSelection(d)].filter((i) => i >= 0 && i < d.leds.length);
    return ids.length ? [{ deviceId: d.deviceId, deviceKey: d.key, ledIds: ids.length === d.leds.length ? undefined : ids }] : [];
  });
}
function profileBarHtml() {
  return '<span class="muted small">Profil lighting :</span>' + (S.cfg.ledProfiles || []).map((p) => `<span class="chip ${S.cfg.activeLedProfile === p.id ? 'on' : ''}" data-profile="${esc(p.id)}">${esc(p.name)}${p.shortcut ? ` <span class="kbd">${esc(p.shortcut)}</span>` : ''}</span>`).join('');
}
function editProfile(p) {
  const modal = $('#modal'), card = $('#modalCard');
  card.innerHTML = `<h3>Profil lighting</h3>
    <div class="field"><label>Nom</label><input type="text" id="pName" value="${esc(p.name)}" maxlength="30"></div>
    <div class="field" style="margin-top:12px"><label>Raccourci clavier global (cliquez puis appuyez sur la combinaison ; Échap pour effacer)</label><input type="text" id="pKey" readonly value="${esc(p.shortcut || '')}" placeholder="Ex. Ctrl+Alt+F1" style="cursor:pointer"></div>
    <div class="row" style="margin-top:20px;justify-content:flex-end"><button class="btn" id="pNo">Annuler</button><button class="btn primary" id="pOk">Enregistrer</button></div>`;
  modal.classList.remove('hidden'); $('#pName').focus();
  $('#pKey').onkeydown = (e) => { e.preventDefault(); if (['Escape', 'Backspace', 'Delete'].includes(e.key)) { e.target.value = ''; return; } const sc = shortcutFromEvent(e); if (sc === false) toast('Ajoutez Ctrl, Alt ou Maj à la touche'); else if (sc) e.target.value = sc; };
  $('#pNo').onclick = () => modal.classList.add('hidden');
  $('#pOk').onclick = async () => {
    const r = await api.invoke('profile:save', { id: p.id, name: $('#pName').value.trim() || p.name, shortcut: $('#pKey').value });
    if (r.failed.length) toast('Raccourci indisponible (déjà utilisé par Windows ou une autre application) : ' + r.failed.join(', '));
    modal.classList.add('hidden');
  };
}
pages.leds = {
  render() {
    const st = S.rgb.status; const col = S.cfg.led.color;
    const selected = ledTargets()[0];
    const savedEffect = S.cfg.led.devices?.[selected?.deviceKey || selected?.deviceId];
    S.led.mode = savedEffect?.mode || ''; S.led.speed = savedEffect?.speed ?? 0.5;
    $('#main').innerHTML = `<h1>Éclairage LED</h1><div class="sub">Cliquez sur une LED pour la sélectionner seule, ou cochez un périphérique pour les sélectionner toutes.</div>
      <div class="row wrap" id="profileBar" style="margin-bottom:14px">${profileBarHtml()}<button class="btn small ghost" id="profileEdit" title="Renommer le profil actif et lui associer un raccourci">✎ Profil</button></div>
      <div id="ledStatus" role="status" class="banner warn ${st.ok === false ? '' : 'hidden'}">${st.ok === false ? esc(st.message) : ''}</div>
      <div class="bulk" id="ledBar"><span class="badge" id="ledCount">0 LED</span>
        <input type="color" id="ledColor" value="${rgb2hex(col)}"><div class="swatches">${SWATCHES.map((s) => `<div class="sw" style="background:${s}" data-c="${s}"></div>`).join('')}</div>
        <div class="row"><span class="muted small">Luminosité</span><input type="range" id="ledBri" min="0" max="100" value="${Math.round((S.cfg.led.brightness ?? 1) * 100)}" style="width:110px"></div>
        <select id="ledMode"><option value="">Effet…</option></select><input type="range" id="ledSpeed" min="0" max="100" value="${Math.round(S.led.speed * 100)}" style="width:90px" title="Vitesse de l'effet">
        <button class="btn small" id="ledAll">Tout sélectionner</button><button class="btn small danger" id="ledOff">Éteindre</button><button class="btn small ghost" id="ledRescan">Rescanner</button></div>
      <div id="ledEffectScope" class="muted small" style="margin-bottom:12px"></div>
      <div id="devs"></div>`;
    const sendLed = async (channel, payload) => {
      try { this.feedback((await api.invoke(channel, payload))?.errors || []); }
      catch (error) { this.feedback([error.message]); }
    };
    const apply = () => {
      const targets = ledTargets(); if (!targets.length) return;
      S.led.mode = ''; $('#ledMode').value = '';
      void sendLed('rgb:color', { targets, color: hex2rgb($('#ledColor').value), brightness: $('#ledBri').value / 100 });
    };
    $('#profileEdit').onclick = () => editProfile(S.cfg.ledProfiles.find((p) => p.id === S.cfg.activeLedProfile));
    $('#ledColor').onchange = apply;
    $('#ledBri').oninput = (e) => paintRange(e.target);
    $('#ledBri').onchange = apply;
    paintRange($('#ledBri')); paintRange($('#ledSpeed'));
    $('#ledSpeed').oninput = (e) => { paintRange(e.target); S.led.speed = e.target.value / 100; };
    $('#ledBar').addEventListener('click', (e) => { const s = e.target.closest('.sw'); if (s) { $('#ledColor').value = s.dataset.c; apply(); } });
    const effect = () => {
      const targets = ledTargets(), mode = $('#ledMode').value;
      S.led.mode = mode;
      if (mode && targets.length) void sendLed('rgb:mode', { targets, mode, speed: S.led.speed });
      this.paint();
    };
    $('#ledMode').onchange = effect;
    $('#ledSpeed').onchange = effect;
    $('#ledAll').onclick = () => {
      const all = S.rgb.devices.every((d) => ledSelection(d).size === d.leds.length);
      S.ledSel = new Map(all ? [] : S.rgb.devices.map((d) => [d.key || d.deviceId, new Set(d.leds.map((_, i) => i))]));
      this.paint();
    };
    $('#ledOff').onclick = () => { const t = ledTargets(); S.led.mode = ''; $('#ledMode').value = ''; void sendLed('rgb:off', { targets: t.length ? t : undefined }); };
    $('#ledRescan').onclick = async () => { toast('Recherche des périphériques…'); S.rgb = await api.invoke('rgb:rescan'); this.render(); };
    $('#devs').addEventListener('click', (e) => {
      const dev = e.target.closest('[data-dev]'); if (!dev) return; const id = +dev.dataset.dev; const d = S.rgb.devices.find((x) => x.deviceId === id);
      if (!d) return;
      const button = e.target.closest('[data-calibrate]');
      if (button) { this.calibrate(d, d.zones.find((z) => z.id === +button.dataset.calibrate)); return; }
      let s = ledSelection(d);
      if (e.target.matches('.devsel')) s = e.target.checked ? new Set(d.leds.map((_, i) => i)) : new Set();
      else if (e.target.closest('.zsel')) { const z = e.target.closest('.zsel'); const a = +z.dataset.a, b = +z.dataset.b; let all = true; for (let i = a; i < b; i++) if (!s.has(i)) all = false; for (let i = a; i < b; i++) all ? s.delete(i) : s.add(i); }
      else if (e.target.closest('.led-dot')) { const i = +e.target.closest('.led-dot').dataset.led; s.has(i) ? s.delete(i) : s.add(i); }
      else return; S.ledSel.set(d.key || id, s); this.paint();
    });
    this.paint();
  },
  feedback(errors) {
    if (S.page !== 'leds') return;
    const status = $('#ledStatus');
    status.textContent = errors.join(' · ');
    status.classList.toggle('hidden', !errors.length);
  },
  calibrate(device, zone) {
    if (!zone) return;
    const saved = S.cfg.ledCalibration?.[device.key]?.[zone.name] || { order: 'RGB', gains: [1, 1, 1] };
    const modal = $('#modal');
    $('#modalCard').innerHTML = `<h3>Étalonner ${esc(zone.name)}</h3><p class="muted small">${esc(device.name)}</p>
      <div class="field"><label for="ledOrder">Ordre des couleurs</label><select id="ledOrder">${['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'].map((order) => `<option ${order === saved.order ? 'selected' : ''}>${order}</option>`).join('')}</select></div>
      <div class="row wrap" style="margin-top:12px">${['Rouge', 'Vert', 'Bleu'].map((channel, i) => `<label class="field small" for="ledGain${i}">${channel} (%)<input type="number" id="ledGain${i}" min="0" max="200" step="1" value="${Math.round(saved.gains[i] * 100)}"></label>`).join('')}</div>
      <div id="ledCalibrationError" class="muted small" role="status"></div>
      <div class="row" style="margin-top:16px;justify-content:flex-end"><button class="btn" id="ledCancelCal">Annuler</button><button class="btn primary" id="ledSaveCal">Appliquer</button></div>`;
    $('#ledCancelCal').onclick = () => modal.classList.add('hidden');
    $('#ledSaveCal').onclick = async () => {
      const gains = [0, 1, 2].map((i) => $('#ledGain' + i).valueAsNumber / 100);
      if (gains.some((n) => !Number.isFinite(n) || n < 0 || n > 2)) {
        $('#ledCalibrationError').textContent = 'Saisissez une valeur de 0 à 200 % pour chaque couleur.';
        return;
      }
      const btn = $('#ledSaveCal'); btn.disabled = true;
      try {
        const result = await api.invoke('rgb:calibrate', { deviceKey: device.key, zoneId: zone.id, order: $('#ledOrder').value, gains });
        if (result.errors.length) $('#ledCalibrationError').textContent = result.errors.join(' · ');
        else modal.classList.add('hidden');
      } catch (error) { $('#ledCalibrationError').textContent = error.message; }
      finally { btn.disabled = false; }
    };
    modal.classList.remove('hidden');
  },
  paint() {
    const devs = S.rgb.devices;
    $('#devs').innerHTML = devs.length ? devs.map((d) => {
      const s = ledSelection(d); let idx = 0;
      const zones = (d.zones.length ? d.zones : [{ name: 'LED', ledsCount: d.leds.length }]).map((z) => {
        const adjust = d.key && z.ledsCount ? `<button class="btn small ghost" data-calibrate="${z.id}">Étalonner</button>` : '';
        if (z.ledsCount > 16) { const a = idx, b = idx + z.ledsCount; idx = b; const all = Array.from({ length: z.ledsCount }, (_, k) => a + k).every((i) => s.has(i));
          return `<div class="zone"><div class="row"><div class="zn">${esc(z.name)} · ${z.ledsCount} LED</div>${adjust}</div><button class="btn small zsel ${all ? 'primary' : ''}" data-a="${a}" data-b="${b}">${all ? 'Zone sélectionnée' : 'Sélectionner la zone'}</button></div>`; }
        const dots = Array.from({ length: z.ledsCount }, () => { const i = idx++; const c = d.colors?.[i] || { red: 40, green: 40, blue: 40 }; return `<div class="led-dot ${s.has(i) ? 'on' : ''}" data-led="${i}" title="${esc(d.leds[i]?.name || 'LED ' + (i + 1))}" style="background:rgb(${c.red},${c.green},${c.blue})"></div>`; }).join('');
        return `<div class="zone"><div class="row"><div class="zn">${esc(z.name)} · ${z.ledsCount} LED</div>${adjust}</div><div class="leds">${dots}</div></div>`;
      }).join('');
      return `<div class="card" style="margin-bottom:12px" data-dev="${d.deviceId}"><div class="dev-head"><input type="checkbox" class="devsel" ${s.size === d.leds.length && s.size ? 'checked' : ''}><b>${esc(d.name)}</b><span class="muted small">${esc(d.vendor || '')} · ${d.leds.length} LED</span></div>${zones}</div>`;
    }).join('') : `<div class="card empty">Aucun périphérique RGB détecté.<br><span class="small">Les cartes mères ASRock (Polychrome), Corsair, NZXT, ASUS Aura, etc. sont gérées via OpenRGB. Lancez l'application en administrateur puis « Rescanner ».</span></div>`;
    const targets = ledTargets();
    const n = targets.reduce((a, t) => a + (t.ledIds ? t.ledIds.length : S.rgb.devices.find((d) => d.deviceId === t.deviceId).leds.length), 0);
    $('#ledCount').textContent = n + ' LED sélectionnée' + (n > 1 ? 's' : '');
    const selectedDevices = devs.filter((d) => targets.some((t) => t.deviceId === d.deviceId));
    const effects = (selectedDevices[0]?.effects || []).filter((effect) => selectedDevices.every((d) => d.effects.some((e) => e.name.toLowerCase() === effect.name.toLowerCase())));
    const sel = $('#ledMode');
    sel.innerHTML = '<option value="">Effet…</option>' + effects.map((e) => `<option value="${esc(e.name)}">${esc(e.label)}</option>`).join('');
    sel.disabled = !effects.length;
    sel.value = effects.some((e) => e.name === S.led.mode) ? S.led.mode : '';
    $('#ledSpeed').disabled = !sel.value || !selectedDevices.some((d) => d.effects.some((e) => e.name === sel.value && e.speed));
    $('#ledEffectScope').textContent = !targets.length ? 'Sélectionnez des LED pour afficher les effets disponibles.'
      : !effects.length ? 'Aucun effet commun aux périphériques sélectionnés.' : targets.some((t) => t.ledIds) ? 'Un effet natif s’applique à tout le périphérique.' : '';
  },
};

/* ---------- Règles ---------- */
const OPS = { '>=': '≥', '>': '>', '<=': '≤', '<': '<' };
function actionTxt(a) {
  if (a.type === 'fan') return `ventilateurs <span class="pill">${a.fanIds?.length ? a.fanIds.map((i) => esc(fanName(i))).join(', ') : 'aucun'}</span> à <span class="pill">${a.pct} %</span>`;
  const tg = a.targets?.length ? a.targets.map((t) => esc(S.rgb.devices.find((d) => d.deviceId === t.deviceId)?.name || 'périphérique ' + t.deviceId)).join(', ') : 'toutes les LED';
  return a.off ? `LED <span class="pill">${tg}</span> éteintes` : `LED <span class="pill">${tg}</span> en <span class="pill" style="background:${rgb2hex(a.color)};color:#000">couleur</span>`;
}
pages.rules = {
  render() {
    $('#main').innerHTML = `<div class="row between"><div><h1>Règles</h1><div class="sub">« Si la température dépasse un seuil, alors… sinon… ». Une règle active prend le dessus sur les courbes et le mode manuel.</div></div>
      <div class="row"><button class="btn small" id="exRule">Ajouter l'exemple (≥ 50 °C)</button><button class="btn primary" id="newRule">+ Nouvelle règle</button></div></div><div class="list" id="rules"></div>`;
    $('#newRule').onclick = () => this.edit({ id: uid(), name: 'Nouvelle règle', enabled: true, source: 'max', op: '>=', value: 50, then: [{ type: 'fan', fanIds: ctlFans().map((f) => f.id), pct: 80 }], else: [{ type: 'fan', fanIds: ctlFans().map((f) => f.id), pct: 0 }] }, true);
    $('#exRule').onclick = () => { S.cfg.rules.push({ id: uid(), name: 'Refroidir au-delà de 50 °C', enabled: true, source: 'max', op: '>=', value: 50, then: [{ type: 'fan', fanIds: ctlFans().map((f) => f.id), pct: 80 }], else: [{ type: 'fan', fanIds: ctlFans().map((f) => f.id), pct: 0 }] }); saveCfg({ rules: S.cfg.rules }); this.render(); this.update(); };
  },
  update() {
    if (S.page !== 'rules') return; const act = S.snap?.engine?.rules || {};
    $('#rules').innerHTML = S.cfg.rules.length ? S.cfg.rules.map((r) => `<div class="card rule" data-id="${esc(r.id)}"><label class="switch"><input type="checkbox" class="ren" ${r.enabled ? 'checked' : ''}><span></span></label>
      <div class="txt"><b>${esc(r.name)}</b> ${act[r.id] ? '<span class="pill on">active</span>' : ''}<div class="small muted" style="margin-top:6px">Si <span class="pill">${SRC_SHORT[r.source]}</span> ${OPS[r.op]} <span class="pill">${r.value} °C</span> → ${(r.then || []).map(actionTxt).join(' ; ') || '—'}${(r.else || []).length ? `<br>Sinon → ${r.else.map(actionTxt).join(' ; ')}` : ''}</div></div>
      <button class="btn small redit">Modifier</button><button class="btn small danger rdel">Supprimer</button></div>`).join('') : '<div class="card empty">Aucune règle. Essayez l\'exemple « ≥ 50 °C » pour voir comment ça marche.</div>';
    if (this._sig !== JSON.stringify(S.cfg.rules)) this._sig = JSON.stringify(S.cfg.rules);
  },
  edit(draft, isNew) {
    draft = JSON.parse(JSON.stringify(draft)); const m = $('#modal'), card = $('#modalCard');
    const fanChips = (a, k) => ctlFans().map((f) => `<span class="chip ${a.fanIds?.includes(f.id) ? 'on' : ''}" data-k="${k}" data-id="${esc(f.id)}">${esc(f.name)}</span>`).join('') || '<span class="muted small">Aucun ventilateur</span>';
    const act = (list, key) => list.map((a, i) => `<div class="act" data-list="${key}" data-i="${i}"><div class="row between"><select class="atype"><option value="fan" ${a.type === 'fan' ? 'selected' : ''}>Vitesse des ventilateurs</option><option value="led" ${a.type === 'led' ? 'selected' : ''}>Couleur des LED</option></select><button class="btn small ghost adel">Retirer</button></div>
      ${a.type === 'fan' ? `<div class="chips">${fanChips(a, key + i)}</div>${(S.cfg.groups || []).length ? `<div class="chips"><span class="muted small">Groupes :</span>${S.cfg.groups.map((g) => `<span class="chip ${g.members.length && g.members.every((id) => a.fanIds?.includes(id)) ? 'on' : ''}" data-grp="${esc(g.id)}">${esc(g.name)}</span>`).join('')}</div>` : ''}<div class="row"><input type="range" class="apct" min="0" max="100" value="${a.pct}"><b class="mono apv" style="width:46px">${a.pct} %</b></div>`
        : `<div class="chips">${S.rgb.devices.map((d) => `<span class="chip ${(a.targets || []).some((t) => t.deviceId === d.deviceId) ? 'on' : ''}" data-dev="${d.deviceId}">${esc(d.name)}</span>`).join('') || '<span class="muted small">Aucun périphérique RGB (toutes les LED seront ciblées)</span>'}</div>
        <div class="row"><label class="row small"><input type="checkbox" class="aoff" ${a.off ? 'checked' : ''}> Éteindre</label><input type="color" class="acol" value="${rgb2hex(a.color || { r: 255, g: 0, b: 0 })}" ${a.off ? 'disabled' : ''}></div>`}</div>`).join('');
    const draw = () => {
      card.innerHTML = `<h3>${isNew ? 'Nouvelle règle' : 'Modifier la règle'}</h3><div class="field"><label>Nom</label><input type="text" id="rName" value="${esc(draft.name)}"></div>
      <h2>Condition</h2><div class="row wrap">Si <select id="rSrc">${Object.entries(SOURCES).map(([k, v]) => `<option value="${k}" ${draft.source === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <select id="rOp">${Object.entries(OPS).map(([k, v]) => `<option value="${k}" ${draft.op === k ? 'selected' : ''}>${v}</option>`).join('')}</select><input type="number" id="rVal" min="0" max="120" value="${draft.value}"> °C</div>
      <h2>Alors</h2>${act(draft.then, 'then')}<button class="btn small" data-add="then">+ Action</button>
      <h2>Sinon (quand la condition n'est plus vraie)</h2>${act(draft.else, 'else')}<button class="btn small" data-add="else">+ Action</button>
      <div class="row between" style="margin-top:20px"><span class="muted small">Retour automatique avec 2 °C d'hystérésis pour éviter les oscillations.</span><div class="row"><button class="btn" id="rCancel">Annuler</button><button class="btn primary" id="rSave">Enregistrer</button></div></div>`;
      $$('input[type=range]', card).forEach(paintRange);
    };
    draw(); m.classList.remove('hidden');
    card.oninput = (e) => {
      const t = e.target; if (t.id === 'rName') draft.name = t.value; if (t.id === 'rVal') draft.value = +t.value;
      const a = t.closest('.act'); if (!a) return; const x = draft[a.dataset.list][+a.dataset.i];
      if (t.matches('.apct')) { x.pct = +t.value; $('.apv', a).textContent = t.value + ' %'; paintRange(t); } if (t.matches('.acol')) x.color = hex2rgb(t.value);
    };
    card.onchange = (e) => {
      const t = e.target; if (t.id === 'rSrc') draft.source = t.value; if (t.id === 'rOp') draft.op = t.value;
      const a = t.closest('.act'); if (!a) return; const x = draft[a.dataset.list][+a.dataset.i];
      if (t.matches('.atype')) { Object.keys(x).forEach((k) => delete x[k]); Object.assign(x, t.value === 'fan' ? { type: 'fan', fanIds: ctlFans().map((f) => f.id), pct: 50 } : { type: 'led', targets: [], color: { r: 255, g: 0, b: 0 }, off: false }); draw(); }
      if (t.matches('.aoff')) { x.off = t.checked; draw(); }
    };
    card.onclick = (e) => {
      const t = e.target;
      if (t.id === 'rCancel') return m.classList.add('hidden');
      if (t.id === 'rSave') { const i = S.cfg.rules.findIndex((r) => r.id === draft.id); i >= 0 ? (S.cfg.rules[i] = draft) : S.cfg.rules.push(draft); saveCfg({ rules: S.cfg.rules }); m.classList.add('hidden'); pages.rules.update(); return; }
      if (t.dataset.add) { draft[t.dataset.add].push({ type: 'fan', fanIds: ctlFans().map((f) => f.id), pct: 50 }); return draw(); }
      const a = t.closest('.act'); if (!a) return; const list = draft[a.dataset.list], x = list[+a.dataset.i];
      if (t.matches('.adel')) { list.splice(+a.dataset.i, 1); return draw(); }
      if (t.matches('.chip')) {
        if (t.dataset.grp) { const g = S.cfg.groups.find((q) => q.id === t.dataset.grp); const members = visibleMembers(g); const s = new Set(x.fanIds || []); const all = members.every((id) => s.has(id)); members.forEach((id) => (all ? s.delete(id) : s.add(id))); x.fanIds = [...s]; }
        else if (t.dataset.id) { const s = new Set(x.fanIds || []); s.has(t.dataset.id) ? s.delete(t.dataset.id) : s.add(t.dataset.id); x.fanIds = [...s]; }
        else if (t.dataset.dev) { const id = +t.dataset.dev; x.targets = x.targets || []; const k = x.targets.findIndex((q) => q.deviceId === id); k >= 0 ? x.targets.splice(k, 1) : x.targets.push({ deviceId: id }); }
        draw();
      }
    };
    m.onclick = (e) => { if (e.target === m) m.classList.add('hidden'); };
  },
};
$('#main').addEventListener('click', (e) => {
  const c = e.target.closest('.rule'); if (!c) return; const r = S.cfg.rules.find((x) => x.id === c.dataset.id); if (!r) return;
  if (e.target.matches('.redit')) pages.rules.edit(r, false);
  if (e.target.matches('.rdel')) { S.cfg.rules = S.cfg.rules.filter((x) => x.id !== r.id); saveCfg({ rules: S.cfg.rules }); pages.rules.update(); }
});
$('#main').addEventListener('change', (e) => { if (e.target.matches('.ren')) { const r = S.cfg.rules.find((x) => x.id === e.target.closest('.rule').dataset.id); r.enabled = e.target.checked; saveCfg({ rules: S.cfg.rules }); } });

/* ---------- Modes ---------- */
const MODE_LED = { custom: 'Réglages LED mémorisés (couleurs et effets)', keep: 'Ne pas toucher aux LED', color: 'Appliquer la couleur LED actuelle', off: 'Éteindre les LED' };
function shortcutFromEvent(e) {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return null;
  const mods = []; if (e.ctrlKey) mods.push('Ctrl'); if (e.altKey) mods.push('Alt'); if (e.shiftKey) mods.push('Shift'); if (e.metaKey) mods.push('Super');
  let k = e.key; if (k === ' ') k = 'Space'; else if (k.startsWith('Arrow')) k = k.slice(5); else if (k.length === 1) k = k.toUpperCase();
  return mods.length ? [...mods, k].join('+') : false;
}
async function saveMode(p) {
  const r = await api.invoke('mode:save', p);
  if (r.failed.length) toast('Raccourci indisponible (déjà utilisé par Windows ou une autre application) : ' + r.failed.join(', '));
  return r;
}
async function exportProfiles() {
  const r = await api.invoke('profiles:export');
  if (r.canceled) return;
  toast(r.error || `${r.modes} mode(s) et ${r.ledProfiles} profil(s) lighting exportés`);
}
async function importProfiles() {
  const r = await api.invoke('profiles:import:pick');
  if (r.canceled) return;
  if (r.error) return toast(r.error);
  const { modes, ledProfiles, duplicates } = r.preview;
  const list = (items, label) => items.length ? `<div class="muted small" style="margin-top:8px"><b>${label}</b> : ${items.map((x) => esc(x.name) + (x.duplicate ? ' <span class="pill">existe déjà</span>' : '')).join(', ')}</div>` : '';
  const modal = $('#modal'), card = $('#modalCard');
  card.innerHTML = `<h3>Importer des profils</h3>${list(modes, 'Modes')}${list(ledProfiles, 'Profils lighting')}
    ${duplicates ? `<div class="field" style="margin-top:14px"><label>${duplicates} élément(s) existent déjà (même identifiant ou même nom). Que faire ?</label>
      <select id="iStrategy"><option value="merge">Fusionner : compléter l'existant avec le contenu du fichier</option><option value="replace">Remplacer : écraser l'existant par le fichier</option></select></div>` : '<div class="muted small" style="margin-top:14px">Tout sera ajouté.</div>'}
    <div class="row" style="margin-top:20px;justify-content:flex-end"><button class="btn" id="iNo">Annuler</button><button class="btn primary" id="iOk">Importer</button></div>`;
  modal.classList.remove('hidden');
  $('#iNo').onclick = () => modal.classList.add('hidden');
  $('#iOk').onclick = async () => {
    const res = await api.invoke('profiles:import:apply', { strategy: $('#iStrategy')?.value || 'merge' });
    modal.classList.add('hidden');
    if (res.error) return toast(res.error);
    toast(`Import terminé : ${res.added} ajouté(s), ${res.updated} mis à jour`);
    if (res.shortcutsCleared.length) toast('Raccourci retiré (déjà utilisé) : ' + res.shortcutsCleared.join(', '));
    if (res.failed.length) toast('Raccourci indisponible (déjà utilisé par Windows ou une autre application) : ' + res.failed.join(', '));
    pages.modes.update?.();
  };
}
pages.modes = {
  render() {
    $('#main').innerHTML = `<div class="row between wrap"><div><h1>Modes</h1><div class="sub">Un mode mémorise la configuration des ventilateurs (manuel, courbe ou auto), l'état des règles et l'éclairage.<br>Basculez avec un raccourci clavier global, le tableau de bord ou le menu de l'icône dans la zone de notification.</div></div>
      <div class="row">${S.cfg.modes.length ? '' : '<button class="btn" id="mStarter">Créer Travail / Gaming / Veille</button>'}<button class="btn" id="mExport" title="Enregistre les modes et profils lighting dans un fichier JSON">Exporter</button><button class="btn" id="mImport" title="Charge des modes et profils lighting depuis un fichier JSON">Importer</button><button class="btn primary" id="mNew">+ Nouveau mode</button></div></div>
      <div class="grid g2" id="modeList"></div>
      <div class="card" style="margin-top:18px"><b>Sauvegarde automatique</b><ol class="muted small" style="margin:8px 0 0 18px;line-height:1.7"><li>Réglez les ventilateurs, courbes, règles et LED comme vous les voulez.</li><li>Cliquez sur « Nouveau mode » pour mémoriser ces réglages.</li><li>Activez un mode puis ajustez ses réglages : chaque modification est enregistrée automatiquement dans ce mode.</li></ol><div class="muted small">Les noms et le masquage des ventilateurs, les groupes et les réglages de l’application sont communs à tous les modes.</div></div>`;
    $('#mNew').onclick = () => this.edit(null);
    $('#mExport').onclick = exportProfiles;
    $('#mImport').onclick = importProfiles;
    const st = $('#mStarter'); if (st) st.onclick = async () => {
      for (const [name, sc, led] of [['Travail', 'Ctrl+Alt+1', 'keep'], ['Gaming', 'Ctrl+Alt+2', 'color'], ['Veille', 'Ctrl+Alt+3', 'off']]) await saveMode({ name, shortcut: sc, ledKind: led });
      toast('3 modes créés : activez-en un, ses modifications seront enregistrées automatiquement'); this.render(); this.update();
    };
    $('#modeList').addEventListener('click', async (e) => {
      const card = e.target.closest('[data-id]'); if (!card) return; const id = card.dataset.id; const m = S.cfg.modes.find((x) => x.id === id);
      if (e.target.matches('.mact')) api.invoke('mode:apply', { id });
      else if (e.target.matches('.medit')) this.edit(m);
      else if (e.target.matches('.mupd')) { await saveMode({ id, name: m.name, shortcut: m.shortcut, ledKind: m.led?.kind, capture: true }); toast('Mode « ' + m.name + ' » mis à jour avec l\'état actuel'); }
      else if (e.target.matches('.mdel')) api.invoke('mode:delete', { id });
    });
  },
  update() {
    if (S.page !== 'modes') return; const box = $('#modeList'); if (!box) return;
    box.innerHTML = S.cfg.modes.map((m) => { const visible = Object.entries(m.fans || {}).filter(([id]) => !S.cfg.fans[id]?.hidden).map(([, f]) => f); const nf = visible.length, cur = visible.filter((f) => f.mode === 'curve').length, man = visible.filter((f) => f.mode === 'manual').length;
      return `<div class="card mode-card ${S.cfg.activeMode === m.id ? 'active' : ''}" data-id="${esc(m.id)}"><div class="row between"><b style="font-size:16px">${esc(m.name)}</b>${S.cfg.activeMode === m.id ? '<span class="pill on">actif · sauvegarde auto</span>' : ''}</div>
        <div class="muted small" style="margin:8px 0 12px">${nf} ventilateur(s) : ${cur} sur courbe, ${man} manuel(s), ${nf - cur - man} auto · LED : ${MODE_LED[m.led?.kind || 'keep'].toLowerCase()}<br>Raccourci : ${m.shortcut ? `<span class="kbd">${esc(m.shortcut)}</span>` : 'aucun'}</div>
        <div class="row wrap"><button class="btn primary small mact">Activer</button><button class="btn small medit">Modifier</button><button class="btn small mupd" title="Remplace le contenu du mode par l'état actuel">Mettre à jour avec l'état actuel</button><button class="btn small danger mdel">Supprimer</button></div></div>`; }).join('') || '<div class="card empty" style="grid-column:1/-1">Aucun mode pour le moment.</div>';
  },
  edit(m) {
    const modal = $('#modal'), card = $('#modalCard'); const d = m ? { ...m } : { name: '', shortcut: '', led: { kind: 'custom' } };
    card.innerHTML = `<h3>${m ? 'Modifier le mode' : 'Nouveau mode'}</h3>
      <div class="field"><label>Nom</label><input type="text" id="mName" value="${esc(d.name)}" maxlength="30" placeholder="Travail, Gaming, Veille…"></div>
      <div class="field" style="margin-top:12px"><label>Raccourci clavier global (cliquez puis appuyez sur la combinaison ; Échap pour effacer)</label><input type="text" id="mKey" readonly value="${esc(d.shortcut || '')}" placeholder="Ex. Ctrl+Alt+1" style="cursor:pointer"></div>
      <div class="field" style="margin-top:12px"><label>Éclairage à l'activation</label><select id="mLed">${Object.entries(MODE_LED).map(([k, v]) => `<option value="${k}" ${(d.led?.kind || 'keep') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="muted small" style="margin-top:12px">${m ? `<label class="row"><input type="checkbox" id="mCap"> Remplacer le contenu par l'état actuel (ventilateurs, règles, couleur LED)</label>` : 'Le mode enregistre l\'état actuel : ventilateurs, règles actives et couleur LED.'}</div>
      <div class="row" style="margin-top:20px;justify-content:flex-end"><button class="btn" id="mNo">Annuler</button><button class="btn primary" id="mOk">Enregistrer</button></div>`;
    modal.classList.remove('hidden'); $('#mName').focus();
    $('#mKey').onkeydown = (e) => { e.preventDefault(); if (['Escape', 'Backspace', 'Delete'].includes(e.key)) { e.target.value = ''; return; } const sc = shortcutFromEvent(e); if (sc === false) toast('Ajoutez Ctrl, Alt ou Maj à la touche'); else if (sc) e.target.value = sc; };
    $('#mNo').onclick = () => modal.classList.add('hidden');
    $('#mOk').onclick = async () => { const name = $('#mName').value.trim(); if (!name) return toast('Donnez un nom au mode');
      await saveMode({ id: m?.id, name, shortcut: $('#mKey').value, ledKind: $('#mLed').value, capture: m ? $('#mCap').checked : true }); modal.classList.add('hidden'); toast('Mode « ' + name + ' » enregistré'); };
  },
};

/* ---------- Matériel ---------- */
pages.hw = {
  async render() {
    $('#main').innerHTML = '<h1>Matériel détecté</h1><div class="sub">Inventaire des capteurs, ventilateurs et périphériques RGB trouvés sur ce PC.</div><div id="hwBody"><div class="card empty">Analyse…</div></div>';
    const inv = await api.invoke('hardware:inventory'); const fr = ctlFans().length, ro = fans().length - fr;
    const hiddenSensors = new Set(allFans().filter((f) => S.cfg.fans[f.id]?.hidden).flatMap((f) => [f.id, f.rpmId]));
    const byHw = {}; for (const s of inv.sensors) if (!hiddenSensors.has(s.i)) (byHw[s.h] ||= []).push(s);
    const unit = { Temperature: '°C', Fan: 'tr/min', Control: '%', Load: '%', Power: 'W', Clock: 'MHz' };
    $('#hwBody').innerHTML = `${inv.mock ? `<div class="banner warn">Mode simulation : ${esc(inv.reason || '')}</div>` : ''}
      <div class="grid g3"><div class="card"><div class="muted small">Composants</div><div style="font-size:26px;font-weight:700">${inv.hardware.length}</div></div>
      <div class="card"><div class="muted small">Ventilateurs contrôlables</div><div style="font-size:26px;font-weight:700">${fr}</div><div class="muted small">+ ${ro} en lecture seule</div></div>
      <div class="card"><div class="muted small">Périphériques RGB</div><div style="font-size:26px;font-weight:700">${S.rgb.devices.length}</div><div class="muted small">${S.rgb.devices.reduce((a, d) => a + d.leds.length, 0)} LED au total</div></div></div>
      <h2>Capteurs par composant</h2>${Object.entries(byHw).map(([h, list]) => `<div class="card" style="margin-bottom:12px"><b>${esc(h)}</b><table><tr><th>Type</th><th>Capteur</th><th>Valeur</th></tr>${list.map((s) => `<tr><td class="muted">${s.t}${s.ctl ? ' (contrôlable)' : ''}</td><td>${esc(s.n)}</td><td class="mono">${s.v ?? '—'} ${unit[s.t] || ''}</td></tr>`).join('')}</table></div>`).join('') || '<div class="card empty">Aucun capteur.</div>'}
      <h2>Périphériques RGB</h2>${S.rgb.devices.map((d) => `<div class="card" style="margin-bottom:8px"><b>${esc(d.name)}</b> <span class="muted small">${esc(d.vendor || '')} · ${d.leds.length} LED · ${d.zones.length} zone(s) · modes : ${d.modes.map((m) => esc(m.name)).join(', ')}</span></div>`).join('') || '<div class="card empty">Aucun périphérique RGB.</div>'}`;
  },
};

/* ---------- Réglages ---------- */
pages.settings = {
  render() {
    const s = S.cfg.settings; const sw = (id, on) => `<label class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><span></span></label>`;
    $('#main').innerHTML = `<h1>Réglages</h1><div class="sub">Comportement de l'application</div><div class="card" style="display:flex;flex-direction:column;gap:18px;max-width:720px">
      <div class="row between"><div><b>Démarrer avec Windows</b><div class="muted small">Lance l'application au démarrage de la session, avec les droits administrateur (tâche planifiée), sans demande UAC.</div></div>${sw('sAuto', S.autostart)}</div>
      <div class="row between"><div><b>Démarrer réduit dans la zone de notification</b><div class="muted small">Au démarrage automatique, la fenêtre reste cachée.</div></div>${sw('sMin', s.startMinimized)}</div>
      <div class="row between"><div><b>Fermer = réduire dans la zone de notification</b><div class="muted small">La croix masque la fenêtre ; les courbes et règles continuent de s'appliquer. Quittez via le menu de l'icône.</div></div>${sw('sTray', s.closeToTray)}</div>
      <div class="row between"><div><b>Notifications</b><div class="muted small">Notifications Windows et messages temporaires. Le journal et les alertes de sécurité restent consultables dans le tableau de bord.</div></div>${sw('sNotifications', s.notificationsEnabled)}</div>
      <div class="row between"><div><b>Sécurité thermique</b><div class="muted small">Si le CPU ou le GPU atteint cette température, tous les ventilateurs passent à 100 % quoi qu'il arrive.</div></div><div class="row">${sw('sSaf', s.safetyEnabled)}<input type="number" id="sSafT" min="60" max="105" value="${s.safetyTemp}"> °C</div></div>
      <div class="row"><button class="btn danger" id="sQuit">Quitter Light/Fan Control</button><span class="muted small">À la fermeture, les ventilateurs reviennent au contrôle automatique de la carte mère.</span></div></div>
      <h2>Visibilité des ventilateurs</h2><div class="sub">Masquez un ventilateur partout dans Light/Fan Control ou rétablissez-le ici. Son fonctionnement et la sécurité thermique sont conservés.</div><div class="card" id="fanVisibility" style="max-width:720px"></div>
      <div class="muted small" style="margin-top:16px">Light/Fan Control ${esc(S.version)} · capteurs : LibreHardwareMonitor (MPL-2.0) · LED : OpenRGB (GPL-2.0)</div>`;
    $('#sAuto').onchange = async (e) => { S.autostart = await api.invoke('autostart:set', e.target.checked); toast(S.autostart ? 'Démarrage automatique activé' : 'Démarrage automatique désactivé'); e.target.checked = S.autostart; };
    const set = (k, v) => saveCfg({ settings: { [k]: v } });
    $('#sMin').onchange = (e) => set('startMinimized', e.target.checked); $('#sTray').onchange = (e) => set('closeToTray', e.target.checked);
    $('#sNotifications').onchange = (e) => { S.cfg.settings.notificationsEnabled = e.target.checked; if (!e.target.checked) $('#toasts').innerHTML = ''; set('notificationsEnabled', e.target.checked); };
    $('#sSaf').onchange = (e) => set('safetyEnabled', e.target.checked); $('#sSafT').onchange = (e) => set('safetyTemp', clamp(+e.target.value, 60, 105));
    $('#sQuit').onclick = () => api.invoke('app:quit');
    $('#fanVisibility').onclick = (e) => { const b = e.target.closest('[data-visibility]'); if (b) api.invoke('fan:meta', { id: b.dataset.visibility, hidden: b.dataset.hidden === 'true' }); };
    this.update();
  },
  update() {
    const box = $('#fanVisibility'); if (!box) return;
    const known = new Map(allFans().map((f) => [f.id, f]));
    for (const [id, c] of Object.entries(S.cfg.fans)) if (c.hidden && !known.has(id)) known.set(id, { id, name: c.label || id, hw: 'Non détecté actuellement' });
    box.innerHTML = [...known.values()].map((f) => { const hidden = !!S.cfg.fans[f.id]?.hidden; return `<div class="row between" style="padding:8px 0;gap:12px"><div><b>${esc(f.name)}</b><div class="muted small">${esc(f.hw)} · ${hidden ? 'Masqué' : 'Visible'}</div></div><button class="btn small" data-visibility="${esc(f.id)}" data-hidden="${!hidden}">${hidden ? 'Rétablir' : 'Masquer'}</button></div>`; }).join('') || '<div class="muted small">Aucun ventilateur détecté.</div>';
  },
};

/* ---------- démarrage ---------- */
function badge() {
  const b = $('#modeBadge'); const m = S.mock || S.snap?.mock;
  b.className = 'badge ' + (m ? 'warn' : S.snap?.admin ? 'ok' : ''); b.innerHTML = `<span class="d"></span>${m ? 'Simulation' : S.snap?.admin ? 'Capteurs réels' : 'Connexion…'}`;
}
(async function init() {
  const d = await api.invoke('init'); Object.assign(S, { cfg: d.cfg, snap: d.snap, rgb: d.rgb, events: d.events, mock: d.mock, autostart: d.autostart, version: d.version });
  api.on('snapshot', (snap) => {
    S.snap = snap; S.mock = snap.mock;
    for (const k of ['cpu', 'gpu']) if (snap[k].temp != null) { S.hist[k].push(snap[k].temp); if (S.hist[k].length > 120) S.hist[k].shift(); }
    badge(); pages[S.page].update?.();
  });
  api.on('config', (cfg) => { const switched = S.cfg.activeMode !== cfg.activeMode || S.cfg.activeLedProfile !== cfg.activeLedProfile; S.cfg = cfg; if (!cfg.settings.notificationsEnabled) $('#toasts').innerHTML = ''; if (switched && ['curves', 'leds'].includes(S.page)) pages[S.page].render(); else if (S.page === 'leds') $('#profileBar').firstChild && ($('#profileBar').innerHTML = profileBarHtml() + '<button class="btn small ghost" id="profileEdit" title="Renommer le profil actif et lui associer un raccourci">✎ Profil</button>', $('#profileEdit').onclick = () => editProfile(S.cfg.ledProfiles.find((p) => p.id === S.cfg.activeLedProfile))); pages[S.page].update?.(); });
  api.on('rgb', (r) => {
    const statusChanged = S.rgb.status.ok !== r.status.ok;
    S.rgb = r;
    if (S.page === 'leds') {
      pages.leds.paint();
      if (statusChanged) pages.leds.feedback(r.status.ok ? [] : [r.status.message]);
    }
  });
  api.on('event', (e) => { S.events.unshift(e); if (e.type === 'warn') toast(e.msg); if (S.page === 'dash') pages.dash.update(); });
  badge(); go('dash');
  if (location.hash === '#test') window.__S = S;
})();
