'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Review = require('./public/review');
const { Store } = require('./lib/store');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const store = new Store(process.env.DATA_DIR || path.join(__dirname, 'data'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Запит завеликий.'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(Object.assign(new Error('Некоректний JSON.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

// Експорт активної версії або вказаної в ?version=.
async function exportPeople(url) {
  const v = url.searchParams.get('version');
  return v ? store.peopleOf(v) : store.list();
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const m = req.method;

  if (parts[1] === 'people') {
    const id = parts[2] && decodeURIComponent(parts[2]);
    if (!id && m === 'GET') return send(res, 200, { people: await store.list(), backend: store.backend.kind });
    if (!id && m === 'POST') return send(res, 201, await store.create(await readBody(req)));
    if (id && parts[3] === 'verification' && m === 'POST') return send(res, 403, {error:'Для персональної перевірки увійдіть у хмарну версію через Google.'});
    if (id && !parts[3] && m === 'PUT') return send(res, 200, await store.update(id, await readBody(req)));
    if (id && m === 'DELETE') { await store.remove(id); return send(res, 200, { ok: true }); }
  }

  if (parts[1] === 'versions') {
    const id = parts[2] && decodeURIComponent(parts[2]);
    if (!id && m === 'GET') return send(res, 200, { versions: await store.versions(), active: store.activeVersion });
    if (!id && m === 'POST') {
      const body = await readBody(req, 40 * 1024 * 1024);
      return send(res, 201, await store.createVersion(body));
    }
    if (id === 'switch' && m === 'POST') { await store.switchVersion((await readBody(req)).id); return send(res, 200, { ok: true }); }
    if (id && parts[3] === 'people' && m === 'GET') return send(res, 200, { people: await store.peopleOf(id) });
    if (id && m === 'PUT') return send(res, 200, await store.renameVersion(id, (await readBody(req)).name));
    if (id && m === 'DELETE') { await store.deleteVersion(id); return send(res, 200, { ok: true }); }
  }

  if (parts[1] === 'settings') {
    if (m === 'GET') return send(res, 200, store.info());
    if (m === 'POST' && parts[2] === 'disconnect') { await store.disconnect(); return send(res, 200, store.info()); }
    if (m === 'POST' && parts[2] === 'oauth') {
      if (!isLocal(req)) {
        return send(res, 400, { error: `Вхід через Google робиться на комп'ютері, де запущено сервер: відкрийте там http://localhost:${PORT} → ⚙︎ Налаштування.` });
      }
      const body = await readBody(req);
      try {
        return send(res, 200, { url: store.oauthStart(body, `http://127.0.0.1:${PORT}/oauth/callback`) });
      } catch (e) { throw Object.assign(e, { status: 400 }); }
    }
    if (m === 'POST') {
      const body = await readBody(req);
      const result = await store.configure(body).catch((e) => { throw Object.assign(e, { status: e.status || 400 }); });
      return send(res, 200, { ...store.info(), ...result });
    }
  }

  if (parts[1] === 'export' && parts[2] === 'html' && m === 'GET') {
    const people = (await exportPeople(url)).map(Review.sharedPerson);
    const date = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': `attachment; filename="rodovid-${date}.html"`,
    });
    return res.end(buildStaticHtml(people, date));
  }

  if (parts[1] === 'export' && parts[2] === 'pdf' && m === 'GET') {
    const people = (await exportPeople(url)).map(Review.sharedPerson);
    const date = new Date().toISOString().slice(0, 10);
    const pdf = await renderPdf(buildStaticHtml(people, date, { print: true, flipped: url.searchParams.get('flipped') === '1' }));
    res.writeHead(200, {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="rodovid-${date}.pdf"`,
    });
    return res.end(pdf);
  }

  if (parts[1] === 'export' && !parts[2] && m === 'GET') {
    const people = await exportPeople(url);
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="family-tree-${new Date().toISOString().slice(0, 10)}.json"`,
    });
    return res.end(JSON.stringify(people, null, 2));
  }

  send(res, 404, { error: 'Не знайдено' });
}

// Самодостатній HTML: стилі, скрипт, іконка і дані вбудовані в один файл (лише перегляд).
function buildStaticHtml(people, date, extra = {}) {
  const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');
  const safe = (s) => s.replace(/<\/(script|style)/gi, '<\\/$1');
  const data = JSON.stringify({ people, exportedAt: date, ...extra }).replace(/</g, '\\u003c');
  const icon = 'data:image/svg+xml;base64,' + Buffer.from(read('icon.svg')).toString('base64');
  return read('index.html')
    .replace(/<script src="review\.js"><\/script>/, () => `<script>${safe(read('review.js'))}</script>`)
    .replace(/<script src="(config|cloud)\.js"><\/script>\s*/g, '')
    .replace(/\s*<!-- map -->[\s\S]*?<!-- \/map -->/g, '')
    .replace(/<link rel="stylesheet" href="style.css">/, () => `<style>${safe(read('style.css'))}</style>`)
    .replace(/href="icon.svg"/g, () => `href="${icon}"`)
    .replace(/<title>[^<]*<\/title>/, () => `<title>Родовід · ${date}</title>`)
    .replace(/<script src="app.js"><\/script>/, () => `<script>window.RODOVID_STATIC = ${data};</script>\n<script>${safe(read('app.js'))}</script>`);
}

// PDF через Chrome/Edge у фоновому (headless) режимі — без додаткових залежностей.
function findBrowser() {
  const env = process.env;
  const candidates = [
    env.CHROME_PATH,
    env.ProgramFiles && path.join(env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Google/Chrome/Application/chrome.exe'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
}

async function renderPdf(html) {
  const browser = findBrowser();
  if (!browser) throw Object.assign(new Error('Для PDF потрібен Google Chrome або Microsoft Edge на комп\'ютері з сервером (або вкажіть шлях у CHROME_PATH).'), { status: 500 });
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'rodovid-'));
  const htmlFile = path.join(dir, 'tree.html'), pdfFile = path.join(dir, 'tree.pdf');
  fs.writeFileSync(htmlFile, html);
  try {
    await new Promise((resolve, reject) => {
      const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--no-pdf-header-footer',
        `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=15000', `--print-to-pdf=${pdfFile}`,
        require('url').pathToFileURL(htmlFile).href];
      const proc = require('child_process').execFile(browser, args, { timeout: 90000 }, (err) => {
        if (fs.existsSync(pdfFile) && fs.statSync(pdfFile).size > 0) resolve();
        else reject(Object.assign(new Error('Не вдалося створити PDF' + (err ? `: ${err.message}` : '')), { status: 500 }));
      });
      proc.on('error', reject);
    });
    return fs.readFileSync(pdfFile);
  } finally {
    fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }, () => {});
  }
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

async function oauthCallback(req, res, url) {
  const page = (title, text) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<body style="font:17px -apple-system,Segoe UI,sans-serif;display:grid;place-items:center;height:90vh;background:#f7f6f3;color:#1f2328">
<div style="max-width:460px;text-align:center"><h2>${title}</h2><p>${text}</p>
<p><a href="http://localhost:${PORT}/" style="color:#2f5d50">← Повернутися до дерева</a></p></div>`);
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const err = url.searchParams.get('error');
  if (err) return page('Вхід скасовано', esc(err));
  try {
    const r = await store.oauthFinish(url.searchParams.get('code'), url.searchParams.get('state'));
    const info = store.info();
    page('✓ Google Sheets підключено',
      `Акаунт: <b>${esc(info.account)}</b><br>Людей у таблиці: ${r.count}${r.imported ? ` (перенесено ${r.imported})` : ''}.<br>
       <a href="${esc(info.spreadsheetUrl)}" target="_blank" style="color:#2f5d50">Відкрити таблицю</a>`);
  } catch (e) {
    console.error(e.message);
    page('Не вдалося підключитися', esc(e.message));
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/oauth/callback') return await oauthCallback(req, res, url);
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    serveStatic(req, res, url);
  } catch (e) {
    console.error(e.message);
    send(res, e.status || 500, { error: e.message || 'Помилка сервера' });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n  Порт ${PORT} вже зайнятий (можливо, сервер уже запущено). Закрийте інший процес або задайте PORT=3001.\n`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log('\n  🌳 Родовід запущено');
  console.log(`  Сховище: ${store.backend.kind === 'sheets' ? 'Google Sheets' : 'локальний файл (data/people.json)'}\n`);
  console.log(`  На цьому комп'ютері:  http://localhost:${PORT}`);
  ips.forEach((ip) => console.log(`  З iPad (та сама Wi‑Fi): http://${ip}:${PORT}`));
  console.log('');
});
