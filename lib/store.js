'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Review = require('../public/review');
const { TEXT_FIELDS, normalize, splitIds } = require('./schema');
const { SheetsBackend, parseSpreadsheetId, createSpreadsheet } = require('./sheets');
const { ServiceAccountAuth, OAuthAuth, parseOAuthClient, pkce, authUrl, exchangeCode } = require('./google-auth');

const MAIN = 'main';
const VERSION_PREFIX = 'Версія · ';

class LocalBackend {
  constructor(file) {
    this.kind = 'local';
    this.file = file;
  }
  read() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return []; }
  }
  write(list) {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(list, null, 2));
    fs.renameSync(this.file + '.tmp', this.file);
  }
  async list() { return this.read(); }
  async insertMany(items) { this.write([...this.read(), ...items]); }
  async insert(p) { return this.insertMany([p]); }
  async update(p) { this.write(this.read().map((x) => (x.id === p.id ? p : x))); }
  async remove(id) { this.write(this.read().filter((x) => x.id !== id)); }
}

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.configPath = path.join(dir, 'config.json');
    this.localFile = path.join(dir, 'people.json');
    this.queue = Promise.resolve();
    this.config = this.loadConfig();
    this.backend = this.makeBackend(this.config);
  }

  loadConfig() {
    const cfg = (() => { try { return JSON.parse(fs.readFileSync(this.configPath, 'utf8')); } catch { return {}; } })();
    // Змінні середовища мають пріоритет над файлом.
    if (process.env.SPREADSHEET_ID) cfg.spreadsheetId = process.env.SPREADSHEET_ID;
    if (process.env.SHEET_NAME) cfg.sheetName = process.env.SHEET_NAME;
    if (process.env.GOOGLE_SERVICE_ACCOUNT_FILE) {
      cfg.serviceAccount = JSON.parse(fs.readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, 'utf8'));
      cfg.authType = 'service';
    }
    return cfg;
  }

  authFor(cfg) {
    const useOAuth = cfg.authType === 'oauth' || (!cfg.authType && !cfg.serviceAccount);
    if (useOAuth && cfg.oauth && cfg.oauth.refresh_token) return new OAuthAuth(cfg.oauth);
    if (!useOAuth && cfg.serviceAccount && cfg.serviceAccount.private_key) return new ServiceAccountAuth(cfg.serviceAccount);
    return null;
  }

  makeBackend(cfg) {
    const auth = this.authFor(cfg);
    const v = cfg.activeVersion || MAIN;
    if (cfg.spreadsheetId && auth) return new SheetsBackend({ ...cfg, sheetName: this.sheetTitle(v, cfg), auth });
    return new LocalBackend(this.localPath(v));
  }

  /* ---------------- версії ---------------- */
  // Версія — повна копія дерева: окремий аркуш таблиці («Версія · назва») або окремий локальний файл.
  sheetTitle(v, cfg = this.config) { return v === MAIN ? (cfg.sheetName || 'Люди') : VERSION_PREFIX + v; }
  localPath(v) { return v === MAIN ? this.localFile : path.join(this.dir, 'versions', encodeURIComponent(v) + '.json'); }
  get activeVersion() { return this.config.activeVersion || MAIN; }

  backendFor(v) {
    if (v === this.activeVersion) return this.backend;
    if (this.backend.kind === 'sheets') return new SheetsBackend({ ...this.config, sheetName: this.sheetTitle(v), auth: this.backend.auth });
    return new LocalBackend(this.localPath(v));
  }

  cleanName(name) {
    const n = String(name || '').replace(/[\[\]*?/\\:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!n) throw Object.assign(new Error('Вкажіть назву версії.'), { status: 400 });
    if (n === MAIN) throw Object.assign(new Error('Ця назва зарезервована.'), { status: 400 });
    return n;
  }

  async versionNames() {
    if (this.backend.kind === 'sheets') {
      return (await this.backend.sheetTitles()).map((s) => s.title)
        .filter((t) => t.startsWith(VERSION_PREFIX)).map((t) => t.slice(VERSION_PREFIX.length));
    }
    const dir = path.join(this.dir, 'versions');
    try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => decodeURIComponent(f.slice(0, -5))); } catch { return []; }
  }

  async versions() {
    const names = await this.versionNames();
    const all = [MAIN, ...names];
    let counts = {};
    if (this.backend.kind === 'sheets') {
      const c = await this.backend.rowCounts(all.map((v) => this.sheetTitle(v)));
      all.forEach((v) => { counts[v] = c[this.sheetTitle(v)] || 0; });
    } else {
      all.forEach((v) => { counts[v] = new LocalBackend(this.localPath(v)).read().length; });
    }
    return all.map((v) => ({
      id: v, name: v === MAIN ? 'Основна' : v, main: v === MAIN, active: v === this.activeVersion, count: counts[v] || 0,
      sheet: this.backend.kind === 'sheets' ? this.sheetTitle(v) : '',
    }));
  }

  async peopleOf(v) {
    if (v !== MAIN && !(await this.versionNames()).includes(v)) throw Object.assign(new Error('Версію не знайдено.'), { status: 404 });
    return (await this.backendFor(v).list()).map(normalize);
  }

  // from: 'current' (копія активної), 'empty', або id іншої версії; people — імпорт із файлу.
  createVersion({ name, from = 'current', people }) {
    return this.serial(async () => {
      const v = this.cleanName(name);
      if ((await this.versionNames()).includes(v)) throw Object.assign(new Error('Версія з такою назвою вже є.'), { status: 409 });
      const source = from === 'current' ? this.activeVersion : from;
      if (this.backend.kind === 'sheets' && !people && from !== 'empty') {
        await this.backend.duplicateSheet(this.sheetTitle(source), this.sheetTitle(v));
      } else {
        const list = people ? people.map(normalize).filter((p) => p.id) : from === 'empty' ? [] : await this.peopleOf(source);
        if (this.backend.kind === 'sheets') {
          // Наповнюємо під тимчасовою назвою, щоб у списку версія з'являлась уже повною.
          const temp = 'Імпорт · ' + v + ' · ' + crypto.randomBytes(3).toString('hex');
          const b = new SheetsBackend({ ...this.config, sheetName: temp, auth: this.backend.auth });
          await b.ready();
          try {
            await b.insertMany(list);
            await this.backend.renameSheet(temp, this.sheetTitle(v));
          } catch (e) {
            await this.backend.deleteSheet(temp).catch(() => {});
            throw e;
          }
        } else {
          fs.mkdirSync(path.join(this.dir, 'versions'), { recursive: true });
          new LocalBackend(this.localPath(v)).write(list);
        }
      }
      return { id: v };
    });
  }

  switchVersion(v) {
    return this.serial(async () => {
      if (v !== MAIN && !(await this.versionNames()).includes(v)) throw Object.assign(new Error('Версію не знайдено.'), { status: 404 });
      const cfg = { ...this.config, activeVersion: v === MAIN ? undefined : v };
      fs.writeFileSync(this.configPath, JSON.stringify(cfg, null, 2));
      this.config = cfg;
      this.backend = this.makeBackend(cfg);
    });
  }

  renameVersion(v, name) {
    return this.serial(async () => {
      if (v === MAIN) throw Object.assign(new Error('Основну версію не можна перейменувати.'), { status: 400 });
      const n = this.cleanName(name);
      const names = await this.versionNames();
      if (!names.includes(v)) throw Object.assign(new Error('Версію не знайдено.'), { status: 404 });
      if (n !== v && names.includes(n)) throw Object.assign(new Error('Версія з такою назвою вже є.'), { status: 409 });
      if (this.backend.kind === 'sheets') await this.backend.renameSheet(this.sheetTitle(v), this.sheetTitle(n));
      else fs.renameSync(this.localPath(v), this.localPath(n));
      if (this.activeVersion === v) {
        const cfg = { ...this.config, activeVersion: n };
        fs.writeFileSync(this.configPath, JSON.stringify(cfg, null, 2));
        this.config = cfg;
        this.backend = this.makeBackend(cfg);
      }
      return { id: n };
    });
  }

  deleteVersion(v) {
    return this.serial(async () => {
      if (v === MAIN) throw Object.assign(new Error('Основну версію не можна видалити.'), { status: 400 });
      if (v === this.activeVersion) throw Object.assign(new Error('Спершу перейдіть на іншу версію.'), { status: 400 });
      if (!(await this.versionNames()).includes(v)) throw Object.assign(new Error('Версію не знайдено.'), { status: 404 });
      if (this.backend.kind === 'sheets') await this.backend.deleteSheet(this.sheetTitle(v));
      else fs.unlinkSync(this.localPath(v));
    });
  }

  info() {
    const c = this.config;
    const auth = this.backend.kind === 'sheets' ? this.backend.auth : null;
    return {
      backend: this.backend.kind,
      authType: c.authType || (c.serviceAccount ? 'service' : 'oauth'),
      account: auth ? auth.account : '',
      spreadsheetId: c.spreadsheetId || '',
      spreadsheetUrl: c.spreadsheetId ? `https://docs.google.com/spreadsheets/d/${c.spreadsheetId}/edit` : '',
      sheetName: c.sheetName || 'Люди',
      activeVersion: this.activeVersion,
      clientEmail: (c.serviceAccount && c.serviceAccount.client_email) || '',
      hasKey: !!(c.serviceAccount && c.serviceAccount.private_key),
      oauthClientId: (c.oauth && c.oauth.client_id) || '',
      hasOAuthClient: !!(c.oauth && c.oauth.client_secret),
    };
  }

  serial(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  async list() {
    return (await this.backend.list()).map(normalize);
  }

  // Перевіряє підключення, за потреби створює таблицю й переносить локальні дані, потім зберігає налаштування.
  async connect(cfg, importLocal) {
    delete cfg.activeVersion;
    const auth = this.authFor(cfg);
    if (!cfg.spreadsheetId) {
      if (auth.kind !== 'oauth') throw new Error('Вкажіть посилання або ID таблиці.');
      cfg.spreadsheetId = await createSpreadsheet(auth, 'Родовід');
    }
    const backend = new SheetsBackend({ ...cfg, auth });
    const existing = await backend.list();
    let imported = 0;
    if (importLocal && existing.length === 0) {
      const local = await new LocalBackend(this.localFile).list();
      await backend.insertMany(local.map(normalize));
      imported = local.length;
    }
    fs.writeFileSync(this.configPath, JSON.stringify(cfg, null, 2));
    this.config = cfg;
    this.backend = backend;
    return { count: existing.length + imported, imported };
  }

  // Підключення через ключ сервісного акаунта.
  async configure({ spreadsheetId, sheetName, serviceAccountJson, importLocal }) {
    return this.serial(async () => {
      let serviceAccount = this.config.serviceAccount;
      if (serviceAccountJson && String(serviceAccountJson).trim()) {
        try { serviceAccount = JSON.parse(serviceAccountJson); } catch { throw new Error('JSON ключа сервісного акаунта некоректний.'); }
        if (!serviceAccount.client_email || !serviceAccount.private_key) throw new Error('У JSON немає client_email або private_key.');
      }
      if (!serviceAccount) throw new Error('Додайте JSON ключ сервісного акаунта.');
      const id = parseSpreadsheetId(spreadsheetId);
      if (!id) throw new Error('Вкажіть посилання або ID таблиці.');
      const cfg = { ...this.config, authType: 'service', spreadsheetId: id, sheetName: (sheetName || 'Люди').trim(), serviceAccount };
      return this.connect(cfg, importLocal);
    });
  }

  // Крок 1 входу через Google: повертає адресу сторінки входу.
  oauthStart({ clientId, clientSecret, spreadsheetId, sheetName, importLocal }, redirectUri) {
    const saved = this.config.oauth || {};
    const idIn = String(clientId || '').trim(), secretIn = String(clientSecret || '').trim();
    // Порожні поля або той самий Client ID — використовуємо збережений клієнт.
    const client = !idIn && saved.client_id
      ? { client_id: saved.client_id, client_secret: saved.client_secret }
      : parseOAuthClient(idIn, secretIn || (idIn === saved.client_id ? saved.client_secret : ''));
    const { verifier, challenge } = pkce();
    const state = crypto.randomBytes(16).toString('hex');
    this.pending = this.pending || new Map();
    for (const [k, v] of this.pending) if (Date.now() - v.at > 15 * 60_000) this.pending.delete(k);
    this.pending.set(state, {
      client, verifier, redirectUri, importLocal, at: Date.now(),
      spreadsheetId: parseSpreadsheetId(spreadsheetId), sheetName: (sheetName || 'Люди').trim(),
    });
    return authUrl({ clientId: client.client_id, redirectUri, state, challenge });
  }

  // Крок 2: Google повернув code — обмінюємо на refresh token і підключаємося.
  async oauthFinish(code, state) {
    const p = this.pending && this.pending.get(state);
    if (!p) throw new Error('Сесія входу застаріла. Почніть вхід ще раз.');
    this.pending.delete(state);
    const tokens = await exchangeCode({
      clientId: p.client.client_id, clientSecret: p.client.client_secret, code, redirectUri: p.redirectUri, verifier: p.verifier,
    });
    return this.serial(() => this.connect({
      ...this.config,
      authType: 'oauth',
      spreadsheetId: p.spreadsheetId,
      sheetName: p.sheetName,
      oauth: { ...p.client, ...tokens },
    }, p.importLocal));
  }

  disconnect() {
    return this.serial(async () => {
      const cfg = { ...this.config };
      delete cfg.spreadsheetId;
      delete cfg.activeVersion;
      fs.writeFileSync(this.configPath, JSON.stringify(cfg, null, 2));
      this.config = cfg;
      this.backend = this.makeBackend(cfg);
    });
  }

  sanitize(data, base) {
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
  async syncSpouses(all, p) {
    for (const q of all) {
      if (q.id === p.id) continue;
      const should = p.spouseIds.includes(q.id);
      const has = q.spouseIds.includes(p.id);
      if (should === has) continue;
      q.spouseIds = should ? [...q.spouseIds, p.id] : q.spouseIds.filter((s) => s !== p.id);
      q.updatedAt = new Date().toISOString();
      Review.stale(q);
      await this.backend.update(q);
    }
  }

  create(data) {
    return this.serial(async () => {
      const all = await this.list();
      const now = new Date().toISOString();
      const p = this.sanitize(data, { id: crypto.randomBytes(5).toString('hex'), createdAt: now, updatedAt: now });
      p.spouseIds = p.spouseIds.filter((s) => all.some((q) => q.id === s));
      await this.backend.insert(p);
      await this.syncSpouses(all, p);
      // Якщо людину додали як батька/матір для існуючої дитини.
      if (data.childOf) {
        const child = all.find((q) => q.id === data.childOf);
        if (child) {
          child[p.gender === 'F' ? 'motherId' : 'fatherId'] = p.id;
          child.updatedAt = now;
          Review.stale(child);
          await this.backend.update(child);
        }
      }
      return p;
    });
  }

  update(id, data) {
    return this.serial(async () => {
      const all = await this.list();
      const current = all.find((q) => q.id === id);
      if (!current) throw Object.assign(new Error('Людину не знайдено.'), { status: 404 });
      const p = this.sanitize(data, { ...current, updatedAt: new Date().toISOString() });
      p.spouseIds = p.spouseIds.filter((s) => all.some((q) => q.id === s));
      await this.backend.update(p);
      await this.syncSpouses(all, p);
      return p;
    });
  }

  remove(id) {
    return this.serial(async () => {
      const all = await this.list();
      await this.backend.remove(id);
      for (const q of all) {
        if (q.id === id) continue;
        let changed = false;
        if (q.fatherId === id) { q.fatherId = ''; changed = true; }
        if (q.motherId === id) { q.motherId = ''; changed = true; }
        if (q.spouseIds.includes(id)) { q.spouseIds = splitIds(q.spouseIds).filter((s) => s !== id); changed = true; }
        if (changed) { q.updatedAt = new Date().toISOString(); Review.stale(q); await this.backend.update(q); }
      }
    });
  }
}

module.exports = { Store, MAIN };
