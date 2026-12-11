'use strict';
/* "Mis documentos": cada PDF creado se guarda solo en este dispositivo (IndexedDB). */

function downloadPdf(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// Abre la hoja de compartir del sistema (WhatsApp, Mail, AirDrop…). Debe llamarse directo desde un toque.
function sharePdf(blob, name) {
  const file = new File([blob], name, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file] }).catch((e) => {
      if (e.name === 'AbortError') return;
      downloadPdf(blob, name); toast('No se pudo abrir "Compartir", así que lo descargué.', 5000);
    });
  } else {
    downloadPdf(blob, name); toast('Este navegador no permite compartir archivos: lo descargué para que lo adjuntes.', 5000);
  }
}
function openPdf(blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.target = '_blank'; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 300000);
}

const Library = (() => {
  let dbPromise = null;
  let docs = []; // copia en memoria, para poder compartir sin esperas

  function db() {
    return (dbPromise ||= new Promise((res, rej) => {
      const r = indexedDB.open('escaner-pdf', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => { dbPromise = null; rej(r.error); };
    }));
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('docs', mode);
      const req = fn(t.objectStore('docs'));
      t.oncomplete = () => res(req.result);
      t.onerror = t.onabort = () => rej(t.error);
    });
  }
  const all = () => tx('readonly', (s) => s.getAll());
  const get = (id) => tx('readonly', (s) => s.get(id));
  const put = (doc) => tx('readwrite', (s) => s.put(doc));
  const del = (id) => tx('readwrite', (s) => s.delete(id));

  async function add({ blob, name, pages, thumb }) {
    const taken = new Set(docs.map((d) => d.name));
    const base = name.replace(/\.pdf$/i, '');
    for (let n = 2; taken.has(name); n++) name = `${base} (${n}).pdf`;
    const doc = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), name, createdAt: Date.now(), pages, size: blob.size, thumb, blob };
    await put(doc);
    navigator.storage?.persist?.().catch(() => {}); // pide que el navegador no lo borre solo
    await render();
    Drive.sync();
    return doc;
  }

  const fmtSize = (n) => (n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
  const fmtDate = (t) => new Date(t).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  function row(doc) {
    const li = document.createElement('li');
    li.className = 'doc'; li.dataset.id = doc.id;
    li.innerHTML = `
      <button class="doc-main" type="button" data-a="open" title="Abrir">
        <img alt="">
        <span><b></b><small></small><small class="where"></small></span>
      </button>
      <div class="doc-btns">
        <button class="btn sm primary" type="button" data-a="share">Compartir</button>
        <button class="btn sm" type="button" data-a="save">Descargar</button>
        <button class="btn sm" type="button" data-a="rename">Renombrar</button>
        <button class="btn sm danger" type="button" data-a="del">Borrar</button>
      </div>`;
    li.querySelector('img').src = doc.thumb || '';
    li.querySelector('b').textContent = doc.name.replace(/\.pdf$/i, '');
    li.querySelector('small').textContent = `${fmtDate(doc.createdAt)} · ${doc.pages} pág. · ${fmtSize(doc.size)}`;
    const where = li.querySelector('.where');
    where.textContent = doc.driveId ? 'Guardado acá y en Drive' : Drive.connected() ? 'Pendiente de subir a Drive' : 'Guardado en este dispositivo';
    where.classList.toggle('ok', !!doc.driveId);
    return li;
  }

  async function render() {
    try { docs = (await all()).sort((a, b) => b.createdAt - a.createdAt); }
    catch (e) { console.error(e); $('docsEmpty').textContent = 'Este navegador no deja guardar documentos (¿modo privado?).'; return; }
    $('docs').replaceChildren(...docs.map(row));
    $('docsEmpty').hidden = docs.length > 0;
  }

  $('docs').addEventListener('click', async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    const doc = docs.find((d) => d.id === e.target.closest('.doc')?.dataset.id);
    if (!a || !doc) return;
    if (a === 'share') sharePdf(doc.blob, doc.name);
    else if (a === 'save') downloadPdf(doc.blob, doc.name);
    else if (a === 'open') openPdf(doc.blob);
    else if (a === 'rename') {
      const n = prompt('Nombre del documento', doc.name.replace(/\.pdf$/i, ''))?.trim().replace(/[\\/:*?"<>|]/g, '-');
      if (!n) return;
      const fresh = await get(doc.id); if (!fresh) return;
      fresh.name = n.replace(/\.pdf$/i, '') + '.pdf';
      await put(fresh); await render(); Drive.rename(fresh);
    } else if (a === 'del') {
      const extra = doc.driveId ? ' La copia de Google Drive no se borra.' : '';
      if (!confirm(`¿Borrar "${doc.name}" de este dispositivo?${extra}`)) return;
      await del(doc.id); await render();
    }
  });

  return { add, all, get, put, render };
})();
