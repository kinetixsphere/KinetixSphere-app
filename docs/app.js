/* KinetixSphere Mobile: sign in with Google, sync through the team's Google Drive folder, no server of our own. */
'use strict';
(async function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CFG = await fetch('config.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({}));
  const G = Object.assign({ auth: 'https://accounts.google.com/o/oauth2/v2/auth', api: 'https://www.googleapis.com', userinfo: 'https://openidconnect.googleapis.com/v1/userinfo' }, CFG.endpoints || {});
  const FOLDER = CFG.folderName || 'KinetixSphere-Team';
  const STAGES = ['SOURCED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'ON_HOLD'];
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const hex = (u) => [...u].map((x) => x.toString(16).padStart(2, '0')).join('');
  const unhex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
  const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600); };

  /* ---------- tiny storage ---------- */
  const idb = (() => { let db; const open = () => db || (db = new Promise((res, rej) => { const r = indexedDB.open('ks-mobile', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
    return { get: async (k) => { const d = await open(); return new Promise((res) => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); }); },
             set: async (k, v) => { const d = await open(); return new Promise((res) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = res; }); },
             del: async (k) => { const d = await open(); return new Promise((res) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = res; t.onerror = res; }); } }; })();

  /* ---------- state ---------- */
  const S = { resumes: new Set(), tok: null, exp: 0, email: '', me: null, key: null, keyHex: '', saltB64: '', folderId: null, dev: null, applied: {}, outbox: { candidates: {} }, lastSync: 0, syncing: false, msg: '',
              D: { candidates: {}, positions: {}, contacts: {}, users: {}, position_matches: {} } };
  const view = { tab: 'cands', q: '', exp: '', stage: 'ALL', ctype: 'ALL', detail: null, add: false };

  /* ---------- Google sign-in (browser redirect, no secret needed) ---------- */
  const redirectUri = () => location.origin + location.pathname.replace(/[^/]*$/, '');   // always the folder address, with the final slash
  function login(silent) {
    const st = crypto.randomUUID(); sessionStorage.setItem('ks.state', st);
    const p = new URLSearchParams({ client_id: CFG.clientId, redirect_uri: redirectUri(), response_type: 'token', scope: 'openid email https://www.googleapis.com/auth/drive', state: st, include_granted_scopes: 'true', prompt: silent ? 'none' : 'select_account' });
    const hint = localStorage.getItem('ks.email'); if (silent && hint) p.set('login_hint', hint);
    location.href = G.auth + '?' + p;
  }
  function readReturn() {
    const h = new URLSearchParams(location.hash.slice(1)); if (!h.has('access_token') && !h.has('error')) return null;
    history.replaceState(null, '', location.pathname + location.search);
    if (h.get('state') !== sessionStorage.getItem('ks.state')) return { error: 'state' };
    if (h.has('error')) return { error: h.get('error') };
    return { tok: h.get('access_token'), exp: Date.now() + (Number(h.get('expires_in') || 3600) - 90) * 1000 };
  }
  class AuthError extends Error {}
  async function api(path, opt) {
    const r = await fetch(path.startsWith('http') ? path : G.api + path, Object.assign({}, opt, { headers: Object.assign({ Authorization: 'Bearer ' + S.tok }, (opt && opt.headers) || {}) }));
    if (r.status === 401) throw new AuthError('expired');
    if (!r.ok) throw new Error('Google Drive answered ' + r.status);
    return r;
  }

  /* ---------- crypto (same format as the PC app) ---------- */
  const MAGIC = enc.encode('KSFS1');
  const aesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  async function unseal(buf, key) {
    const u = new Uint8Array(buf); if (u.length < 38 || dec.decode(u.slice(0, 5)) !== 'KSFS1') throw new Error('Not a KinetixSphere sync file');
    const ct = u.slice(33), data = new Uint8Array(ct.length + 16); data.set(ct); data.set(u.slice(17, 33), ct.length);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(5, 17) }, key, data));
  }
  async function seal(bytes, key) {
    const iv = crypto.getRandomValues(new Uint8Array(12)), out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)), ct = out.slice(0, out.length - 16), tag = out.slice(out.length - 16);
    const r = new Uint8Array(33 + ct.length); r.set(MAGIC); r.set(iv, 5); r.set(tag, 17); r.set(ct, 33); return r;
  }
  const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
  const gunzip = (b) => pipe(b, new DecompressionStream('gzip')), gzip = (b) => pipe(b, new CompressionStream('gzip'));

  /* ---------- data ---------- */
  const lww = (tbl, row) => { const cur = S.D[tbl][row.id]; if (!cur || (cur.updated_at || 0) < (row.updated_at || 0)) { if (tbl === 'users') { const { password_hash, ...rest } = row; row = rest; } S.D[tbl][row.id] = row; } };
  function applyBatch(b) {
    for (const t of ['users', 'contacts', 'position_matches']) ((b.generic || {})[t] || []).forEach((r) => lww(t, r));
    (b.positions || []).forEach((r) => lww('positions', r)); (b.candidates || []).forEach((r) => lww('candidates', r));
  }
  const live = (t) => Object.values(S.D[t]).filter((r) => !r.deleted);
  const myRole = () => (S.me && S.me.role) || 'VIEWER', canWrite = () => myRole() !== 'VIEWER';
  const visibleCands = () => live('candidates').filter((c) => myRole() !== 'RECRUITER' || !c.assigned_recruiter_id || c.assigned_recruiter_id === S.me.id);
  const persist = () => idb.set('state', { email: S.email, keyHex: S.keyHex, saltB64: S.saltB64, folderId: S.folderId, dev: S.dev, applied: S.applied, outbox: S.outbox, lastSync: S.lastSync, D: S.D });
  function findMe() { const e = S.email.toLowerCase(); S.me = live('users').find((u) => u.active !== 0 && ((u.email || '').toLowerCase() === e || (u.username || '').toLowerCase() === e)) || null; }

  /* ---------- sync ---------- */
  async function listFolder() {
    const out = []; let tok = '';
    do { const r = await (await api(`/drive/v3/files?q=${encodeURIComponent(`'${S.folderId}' in parents and trashed=false`)}&fields=nextPageToken,files(id,name)&pageSize=1000${tok ? '&pageToken=' + tok : ''}`)).json(); out.push(...r.files); tok = r.nextPageToken || ''; } while (tok);
    return out;
  }
  async function findFolder() {
    const r = await (await api(`/drive/v3/files?q=${encodeURIComponent(`mimeType='application/vnd.google-apps.folder' and name='${FOLDER}' and trashed=false`)}&fields=files(id,name)&pageSize=20`)).json();
    return r.files[0] ? r.files[0].id : null;
  }
  const getText = async (id) => (await api(`/drive/v3/files/${id}?alt=media`)).text();
  const getBytes = async (id) => new Uint8Array(await (await api(`/drive/v3/files/${id}?alt=media`)).arrayBuffer());
  async function upload(name, bytes) {
    const b = '-----ks' + Math.random().toString(16).slice(2), meta = JSON.stringify({ name, parents: [S.folderId] });
    const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: application/octet-stream\r\n\r\n`, bytes, `\r\n--${b}--`]);
    await api('/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body });
  }
  async function unlock(files, progress) {
    const tj = files.find((f) => f.name === 'team.json'), kf = files.find((f) => f.name === 'access.key');
    if (!tj || !kf) throw new Error('The team is not set up for Google sign-in yet. Ask your admin to open "Google sign-in & team" on the PC.');
    const meta = JSON.parse(await getText(tj.id));
    if (S.key && S.saltB64 === meta.salt) return;
    const pass = (await getText(kf.id)).trim();
    const raw = await window.ksScrypt(enc.encode(pass), b64(meta.salt), 1 << 15, 8, 1, 32, progress);
    const key = await aesKey(raw);
    try { await unseal(b64(meta.wrapped), key); } catch { throw new Error('The team key does not match. Ask your admin to set up Google sign-in again.'); }
    S.key = key; S.keyHex = hex(raw); S.saltB64 = meta.salt;
  }
  async function sync(manual) {
    if (S.syncing || !S.tok) return; S.syncing = true; S.msg = 'Syncing…'; head();
    try {
      if (!S.folderId) { S.folderId = await findFolder(); if (!S.folderId) throw new Error(`No team data is shared with ${S.email}. Ask your admin to add this Gmail address.`); }
      const files = await listFolder(); S.resumes = new Set(files.filter((x) => x.name.startsWith('files~')).map((x) => x.name.slice(6).split('.')[0]));
      await unlock(files, (p) => { S.msg = `Unlocking the team data… ${Math.round(p * 100)}%`; head(); });
      const mine = S.dev, todo = files.filter((f) => /^changes~[\w.-]+~[\w.-]+\.ksc$/.test(f.name) && f.name.split('~')[1] !== mine && !S.applied[f.name]).sort((a, b) => a.name.split('~')[2].localeCompare(b.name.split('~')[2]));
      let n = 0;
      for (const f of todo) {
        S.msg = `Syncing ${++n} of ${todo.length}…`; head();
        try { applyBatch(JSON.parse(dec.decode(await gunzip(await unseal(await getBytes(f.id), S.key))))); S.applied[f.name] = 1; }
        catch (e) { if (e instanceof AuthError) throw e; if (/Not a Kinetix|operation-specific|decrypt/i.test(e.message)) S.applied[f.name] = 1; }
        if (n % 20 === 0) { findMe(); render(); }
      }
      findMe(); await flush(files);
      S.lastSync = Date.now(); S.msg = ''; await persist();
    } catch (e) {
      if (e instanceof AuthError) { S.tok = null; localStorage.removeItem('ks.tok'); if (!sessionStorage.getItem('ks.renew')) { sessionStorage.setItem('ks.renew', '1'); return login(true); } }
      S.msg = e.message || 'Sync problem'; if (manual) toast(S.msg);
    }
    S.syncing = false; render();
  }
  async function flush() {                      // send my edits as one change file, the way a PC does
    const rows = Object.values(S.outbox.candidates); if (!rows.length || !S.key) return;
    const payload = { v: 1, device: S.dev, at: Date.now(), candidates: rows, positions: [], colleagues: [], generic: {}, chat: { messages: [], rooms: [] }, activity: [] };
    const name = `changes~${S.dev}~${String(Date.now()).padStart(14, '0')}-${hex(crypto.getRandomValues(new Uint8Array(3)))}.ksc`;
    await upload(name, await seal(await gzip(enc.encode(JSON.stringify(payload))), S.key));
    S.outbox = { candidates: {} }; await persist();
  }
  function saveCand(row) { row.updated_at = Date.now(); row.updated_by = S.dev; S.D.candidates[row.id] = row; S.outbox.candidates[row.id] = row; persist(); sync(); }

  /* ---------- screens ---------- */
  const ICON = { cands: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>', opens: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>', contacts: '<path d="M3 21h18M5 21V7l8-4v18M19 21V11l-6-4M9 9v.01M9 12v.01M9 15v.01"/>', more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>' };
  const svg = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
  const ago = (t) => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : new Date(t).toLocaleDateString(); };
  const digits = (p) => String(p || '').replace(/[^\d+]/g, ''), wa = (p) => { let d = String(p || '').replace(/\D/g, ''); if (d.length === 10) d = '91' + d; return d; };
  const ext = (c) => { try { return JSON.parse(c.extra_json || '{}'); } catch { return {}; } };
  const root = $('#app');

  function loginScreen(err) {
    root.innerHTML = `<div class="center"><img src="mark.svg" width="86" alt=""><h1>KinetixSphere</h1><p>Recruitment on your phone. Sign in with your Google account to see your team's candidates, openings and clients.</p>
      <div class="box">${err ? `<p style="color:#b91c1c;margin:0 0 10px">${esc(err)}</p>` : ''}<button class="gbtn" id="g"><svg width="18" height="18" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.7z"/><path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.1 1.4-4.9 2.3-8.2 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>Sign in with Google</button>
      <p style="color:#64748b;font-size:12px;margin:12px 0 0">Google may say the app is not verified. Choose <b>Advanced</b>, then <b>Continue</b>. Your admin must have added your Gmail address.</p></div></div>`;
    $('#g').onclick = () => { sessionStorage.removeItem('ks.renew'); login(false); };
  }
  function head() { const t = $('.sync'); if (t) t.innerHTML = `<span class="dot ${S.syncing ? 'busy' : 'ok'}"></span>${esc(S.syncing ? S.msg : S.msg || 'Synced ' + ago(S.lastSync))}`; }
  function shell(inner) {
    const titles = { cands: 'Candidates', opens: 'Openings', contacts: 'Clients & Vendors', more: 'More' };
    root.innerHTML = `<div class="top"><img src="mark.svg" alt=""><h1>${titles[view.tab]}</h1><div class="sync"></div></div><main>${inner}</main>
      ${view.tab === 'cands' && canWrite() ? '<button class="fab" id="add" aria-label="Add candidate">+</button>' : ''}
      <nav class="nav">${['cands', 'opens', 'contacts', 'more'].map((k) => `<button data-t="${k}" class="${view.tab === k ? 'on' : ''}">${svg(ICON[k])}${{ cands: 'Candidates', opens: 'Openings', contacts: 'Clients', more: 'More' }[k]}</button>`).join('')}</nav>`;
    root.querySelectorAll('.nav button').forEach((b) => { b.onclick = () => { view.tab = b.dataset.t; view.detail = null; render(); window.scrollTo(0, 0); }; });
    const a = $('#add'); if (a) a.onclick = () => { view.add = true; sheet(addForm()); };
    head();
  }
  const filt = (t) => { const q = t.toLowerCase(); return (s) => !q || String(s).toLowerCase().includes(q); };
  const inExp = (c) => { if (!view.exp) return true; const [lo, hi] = view.exp.split('-'), y = c.total_experience_years; return y != null && y >= Number(lo) && (hi === '' || y <= Number(hi)); };
  function candList() {
    const f = filt(view.q), all = visibleCands().filter((c) => (view.stage === 'ALL' || c.stage === view.stage) && inExp(c) && f([c.full_name, c.current_company, c.current_title, c.primary_skills, c.city, c.phone, c.email].join(' ')));
    all.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
    return `<input id="q" type="search" placeholder="Search name, skill, company, city" value="${esc(view.q)}"><select id="exp" aria-label="Experience" style="margin-top:8px">${[['', 'Any experience'], ['0-2', '0 to 2 years'], ['2-5', '2 to 5 years'], ['5-8', '5 to 8 years'], ['8-12', '8 to 12 years'], ['12-', '12+ years']].map((o) => `<option value="${o[0]}" ${view.exp === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select><div class="chips">${['ALL', ...STAGES].map((s) => `<button class="chip ${view.stage === s ? 'on' : ''}" data-s="${s}">${s === 'ALL' ? 'All' : s.replace('_', ' ')}</button>`).join('')}</div>
      <div class="sub" style="margin:2px 2px 4px">${all.length} candidate${all.length === 1 ? '' : 's'}</div>
      ${all.slice(0, 200).map((c) => `<div class="card tap" data-c="${esc(c.id)}"><div class="row"><div class="grow"><div class="nm">${esc(c.full_name)}</div><div class="sub">${esc([c.current_title, c.current_company].filter(Boolean).join(' at ') || 'No current role')} · ${c.total_experience_years != null ? Math.round(c.total_experience_years * 10) / 10 + ' yrs' : 'exp ?'}${c.city ? ' · ' + esc(c.city) : ''}</div></div><span class="pill ${esc(c.stage)}">${esc(String(c.stage || '').replace('_', ' '))}</span></div>${c.primary_skills ? `<div class="skills">${esc(c.primary_skills).split(',').slice(0, 5).map((x) => `<span>${x.trim()}</span>`).join('')}</div>` : ''}</div>`).join('') || '<div class="empty">No candidates match.</div>'}${all.length > 200 ? '<div class="empty">Showing the first 200. Use search to narrow down.</div>' : ''}`;
  }
  function openList() {
    const f = filt(view.q), ps = live('positions').filter((p) => f(p.title + ' ' + (p.department || ''))).sort((a, b) => (a.status === 'CLOSED') - (b.status === 'CLOSED') || (b.updated_at || 0) - (a.updated_at || 0));
    return `<input id="q" type="search" placeholder="Search openings" value="${esc(view.q)}">${ps.map((p) => { const m = matchesOf(p); return `<div class="card tap" data-p="${esc(p.id)}"><div class="row"><div class="grow"><div class="nm">${esc(p.title)}</div><div class="sub">${esc(p.department || 'General')}${m.length ? ' · ' + m.length + ' saved matches' : ''}</div></div><span class="pill ${esc(p.status)}">${esc(String(p.status).replace('_', ' '))}</span></div>${p.status === 'ON_HOLD' ? `<div class="sub" style="color:#9a3412;margin-top:6px;white-space:normal">On hold: ${esc(p.hold_reason || 'reason not recorded')}</div>` : ''}</div>`; }).join('') || '<div class="empty">No openings.</div>'}`;
  }
  function matchesOf(p) {
    const rec = S.D.position_matches[p.id] || (S.me && S.D.position_matches[p.id + ':' + S.me.id]); if (!rec || rec.deleted) return [];
    let list = []; try { list = JSON.parse(rec.results_json) || []; } catch { return []; }
    const vis = new Set(visibleCands().map((c) => c.id)); return list.filter((m) => S.D.candidates[m.id] && !S.D.candidates[m.id].deleted && vis.has(m.id));
  }
  function contactList() {
    const f = filt(view.q), cs = live('contacts').filter((c) => (view.ctype === 'ALL' || c.type === view.ctype) && f([c.company, c.contact_name, c.email, c.location, c.services].join(' '))).sort((a, b) => String(a.company || '').localeCompare(String(b.company || '')));
    return `<input id="q" type="search" placeholder="Search clients and vendors" value="${esc(view.q)}"><div class="chips">${['ALL', 'Client', 'Vendor'].map((s) => `<button class="chip ${view.ctype === s ? 'on' : ''}" data-ct="${s}">${s === 'ALL' ? 'All' : s + 's'}</button>`).join('')}</div>
      ${cs.slice(0, 200).map((c) => `<div class="card tap" data-k="${esc(c.id)}"><div class="row"><div class="grow"><div class="nm">${esc(c.company || c.contact_name)}</div><div class="sub">${esc([c.contact_name, c.designation].filter(Boolean).join(' · ') || c.location || '')}</div></div><span class="pill ${esc(c.status)}">${esc(c.type)}</span></div></div>`).join('') || '<div class="empty">No contacts.</div>'}`;
  }
  function moreView() {
    const ios = /iphone|ipad/i.test(navigator.userAgent);
    return `<div class="card"><div class="nm">${esc(S.me ? S.me.full_name : S.email)}</div><div class="sub">${esc(S.email)} · ${esc(myRole().replace('_', ' ').toLowerCase())}${canWrite() ? '' : ' (read only)'}</div></div>
      <div class="card"><div class="sub">Last sync: ${ago(S.lastSync)}${Object.keys(S.outbox.candidates).length ? ' · ' + Object.keys(S.outbox.candidates).length + ' edit(s) waiting to upload' : ''}</div><div style="margin-top:10px"><button class="btn" id="sy">Sync now</button></div></div>
      <div class="card"><div class="nm" style="font-size:15px">Add to your home screen</div><div class="sub" style="white-space:normal">${ios ? 'In Safari tap the Share button, then <b>Add to Home Screen</b>.' : 'In Chrome open the menu (three dots), then <b>Install app</b> or <b>Add to Home screen</b>.'} It then opens like a normal app.</div></div>
      <div class="card"><button class="btn sec" id="so">Sign out of this phone</button></div><p class="sub" style="text-align:center">KinetixSphere Mobile</p>`;
  }
  function render() {
    if (!S.me && S.lastSync) { root.innerHTML = ''; const n = live('users').length; return void (loginScreen(n ? `${S.email} is not a KinetixSphere user, or the account is switched off. Ask your admin to add this Gmail address.` : 'Waiting for the team data…') || bindOut()); }
    if (!S.me) { shell(`<div class="empty">${esc(S.msg || 'Loading…')}</div>`); return; }
    const body = { cands: candList, opens: openList, contacts: contactList, more: moreView }[view.tab]();
    const keepQ = document.activeElement && document.activeElement.id === 'q'; const pos = keepQ ? document.activeElement.selectionStart : 0;
    shell(body);
    const q = $('#q'); if (q) { q.oninput = () => { view.q = q.value; render(); }; if (keepQ) { q.focus(); q.setSelectionRange(pos, pos); } }
    const ex = $('#exp'); if (ex) ex.onchange = () => { view.exp = ex.value; render(); };
    root.querySelectorAll('[data-s]').forEach((b) => { b.onclick = () => { view.stage = b.dataset.s; render(); }; });
    root.querySelectorAll('[data-ct]').forEach((b) => { b.onclick = () => { view.ctype = b.dataset.ct; render(); }; });
    root.querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => sheet(candSheet(S.D.candidates[b.dataset.c]), b.dataset.c); });
    root.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => sheet(openSheet(S.D.positions[b.dataset.p])); });
    root.querySelectorAll('[data-k]').forEach((b) => { b.onclick = () => sheet(contactSheet(S.D.contacts[b.dataset.k])); });
    const sy = $('#sy'); if (sy) sy.onclick = () => sync(true); const so = $('#so'); if (so) so.onclick = signOut;
  }
  function bindOut() { return null; }
  async function signOut() { if (!confirm('Sign out and remove the data from this phone?')) return; await idb.del('state'); localStorage.removeItem('ks.tok'); localStorage.removeItem('ks.email'); location.href = location.pathname; }

  /* ---------- detail sheets ---------- */
  function sheet(html, cid) { let s = $('.sheet'); if (s) s.remove(); s = document.createElement('div'); s.className = 'sheet'; if (cid) s.dataset.cid = cid; s.innerHTML = `<div><button class="x" aria-label="Close">×</button>${html}</div>`; document.body.appendChild(s); s.onclick = (e) => { if (e.target === s) s.remove(); }; $('.x', s).onclick = () => s.remove(); bind(s); return s; }
  const closeSheet = () => { const s = $('.sheet'); if (s) s.remove(); };
  const IC = { call: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>', chat: '<path d="M21 11.5a8.4 8.4 0 0 1-12.4 7.4L3 21l1.9-5.4A8.5 8.5 0 1 1 21 11.5z"/>', mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>', file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h8"/>' };
  function actions(c, resume) {
    const p = digits(c.phone);
    return `<div class="act"><a class="${p ? '' : 'dis'}" href="tel:${esc(p)}">${svg(IC.call)}Call</a><a class="${p ? '' : 'dis'}" href="https://wa.me/${esc(wa(c.phone))}" target="_blank" rel="noopener">${svg(IC.chat)}WhatsApp</a><a class="${c.email ? '' : 'dis'}" href="mailto:${esc(c.email || '')}">${svg(IC.mail)}Email</a>${resume ? `<button id="res">${svg(IC.file)}Resume</button>` : '<span></span>'}</div>`;
  }
  function candSheet(c) {
    if (!c) return '';
    const x = ext(c), kv = [['Experience', c.total_experience_years != null ? c.total_experience_years + ' yrs' : ''], ['Current CTC', money(c.current_ctc)], ['Expected CTC', money(c.expected_ctc)], ['Notice', c.notice_period_days != null ? c.notice_period_days + ' days' : x.notice_text || ''], ['Location', c.city], ['Preferred', c.preferred_location], ['Relocate', x.relocate || ''], ['Companies', x.companies_worked || ''], ['Education', c.education], ['Source', c.source]].filter((r) => r[1]);
    const rec = S.D.users[c.assigned_recruiter_id], tp = S.D.positions[c.target_position_id];
    return `<h2>${esc(c.full_name)}</h2><div class="sub" style="white-space:normal">${esc([c.current_title, c.current_company].filter(Boolean).join(' at '))}</div>${actions(c, !!c.resume_path || S.resumes.has(c.id))}
      <div class="card"><div class="kv">${kv.map((r) => `<b>${r[0]}</b><span>${esc(r[1])}</span>`).join('')}${tp ? `<b>Opening</b><span>${esc(tp.title)}</span>` : ''}${rec ? `<b>Recruiter</b><span>${esc(rec.full_name)}</span>` : ''}</div>${c.primary_skills ? `<div class="skills">${esc(c.primary_skills).split(',').map((s) => `<span>${s.trim()}</span>`).join('')}</div>` : ''}</div>
      ${canWrite() ? `<label>Stage</label><select id="stg">${STAGES.map((s) => `<option value="${s}" ${c.stage === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select>
      <label>Follow up on</label><input id="fu" type="date" value="${c.follow_up_at ? new Date(c.follow_up_at).toISOString().slice(0, 10) : ''}">
      <label>Add a note</label><textarea id="nt" placeholder="Called, shared JD, expects 18 LPA…"></textarea><div style="margin-top:10px"><button class="btn" id="sv" data-id="${esc(c.id)}">Save</button></div>` : ''}
      ${c.notes ? `<label>Notes</label><div class="card note">${esc(c.notes)}</div>` : ''}`;
  }
  const money = (v) => (v == null || v === '' ? '' : v >= 100000 ? Math.round(v / 1000) / 100 + ' LPA' : String(v));
  function openSheet(p) {
    if (!p) return ''; const m = matchesOf(p).sort((a, b) => b.matchScore - a.matchScore).slice(0, 30), rec = S.D.users[p.assigned_recruiter_id];
    return `<h2>${esc(p.title)}</h2><div class="row"><span class="pill ${esc(p.status)}">${esc(String(p.status).replace('_', ' '))}</span><span class="sub">${esc(p.department || '')}${rec ? ' · ' + esc(rec.full_name) : ''}</span></div>
      ${p.status === 'ON_HOLD' ? `<div class="card" style="color:#9a3412">On hold: ${esc(p.hold_reason || 'reason not recorded')}</div>` : ''}
      ${m.length ? `<label>Saved matches (${m.length})</label>${m.map((x) => { const c = S.D.candidates[x.id]; return `<div class="card tap" data-cc="${esc(c.id)}"><div class="row"><div class="grow"><div class="nm">${esc(c.full_name)}</div><div class="sub">${esc((x.matchedSkills || []).slice(0, 4).join(', '))}</div></div><span class="pill">${Math.round(x.matchScore)}%</span></div></div>`; }).join('')}` : '<div class="sub" style="margin-top:8px">No saved matches yet. Run the match on the PC.</div>'}
      ${p.jd_text ? `<label>Job description</label><div class="card note">${esc(p.jd_text).slice(0, 4000)}</div>` : ''}`;
  }
  function contactSheet(c) {
    if (!c) return ''; const p = digits(c.phone);
    return `<h2>${esc(c.company || c.contact_name)}</h2><div class="sub">${esc([c.contact_name, c.designation].filter(Boolean).join(' · '))}</div>${actions({ phone: c.phone, email: c.email }, false)}
      <div class="card"><div class="kv">${[['Type', c.type], ['Status', c.status], ['Location', c.location], ['Services', c.services], ['Phone', c.phone], ['Email', c.email], ['Website', c.website]].filter((r) => r[1]).map((r) => `<b>${r[0]}</b><span>${esc(r[1])}</span>`).join('')}</div></div>${c.notes ? `<label>Notes</label><div class="card note">${esc(c.notes)}</div>` : ''}`;
  }
  function addForm() {
    return `<h2>New candidate</h2><label>Full name *</label><input id="a_name"><label>Mobile</label><input id="a_phone" type="tel"><label>Email</label><input id="a_email" type="email">
      <label>Current company</label><input id="a_co"><label>Total experience (years)</label><input id="a_exp" type="number" step="0.1" inputmode="decimal"><label>Skills (comma separated)</label><input id="a_sk"><label>Location</label><input id="a_city">
      <label>Stage</label><select id="a_stage">${STAGES.map((s) => `<option>${s}</option>`).join('')}</select><label>Notes</label><textarea id="a_notes"></textarea><div style="margin-top:12px"><button class="btn" id="a_save">Save candidate</button></div>`;
  }
  const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
  function bind(s) {
    const sv = $('#sv', s); if (sv) sv.onclick = () => {
      const c = Object.assign({}, S.D.candidates[sv.dataset.id]); const stg = $('#stg', s).value, fu = $('#fu', s).value, nt = $('#nt', s).value.trim();
      if (stg !== c.stage) c.stage = stg; c.follow_up_at = fu ? new Date(fu + 'T09:00:00').getTime() : null;
      if (nt) c.notes = (c.notes ? c.notes + '\n' : '') + `[${new Date().toLocaleDateString()} ${S.me.full_name}] ${nt}`;
      saveCand(c); closeSheet(); toast('Saved. Syncing…'); render();
    };
    const rs = $('#res', s); if (rs) rs.onclick = () => openResume(rs, s);
    s.querySelectorAll('[data-cc]').forEach((b) => { b.onclick = () => { closeSheet(); sheet(candSheet(S.D.candidates[b.dataset.cc]), b.dataset.cc); }; });
    const as = $('#a_save', s); if (as) as.onclick = () => {
      const name = $('#a_name', s).value.trim(); if (!name) return toast('Please enter the name.');
      const now = Date.now(), c = { id: crypto.randomUUID(), full_name: name, phone: $('#a_phone', s).value.trim() || null, email: $('#a_email', s).value.trim() || null, current_company: $('#a_co', s).value.trim() || null, total_experience_years: num($('#a_exp', s).value), primary_skills: $('#a_sk', s).value.trim() || null, city: $('#a_city', s).value.trim() || null, stage: $('#a_stage', s).value, notes: $('#a_notes', s).value.trim() || null, source: 'Mobile app', assigned_recruiter_id: S.me.id, needs_review: 0, date_added: now, created_at: now, deleted: 0 };
      saveCand(c); closeSheet(); toast('Candidate added. Syncing…'); view.tab = 'cands'; render();
    };
  }
  async function openResume(btn, s) {
    btn.disabled = true;
    try {
      const cand = S.D.candidates[s.dataset.cid]; const files = await listFolder();
      const f = files.find((x) => x.name.startsWith('files~' + cand.id + '.') || x.name === 'files~' + cand.id + '.ksf') || files.find((x) => x.name.startsWith('files~') && x.name.includes(cand.id));
      if (!f) { toast('This resume has not reached Google Drive yet. Open the PC app once.'); btn.disabled = false; return; }
      const bytes = await unseal(await getBytes(f.id), S.key), e = f.name.replace(/\.ksf$/, '').split('.').pop().toLowerCase();
      const type = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', txt: 'text/plain', rtf: 'application/rtf' }[e] || 'application/octet-stream';
      const url = URL.createObjectURL(new Blob([bytes], { type })); const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.download = `${cand.full_name}.${e}`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { toast('Could not open the resume: ' + e.message); }
    btn.disabled = false;
  }

  /* ---------- start ---------- */
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const saved = await idb.get('state');
  const ret = readReturn();
  if (ret && ret.tok) { S.tok = ret.tok; S.exp = ret.exp; localStorage.setItem('ks.tok', JSON.stringify({ tok: ret.tok, exp: ret.exp })); sessionStorage.removeItem('ks.renew'); }
  else if (ret && ret.error) { return loginScreen(ret.error === 'access_denied' ? 'Google sign-in was cancelled.' : ret.error === 'login_required' || ret.error === 'interaction_required' ? '' : 'Google sign-in problem: ' + ret.error); }
  else { try { const t = JSON.parse(localStorage.getItem('ks.tok') || 'null'); if (t && t.exp > Date.now()) { S.tok = t.tok; S.exp = t.exp; } } catch { /* signed out */ } }
  if (CFG.clientId === undefined || /^PASTE/.test(CFG.clientId || 'PASTE')) return loginScreen('This app has no Google client ID yet (config.json).');
  if (!S.tok && !saved) return loginScreen('');
  if (saved) { Object.assign(S, { email: saved.email, keyHex: saved.keyHex, saltB64: saved.saltB64, folderId: saved.folderId, dev: saved.dev, applied: saved.applied || {}, outbox: saved.outbox || { candidates: {} }, lastSync: saved.lastSync || 0, D: Object.assign(S.D, saved.D) });
    if (saved.keyHex) S.key = await aesKey(unhex(saved.keyHex)); findMe(); }
  if (!S.dev) S.dev = 'ph-' + hex(crypto.getRandomValues(new Uint8Array(4)));
  if (!S.tok) { if (saved && S.me) { render(); if (!sessionStorage.getItem('ks.renew')) { sessionStorage.setItem('ks.renew', '1'); return login(true); } return; } return loginScreen(''); }
  try { const ui = await (await fetch(G.userinfo, { headers: { Authorization: 'Bearer ' + S.tok } })).json(); const em = String(ui.email || '').toLowerCase(); if (!em) throw new Error('no email');
    if (S.email && S.email !== em) { S.D = { candidates: {}, positions: {}, contacts: {}, users: {}, position_matches: {} }; S.applied = {}; S.outbox = { candidates: {} }; S.key = null; S.keyHex = ''; S.saltB64 = ''; S.folderId = null; S.me = null; S.lastSync = 0; }
    S.email = em; localStorage.setItem('ks.email', em); } catch { S.tok = null; localStorage.removeItem('ks.tok'); return loginScreen('Please sign in again.'); }
  findMe(); render(); await persist(); sync(); setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 120000); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - S.lastSync > 30000) sync(); });
  window.__ks = S;
})();
