'use strict';
// Мінімальний клієнт Google Sheets API (без зовнішніх залежностей).
const { COLUMNS, HEADER_LABELS } = require('./schema');

const MAX_CELL = 49000;

function colLetter(n) {
  let s = '';
  n += 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function parseSpreadsheetId(input) {
  const s = String(input || '').trim();
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : s;
}

class SheetsBackend {
  constructor({ spreadsheetId, sheetName, auth }) {
    this.kind = 'sheets';
    this.spreadsheetId = parseSpreadsheetId(spreadsheetId);
    this.sheetName = sheetName || 'Люди';
    this.auth = auth;
    this._ready = null;
  }

  async api(method, p, body) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(this.spreadsheetId)}${p}`;
    const res = await fetch(url, {
      method,
      headers: { authorization: 'Bearer ' + (await this.auth.token()), 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.error && data.error.message ? data.error.message : 'HTTP ' + res.status;
      if (res.status === 403 || res.status === 404) {
        throw new Error(`Немає доступу до таблиці (${msg}). ${this.auth.accessHint()}`);
      }
      throw new Error('Google Sheets: ' + msg);
    }
    return data;
  }

  range(a1) {
    const name = "'" + this.sheetName.replace(/'/g, "''") + "'";
    return encodeURIComponent(a1 ? `${name}!${a1}` : name);
  }

  ready() {
    if (!this._ready) this._ready = this._init().catch((e) => { this._ready = null; throw e; });
    return this._ready;
  }

  async _init() {
    const meta = await this.api('GET', '?fields=sheets.properties');
    let sheet = (meta.sheets || []).find((s) => s.properties.title === this.sheetName);
    if (!sheet) {
      const r = await this.api('POST', ':batchUpdate', {
        requests: [{ addSheet: { properties: { title: this.sheetName, gridProperties: { frozenRowCount: 1 } } } }],
      });
      sheet = r.replies[0].addSheet;
    }
    this.sheetId = sheet.properties.sheetId;

    const head = await this.api('GET', `/values/${this.range('1:1')}`);
    const existing = (head.values && head.values[0]) || [];
    const header = existing.map((h) => labelToKey(h));
    const missing = COLUMNS.filter((c) => !header.includes(c));
    if (missing.length) {
      const full = [...existing, ...missing.map((c) => HEADER_LABELS[c])];
      await this.api('PUT', `/values/${this.range('A1')}?valueInputOption=RAW`, { values: [full] });
      header.push(...missing);
    }
    this.header = header;
  }

  rowFromPerson(p) {
    return this.header.map((key) => {
      const v = p[key];
      if (Array.isArray(v)) return v.join(',');
      return v == null ? '' : String(v);
    });
  }

  async list() {
    await this.ready();
    const res = await this.api('GET', `/values/${this.range()}`);
    const rows = res.values || [];
    const people = [];
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const o = {};
      this.header.forEach((key, j) => { if (key) o[key] = row[j] == null ? '' : String(row[j]); });
      if (o.id) people.push(o);
    }
    return people;
  }

  async findRow(id) {
    await this.ready();
    const col = colLetter(this.header.indexOf('id'));
    const res = await this.api('GET', `/values/${this.range(`${col}:${col}`)}`);
    const vals = res.values || [];
    for (let i = 1; i < vals.length; i++) if (vals[i] && String(vals[i][0]) === id) return i + 1;
    return -1;
  }

  checkSize(row) {
    if (row.some((c) => c.length > MAX_CELL)) throw new Error('Занадто велике значення для клітинки Google Sheets (фото чи текст).');
  }

  async insertMany(list) {
    if (!list.length) return;
    await this.ready();
    const rows = list.map((p) => this.rowFromPerson(p));
    rows.forEach((r) => this.checkSize(r));
    await this.api('POST', `/values/${this.range('A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values: rows });
  }

  insert(p) { return this.insertMany([p]); }

  async update(p) {
    const r = await this.findRow(p.id);
    if (r < 0) return this.insert(p);
    const row = this.rowFromPerson(p);
    this.checkSize(row);
    const last = colLetter(this.header.length - 1);
    await this.api('PUT', `/values/${this.range(`A${r}:${last}${r}`)}?valueInputOption=RAW`, { values: [row] });
  }

  async remove(id) {
    const r = await this.findRow(id);
    if (r < 0) return;
    await this.api('POST', ':batchUpdate', {
      requests: [{ deleteDimension: { range: { sheetId: this.sheetId, dimension: 'ROWS', startIndex: r - 1, endIndex: r } } }],
    });
  }

  /* ---- Операції з аркушами всієї таблиці (для версій) ---- */
  async sheetTitles() {
    const meta = await this.api('GET', '?fields=sheets.properties(sheetId,title,index)');
    return (meta.sheets || []).map((s) => s.properties);
  }

  async sheetIdOf(title) {
    const s = (await this.sheetTitles()).find((x) => x.title === title);
    if (!s) throw Object.assign(new Error(`Аркуш «${title}» не знайдено.`), { status: 404 });
    return s.sheetId;
  }

  async duplicateSheet(fromTitle, newTitle) {
    const sourceSheetId = await this.sheetIdOf(fromTitle);
    await this.api('POST', ':batchUpdate', { requests: [{ duplicateSheet: { sourceSheetId, newSheetName: newTitle, insertSheetIndex: 999 } }] })
      .catch(() => this.api('POST', ':batchUpdate', { requests: [{ duplicateSheet: { sourceSheetId, newSheetName: newTitle } }] }));
  }

  async renameSheet(title, newTitle) {
    const sheetId = await this.sheetIdOf(title);
    await this.api('POST', ':batchUpdate', { requests: [{ updateSheetProperties: { properties: { sheetId, title: newTitle }, fields: 'title' } }] });
  }

  async deleteSheet(title) {
    const sheetId = await this.sheetIdOf(title);
    await this.api('POST', ':batchUpdate', { requests: [{ deleteSheet: { sheetId } }] });
  }

  // Кількість заповнених рядків (без заголовка) для кількох аркушів одним запитом.
  async rowCounts(titles) {
    if (!titles.length) return {};
    const q = titles.map((t) => 'ranges=' + encodeURIComponent(`'${t.replace(/'/g, "''")}'!A:A`)).join('&');
    const res = await this.api('GET', `/values:batchGet?${q}&majorDimension=COLUMNS`);
    const out = {};
    (res.valueRanges || []).forEach((vr, i) => {
      const col = (vr.values && vr.values[0]) || [];
      out[titles[i]] = Math.max(0, col.filter((v) => String(v).trim()).length - 1);
    });
    return out;
  }
}

function labelToKey(h) {
  const s = String(h || '').trim();
  if (COLUMNS.includes(s)) return s;
  const found = Object.entries(HEADER_LABELS).find(([, label]) => label.toLowerCase() === s.toLowerCase());
  return found ? found[0] : null;
}

// Створює нову таблицю від імені авторизованого користувача.
async function createSpreadsheet(auth, title) {
  const res = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + (await auth.token()), 'content-type': 'application/json' },
    body: JSON.stringify({ properties: { title } }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Не вдалося створити таблицю: ' + ((data.error && data.error.message) || res.status));
  return data.spreadsheetId;
}

module.exports = { SheetsBackend, parseSpreadsheetId, createSpreadsheet };
