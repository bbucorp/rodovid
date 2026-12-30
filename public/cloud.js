'use strict';
// Хмарний режим (GitHub Pages): сервера немає — браузер сам працює з Google Sheets від імені людини,
// яка увійшла через Google. Доступ до даних мають лише ті, з ким поділено таблицю.
(function () {
  const CFG = window.RODOVID_CLOUD;
  if (!CFG || !CFG.clientId || !CFG.spreadsheetId || window.RODOVID_STATIC) return;

  const Review = window.RodovidReview;
  const SCOPE = 'openid email profile https://www.googleapis.com/auth/spreadsheets';
  const K = { token: 'rodovid.cloud.token', email: 'rodovid.cloud.email', version: 'rodovid.cloud.version', state: 'rodovid.cloud.state', silent: 'rodovid.cloud.silent' };
  const MAIN = 'main', VERSION_PREFIX = 'Версія · ', SHEET = CFG.sheetName || 'Люди', MAX_CELL = 49000;
  const ls = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* приватний режим */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch { /* приватний режим */ } },
  };
  const ss = {
    get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* приватний режим */ } },
    del: (k) => { try { sessionStorage.removeItem(k); } catch { /* приватний режим */ } },
  };
  const redirectUri = location.origin + location.pathname.replace(/index\.html$/, '');
  const err = (message, status) => Object.assign(new Error(message), { status });

  /* ---------------- вхід через Google (OAuth 2.0 для браузерних застосунків) ---------------- */
  function readToken() {
    try {
      const t = JSON.parse(ls.get(K.token) || 'null');
      return t && t.token && t.exp - Date.now() > 60_000 ? t : null;
    } catch { return null; }
  }
  const clearToken = () => ls.del(K.token);

  function authUrl(prompt, popup) {
    const state = (popup ? 'p' : 'r') + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
    ls.set(K.state, state);
    const p = new URLSearchParams({ client_id: CFG.clientId, redirect_uri: redirectUri, response_type: 'token', scope: SCOPE, include_granted_scopes: 'true', state });
    const hint = ls.get(K.email);
    if (hint && prompt !== 'select_account') p.set('login_hint', hint);
    if (prompt) p.set('prompt', prompt);
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + p;
  }

  // Повернення від Google: токен приходить у #hash адреси.
  let authError = null;
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has('access_token') || hash.has('error')) {
    const ok = hash.get('state') && hash.get('state') === ls.get(K.state);
    history.replaceState(null, '', redirectUri + location.search);
    if (ok && hash.get('access_token')) {
      ls.set(K.token, JSON.stringify({ token: hash.get('access_token'), exp: Date.now() + (+hash.get('expires_in') || 3600) * 1000 }));
    } else authError = hash.get('error') || 'state';
    ls.del(K.state);
    // Це вікно входу, відкрите посеред роботи: токен уже передано основній вкладці через localStorage.
    if (ok && hash.get('state')[0] === 'p') {
      document.documentElement.classList.add('auth-popup');
      window.close();
    }
  }

  let ready, readyResolve;
  const resetReady = () => { ready = new Promise((r) => { readyResolve = r; }); };
  resetReady();

  // Екран входу поверх дерева.
  const gateEl = document.createElement('div');
  gateEl.className = 'cloud-gate';
  gateEl.innerHTML = `<div class="cloud-box">
      <div class="cloud-logo">🌳</div>
      <h1>Родовід</h1>
      <p class="cloud-msg"></p>
      <button type="button" class="btn primary cloud-login">Увійти через Google</button>
      <button type="button" class="link cloud-other" hidden>Увійти іншим акаунтом</button>
    </div>`;
  const msgEl = gateEl.querySelector('.cloud-msg'), loginBtn = gateEl.querySelector('.cloud-login'), otherBtn = gateEl.querySelector('.cloud-other');
  let gateMode = 'login';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function gate(mode, extra) {
    gateMode = mode;
    const email = ls.get(K.email);
    const texts = {
      login: 'Сімейне дерево доступне лише рідним. Увійдіть через Google-акаунт, з яким поділено таблицю.',
      expired: 'Сесія Google завершилась. Натисніть, щоб продовжити — незбережені зміни залишаться на місці.',
      denied: `Акаунт <b>${esc(email || '')}</b> не має доступу до дерева. Попросіть власника поділитися з вами Google-таблицею або увійдіть іншим акаунтом.`,
      error: `Не вдалося завантажити дерево: ${esc(extra || '')}`,
      popup: 'Вхід виконано. Цю вкладку можна закрити.',
    };
    msgEl.innerHTML = texts[mode] + (mode === 'login' && authError && authError !== 'interaction_required' && authError !== 'login_required' && authError !== 'consent_required'
      ? `<br><small>Вхід не вдався (${esc(authError)}). Спробуйте ще раз.</small>` : '');
    loginBtn.hidden = mode === 'popup';
    loginBtn.textContent = mode === 'expired' ? 'Продовжити' : mode === 'error' ? 'Спробувати ще раз' : 'Увійти через Google';
    otherBtn.hidden = !email || mode === 'popup';
    if (!gateEl.isConnected) document.body.appendChild(gateEl);
    document.documentElement.classList.add('cloud-locked');
  }
  function ungate() {
    gateEl.remove();
    document.documentElement.classList.remove('cloud-locked');
  }

  // Посеред роботи відкриваємо вхід у вікні, щоб не втратити відкриту форму; якщо вікно заблоковане — переходимо на сторінку входу.
  function interactiveLogin(prompt) {
    if (gateMode === 'error') { location.reload(); return; }
    if (gateMode === 'expired') {
      const w = window.open(authUrl(prompt, true), 'rodovid-auth', 'width=520,height=680');
      if (w) return;
    }
    location.assign(authUrl(prompt));
  }
  loginBtn.onclick = () => interactiveLogin(ls.get(K.email) ? '' : 'select_account');
  otherBtn.onclick = () => { clearToken(); ls.del(K.email); gateMode = 'login'; interactiveLogin('select_account'); };

  // Токен з вікна входу приходить через localStorage.
  const onToken = async () => {
    if (!document.documentElement.classList.contains('cloud-locked') || !readToken()) return;
    if (gateMode === 'expired') { ungate(); readyResolve(); } else boot();
  };
  window.addEventListener('storage', (e) => { if (e.key === K.token) onToken(); });
  window.addEventListener('focus', onToken);

  async function fetchSheets(tok, method, p, body) {
    const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(CFG.spreadsheetId)}${p}`, {
      method,
      headers: { authorization: 'Bearer ' + tok, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = (d.error && d.error.message) || 'HTTP ' + r.status;
      throw err(r.status === 403 || r.status === 404 ? `Немає доступу до таблиці (${msg})` : 'Google Sheets: ' + msg, r.status);
    }
    return d;
  }

  async function googleIdentity(token) {
    const r=await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {headers:{authorization:'Bearer '+token}});
    if(!r.ok) throw err('Не вдалося підтвердити особу через Google. Увійдіть знову.', r.status);
    const u=await r.json();
    if(u.email_verified!==true || !u.email) throw err('Google не підтвердив ваш email.',403);
    return u;
  }

  async function boot() {
    if (document.documentElement.classList.contains('auth-popup')) return gate('popup');
    const t = readToken();
    if (!t) {
      // Раніше вже входили — пробуємо тихий вхід без жодних кліків.
      if (ls.get(K.email) && !authError && !ss.get(K.silent)) {
        ss.set(K.silent, '1');
        location.replace(authUrl('none'));
        return;
      }
      return gate('login');
    }
    try {
      if (!t.email) {
        const u = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { authorization: 'Bearer ' + t.token } }).then((r) => (r.ok ? r.json() : {}));
        if (u.email) { t.email = u.email; ls.set(K.email, u.email); ls.set(K.token, JSON.stringify(t)); }
      }
      await fetchSheets(t.token, 'GET', '?fields=spreadsheetId');
      ss.del(K.silent);
      ungate();
      readyResolve();
    } catch (e) {
      if (e.status === 401) { clearToken(); return gate('login'); }
      gate(e.status === 403 || e.status === 404 ? 'denied' : 'error', e.message);
    }
  }

  async function accessToken() {
    await ready;
    const t = readToken();
    if (t) return t.token;
    resetReady();
    gate('expired');
    await ready;
    return readToken().token;
  }

  async function sheetsApi(method, p, body, retried) {
    try {
      return await fetchSheets(await accessToken(), method, p, body);
    } catch (e) {
      if (e.status === 401 && !retried) { clearToken(); return sheetsApi(method, p, body, true); }
      throw e;
    }
  }

  /* ---------------- схема (як lib/schema.js на сервері) ---------------- */
  const HEADER_LABELS = {
    id: 'ID', lastName: 'Прізвище', firstName: "Ім'я", patronymic: 'По батькові', maidenName: 'Дівоче прізвище', gender: 'Стать',
    birthDate: 'Дата народження', birthPlace: 'Місце народження', deathDate: 'Дата смерті', deathPlace: 'Місце смерті',
    occupation: 'Рід занять', contacts: 'Контакти', summary: 'Короткий опис', biography: 'Біографія', fatherId: 'ID батька',
    motherId: 'ID матері', spouseIds: 'ID подружжя', createdAt: 'Створено', updatedAt: 'Оновлено', photo: 'Фото', documents: 'Документи JSON', places: 'Місця JSON', verification: 'Перевірка JSON',
  };
  const COLUMNS = Object.keys(HEADER_LABELS);
  const TEXT_FIELDS = COLUMNS.filter((c) => !['id', 'spouseIds', 'createdAt', 'updatedAt', 'verification'].includes(c));
  const splitIds = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : String(v || '').split(',').map((s) => s.trim()).filter(Boolean));
  function normalize(p) {
    const o = {};
    for (const c of COLUMNS) o[c] = c === 'spouseIds' ? splitIds(p[c]) : ((['documents', 'places'].includes(c) && Array.isArray(p[c]) || c === 'verification' && p[c] && typeof p[c] === 'object') ? JSON.stringify(p[c]) : (p[c] == null ? '' : String(p[c]).trim()));
    if (!['M', 'F'].includes(o.gender)) {
      const g = o.gender.toLowerCase();
      o.gender = g.startsWith('ч') || g === 'm' ? 'M' : g.startsWith('ж') || g === 'f' ? 'F' : '';
    }
    return o;
  }
  function labelToKey(h) {
    const s = String(h || '').trim();
    if (COLUMNS.includes(s)) return s;
    const f = Object.entries(HEADER_LABELS).find(([, l]) => l.toLowerCase() === s.toLowerCase());
    return f ? f[0] : null;
  }

  /* ---------------- аркуші ---------------- */
  const quote = (t) => "'" + t.replace(/'/g, "''") + "'";
  const rng = (t, a1) => encodeURIComponent(a1 ? `${quote(t)}!${a1}` : quote(t));
  const colLetter = (n) => { let s = ''; n += 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
  const sheets = new Map(); // назва аркуша → { header, sheetId }

  async function sheetProps() {
    return ((await sheetsApi('GET', '?fields=sheets.properties(sheetId,title,index)')).sheets || []).map((s) => s.properties);
  }
  async function sheetIdOf(title) {
    const s = (await sheetProps()).find((x) => x.title === title);
    if (!s) throw err(`Аркуш «${title}» не знайдено.`, 404);
    return s.sheetId;
  }
  async function ensureSheet(title) {
    if (sheets.has(title)) return sheets.get(title);
    let s = (await sheetProps()).find((x) => x.title === title);
    if (!s) {
      const r = await sheetsApi('POST', ':batchUpdate', { requests: [{ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } }] });
      s = r.replies[0].addSheet.properties;
    }
    const head = await sheetsApi('GET', `/values/${rng(title, '1:1')}`);
    const existing = (head.values && head.values[0]) || [];
    const header = existing.map(labelToKey);
    const missing = COLUMNS.filter((c) => !header.includes(c));
    if (missing.length) {
      await sheetsApi('PUT', `/values/${rng(title, 'A1')}?valueInputOption=RAW`, { values: [[...existing, ...missing.map((c) => HEADER_LABELS[c])]] });
      header.push(...missing);
    }
    const h = { header, sheetId: s.sheetId };
    sheets.set(title, h);
    return h;
  }
  async function listSheet(title) {
    let h = await ensureSheet(title);
    const rows = (await sheetsApi('GET', `/values/${rng(title)}`)).values || [];
    const header = (rows[0] || []).map(labelToKey);
    if (COLUMNS.every((c) => header.includes(c))) h.header = header;
    else { sheets.delete(title); h = await ensureSheet(title); }
    const out = [];
    for (let i = 1; i < rows.length; i++) {
      const o = {};
      h.header.forEach((k, j) => { if (k) o[k] = rows[i][j] == null ? '' : String(rows[i][j]); });
      if (o.id) out.push(normalize(o));
    }
    return out;
  }
  function rowOf(h, p) {
    const row = h.header.map((k) => { const v = p[k]; return Array.isArray(v) ? v.join(',') : v == null ? '' : String(v); });
    if (row.some((c) => c.length > MAX_CELL)) throw err('Занадто велике значення для клітинки Google Sheets (фото чи текст).', 400);
    return row;
  }
  async function insertMany(title, list) {
    if (!list.length) return;
    const h = await ensureSheet(title);
    const rows = list.map((p) => rowOf(h, p));
    for (let i = 0; i < rows.length; i += 500) {
      await sheetsApi('POST', `/values/${rng(title, 'A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values: rows.slice(i, i + 500) });
    }
  }
  async function findRow(title) {
    const h = await ensureSheet(title);
    const col = colLetter(h.header.indexOf('id'));
    const vals = (await sheetsApi('GET', `/values/${rng(title, `${col}:${col}`)}`)).values || [];
    return (id) => { for (let i = 1; i < vals.length; i++) if (vals[i] && String(vals[i][0]) === id) return i + 1; return -1; };
  }
  async function updateRow(title, p) {
    const h = await ensureSheet(title);
    const r = (await findRow(title))(p.id);
    if (r < 0) return insertMany(title, [p]);
    await sheetsApi('PUT', `/values/${rng(title, `A${r}:${colLetter(h.header.length - 1)}${r}`)}?valueInputOption=RAW`, { values: [rowOf(h, p)] });
  }
  async function removeRow(title, id) {
    const h = await ensureSheet(title);
    const r = (await findRow(title))(id);
    if (r < 0) return;
    await sheetsApi('POST', ':batchUpdate', { requests: [{ deleteDimension: { range: { sheetId: h.sheetId, dimension: 'ROWS', startIndex: r - 1, endIndex: r } } }] });
  }

  /* ---------------- версії і дані (як lib/store.js на сервері) ---------------- */
  // Активна версія — особиста для кожного браузера.
  const activeVersion = () => ls.get(K.version) || MAIN;
  const sheetTitle = (v) => (v === MAIN ? SHEET : VERSION_PREFIX + v);
  let queue = Promise.resolve();
  const serial = (fn) => { const run = queue.then(fn); queue = run.catch(() => {}); return run; };
  const newId = () => [...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, '0')).join('');

  function cleanName(name) {
    const n = String(name || '').replace(/[[\]*?/\\:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!n) throw err('Вкажіть назву версії.', 400);
    if (n === MAIN) throw err('Ця назва зарезервована.', 400);
    return n;
  }
  async function versionNames() {
    return (await sheetProps()).map((s) => s.title).filter((t) => t.startsWith(VERSION_PREFIX)).map((t) => t.slice(VERSION_PREFIX.length));
  }
  async function current() {
    const v = activeVersion();
    if (v !== MAIN && !(await versionNames()).includes(v)) { ls.del(K.version); return MAIN; }
    return v;
  }
  async function versions() {
    const names = await versionNames();
    let act = activeVersion();
    if (act !== MAIN && !names.includes(act)) { ls.del(K.version); act = MAIN; }
    const all = [MAIN, ...names];
    const q = all.map((v) => 'ranges=' + encodeURIComponent(`${quote(sheetTitle(v))}!A:A`)).join('&');
    const res = await sheetsApi('GET', `/values:batchGet?${q}&majorDimension=COLUMNS`);
    const counts = (res.valueRanges || []).map((vr) => Math.max(0, ((vr.values && vr.values[0]) || []).filter((x) => String(x).trim()).length - 1));
    return {
      active: act,
      versions: all.map((v, i) => ({ id: v, name: v === MAIN ? 'Основна' : v, main: v === MAIN, active: v === act, count: counts[i] || 0, sheet: sheetTitle(v) })),
    };
  }
  async function peopleOf(v) {
    if (v !== MAIN && !(await versionNames()).includes(v)) throw err('Версію не знайдено.', 404);
    return listSheet(sheetTitle(v));
  }
  const createVersion = ({ name, from = 'current', people }) => serial(async () => {
    const v = cleanName(name);
    if ((await versionNames()).includes(v)) throw err('Версія з такою назвою вже є.', 409);
    const source = from === 'current' ? await current() : from;
    if (!people && from !== 'empty') {
      const sourceSheetId = await sheetIdOf(sheetTitle(source));
      await sheetsApi('POST', ':batchUpdate', { requests: [{ duplicateSheet: { sourceSheetId, newSheetName: sheetTitle(v), insertSheetIndex: 999 } }] })
        .catch(() => sheetsApi('POST', ':batchUpdate', { requests: [{ duplicateSheet: { sourceSheetId, newSheetName: sheetTitle(v) } }] }));
    } else {
      const list = people ? people.map(normalize).filter((p) => p.id) : [];
      // Наповнюємо під тимчасовою назвою, щоб у списку версія з'являлась уже повною.
      const temp = 'Імпорт · ' + v + ' · ' + newId().slice(0, 6);
      try {
        await ensureSheet(temp);
        await insertMany(temp, list);
        await renameSheet(temp, sheetTitle(v));
      } catch (e) {
        await sheetIdOf(temp).then((sheetId) => sheetsApi('POST', ':batchUpdate', { requests: [{ deleteSheet: { sheetId } }] })).catch(() => {});
        throw e;
      } finally { sheets.delete(temp); }
    }
    return { id: v };
  });
  async function renameSheet(title, newTitle) {
    const sheetId = await sheetIdOf(title);
    await sheetsApi('POST', ':batchUpdate', { requests: [{ updateSheetProperties: { properties: { sheetId, title: newTitle }, fields: 'title' } }] });
    sheets.delete(title);
  }
  const switchVersion = (v) => serial(async () => {
    if (v !== MAIN && !(await versionNames()).includes(v)) throw err('Версію не знайдено.', 404);
    if (v === MAIN) ls.del(K.version); else ls.set(K.version, v);
  });
  const renameVersion = (v, name) => serial(async () => {
    if (v === MAIN) throw err('Основну версію не можна перейменувати.', 400);
    const n = cleanName(name);
    const names = await versionNames();
    if (!names.includes(v)) throw err('Версію не знайдено.', 404);
    if (n !== v && names.includes(n)) throw err('Версія з такою назвою вже є.', 409);
    await renameSheet(sheetTitle(v), sheetTitle(n));
    if (activeVersion() === v) ls.set(K.version, n);
    return { id: n };
  });
  const deleteVersion = (v) => serial(async () => {
    if (v === MAIN) throw err('Основну версію не можна видалити.', 400);
    if (v === activeVersion()) throw err('Спершу перейдіть на іншу версію.', 400);
    if (!(await versionNames()).includes(v)) throw err('Версію не знайдено.', 404);
    await sheetsApi('POST', ':batchUpdate', { requests: [{ deleteSheet: { sheetId: await sheetIdOf(sheetTitle(v)) } }] });
    sheets.delete(sheetTitle(v));
  });

  function sanitize(data, base) {
    const p = normalize({ ...base });
    for (const f of TEXT_FIELDS) if (data[f] !== undefined) p[f] = data[f];
    if (data.spouseIds !== undefined) p.spouseIds = data.spouseIds;
    const n = normalize(p);
    if (n.fatherId === n.id) n.fatherId = '';
    if (n.motherId === n.id) n.motherId = '';
    n.spouseIds = [...new Set(n.spouseIds.filter((s) => s !== n.id))];
    return Review.invalidateIfChanged(base,n);
  }
  // Подружні зв'язки завжди двосторонні.
  async function syncSpouses(title, all, p) {
    for (const q of all) {
      if (q.id === p.id) continue;
      const should = p.spouseIds.includes(q.id), has = q.spouseIds.includes(p.id);
      if (should === has) continue;
      q.spouseIds = should ? [...q.spouseIds, p.id] : q.spouseIds.filter((s) => s !== p.id);
      q.updatedAt = new Date().toISOString();
      Review.stale(q);
      await updateRow(title, q);
    }
  }
  const createPerson = (data) => serial(async () => {
    const title = sheetTitle(await current());
    const all = await listSheet(title);
    const now = new Date().toISOString();
    const p = sanitize(data, { id: newId(), createdAt: now, updatedAt: now });
    p.spouseIds = p.spouseIds.filter((s) => all.some((q) => q.id === s));
    await insertMany(title, [p]);
    await syncSpouses(title, all, p);
    if (data.childOf) {
      const child = all.find((q) => q.id === data.childOf);
      if (child) { child[p.gender === 'F' ? 'motherId' : 'fatherId'] = p.id; child.updatedAt = now; Review.stale(child); await updateRow(title, child); }
    }
    return p;
  });
  const updatePerson = (id, data) => serial(async () => {
    const title = sheetTitle(await current());
    const all = await listSheet(title);
    const cur = all.find((q) => q.id === id);
    if (!cur) throw err('Людину не знайдено.', 404);
    const p = sanitize(data, { ...cur, updatedAt: new Date().toISOString() });
    p.spouseIds = p.spouseIds.filter((s) => all.some((q) => q.id === s));
    await updateRow(title, p);
    await syncSpouses(title, all, p);
    return p;
  });
  const verifyPerson = (id, data) => serial(async () => {
    if (!['confirm','reopen'].includes(data.action)) throw err('Невідома дія перевірки.',400);
    const version = await current(), title=sheetTitle(version);
    if(data.version!==version) throw err('Відкрита версія змінилася. Оновіть картку.',409);
    const token=await accessToken();
    const identity=await googleIdentity(token);
    const all=await listSheet(title), p=all.find(q=>q.id===id);
    if(!p) throw err('Людину не знайдено.',404);
    const index=Review.childrenIndex(all);
    const doc = data.documentFingerprint ? Review.documents(p).find(d=>Review.documentFingerprint(d)===data.documentFingerprint) : null;
    if(data.documentFingerprint && !doc) throw err('Документ змінився або його видалено. Оновіть картку.',409);
    if(!data.documentFingerprint && data.fingerprint!==Review.fingerprint(p,index))
      throw err('Інформація змінилася. Оновіть картку, перевірте її ще раз.',409);
    if(version!==activeVersion() || readToken()?.token!==token)
      throw err('Версія або акаунт змінилися. Повторіть дію.',409);
    const h=await ensureSheet(title), row=(await findRow(title))(id);
    if(row<0) throw err('Людину не знайдено.',404);
    const col=colLetter(h.header.indexOf('verification'));
    // Re-read the exact ID before writing, in case another editor has moved rows.
    const idCol=colLetter(h.header.indexOf('id'));
    const cell=await fetchSheets(token,'GET',`/values/${rng(title,idCol+row)}`);
    if(String(cell.values?.[0]?.[0] || '')!==id || version!==activeVersion() || readToken()?.token!==token)
      throw err('Таблиця або акаунт змінилися. Повторіть дію.',409);
    p.verification=JSON.stringify(doc ? Review.documentRecord(p,doc,identity,data.action) : Review.record(p,index,identity,data.action));
    if(p.verification.length>49000) throw err('Забагато перевірок у картці.',400);
    await fetchSheets(token,'PUT',`/values/${rng(title,col+row)}?valueInputOption=RAW`,{values:[[p.verification]]});
    return p;
  });
  const removePerson = (id) => serial(async () => {
    const title = sheetTitle(await current());
    const all = await listSheet(title);
    await removeRow(title, id);
    for (const q of all) {
      if (q.id === id) continue;
      let changed = false;
      if (q.fatherId === id) { q.fatherId = ''; changed = true; }
      if (q.motherId === id) { q.motherId = ''; changed = true; }
      if (q.spouseIds.includes(id)) { q.spouseIds = q.spouseIds.filter((s) => s !== id); changed = true; }
      if (changed) { q.updatedAt = new Date().toISOString(); Review.stale(q); await updateRow(title, q); }
    }
  });

  /* ---------------- ті самі адреси /api/…, що й у сервера ---------------- */
  async function api(method, url, body) {
    const u = new URL(url, location.href);
    const parts = u.pathname.split('/').filter(Boolean);
    const i = parts.indexOf('api');
    const [res, id, sub] = [parts[i + 1], parts[i + 2] && decodeURIComponent(parts[i + 2]), parts[i + 3]];
    const m = method.toUpperCase();
    if (res === 'people') {
      if (!id && m === 'GET') { const version=await current(); return { people: await listSheet(sheetTitle(version)), backend:'sheets', version }; }
      if (!id && m === 'POST') return createPerson(body || {});
      if (id && sub === 'verification' && m === 'POST') return verifyPerson(id, body || {});
      if (id && !sub && m === 'PUT') return updatePerson(id, body || {});
      if (id && m === 'DELETE') { await removePerson(id); return { ok: true }; }
    }
    if (res === 'versions') {
      if (!id && m === 'GET') return versions();
      if (!id && m === 'POST') return createVersion(body || {});
      if (id === 'switch' && m === 'POST') { await switchVersion(body.id); return { ok: true }; }
      if (id && sub === 'people' && m === 'GET') return { people: await peopleOf(id) };
      if (id && m === 'PUT') return renameVersion(id, body.name);
      if (id && m === 'DELETE') { await deleteVersion(id); return { ok: true }; }
    }
    if (res === 'settings' && m === 'GET') return info();
    throw err('Недоступно у хмарній версії.', 404);
  }

  function info() {
    return {
      cloud: true, backend: 'sheets', account: (readToken() || {}).email || ls.get(K.email) || '',
      spreadsheetId: CFG.spreadsheetId, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${CFG.spreadsheetId}/edit`,
      sheetName: SHEET, activeVersion: activeVersion(),
    };
  }

  function signOut() {
    const t = readToken();
    if (t) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t.token), { method: 'POST' }).catch(() => {});
    clearToken();
    ls.del(K.email);
    ls.del(K.version);
    location.reload();
  }

  /* ---------------- експорт без сервера ---------------- */
  const today = () => new Date().toISOString().slice(0, 10);
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60_000);
  }
  // Самодостатній HTML (як buildStaticHtml на сервері): стилі, скрипт, іконка й дані в одному файлі.
  async function buildStaticHtml(people, date, extra = {}) {
    const get = (f) => fetch(f, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw err('Не вдалося завантажити ' + f); return r.text(); });
    const [html, css, js, svg, review] = await Promise.all(['index.html', 'style.css', 'app.js', 'icon.svg', 'review.js'].map(get));
    const safe = (s) => s.replace(/<\/(script|style)/gi, '<\\/$1');
    const data = JSON.stringify({ people, exportedAt: date, ...extra }).replace(/</g, '\\u003c');
    const icon = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
    return html
      .replace(/<script src="review\.js"><\/script>/, () => `<script>${safe(review)}</script>`)
      .replace(/<script src="(config|cloud)\.js"><\/script>\s*/g, '')
      .replace(/\s*<!-- map -->[\s\S]*?<!-- \/map -->/g, '')
      .replace(/<link rel="stylesheet" href="style.css">/, () => `<style>${safe(css)}</style>`)
      .replace(/href="icon.svg"/g, () => `href="${icon}"`)
      .replace(/<title>[^<]*<\/title>/, () => `<title>Родовід · ${date}</title>`)
      .replace(/<script src="app.js"><\/script>/, () => `<script>window.RODOVID_STATIC = ${data};</script>\n<script>${safe(js)}</script>`);
  }
  document.addEventListener('click', async (e) => {
    const a = e.target.closest('a[href*="/api/export"]');
    if (!a) return;
    e.preventDefault();
    const u = new URL(a.getAttribute('href'), location.href);
    const kind = u.pathname.endsWith('/pdf') ? 'pdf' : u.pathname.endsWith('/html') ? 'html' : 'json';
    // Вікно для друку відкриваємо одразу на клік, інакше браузер його заблокує.
    const win = kind === 'pdf' ? window.open('', '_blank') : null;
    try {
      const v = u.searchParams.get('version');
      const people = v ? await peopleOf(v) : await listSheet(sheetTitle(await current()));
      const date = today();
      if (kind === 'json') return download(new Blob([JSON.stringify(people, null, 2)], { type: 'application/json' }), `family-tree-${date}.json`);
      const shared = people.map(Review.sharedPerson);
      if (kind === 'html') return download(new Blob([await buildStaticHtml(shared, date)], { type: 'text/html' }), `rodovid-${date}.html`);
      if (!win) throw err('Браузер заблокував нове вікно — дозвольте спливні вікна для цього сайту.');
      const html = await buildStaticHtml(shared, date, { print: true, autoPrint: true, flipped: u.searchParams.get('flipped') === '1' });
      win.document.open();
      win.document.write(html);
      win.document.close();
    } catch (ex) {
      if (win) win.close();
      if (typeof toast === 'function') toast(ex.message, true);
    }
  });

  window.RodovidCloud = { api, info, signOut };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
