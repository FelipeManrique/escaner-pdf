'use strict';
/* Copia automática en el Google Drive del usuario (carpeta "Escáner PDF").
   Scope drive.file: la app sólo ve los archivos que ella misma crea.
   Se inicia sesión una sola vez; el intermediario (el mismo de Mis Finanzas) existe porque el
   "client secret" no puede ir en una app pública. Los PDF van directo del dispositivo a Drive. */

const Drive = (() => {
  const CLIENT_ID = '872037994128-cjgsu37c3mh7cdlsk9ic9l9f03f75agf.apps.googleusercontent.com';
  const BROKER_URL = 'https://script.google.com/macros/s/AKfycbzqMyt30WtQnaUyPxk6SOzmhvmL7Dzp_A6Y1QLTYwAUdyH89j1SoiD54lMbqLWtX_Sv/exec';
  const REDIRECT_URI = 'https://felipemanrique.github.io/mis-finanzas/oauth.html'; // registrada en Google Cloud y en el intermediario
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const API = 'https://www.googleapis.com/drive/v3/files';
  const KEY = 'escaner-pdf:cloud';
  const FOLDER = 'Escáner PDF';

  let state = {};
  try { state = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* sin almacenamiento */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* sin almacenamiento */ } };
  let access = null; // {token, exp} sólo en memoria
  let claimTimer = null, claiming = false, syncing = false, syncAgain = false, lastError = '';

  const connected = () => !!state.refreshToken;

  async function broker(action, data) {
    const res = await fetch(BROKER_URL, { method: 'POST', body: JSON.stringify({ action, ...data }) });
    return res.json();
  }
  async function token() {
    if (access && access.exp > Date.now() + 60000) return access.token;
    const r = await broker('refresh', { refresh_token: state.refreshToken });
    if (!r.ok) {
      if (r.error === 'invalid_grant') { state = { expired: true }; save(); render(); }
      throw new Error(r.error || 'refresh_failed');
    }
    access = { token: r.access_token, exp: Date.now() + (r.expires_in || 3600) * 1000 };
    return access.token;
  }
  async function gfetch(url, opts = {}, retry = true) {
    const res = await fetch(url, { ...opts, headers: { ...opts.headers, Authorization: 'Bearer ' + (await token()) } });
    if (res.status === 401 && retry) { access = null; return gfetch(url, opts, false); }
    if (!res.ok) throw new Error('Drive ' + res.status);
    return res;
  }
  const jsonBody = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  async function folderId() {
    if (state.folderId) {
      try { if (!(await (await gfetch(`${API}/${state.folderId}?fields=trashed`)).json()).trashed) return state.folderId; }
      catch (e) { if (e.message !== 'Drive 404') throw e; }
    }
    const q = `name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const found = await (await gfetch(`${API}?q=${encodeURIComponent(q)}&fields=files(id)`)).json();
    let id = found.files?.[0]?.id;
    if (!id) id = (await (await gfetch(`${API}?fields=id`, jsonBody('POST', { name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }))).json()).id;
    state.folderId = id; save();
    return id;
  }

  // Subida "resumable": sirve para PDF de cualquier tamaño.
  async function upload(doc, parent) {
    const start = await gfetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id',
      jsonBody('POST', { name: doc.name, parents: [parent], mimeType: 'application/pdf' }));
    const url = start.headers.get('Location');
    const res = await gfetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: doc.blob });
    return (await res.json()).id;
  }

  async function sync() {
    if (!connected()) return;
    if (syncing) { syncAgain = true; return; }
    syncing = true; lastError = '';
    try {
      do {
        syncAgain = false;
        const pending = (await Library.all()).filter((d) => !d.driveId);
        if (!pending.length) continue;
        render('Subiendo a Drive…');
        const parent = await folderId();
        for (const d of pending) {
          const id = await upload(d, parent);
          const fresh = await Library.get(d.id); // pudo renombrarse o borrarse mientras subía
          if (!fresh) continue;
          fresh.driveId = id; await Library.put(fresh);
          if (fresh.name !== d.name) await rename(fresh);
          await Library.render();
        }
      } while (syncAgain);
    } catch (e) {
      console.warn('Drive', e);
      lastError = 'No pude subir a Drive. Se reintenta cuando vuelva la conexión.';
    } finally { syncing = false; render(); }
  }

  async function rename(doc) {
    if (!connected() || !doc.driveId) return;
    try { await gfetch(`${API}/${doc.driveId}`, jsonBody('PATCH', { name: doc.name })); }
    catch (e) { console.warn('Drive rename', e); toast('Lo renombré acá, pero no en Drive.'); }
  }

  /* --- conectar --- */
  function authUrl(session) {
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: 'code', scope: SCOPE,
      access_type: 'offline', prompt: 'consent', state: session,
    });
  }
  const newSession = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');

  function stopClaim() { clearInterval(claimTimer); claimTimer = null; }
  function startClaim() { stopClaim(); claimTimer = setInterval(claim, 2500); }
  async function claim() {
    if (!state.pendingSession || claiming) return;
    if (Date.now() - state.sessionAt > 15 * 60000) { stopClaim(); state = {}; save(); render(); return; }
    claiming = true;
    try {
      const r = await broker('claim', { session: state.pendingSession });
      if (r.ok) {
        stopClaim();
        state = { refreshToken: r.refresh_token };
        access = { token: r.access_token, exp: Date.now() + (r.expires_in || 3600) * 1000 };
        save();
        try { state.email = (await (await gfetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)')).json()).user.emailAddress; save(); }
        catch { /* el mail es sólo informativo */ }
        toast('Google Drive conectado. Tus PDF se copian solos.');
        render(); await Library.render(); sync();
      }
    } catch { /* sigue esperando */ } finally { claiming = false; }
  }

  function render(busy) {
    const box = $('drivebar');
    box.innerHTML = '<span></span>';
    const text = box.firstChild;
    const button = (label, cls) => {
      const a = document.createElement('a');
      a.className = 'btn sm ' + cls; a.textContent = label; a.href = '#'; a.setAttribute('role', 'button');
      box.appendChild(a); return a;
    };
    // Enlace real a Google: en iPhone sólo así se abre desde la app instalada.
    const googleLink = (label) => {
      const session = state.pendingSession || newSession();
      const a = button(label, 'primary');
      a.href = authUrl(session); a.target = '_blank'; a.rel = 'noopener';
      a.onclick = () => { state = { pendingSession: session, sessionAt: Date.now() }; save(); startClaim(); setTimeout(render, 400); };
    };
    if (connected()) {
      text.textContent = busy || lastError || `Copia automática en Drive, carpeta "${FOLDER}"${state.email ? ' · ' + state.email : ''}`;
      if (lastError) button('Reintentar', '').onclick = (e) => { e.preventDefault(); sync(); };
      button('Desconectar', 'danger').onclick = async (e) => {
        e.preventDefault();
        if (!confirm('¿Dejar de copiar en Drive? Los archivos ya subidos quedan ahí.')) return;
        state = {}; access = null; save(); render(); await Library.render();
      };
    } else if (state.pendingSession) {
      text.textContent = 'Elegí tu cuenta en Google. Cuando diga "Listo", volvé a esta pantalla.';
      googleLink('Abrir Google de nuevo');
      button('Cancelar', '').onclick = (e) => { e.preventDefault(); stopClaim(); state = {}; save(); render(); };
    } else {
      text.textContent = state.expired ? 'Google pidió que vuelvas a iniciar sesión.' : 'Guardá además una copia en tu Google Drive (entrás una sola vez).';
      googleLink('Conectar Google');
    }
  }

  function init() {
    render();
    if (state.pendingSession) { startClaim(); claim(); }
    sync();
    window.addEventListener('online', sync);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { claim(); sync(); } });
  }

  return { connected, sync, rename, init };
})();

Library.render();
Drive.init();
