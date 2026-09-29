'use strict';
/* Escáner PDF — todo se procesa en el navegador (OpenCV.js + Tesseract.js + jsPDF). */

const $ = (id) => document.getElementById(id);
const el = {
  drop: $('drop'), fileInput: $('fileInput'), camInput: $('camInput'), workspace: $('workspace'),
  filter: $('filter'), adjust: $('adjust'), adjVal: $('adjVal'), pageSize: $('pageSize'), quality: $('quality'),
  ocr: $('ocr'), lang: $('lang'), langField: $('langField'), autoCrop: $('autoCrop'),
  grid: $('grid'), count: $('count'), engine: $('engineStatus'),
  busy: $('busy'), busyTitle: $('busyTitle'), busyMsg: $('busyMsg'), busyBar: $('busyBar'),
  result: $('result'), resName: $('resName'), resInfo: $('resInfo'), resOpen: $('resOpen'), resDl: $('resDl'),
  crop: $('crop'), cropCanvas: $('cropCanvas'), view: $('view'), viewImg: $('viewImg'), toast: $('toast'),
};

const MAX_SRC = 3200;           // lado máximo de la foto original en memoria
let pages = [];
let nextId = 1;
let cvReady = false;

/* ---------------------------------------------------------------- utilidades */
const tick = () => new Promise((r) => setTimeout(r, 0));
function toast(msg, ms = 3500) {
  el.toast.textContent = msg; el.toast.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.toast.hidden = true), ms);
}
function newCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function showBusy(title, msg = '', pct = 0) {
  el.busyTitle.textContent = title; el.busyMsg.textContent = msg; el.busyBar.style.width = pct + '%'; el.busy.hidden = false;
}
function setBusy(msg, pct) { if (msg != null) el.busyMsg.textContent = msg; if (pct != null) el.busyBar.style.width = Math.round(pct) + '%'; }
function hideBusy() { el.busy.hidden = true; }

/* ------------------------------------------------------------ carga de OpenCV */
function initCv() {
  return new Promise((resolve, reject) => {
    const ok = () => { cvReady = true; el.engine.textContent = 'Listo'; el.engine.className = 'pill ok'; resolve(); };
    const t0 = Date.now();
    (function wait() {
      if (typeof cv === 'undefined') {
        if (Date.now() - t0 > 60000) { el.engine.textContent = 'Error cargando motor'; el.engine.className = 'pill err'; return reject(new Error('OpenCV no cargó')); }
        return setTimeout(wait, 100);
      }
      if (cv.Mat) return ok();
      if (typeof cv.then === 'function') {
        cv.then((m) => { window.cv = m; ok(); });
      } else {
        cv.onRuntimeInitialized = ok;
      }
    })();
  });
}
const cvPromise = initCv().catch((e) => console.error(e));

/* ------------------------------------------------ detección de la hoja (OpenCV) */
function orderQuad(pts) {
  const bySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const byDiff = [...pts].sort((a, b) => (a.y - a.x) - (b.y - b.x));
  return [bySum[0], byDiff[0], bySum[3], byDiff[3]]; // TL, TR, BR, BL
}
function fullFrame(w, h) { return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]; }

function detectCorners(canvas) {
  const W = canvas.width, H = canvas.height;
  const sc = Math.min(1, 720 / Math.max(W, H));
  const small = newCanvas(Math.round(W * sc), Math.round(H * sc));
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  const total = small.width * small.height;
  const mats = []; const T = (m) => (mats.push(m), m);

  function quadsFrom(bin) {
    const out = [];
    const contours = T(new cv.MatVector()); const hier = T(new cv.Mat());
    cv.findContours(bin, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area > 0.12 * total && area < 0.97 * total) {
        const hull = new cv.Mat(); cv.convexHull(cnt, hull, false, true);
        const hullArea = cv.contourArea(hull);
        const peri = cv.arcLength(hull, true);
        const ap = new cv.Mat(); cv.approxPolyDP(hull, ap, 0.02 * peri, true);
        let pts = null;
        if (ap.rows === 4) {
          pts = []; for (let k = 0; k < 4; k++) pts.push({ x: ap.data32S[k * 2], y: ap.data32S[k * 2 + 1] });
        } else if (ap.rows > 4 && ap.rows <= 8) {
          const rr = cv.minAreaRect(hull); const ra = rr.size.width * rr.size.height;
          if (ra > 0 && hullArea / ra > 0.88) {
            pts = cv.RotatedRect.points(rr).map((p) => ({ x: p.x, y: p.y }));
          }
        }
        hull.delete(); ap.delete();
        if (pts) out.push({ area: hullArea, pts });
      }
      cnt.delete();
    }
    return out.sort((a, b) => b.area - a.area);
  }

  try {
    const src = T(cv.imread(small));
    const gray = T(new cv.Mat()); cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    const k = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));

    const edges = T(new cv.Mat()); cv.Canny(gray, edges, 40, 120); cv.dilate(edges, edges, k);
    let cands = quadsFrom(edges);
    if (!cands.length) {
      const th = T(new cv.Mat()); cv.threshold(gray, th, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      cv.morphologyEx(th, th, cv.MORPH_CLOSE, k); cv.morphologyEx(th, th, cv.MORPH_OPEN, k);
      cands = quadsFrom(th);
      if (!cands.length) { cv.bitwise_not(th, th); cands = quadsFrom(th); }
    }
    if (cands.length) {
      const q = orderQuad(cands[0].pts);
      // sanity: cuadrilátero no degenerado
      const w = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), h = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
      if (w > 40 && h > 40) {
        const cx = q.reduce((a, p) => a + p.x, 0) / 4, cy = q.reduce((a, p) => a + p.y, 0) / 4, k = 0.992; // recorte mínimo: saca el borde/sombra de la hoja
        return { corners: q.map((p) => ({ x: (cx + (p.x - cx) * k) / sc, y: (cy + (p.y - cy) * k) / sc })), found: true };
      }
    }
  } catch (e) { console.warn('detectCorners', e); } finally { mats.forEach((m) => m.delete()); }
  return { corners: fullFrame(W, H), found: false };
}

/* ------------------------------------------ perspectiva + filtros tipo escáner */
function warp(canvas, corners, maxSide) {
  const [tl, tr, br, bl] = corners;
  let w = Math.max(dist(tl, tr), dist(bl, br)), h = Math.max(dist(tl, bl), dist(tr, br));
  const s = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(16, Math.round(w * s)); h = Math.max(16, Math.round(h * s));
  const mats = []; const T = (m) => (mats.push(m), m);
  try {
    const src = T(cv.imread(canvas));
    const a = T(cv.matFromArray(4, 1, cv.CV_32FC2, corners.flatMap((p) => [p.x, p.y])));
    const b = T(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]));
    const M = T(cv.getPerspectiveTransform(a, b));
    const dst = T(new cv.Mat());
    cv.warpPerspective(src, dst, M, new cv.Size(w, h), cv.INTER_CUBIC, cv.BORDER_REPLICATE);
    const out = newCanvas(w, h); cv.imshow(out, dst); return out;
  } finally { mats.forEach((m) => m.delete()); }
}

// Estima el fondo (papel + sombras) y lo divide: deja el papel parejo y blanco.
function flatten(ch) {
  const mats = []; const T = (m) => (mats.push(m), m);
  try {
    const small = T(new cv.Mat());
    const f = Math.min(1 / 8, 400 / Math.max(ch.cols, ch.rows));
    cv.resize(ch, small, new cv.Size(0, 0), f, f, cv.INTER_AREA);
    const k = T(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(7, 7)));
    cv.dilate(small, small, k);
    cv.medianBlur(small, small, 5);
    cv.GaussianBlur(small, small, new cv.Size(7, 7), 0);
    const bg = T(new cv.Mat()); cv.resize(small, bg, new cv.Size(ch.cols, ch.rows), 0, 0, cv.INTER_LINEAR);
    const out = new cv.Mat(); cv.divide(ch, bg, out, 255, -1);
    return out;
  } finally { mats.forEach((m) => m.delete()); }
}

function applyFilter(warped, filter, adj) {
  if (filter === 'original') return warped;
  const mats = []; const T = (m) => (mats.push(m), m);
  try {
    const src = T(cv.imread(warped));
    const dst = new cv.Mat();
    if (filter === 'color') {
      const rgb = T(new cv.Mat()); cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
      const chans = T(new cv.MatVector()); cv.split(rgb, chans);
      const flat = T(new cv.MatVector());
      for (let i = 0; i < 3; i++) { const c = chans.get(i); flat.push_back(flatten(c)); c.delete(); }
      const merged = T(new cv.Mat()); cv.merge(flat, merged);
      const alpha = 1 + (adj / 100) * 0.9, wp = 238;
      merged.convertTo(dst, -1, alpha, 255 - wp * alpha);
      for (let i = 0; i < 3; i++) { const c = flat.get(i); c.delete(); }
    } else {
      const gray = T(new cv.Mat()); cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      const flat = T(flatten(gray));
      if (filter === 'gray') {
        const alpha = 1 + (adj / 100) * 0.9, wp = 238;
        flat.convertTo(dst, -1, alpha, 255 - wp * alpha);
      } else { // bw
        const t = 100 + adj * 1.3, lo = t - 35, hi = t + 15, a = 255 / (hi - lo);
        flat.convertTo(dst, -1, a, -lo * a);
      }
    }
    const out = newCanvas(dst.cols, dst.rows); cv.imshow(out, dst); dst.delete(); return out;
  } finally { mats.forEach((m) => m.delete()); }
}

function rotateCanvas(c, deg) {
  deg = ((deg % 360) + 360) % 360;
  if (!deg) return c;
  const swap = deg === 90 || deg === 270;
  const o = newCanvas(swap ? c.height : c.width, swap ? c.width : c.height);
  const g = o.getContext('2d');
  g.translate(o.width / 2, o.height / 2); g.rotate((deg * Math.PI) / 180); g.drawImage(c, -c.width / 2, -c.height / 2);
  return o;
}

/* --------------------------------------------------------------- cola de trabajo */
let pumping = false;
async function pump() {
  if (pumping) return; pumping = true;
  await cvPromise;
  try {
    for (;;) {
      const p = pages.find((x) => x.needWarp || x.needFilter);
      if (!p) break;
      try { await processPage(p); } catch (e) { console.error(e); p.error = String(e.message || e); toast('Error procesando ' + p.name); p.needWarp = p.needFilter = false; }
      updateCard(p); await tick();
    }
  } finally { pumping = false; updateStatus(); }
}
async function idle() { pump(); while (pumping || pages.some((x) => x.needWarp || x.needFilter)) { pump(); await new Promise((r) => setTimeout(r, 60)); } }

async function processPage(p) {
  if (p.needWarp) {
    if (!p.corners) {
      if (el.autoCrop.checked) { const d = detectCorners(p.src); p.corners = d.corners; p.found = d.found; }
      else { p.corners = fullFrame(p.src.width, p.src.height); p.found = false; }
    }
    await tick();
    p.warped = warp(p.src, p.corners, +el.quality.value);
    p.needWarp = false; p.needFilter = true;
  }
  if (p.needFilter) {
    await tick();
    const f = p.filter || el.filter.value;
    const filtered = applyFilter(p.warped, f, +el.adjust.value);
    p.out = rotateCanvas(filtered, p.rot);
    p.outFmt = f === 'bw' ? 'PNG' : 'JPEG';
    p.thumb = makeThumb(p.out);
    p.needFilter = false; p.error = null;
  }
}
function makeThumb(c) {
  const s = Math.min(1, 480 / Math.max(c.width, c.height));
  const t = newCanvas(Math.max(1, Math.round(c.width * s)), Math.max(1, Math.round(c.height * s)));
  const g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, t.width, t.height); return t;
}
function updateStatus() {
  const pend = pages.filter((x) => x.needWarp || x.needFilter).length;
  el.engine.textContent = pend ? `Procesando ${pend}…` : 'Listo';
  el.engine.className = 'pill' + (pend ? '' : ' ok');
}

/* ---------------------------------------------------------------- carga de fotos */
async function loadImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    bmp = await new Promise((res, rej) => {
      const u = URL.createObjectURL(file); const im = new Image();
      im.onload = () => { res(im); URL.revokeObjectURL(u); }; im.onerror = () => { rej(new Error('formato no soportado')); URL.revokeObjectURL(u); }; im.src = u;
    });
  }
  const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
  const s = Math.min(1, MAX_SRC / Math.max(w0, h0));
  const c = newCanvas(Math.round(w0 * s), Math.round(h0 * s));
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  return c;
}

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('image/') || /\.(heic|heif|jpe?g|png|webp|bmp|gif|tiff?)$/i.test(f.name));
  if (!files.length) { toast('No encontré imágenes en la selección'); return; }
  el.drop.hidden = true; el.workspace.hidden = false; el.result.hidden = true;
  let failed = 0;
  for (const f of files) {
    try {
      const src = await loadImage(f);
      pages.push({ id: nextId++, name: f.name || 'foto', src, corners: null, found: false, rot: 0, filter: '', needWarp: true, needFilter: false, thumb: null, out: null });
      renderGrid(); pump(); await tick();
    } catch (e) { failed++; console.warn(e); }
  }
  if (failed) toast(`${failed} archivo(s) no se pudieron abrir (¿HEIC fuera de Safari?)`, 5000);
  if (!pages.length) { el.workspace.hidden = true; el.drop.hidden = false; }
}

/* ---------------------------------------------------------------------- tarjetas */
function renderGrid() {
  el.count.textContent = pages.length;
  el.grid.replaceChildren(...pages.map(buildCard));
}
function buildCard(p, i) {
  const c = document.createElement('div'); c.className = 'card'; c.dataset.id = p.id;
  c.innerHTML = `
    <div class="thumb" title="Ver grande"><span class="num">${i + 1}</span><span class="wait">Procesando…</span></div>
    <div class="card-tools">
      <button class="btn sm" data-a="left" title="Girar a la izquierda">↺</button>
      <button class="btn sm" data-a="right" title="Girar a la derecha">↻</button>
      <button class="btn sm" data-a="crop" title="Ajustar bordes">Bordes</button>
      <button class="btn sm" data-a="up" title="Mover antes" ${i === 0 ? 'disabled' : ''}>←</button>
      <button class="btn sm" data-a="down" title="Mover después" ${i === pages.length - 1 ? 'disabled' : ''}>→</button>
      <button class="btn sm danger" data-a="del" title="Quitar">✕</button>
      <select data-a="filter" title="Estilo de esta página">
        <option value="">Estilo: general</option><option value="bw">B/N</option><option value="color">Color</option><option value="gray">Grises</option><option value="original">Original</option>
      </select>
    </div>`;
  c.querySelector('select').value = p.filter;
  fillThumb(c, p);
  return c;
}
function fillThumb(card, p) {
  const t = card.querySelector('.thumb'); t.querySelector('canvas,.wait')?.remove();
  if (p.thumb && !p.needWarp && !p.needFilter) { const cv2 = newCanvas(p.thumb.width, p.thumb.height); cv2.getContext('2d').drawImage(p.thumb, 0, 0); t.appendChild(cv2); }
  else { const w = document.createElement('span'); w.className = 'wait'; w.textContent = p.error ? 'Error' : 'Procesando…'; t.appendChild(w); }
}
function updateCard(p) { const card = el.grid.querySelector(`[data-id="${p.id}"]`); if (card) fillThumb(card, p); updateStatus(); }

el.grid.addEventListener('click', (e) => {
  const card = e.target.closest('.card'); if (!card) return;
  const p = pages.find((x) => x.id === +card.dataset.id); if (!p) return;
  if (e.target.closest('.thumb')) { if (p.out && !p.needFilter) openView(p); return; }
  const a = e.target.closest('[data-a]')?.dataset.a; if (!a || a === 'filter') return;
  const i = pages.indexOf(p);
  if (a === 'left' || a === 'right') { p.rot += a === 'left' ? -90 : 90; p.needFilter = true; updateCard(p); pump(); }
  else if (a === 'crop') openCrop(p);
  else if (a === 'del') { pages.splice(i, 1); afterListChange(); }
  else if (a === 'up' && i > 0) { [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; renderGrid(); }
  else if (a === 'down' && i < pages.length - 1) { [pages[i + 1], pages[i]] = [pages[i], pages[i + 1]]; renderGrid(); }
});
el.grid.addEventListener('change', (e) => {
  if (e.target.dataset.a !== 'filter') return;
  const p = pages.find((x) => x.id === +e.target.closest('.card').dataset.id);
  p.filter = e.target.value; p.needFilter = true; updateCard(p); pump();
});
function afterListChange() {
  el.result.hidden = true;
  if (!pages.length) { el.workspace.hidden = true; el.drop.hidden = false; }
  renderGrid();
}

/* ----------------------------------------------------------- ajustes generales */
let adjTimer;
function markAll(flag) { pages.forEach((p) => (p[flag] = true)); renderGrid(); pump(); }
el.filter.addEventListener('change', () => markAll('needFilter'));
el.adjust.addEventListener('input', () => { el.adjVal.textContent = el.adjust.value; clearTimeout(adjTimer); adjTimer = setTimeout(() => markAll('needFilter'), 250); });
el.quality.addEventListener('change', () => markAll('needWarp'));
el.autoCrop.addEventListener('change', () => { pages.forEach((p) => (p.corners = null)); markAll('needWarp'); });
el.ocr.addEventListener('change', () => { el.langField.hidden = !el.ocr.checked; });

/* ----------------------------------------------------------------- vista grande */
function openView(p) { el.viewImg.src = p.out.toDataURL('image/jpeg', 0.9); el.view.hidden = false; }
el.view.addEventListener('click', () => (el.view.hidden = true));

/* ------------------------------------------------------------ editor de esquinas */
const ed = { p: null, corners: null, s: 1, drag: -1 };
function openCrop(p) {
  ed.p = p; ed.corners = p.corners.map((c) => ({ ...c }));
  el.crop.hidden = false; layoutCrop(); drawCrop();
}
function layoutCrop() {
  const p = ed.p, maxW = Math.min(900, window.innerWidth - 64), maxH = Math.max(240, window.innerHeight * 0.62);
  ed.s = Math.min(maxW / p.src.width, maxH / p.src.height, 1);
  el.cropCanvas.width = Math.round(p.src.width * ed.s); el.cropCanvas.height = Math.round(p.src.height * ed.s);
}
function drawCrop() {
  const c = el.cropCanvas, g = c.getContext('2d'), s = ed.s;
  g.clearRect(0, 0, c.width, c.height); g.drawImage(ed.p.src, 0, 0, c.width, c.height);
  g.beginPath(); ed.corners.forEach((q, i) => (i ? g.lineTo(q.x * s, q.y * s) : g.moveTo(q.x * s, q.y * s))); g.closePath();
  g.fillStyle = 'rgba(0,122,255,.18)'; g.fill(); g.lineWidth = 2.5; g.strokeStyle = '#0a84ff'; g.stroke();
  ed.corners.forEach((q) => { g.beginPath(); g.arc(q.x * s, q.y * s, 13, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#0a84ff'; g.stroke(); });
}
function cropPos(e) {
  const r = el.cropCanvas.getBoundingClientRect(), k = el.cropCanvas.width / r.width;
  return { x: (e.clientX - r.left) * k / ed.s, y: (e.clientY - r.top) * k / ed.s, k };
}
el.cropCanvas.addEventListener('pointerdown', (e) => {
  const m = cropPos(e); let best = -1, bd = 44 * m.k / ed.s;
  ed.corners.forEach((q, i) => { const d = dist(q, m); if (d < bd) { bd = d; best = i; } });
  ed.drag = best; if (best >= 0) { el.cropCanvas.setPointerCapture(e.pointerId); e.preventDefault(); }
});
el.cropCanvas.addEventListener('pointermove', (e) => {
  if (ed.drag < 0) return; const m = cropPos(e);
  ed.corners[ed.drag] = { x: Math.max(0, Math.min(ed.p.src.width, m.x)), y: Math.max(0, Math.min(ed.p.src.height, m.y)) }; drawCrop();
});
['pointerup', 'pointercancel'].forEach((t) => el.cropCanvas.addEventListener(t, () => (ed.drag = -1)));
$('cropAuto').onclick = () => { ed.corners = detectCorners(ed.p.src).corners; drawCrop(); };
$('cropFull').onclick = () => { ed.corners = fullFrame(ed.p.src.width, ed.p.src.height); drawCrop(); };
$('cropCancel').onclick = () => (el.crop.hidden = true);
$('cropOk').onclick = () => {
  const q = orderQuad(ed.corners);
  ed.p.corners = q; ed.p.needWarp = true; el.crop.hidden = true; updateCard(ed.p); pump();
};
window.addEventListener('resize', () => { if (!el.crop.hidden) { layoutCrop(); drawCrop(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { el.view.hidden = true; el.crop.hidden = true; } });

/* ------------------------------------------------------------------------- OCR */
let ocrWorker = null, ocrLang = '', ocrPct = () => {};
async function getWorker(lang) {
  if (ocrWorker && ocrLang === lang) return ocrWorker;
  if (ocrWorker) { await ocrWorker.terminate(); ocrWorker = null; }
  ocrWorker = await Tesseract.createWorker(lang, 1, {
    workerPath: 'vendor/worker.min.js', corePath: 'vendor/', langPath: 'vendor/lang', gzip: true, workerBlobURL: false,
    logger: (m) => { if (m.status === 'recognizing text') ocrPct(m.progress); },
  });
  ocrLang = lang; return ocrWorker;
}
async function ocrPage(canvas, lang) {
  const w = await getWorker(lang);
  const { data } = await w.recognize(canvas, {}, { blocks: true });
  const lines = [];
  for (const b of data.blocks || []) for (const par of b.paragraphs || []) for (const ln of par.lines || []) {
    const words = (ln.words || []).filter((x) => x.text && x.text.trim() && x.confidence > 20);
    if (words.length) lines.push(words);
  }
  return { lines, text: data.text || '' };
}

/* -------------------------------------------------------------------------- PDF */
const cleanTxt = (s) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x20-\x7E¡-ÿ]/g, '').trim();

function pageBox(iw, ih) {
  const mode = el.pageSize.value, land = iw > ih;
  if (mode === 'auto') { const pw = land ? 841.89 : 595.28; return { pw, ph: pw * ih / iw, ox: 0, oy: 0, dw: pw, dh: pw * ih / iw }; }
  const [a, b] = mode === 'a4' ? [595.28, 841.89] : [612, 792];
  const pw = land ? b : a, ph = land ? a : b, m = 0;
  const s = Math.min((pw - m * 2) / iw, (ph - m * 2) / ih), dw = iw * s, dh = ih * s;
  return { pw, ph, ox: (pw - dw) / 2, oy: (ph - dh) / 2, dw, dh };
}

async function buildPdf() {
  if (!pages.length) return;
  const useOcr = el.ocr.checked, lang = el.lang.value;
  showBusy('Creando PDF…', 'Preparando páginas', 0);
  try {
    await idle();
    const { jsPDF } = window.jspdf;
    let doc = null, totalWords = 0;
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i], c = p.out, base = (i / pages.length) * 100, span = 100 / pages.length;
      setBusy(`Página ${i + 1} de ${pages.length}`, base);
      await tick();
      const { pw, ph, ox, oy, dw, dh } = pageBox(c.width, c.height);
      const ori = pw > ph ? 'l' : 'p';
      if (!doc) doc = new jsPDF({ unit: 'pt', format: [pw, ph], orientation: ori, compress: true });
      else doc.addPage([pw, ph], ori);
      const data = p.outFmt === 'PNG' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.88);
      doc.addImage(data, p.outFmt, ox, oy, dw, dh, undefined, 'FAST');
      if (useOcr) {
        setBusy(`OCR · página ${i + 1} de ${pages.length}` + (ocrWorker ? '' : ' (cargando motor…)'), base + span * 0.15);
        ocrPct = (f) => setBusy(null, base + span * (0.15 + 0.8 * f));
        const { lines } = await ocrPage(c, lang);
        const k = dw / c.width;
        for (const words of lines) words.forEach((w, wi) => {
          const txt = cleanTxt(w.text); if (!txt) return;
          const { x0, y0, x1, y1 } = w.bbox, h = (y1 - y0) * k, wd = (x1 - x0) * k;
          const fs = Math.max(2, h * 0.9);
          doc.setFontSize(fs);
          const tw = doc.getTextWidth(txt);
          const pct = tw > 0 ? Math.max(20, Math.min(400, (wd / tw) * 100)) : 100; // escala horizontal para calzar el ancho
          doc.internal.write(pct.toFixed(1) + ' Tz');
          doc.text(txt + (wi < words.length - 1 ? ' ' : ''), ox + x0 * k, oy + y1 * k - h * 0.15, { renderingMode: 'invisible' });
          doc.internal.write('100 Tz');
          totalWords++;
        });
      }
    }
    setBusy('Guardando…', 98); await tick();
    doc.setProperties({ title: 'Escaneo ' + new Date().toLocaleDateString('es'), creator: 'Escáner PDF' });
    const blob = doc.output('blob');
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    const name = `escaneo-${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}.pdf`;
    if (el.resDl.href.startsWith('blob:')) URL.revokeObjectURL(el.resDl.href);
    const url = URL.createObjectURL(blob);
    el.resDl.href = url; el.resDl.download = name; el.resOpen.href = url; el.resName.textContent = name;
    el.resInfo.textContent = `${pages.length} pág. · ${(blob.size / 1048576).toFixed(2)} MB` + (useOcr ? ` · OCR: ${totalWords} palabras` : '');
    el.result.hidden = false; el.result.scrollIntoView({ behavior: 'smooth', block: 'end' });
    window.__lastPdf = { blob, words: totalWords };
  } catch (e) {
    console.error(e); toast('No se pudo crear el PDF: ' + (e.message || e), 6000);
  } finally { hideBusy(); }
}

/* ------------------------------------------------------------- eventos generales */
$('btnPick').onclick = (e) => { e.stopPropagation(); el.fileInput.click(); };
$('btnCam').onclick = (e) => { e.stopPropagation(); el.camInput.click(); };
el.drop.onclick = () => el.fileInput.click();
el.drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.fileInput.click(); } };
$('btnAdd').onclick = () => el.fileInput.click();
$('btnClear').onclick = () => { if (confirm('¿Quitar todas las páginas?')) { pages = []; afterListChange(); } };
$('btnPdf').onclick = buildPdf;
[el.fileInput, el.camInput].forEach((inp) => inp.addEventListener('change', () => { addFiles(inp.files); inp.value = ''; }));
['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); el.drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); el.drop.classList.remove('over'); }));
document.addEventListener('drop', (e) => { if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files); });
document.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) addFiles(f); });
window.__app = { get pages() { return pages; }, addFiles, buildPdf, el };
