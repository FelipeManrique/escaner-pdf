'use strict';
/* Editor de bordes: 4 puntas y 4 lados arrastrables, con lupa.
   Se agarra siempre el control más cercano al dedo y se mueve por diferencia, así nunca "salta" ni queda trabado. */

const cropEd = { p: null, pts: null, view: null, drag: null };
const cropC = $('cropCanvas');
const cropStage = $('cropStage');
const CROP_PAD = 28; // margen para poder agarrar puntas pegadas al borde de la foto

function openCrop(p) {
  cropEd.p = p;
  cropEd.pts = (p.corners || detectCorners(p.src).corners).map((c) => ({ ...c }));
  cropEd.drag = null;
  el.crop.hidden = false;
  document.body.classList.add('no-scroll');
  layoutCrop();
}
function closeCrop() {
  el.crop.hidden = true; cropEd.p = null; cropEd.drag = null;
  document.body.classList.remove('no-scroll');
}

function layoutCrop() {
  const w = cropStage.clientWidth, h = cropStage.clientHeight, dpr = window.devicePixelRatio || 1, src = cropEd.p.src;
  cropC.width = Math.round(w * dpr); cropC.height = Math.round(h * dpr);
  const s = Math.max(0.01, Math.min((w - CROP_PAD * 2) / src.width, (h - CROP_PAD * 2) / src.height));
  cropEd.view = { w, h, dpr, s, ox: (w - src.width * s) / 2, oy: (h - src.height * s) / 2 };
  drawCrop();
}

const toScreen = (q) => ({ x: cropEd.view.ox + q.x * cropEd.view.s, y: cropEd.view.oy + q.y * cropEd.view.s });

function cropHandles() {
  const c = cropEd.pts.map(toScreen);
  const corners = c.map((p, i) => ({ ...p, idx: [i] }));
  const sides = c.map((p, i) => {
    const n = c[(i + 1) % 4];
    return { x: (p.x + n.x) / 2, y: (p.y + n.y) / 2, idx: [i, (i + 1) % 4], side: true };
  });
  return corners.concat(sides);
}

function drawCrop() {
  const g = cropC.getContext('2d'), v = cropEd.view, src = cropEd.p.src;
  g.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
  g.clearRect(0, 0, v.w, v.h);
  g.drawImage(src, v.ox, v.oy, src.width * v.s, src.height * v.s);

  const c = cropEd.pts.map(toScreen);
  const quad = () => { c.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y))); g.closePath(); };
  g.beginPath(); g.rect(0, 0, v.w, v.h); quad(); g.fillStyle = 'rgba(0,0,0,.5)'; g.fill('evenodd');
  g.beginPath(); quad(); g.lineWidth = 2.5; g.strokeStyle = '#0a84ff'; g.stroke();

  for (const h of cropHandles()) {
    g.beginPath(); g.arc(h.x, h.y, h.side ? 7 : 14, 0, Math.PI * 2);
    g.fillStyle = h.side ? '#0a84ff' : 'rgba(255,255,255,.35)'; g.fill();
    g.lineWidth = h.side ? 2 : 3; g.strokeStyle = h.side ? '#fff' : '#0a84ff'; g.stroke();
  }
  if (cropEd.drag && cropEd.drag.idx.length === 1) drawLoupe(g, cropEd.pts[cropEd.drag.idx[0]]);
}

// Lupa: muestra ampliado lo que el dedo está tapando.
function drawLoupe(g, q) {
  const v = cropEd.view, R = Math.min(60, v.w / 5), zoom = 3;
  const s = toScreen(q);
  const cx = s.x < v.w / 2 ? v.w - R - 10 : R + 10, cy = R + 10;
  const side = (R * 2) / (v.s * zoom); // tamaño en píxeles de la foto
  g.save();
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fillStyle = '#000'; g.fill(); g.clip();
  g.drawImage(cropEd.p.src, q.x - side / 2, q.y - side / 2, side, side, cx - R, cy - R, R * 2, R * 2);
  g.restore();
  g.beginPath(); g.moveTo(cx - 12, cy); g.lineTo(cx + 12, cy); g.moveTo(cx, cy - 12); g.lineTo(cx, cy + 12);
  g.lineWidth = 1.5; g.strokeStyle = '#0a84ff'; g.stroke();
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
}

const cropPos = (e) => { const r = cropC.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

cropC.addEventListener('pointerdown', (e) => {
  if (!cropEd.p || !e.isPrimary) return;
  e.preventDefault();
  const m = cropPos(e);
  let best = null, bd = Infinity;
  for (const h of cropHandles()) {
    const d = Math.hypot(h.x - m.x, h.y - m.y) + (h.side ? 12 : 0); // las puntas tienen prioridad
    if (d < bd) { bd = d; best = h; }
  }
  cropEd.drag = { id: e.pointerId, idx: best.idx, start: m, orig: cropEd.pts.map((q) => ({ ...q })) };
  try { cropC.setPointerCapture(e.pointerId); } catch { /* sin captura igual funciona: se escucha en window */ }
  drawCrop();
});
window.addEventListener('pointermove', (e) => {
  const d = cropEd.drag;
  if (!d || e.pointerId !== d.id) return;
  const m = cropPos(e), s = cropEd.view.s, src = cropEd.p.src;
  const dx = (m.x - d.start.x) / s, dy = (m.y - d.start.y) / s;
  for (const i of d.idx) {
    cropEd.pts[i] = {
      x: Math.max(0, Math.min(src.width, d.orig[i].x + dx)),
      y: Math.max(0, Math.min(src.height, d.orig[i].y + dy)),
    };
  }
  drawCrop();
});
['pointerup', 'pointercancel'].forEach((t) => window.addEventListener(t, (e) => {
  if (cropEd.drag && e.pointerId === cropEd.drag.id) { cropEd.drag = null; drawCrop(); }
}));
// iPhone: sin esto Safari puede tomar el arrastre como scroll y cancelarlo.
['touchstart', 'touchmove'].forEach((t) => cropC.addEventListener(t, (e) => e.preventDefault(), { passive: false }));

function quadArea(q) {
  return Math.abs(q.reduce((a, p, i) => { const n = q[(i + 1) % 4]; return a + p.x * n.y - n.x * p.y; }, 0)) / 2;
}

$('cropAuto').onclick = () => {
  const d = detectCorners(cropEd.p.src);
  cropEd.pts = d.corners; drawCrop();
  if (!d.found) toast('No encontré el borde de la hoja. Mové las puntas a mano.');
};
$('cropFull').onclick = () => { cropEd.pts = fullFrame(cropEd.p.src.width, cropEd.p.src.height); drawCrop(); };
$('cropCancel').onclick = closeCrop;
$('cropOk').onclick = () => {
  const p = cropEd.p, q = orderQuad(cropEd.pts);
  if (quadArea(q) < p.src.width * p.src.height * 0.01) { toast('El cuadro es demasiado chico. Separá las puntas.'); return; }
  p.corners = q; p.needWarp = true;
  closeCrop(); updateCard(p); pump();
};
window.addEventListener('resize', () => { if (cropEd.p) layoutCrop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { el.view.hidden = true; if (cropEd.p) closeCrop(); } });
