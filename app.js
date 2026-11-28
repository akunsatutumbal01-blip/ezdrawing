(() => {
'use strict';

/* ------------------------------------------------------------------ *
 *  Bantu Gambar — meja jiplak digital
 *  Semua berjalan di browser: kamera via getUserMedia, gambar diproses
 *  di <canvas>, pengaturan di localStorage, riwayat gambar di IndexedDB.
 * ------------------------------------------------------------------ */

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const SK = 'bantuGambar.v3';
const CUR = 'bantuGambar.current';
const MAX_SIDE = 1600;     // sisi terpanjang gambar referensi setelah diperkecil
const MAX_RECENT = 8;
const coarse = matchMedia('(pointer:coarse)').matches;

const DEF = {
  op: 45, x: 0, y: 0, scale: 100, rot: 0, fx: 1, fy: 1,
  mode: 'none', edgeT: 20, silT: 50, contrast: 100, bright: 0, invert: false,
  line: '#d6361c', grid: 0, gridColor: '#d6361c', bg: 'paper', wake: true
};
const POS_KEYS = ['x', 'y', 'scale', 'rot', 'fx', 'fy'];
const LOOK_KEYS = ['op', 'mode', 'edgeT', 'silT', 'contrast', 'bright', 'invert', 'line'];

const S = Object.assign({}, DEF, readSettings());
const R = {
  stream: null, track: null, facing: 'environment', mirror: false, torch: false, camBusy: false,
  data: null, name: '', curId: null, visible: true, locked: false,
  focus: false, fsEntered: false, wakeLock: null, box: { w: 0, h: 0 }, thumbs: []
};

/* ---------- elements ---------- */
const stage = $('stage'), frame = $('frame'), clip = $('clip'), video = $('video'),
  layer = $('layer'), box = $('box'), refC = $('ref'), gridEl = $('grid'),
  emptyEl = $('empty'), lockBadge = $('lockBadge');
const camBtn = $('camBtn'), switchBtn = $('switchBtn'), mirrorBtn = $('mirrorBtn'), torchBtn = $('torchBtn'),
  zoomRow = $('zoomRow'), zoomRange = $('zoomRange'), zoomOut = $('zoomOut');
const pickBtn = $('pickBtn'), pasteBtn = $('pasteBtn'), hideBtn = $('hideBtn'), clearBtn = $('clearBtn'),
  fileInput = $('fileInput'), recentWrap = $('recentWrap'), recentEl = $('recent');
const lockBtn = $('lockBtn'), flipXBtn = $('flipX'), flipYBtn = $('flipY'), invertBtn = $('invertBtn'),
  wakeBtn = $('wakeBtn'), thrRow = $('thrRow'), lineWrap = $('lineWrap');
const fbOp = $('fbOp'), fbLock = $('fbLock'), fbHide = $('fbHide');
const chipCam = $('chipCam'), chipRef = $('chipRef'), chipLock = $('chipLock');
const ranges = [...document.querySelectorAll('input[type=range][data-key]')];

/* ---------- settings ---------- */
function readSettings() {
  try { const v = JSON.parse(localStorage.getItem(SK) || '{}'); return v && typeof v === 'object' ? v : {}; }
  catch (_) { return {}; }
}
let saveT = 0;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => { try { localStorage.setItem(SK, JSON.stringify(S)); } catch (_) {} }, 200);
}

/* ---------- toast ---------- */
const toastEl = $('toast'); let toastT = 0;
function toast(msg, kind) {
  toastEl.textContent = msg;
  toastEl.classList.toggle('err', kind === 'err');
  toastEl.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => toastEl.classList.remove('show'), kind === 'err' ? 4200 : 2400);
}

/* ---------- IndexedDB (riwayat gambar) ---------- */
const DB = {
  p: null,
  open() {
    if (this.p) return this.p;
    this.p = new Promise((res, rej) => {
      if (!('indexedDB' in window)) return rej(new Error('no idb'));
      const r = indexedDB.open('bantu-gambar', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('refs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    this.p.catch(() => {});
    return this.p;
  },
  async run(mode, fn) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('refs', mode);
      const req = fn(t.objectStore('refs'));
      t.oncomplete = () => res(req ? req.result : undefined);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  },
  put(v) { return this.run('readwrite', s => s.put(v)); },
  del(id) { return this.run('readwrite', s => s.delete(id)); },
  get(id) { return this.run('readonly', s => s.get(id)); },
  all() { return this.run('readonly', s => s.getAll()); }
};

/* ================================================================== *
 *  Gambar referensi
 * ================================================================== */
function loadBlob(blob, opt = {}) {
  return new Promise(resolve => {
    if (!blob || (blob.type && !blob.type.startsWith('image/'))) {
      toast('File itu bukan gambar.', 'err'); return resolve(false);
    }
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      URL.revokeObjectURL(url);
      const iw = img.naturalWidth, ih = img.naturalHeight;
      if (!iw || !ih) { toast('Gambar kosong atau rusak.', 'err'); return resolve(false); }
      const k = Math.min(1, MAX_SIDE / Math.max(iw, ih));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(iw * k));
      c.height = Math.max(1, Math.round(ih * k));
      const cx = c.getContext('2d', { willReadFrequently: true });
      cx.drawImage(img, 0, 0, c.width, c.height);
      let data;
      try { data = cx.getImageData(0, 0, c.width, c.height); }
      catch (_) { toast('Gambar ini tidak bisa diproses.', 'err'); return resolve(false); }

      R.data = data;
      R.name = opt.name || 'gambar';
      R.visible = true;
      if (!opt.keep) Object.assign(S, pick(DEF, POS_KEYS));
      if (refC.width !== c.width || refC.height !== c.height) { refC.width = c.width; refC.height = c.height; }
      processNow();
      box.hidden = false;
      updateAspect();
      layoutBox();
      refresh();
      save();

      if (opt.id) {
        R.curId = opt.id;
        try { localStorage.setItem(CUR, opt.id); } catch (_) {}
        renderRecent();
      } else {
        storeRecent(c, R.name);
      }
      resolve(true);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      toast('Gambar tidak bisa dibuka. Coba JPG, PNG, atau WebP.', 'err');
      resolve(false);
    };
    img.src = url;
  });
}

function pick(obj, keys) { const o = {}; keys.forEach(k => { o[k] = obj[k]; }); return o; }

function storeRecent(canvas, name) {
  const id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  R.curId = id;
  try { localStorage.setItem(CUR, id); } catch (_) {}
  canvas.toBlob(async blob => {
    if (!blob) return;
    try {
      await DB.put({ id, name, blob, ts: Date.now() });
      const all = (await DB.all()).sort((a, b) => b.ts - a.ts);
      await Promise.all(all.slice(MAX_RECENT).map(r => DB.del(r.id)));
    } catch (_) { /* penyimpanan tidak tersedia (mis. mode privat) — abaikan */ }
    renderRecent();
  }, 'image/webp', 0.9);
}

async function renderRecent() {
  let list = [];
  try { list = (await DB.all()).sort((a, b) => b.ts - a.ts); } catch (_) {}
  R.thumbs.forEach(u => URL.revokeObjectURL(u));
  R.thumbs = [];
  recentEl.textContent = '';
  recentWrap.hidden = list.length === 0;
  list.forEach(rec => {
    const u = URL.createObjectURL(rec.blob); R.thumbs.push(u);
    const d = document.createElement('div');
    d.className = 'thumb' + (rec.id === R.curId ? ' is-cur' : '');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pick'; b.style.backgroundImage = `url("${u}")`;
    b.title = rec.name; b.setAttribute('aria-label', 'Pakai ' + rec.name);
    b.addEventListener('click', async () => {
      if (rec.id === R.curId && R.data) return;
      await loadBlob(rec.blob, { name: rec.name, id: rec.id });
      DB.put(Object.assign({}, rec, { ts: Date.now() })).then(renderRecent).catch(() => {});
    });
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'x'; x.textContent = '×';
    x.setAttribute('aria-label', 'Hapus ' + rec.name + ' dari riwayat');
    x.addEventListener('click', async () => {
      try { await DB.del(rec.id); } catch (_) {}
      if (rec.id === R.curId) { R.curId = null; try { localStorage.removeItem(CUR); } catch (_) {} }
      renderRecent();
    });
    d.append(b, x);
    recentEl.append(d);
  });
}

function clearRef() {
  R.data = null; R.name = ''; R.curId = null; R.visible = true; R.locked = false;
  try { localStorage.removeItem(CUR); } catch (_) {}
  refC.getContext('2d').clearRect(0, 0, refC.width, refC.height);
  box.hidden = true;
  updateAspect();
  refresh();
  renderRecent();
}

/* ---------- pemrosesan piksel ---------- */
let pending = false;
function processSoon() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; processNow(); });
}
function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

function processNow() {
  const d = R.data; if (!d) return;
  const w = d.width, h = d.height, n = w * h, s = d.data;
  const ctx = refC.getContext('2d');
  const out = ctx.createImageData(w, h), o = out.data;
  const c = S.contrast / 100, b = S.bright * 2.55;
  const lut = new Uint8ClampedArray(256), lutInv = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) { const v = (i - 128) * c + 128 + b; lut[i] = v; lutInv[i] = 255 - v; }
  const L = S.invert ? lutInv : lut;

  if (S.mode === 'none') {
    for (let i = 0; i < s.length; i += 4) { o[i] = L[s[i]]; o[i + 1] = L[s[i + 1]]; o[i + 2] = L[s[i + 2]]; o[i + 3] = s[i + 3]; }
  } else if (S.mode === 'gray') {
    for (let i = 0; i < s.length; i += 4) {
      const g = L[(0.299 * s[i] + 0.587 * s[i + 1] + 0.114 * s[i + 2]) | 0];
      o[i] = o[i + 1] = o[i + 2] = g; o[i + 3] = s[i + 3];
    }
  } else {
    const [lr, lg, lb] = hexRgb(S.line);
    const gray = new Float32Array(n);
    for (let i = 0, p = 0; p < n; i += 4, p++) {
      // area transparan dianggap putih supaya tepinya tidak jadi garis palsu
      const a = s[i + 3] / 255;
      const v = 0.299 * s[i] + 0.587 * s[i + 1] + 0.114 * s[i + 2];
      gray[p] = lut[(v * a + 255 * (1 - a)) | 0];
    }
    if (S.mode === 'edge') {
      const T = S.edgeT * 1.2;
      for (let y = 0; y < h; y++) {
        const ru = (y > 0 ? y - 1 : y) * w, rm = y * w, rd = (y < h - 1 ? y + 1 : y) * w;
        for (let x = 0; x < w; x++) {
          const xl = x > 0 ? x - 1 : x, xr = x < w - 1 ? x + 1 : x;
          const tl = gray[ru + xl], tc = gray[ru + x], tr = gray[ru + xr];
          const ml = gray[rm + xl], mr = gray[rm + xr];
          const bl = gray[rd + xl], bc = gray[rd + x], br = gray[rd + xr];
          const gx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
          const gy = (bl + 2 * bc + br) - (tl + 2 * tc + tr);
          const mag = Math.sqrt(gx * gx + gy * gy);
          const q = (rm + x) * 4;
          o[q] = lr; o[q + 1] = lg; o[q + 2] = lb; o[q + 3] = clamp((mag - T) * 1.6, 0, 255);
        }
      }
    } else { // siluet
      const T = S.silT * 2.55, inv = S.invert;
      for (let p = 0, q = 0; p < n; p++, q += 4) {
        const dark = gray[p] < T;
        o[q] = lr; o[q + 1] = lg; o[q + 2] = lb; o[q + 3] = (inv ? !dark : dark) ? 235 : 0;
      }
    }
  }
  ctx.putImageData(out, 0, 0);
}

/* ---------- tata letak ---------- */
function updateAspect() {
  let ar = 4 / 3;
  if (R.stream && video.videoWidth) ar = video.videoWidth / video.videoHeight;
  else if (R.data) ar = clamp(R.data.width / R.data.height, 0.5, 2.2);
  else if (matchMedia('(max-width:900px) and (orientation:portrait)').matches) ar = 3 / 4;
  frame.style.setProperty('--ar', ar.toFixed(4));
}

function layoutBox() {
  if (!R.data) return;
  const W = clip.clientWidth, H = clip.clientHeight;
  if (!W || !H) return;
  const k = Math.min(W / R.data.width, H / R.data.height);
  const bw = R.data.width * k, bh = R.data.height * k;
  R.box = { w: bw, h: bh };
  box.style.width = bw + 'px'; box.style.height = bh + 'px';
  box.style.left = (W - bw) / 2 + 'px'; box.style.top = (H - bh) / 2 + 'px';
  applyGrid();
}
new ResizeObserver(layoutBox).observe(clip);

function applyGrid() {
  const on = S.grid > 0 && !!R.data && R.visible;
  gridEl.hidden = !on;
  if (!on) return;
  const cell = R.box.w / S.grid;
  gridEl.style.backgroundSize = `${cell}px ${cell}px`;
  gridEl.style.setProperty('--gc', S.gridColor);
  gridEl.style.setProperty('--gw', Math.max(0.5, 1.25 / (S.scale / 100)).toFixed(2) + 'px');
}

/* ---------- sinkronisasi UI ---------- */
const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(Math.round(v));
const FMT = {
  op: v => Math.round(v) + '%', x: sign, y: sign, scale: v => Math.round(v) + '%',
  rot: v => Math.round(v) + '°', thr: v => String(Math.round(v)), contrast: v => Math.round(v) + '%', bright: sign
};
const getKey = k => k === 'thr' ? (S.mode === 'sil' ? S.silT : S.edgeT) : S[k];
function setKey(k, v) { if (k === 'thr') { if (S.mode === 'sil') S.silT = v; else S.edgeT = v; } else S[k] = v; }
const defKey = k => k === 'thr' ? (S.mode === 'sil' ? DEF.silT : DEF.edgeT) : DEF[k];

function applyTransform() {
  const sc = S.scale / 100;
  layer.style.transform = `translate(${S.x}%,${S.y}%) rotate(${S.rot}deg) scale(${S.fx * sc},${S.fy * sc})`;
  refC.style.opacity = R.visible ? S.op / 100 : 0;
  $('roX').textContent = sign(S.x); $('roY').textContent = sign(S.y);
  $('roS').textContent = Math.round(S.scale) + '%'; $('roR').textContent = Math.round(S.rot) + '°';
  $('roO').textContent = Math.round(S.op) + '%';
  applyGrid();
}

function syncRanges() {
  ranges.forEach(r => {
    const k = r.dataset.key, v = getKey(k);
    if (document.activeElement !== r || !r.matches(':active')) r.value = v;
    const out = document.querySelector(`output[data-out="${k}"]`);
    if (out) out.textContent = FMT[k](v);
  });
  fbOp.value = S.op;
}

function refresh() {
  const has = !!R.data;
  applyTransform();
  syncRanges();
  document.querySelectorAll('[data-group]').forEach(g => {
    const cur = String(S[g.dataset.group]);
    g.querySelectorAll('button[data-val]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.val === cur)));
  });
  frame.dataset.bg = S.bg;
  const lineMode = S.mode === 'edge' || S.mode === 'sil';
  thrRow.hidden = !lineMode; lineWrap.hidden = !lineMode;
  invertBtn.disabled = S.mode === 'edge';
  invertBtn.setAttribute('aria-pressed', String(S.invert));
  flipXBtn.setAttribute('aria-pressed', String(S.fx < 0));
  flipYBtn.setAttribute('aria-pressed', String(S.fy < 0));
  wakeBtn.setAttribute('aria-checked', String(S.wake));

  hideBtn.disabled = clearBtn.disabled = !has;
  hideBtn.setAttribute('aria-pressed', String(has && !R.visible));
  hideBtn.firstElementChild.textContent = has && !R.visible ? 'Tampilkan' : 'Sembunyikan';
  fbHide.setAttribute('aria-pressed', String(has && !R.visible));
  fbHide.textContent = has && !R.visible ? 'Tampilkan' : 'Sembunyi';
  lockBtn.setAttribute('aria-pressed', String(R.locked));
  lockBtn.firstElementChild.textContent = R.locked ? 'Terkunci' : 'Kunci';
  fbLock.setAttribute('aria-pressed', String(R.locked));
  fbLock.textContent = R.locked ? 'Terkunci' : 'Kunci';

  emptyEl.hidden = has;
  lockBadge.hidden = !(has && R.locked);
  chipLock.hidden = !(has && R.locked);
  clip.classList.toggle('can-move', has && R.visible && !R.locked);

  const live = !!R.stream;
  camBtn.firstElementChild.textContent = R.camBusy ? 'Membuka kamera…' : live ? 'Matikan kamera' : 'Nyalakan kamera';
  camBtn.classList.toggle('is-live', live);
  camBtn.disabled = R.camBusy;
  const qCam = $('qCam'), qLock = $('qLock'), emptyCam = $('emptyCam');
  qCam.setAttribute('aria-pressed', String(live));
  qCam.disabled = R.camBusy;
  $('qCamTxt').textContent = R.camBusy ? 'Membuka…' : live ? 'Kamera on' : 'Kamera';
  emptyCam.textContent = live ? 'Matikan kamera' : 'Nyalakan kamera';
  emptyCam.disabled = R.camBusy;
  qLock.disabled = !has;
  qLock.setAttribute('aria-pressed', String(has && R.locked));
  qLock.classList.toggle('is-open', !(has && R.locked));
  $('qLockTxt').textContent = has && R.locked ? 'Terkunci' : 'Kunci';
  $('qPickTxt').textContent = has ? 'Ganti gambar' : 'Pilih gambar';
  switchBtn.disabled = mirrorBtn.disabled = !live || R.camBusy;
  mirrorBtn.setAttribute('aria-pressed', String(R.mirror));
  torchBtn.setAttribute('aria-pressed', String(R.torch));
  video.hidden = !live;
  video.classList.toggle('mirror', R.mirror);

  chipCam.classList.toggle('on', live);
  chipCam.lastElementChild.textContent = live ? (R.facing === 'user' ? 'Kamera depan' : 'Kamera aktif') : 'Kamera mati';
  chipRef.classList.toggle('on', has);
  chipRef.lastElementChild.textContent = has ? `${R.name} · ${R.data.width}×${R.data.height}` : 'Tanpa referensi';
}

/* ================================================================== *
 *  Kamera
 * ================================================================== */
function stopTracks() {
  if (R.stream) R.stream.getTracks().forEach(t => t.stop());
  R.stream = null; R.track = null; R.torch = false;
  video.srcObject = null;
}

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('Browser ini tidak bisa membuka kamera. Pastikan halaman dibuka lewat HTTPS.', 'err');
    return false;
  }
  R.camBusy = true; refresh();
  stopTracks();
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: R.facing }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false
    });
    R.stream = s;
    R.track = s.getVideoTracks()[0];
    const st = (R.track.getSettings && R.track.getSettings()) || {};
    if (st.facingMode) R.facing = st.facingMode === 'user' ? 'user' : 'environment';
    R.mirror = R.facing === 'user';
    R.track.addEventListener('ended', () => { if (R.track && R.track.readyState === 'ended') stopCamera(); });
    video.srcObject = s;
    await video.play().catch(() => {});
    setupCaps();
    checkMultipleCams();
    R.camBusy = false;
    updateAspect(); refresh(); wake();
    return true;
  } catch (e) {
    R.camBusy = false; stopTracks(); refresh(); wake();
    const m = {
      NotAllowedError: 'Izin kamera ditolak. Buka pengaturan situs di browser dan izinkan kamera.',
      NotFoundError: 'Tidak ada kamera yang terdeteksi.',
      NotReadableError: 'Kamera sedang dipakai aplikasi lain.',
      OverconstrainedError: 'Kamera ini tidak tersedia.',
      SecurityError: 'Kamera diblokir. Buka halaman lewat HTTPS.'
    }[e && e.name] || ('Gagal membuka kamera: ' + ((e && e.message) || 'tidak diketahui'));
    toast(m, 'err');
    return false;
  }
}

function stopCamera() {
  stopTracks();
  zoomRow.hidden = true; torchBtn.hidden = true;
  updateAspect(); refresh(); wake();
}

function setupCaps() {
  const caps = (R.track && R.track.getCapabilities && R.track.getCapabilities()) || {};
  torchBtn.hidden = !caps.torch;
  if (caps.zoom && caps.zoom.max > caps.zoom.min) {
    zoomRange.min = caps.zoom.min; zoomRange.max = caps.zoom.max; zoomRange.step = caps.zoom.step || 0.1;
    const cur = (R.track.getSettings().zoom) || caps.zoom.min;
    zoomRange.value = cur; zoomOut.textContent = Number(cur).toFixed(1) + '×';
    zoomRow.hidden = false;
  } else zoomRow.hidden = true;
}

async function checkMultipleCams() {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    switchBtn.hidden = devs.filter(d => d.kind === 'videoinput').length < 2;
  } catch (_) {}
}

async function switchCamera() {
  const prev = R.facing;
  R.facing = prev === 'environment' ? 'user' : 'environment';
  const ok = await startCamera();
  if (ok && R.facing === prev) toast('Hanya ada satu kamera di perangkat ini.');
  if (!ok) { R.facing = prev; startCamera(); }
}

video.addEventListener('resize', updateAspect);
video.addEventListener('loadedmetadata', updateAspect);

let zoomT = 0;
zoomRange.addEventListener('input', () => {
  const v = Number(zoomRange.value);
  zoomOut.textContent = v.toFixed(1) + '×';
  clearTimeout(zoomT);
  zoomT = setTimeout(() => { R.track && R.track.applyConstraints({ advanced: [{ zoom: v }] }).catch(() => {}); }, 40);
});
torchBtn.addEventListener('click', async () => {
  if (!R.track) return;
  try { await R.track.applyConstraints({ advanced: [{ torch: !R.torch }] }); R.torch = !R.torch; }
  catch (_) { toast('Senter tidak bisa dinyalakan.', 'err'); }
  refresh();
});

/* ---------- wake lock ---------- */
async function wake() {
  const want = S.wake && (R.stream || R.focus) && document.visibilityState === 'visible';
  if (want && !R.wakeLock && 'wakeLock' in navigator) {
    try {
      R.wakeLock = await navigator.wakeLock.request('screen');
      R.wakeLock.addEventListener('release', () => { R.wakeLock = null; });
    } catch (_) {}
  } else if (!want && R.wakeLock) {
    const l = R.wakeLock; R.wakeLock = null; l.release().catch(() => {});
  }
}
document.addEventListener('visibilitychange', wake);

/* ================================================================== *
 *  Gestur: geser, cubit (zoom + putar), scroll
 * ================================================================== */
const P = new Map(); let G = null;
const canMove = () => !!R.data && R.visible && !R.locked;

function flashLock() {
  lockBadge.classList.remove('flash'); void lockBadge.offsetWidth; lockBadge.classList.add('flash');
}
function beginGesture() {
  const r = clip.getBoundingClientRect();
  const pts = [...P.values()];
  if (pts.length === 1) G = { m: 'pan', r, sx: pts[0].x, sy: pts[0].y, x: S.x, y: S.y };
  else if (pts.length >= 2) {
    const [a, b] = pts;
    G = {
      m: 'pinch', r, d: Math.hypot(b.x - a.x, b.y - a.y) || 1, a: Math.atan2(b.y - a.y, b.x - a.x),
      mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, s: S.scale, rot: S.rot, x: S.x, y: S.y
    };
  } else G = null;
}
clip.addEventListener('pointerdown', e => {
  if (e.target.closest('.empty-card')) return;
  if (!canMove()) { if (R.data && R.locked) flashLock(); return; }
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  try { clip.setPointerCapture(e.pointerId); } catch (_) {}
  P.set(e.pointerId, { x: e.clientX, y: e.clientY });
  clip.classList.add('dragging');
  beginGesture();
});
clip.addEventListener('pointermove', e => {
  if (!P.has(e.pointerId) || !G) return;
  P.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const pts = [...P.values()];
  if (G.m === 'pan' && pts.length === 1) {
    S.x = clamp(G.x + (e.clientX - G.sx) / G.r.width * 100, -150, 150);
    S.y = clamp(G.y + (e.clientY - G.sy) / G.r.height * 100, -150, 150);
  } else if (G.m === 'pinch' && pts.length >= 2) {
    const [a, b] = pts;
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    S.scale = clamp(G.s * d / G.d, 10, 400);
    S.rot = normRot(G.rot + (ang - G.a) * 180 / Math.PI);
    S.x = clamp(G.x + ((a.x + b.x) / 2 - G.mx) / G.r.width * 100, -150, 150);
    S.y = clamp(G.y + ((a.y + b.y) / 2 - G.my) / G.r.height * 100, -150, 150);
  }
  applyTransform(); syncRanges();
});
function endPointer(e) {
  if (!P.has(e.pointerId)) return;
  P.delete(e.pointerId);
  if (P.size) beginGesture();
  else { G = null; clip.classList.remove('dragging'); save(); }
}
clip.addEventListener('pointerup', endPointer);
clip.addEventListener('pointercancel', endPointer);
clip.addEventListener('lostpointercapture', endPointer);
clip.addEventListener('wheel', e => {
  if (!canMove()) return;
  e.preventDefault();
  if (e.shiftKey) S.rot = normRot(S.rot + (e.deltaY || e.deltaX) * 0.05);
  else S.scale = clamp(S.scale * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), 10, 400);
  applyTransform(); syncRanges(); save();
}, { passive: false });
clip.addEventListener('contextmenu', e => { if (R.data) e.preventDefault(); });

function normRot(r) { r = ((r + 180) % 360 + 360) % 360 - 180; return Math.round(r * 10) / 10; }

/* ---------- drag & drop, tempel ---------- */
let dragDepth = 0;
window.addEventListener('dragenter', e => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; clip.classList.add('dragover'); } });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; clip.classList.remove('dragover'); } });
window.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); dragDepth = 0; clip.classList.remove('dragover');
  const f = [...(e.dataTransfer.files || [])].find(f => f.type.startsWith('image/'));
  if (f) loadBlob(f, { name: f.name }); else toast('Yang dilepas bukan file gambar.', 'err');
});
function hasFiles(e) { return e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files'); }

window.addEventListener('paste', e => {
  const items = [...((e.clipboardData && e.clipboardData.items) || [])];
  const it = items.find(i => i.kind === 'file' && i.type.startsWith('image/'));
  if (!it) return;
  e.preventDefault();
  loadBlob(it.getAsFile(), { name: 'tempelan' });
});
pasteBtn.addEventListener('click', async () => {
  if (!navigator.clipboard || !navigator.clipboard.read) {
    toast(coarse ? 'Browser ini belum bisa menempel gambar. Pakai “Pilih gambar”.' : 'Tekan Ctrl+V (⌘V di Mac) untuk menempel gambar.');
    return;
  }
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(t => t.startsWith('image/'));
      if (type) { await loadBlob(await item.getType(type), { name: 'tempelan' }); return; }
    }
    toast('Tidak ada gambar di clipboard.');
  } catch (_) { toast('Akses clipboard ditolak. Coba Ctrl+V.', 'err'); }
});

/* ================================================================== *
 *  Mode fokus & foto
 * ================================================================== */
let idleT = 0;
function poke() {
  stage.classList.remove('idle');
  clearTimeout(idleT);
  if (R.focus) idleT = setTimeout(() => stage.classList.add('idle'), 3000);
}
async function setFocus(on) {
  if (on === R.focus) return;
  R.focus = on;
  stage.classList.toggle('is-focus', on);
  document.body.classList.toggle('no-scroll', on);
  if (on) {
    poke();
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) {
      try { await el.requestFullscreen({ navigationUI: 'hide' }); R.fsEntered = true; } catch (_) { R.fsEntered = false; }
    }
  } else {
    stage.classList.remove('idle');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    R.fsEntered = false;
  }
  wake();
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && R.focus && R.fsEntered) { R.fsEntered = false; setFocus(false); }
});
stage.addEventListener('pointermove', poke);
stage.addEventListener('pointerdown', poke);

function snapshot() {
  const fw = clip.clientWidth, fh = clip.clientHeight;
  if (!fw || !fh) return;
  if (!R.stream && !R.data) { toast('Belum ada yang bisa difoto.'); return; }
  const k = R.stream && video.videoWidth ? video.videoWidth / fw : Math.min(3, 2400 / Math.max(fw, fh));
  const W = Math.round(fw * k), H = Math.round(fh * k);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = { paper: '#f5f0e5', white: '#ffffff', black: '#0e0d0c' }[S.bg] || '#f5f0e5';
  ctx.fillRect(0, 0, W, H);
  if (R.stream && video.videoWidth) {
    ctx.save();
    if (R.mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
    const vr = video.videoWidth / video.videoHeight, cr = W / H;
    let sw = video.videoWidth, sh = video.videoHeight, sx = 0, sy = 0;
    if (vr > cr) { sw = sh * cr; sx = (video.videoWidth - sw) / 2; } else { sh = sw / cr; sy = (video.videoHeight - sh) / 2; }
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, W, H);
    ctx.restore();
  }
  if (R.data && R.visible) {
    const bw = R.box.w * k, bh = R.box.h * k, sc = S.scale / 100;
    ctx.save();
    ctx.translate(W / 2 + S.x / 100 * W, H / 2 + S.y / 100 * H);
    ctx.rotate(S.rot * Math.PI / 180);
    ctx.scale(S.fx * sc, S.fy * sc);
    ctx.globalAlpha = S.op / 100;
    ctx.drawImage(refC, -bw / 2, -bh / 2, bw, bh);
    if (S.grid > 0) {
      ctx.globalAlpha = 0.8;
      ctx.strokeStyle = S.gridColor;
      ctx.lineWidth = Math.max(0.5, 1.25 / sc) * k;
      const cell = bw / S.grid;
      ctx.beginPath();
      for (let x = 0; x <= bw + 0.5; x += cell) { ctx.moveTo(-bw / 2 + x, -bh / 2); ctx.lineTo(-bw / 2 + x, bh / 2); }
      for (let y = 0; y <= bh + 0.5; y += cell) { ctx.moveTo(-bw / 2, -bh / 2 + y); ctx.lineTo(bw / 2, -bh / 2 + y); }
      ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
      ctx.stroke();
    }
    ctx.restore();
  }
  const t = new Date(), p = n => String(n).padStart(2, '0');
  const fname = `bantu-gambar-${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}.png`;
  c.toBlob(async blob => {
    if (!blob) { toast('Gagal menyimpan foto.', 'err'); return; }
    const file = new File([blob], fname, { type: 'image/png' });
    if (coarse && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Progres gambar' }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = fname;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Foto disimpan: ' + fname);
  }, 'image/png');
}

/* ================================================================== *
 *  Aksi
 * ================================================================== */
function toggleHide() { if (!R.data) return; R.visible = !R.visible; refresh(); }
function toggleLock() {
  if (!R.data) return;
  R.locked = !R.locked; refresh();
  toast(R.locked ? 'Posisi dikunci. Sentuhan tidak akan menggeser gambar.' : 'Kunci dibuka.');
}
function resetPos() { Object.assign(S, pick(DEF, POS_KEYS)); refresh(); save(); }
function nudge(dx, dy) { if (!canMove()) return; S.x = clamp(S.x + dx, -150, 150); S.y = clamp(S.y + dy, -150, 150); refresh(); save(); }
function rotateBy(d) { if (!R.data || R.locked) return; S.rot = normRot(S.rot + d); refresh(); save(); }
function scaleBy(f) { if (!R.data || R.locked) return; S.scale = clamp(S.scale * f, 10, 400); refresh(); save(); }
function setOpt(key, v) {
  S[key] = v;
  if (['mode', 'line', 'invert'].includes(key)) processSoon();
  refresh(); save();
}
const cycle = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];

camBtn.addEventListener('click', () => { R.stream ? stopCamera() : startCamera(); });
switchBtn.addEventListener('click', switchCamera);
mirrorBtn.addEventListener('click', () => { R.mirror = !R.mirror; refresh(); });
pickBtn.addEventListener('click', () => fileInput.click());
$('emptyPick').addEventListener('click', () => fileInput.click());
$('emptyCam').addEventListener('click', () => { R.stream ? stopCamera() : startCamera(); });
$('qPick').addEventListener('click', () => fileInput.click());
$('qCam').addEventListener('click', () => { if (!R.camBusy) R.stream ? stopCamera() : startCamera(); });
$('qLock').addEventListener('click', toggleLock);
$('qFocus').addEventListener('click', () => setFocus(true));
fileInput.addEventListener('change', () => {
  const f = fileInput.files && fileInput.files[0];
  if (f) loadBlob(f, { name: f.name });
  fileInput.value = '';
});
hideBtn.addEventListener('click', toggleHide);
clearBtn.addEventListener('click', clearRef);
lockBtn.addEventListener('click', toggleLock);
$('rotL').addEventListener('click', () => rotateBy(-90));
$('rotR').addEventListener('click', () => rotateBy(90));
$('centerBtn').addEventListener('click', resetPos);
flipXBtn.addEventListener('click', () => { S.fx *= -1; refresh(); save(); });
flipYBtn.addEventListener('click', () => { S.fy *= -1; refresh(); save(); });
invertBtn.addEventListener('click', () => setOpt('invert', !S.invert));
$('resetLook').addEventListener('click', () => { Object.assign(S, pick(DEF, LOOK_KEYS)); processSoon(); refresh(); save(); });
$('resetAll').addEventListener('click', () => {
  Object.assign(S, DEF); R.locked = false; R.visible = true; processSoon(); refresh(); save(); wake();
  toast('Semua pengaturan kembali ke awal.');
});
$('focusBtn').addEventListener('click', () => setFocus(true));
$('shotBtn').addEventListener('click', snapshot);
wakeBtn.addEventListener('click', () => { S.wake = !S.wake; refresh(); save(); wake(); });
fbOp.addEventListener('input', () => { S.op = Number(fbOp.value); applyTransform(); syncRanges(); save(); });
fbLock.addEventListener('click', toggleLock);
fbHide.addEventListener('click', toggleHide);
$('fbShot').addEventListener('click', snapshot);
$('fbExit').addEventListener('click', () => setFocus(false));

ranges.forEach(r => {
  const k = r.dataset.key;
  r.addEventListener('input', () => {
    setKey(k, Number(r.value));
    if (k === 'thr' || k === 'contrast' || k === 'bright') processSoon();
    applyTransform(); syncRanges();
  });
  r.addEventListener('change', save);
  r.addEventListener('dblclick', () => {
    setKey(k, defKey(k));
    if (k === 'thr' || k === 'contrast' || k === 'bright') processSoon();
    refresh(); save();
  });
});

document.querySelectorAll('[data-group]').forEach(g => {
  g.addEventListener('click', e => {
    const b = e.target.closest('button[data-val]'); if (!b) return;
    setOpt(g.dataset.group, g.hasAttribute('data-num') ? Number(b.dataset.val) : b.dataset.val);
  });
});

/* tabs (layar kecil) */
document.querySelectorAll('.tabs [data-tab]').forEach(t => t.addEventListener('click', () => {
  document.querySelectorAll('.tabs [data-tab]').forEach(x => x.setAttribute('aria-selected', String(x === t)));
  document.querySelectorAll('.sec').forEach(s => s.classList.toggle('is-active', s.dataset.sec === t.dataset.tab));
}));

/* keyboard */
document.addEventListener('keydown', e => {
  const t = e.target;
  if (t.matches && t.matches('input:not([type=range]),select,textarea,[contenteditable]')) return;
  if (t.matches && t.matches('input[type=range]') && /^Arrow|^Home$|^End$|^Page/.test(e.key)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const step = e.shiftKey ? 5 : 1;
  let used = true;
  switch (e.key) {
    case 'ArrowLeft': nudge(-step, 0); break;
    case 'ArrowRight': nudge(step, 0); break;
    case 'ArrowUp': nudge(0, -step); break;
    case 'ArrowDown': nudge(0, step); break;
    case '+': case '=': scaleBy(e.shiftKey && e.key === '=' ? 1.1 : 1.03); break;
    case '-': case '_': scaleBy(1 / 1.03); break;
    case '[': rotateBy(-1); break;
    case ']': rotateBy(1); break;
    case '{': rotateBy(-15); break;
    case '}': rotateBy(15); break;
    case '0': resetPos(); break;
    case 'Escape': if (R.focus) setFocus(false); else used = false; break;
    default:
      switch (e.key.toLowerCase()) {
        case 'l': toggleLock(); break;
        case 'h': toggleHide(); break;
        case 'g': setOpt('grid', cycle([0, 3, 4, 6, 8], S.grid)); break;
        case 'm': setOpt('mode', cycle(['none', 'gray', 'edge', 'sil'], S.mode)); break;
        case 'f': setFocus(!R.focus); break;
        case 'c': R.stream ? stopCamera() : startCamera(); break;
        case 'o': fileInput.click(); break;
        case 'p': snapshot(); break;
        default: used = false;
      }
  }
  if (used) e.preventDefault();
});

window.addEventListener('pagehide', () => { if (R.stream) R.stream.getTracks().forEach(t => t.stop()); });
window.addEventListener('resize', () => { if (!R.stream && !R.data) updateAspect(); });

/* ---------- mulai ---------- */
if (!['none', 'gray', 'edge', 'sil'].includes(S.mode)) S.mode = DEF.mode;
updateAspect();
refresh();
(async () => {
  let id = null;
  try { id = localStorage.getItem(CUR); } catch (_) {}
  if (id) {
    try {
      const rec = await DB.get(id);
      if (rec && rec.blob) await loadBlob(rec.blob, { name: rec.name, id: rec.id, keep: true });
    } catch (_) {}
  }
  renderRecent();
})();

})();
