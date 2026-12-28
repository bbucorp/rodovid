'use strict';
// Авторизація Google: сервісний акаунт (JWT) або вхід користувача (OAuth для Desktop-клієнта з PKCE).
const crypto = require('crypto');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

async function tokenRequest(params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error_description || data.error || 'HTTP ' + res.status);
    e.code = data.error;
    throw e;
  }
  return data;
}

class CachedToken {
  async token() {
    if (this._token && this._exp > Date.now() + 60_000) return this._token;
    const d = await this.fetchToken();
    this._token = d.access_token;
    this._exp = Date.now() + (d.expires_in || 3600) * 1000;
    return this._token;
  }
}

class ServiceAccountAuth extends CachedToken {
  constructor(sa) {
    super();
    this.kind = 'service';
    this.account = sa.client_email;
    this.key = sa.private_key;
  }
  async fetchToken() {
    const now = Math.floor(Date.now() / 1000);
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = enc({ alg: 'RS256', typ: 'JWT' }) + '.' +
      enc({ iss: this.account, scope: SHEETS_SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 });
    const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(this.key, 'base64url');
    try {
      return await tokenRequest({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + sig });
    } catch (e) {
      throw new Error('Авторизація Google не вдалася: ' + e.message);
    }
  }
  accessHint() { return `Поділіться таблицею з ${this.account} з правами редактора.`; }
}

class OAuthAuth extends CachedToken {
  constructor(o) {
    super();
    this.kind = 'oauth';
    this.clientId = o.client_id;
    this.clientSecret = o.client_secret;
    this.refreshToken = o.refresh_token;
    this.account = o.email || 'Google-акаунт';
  }
  async fetchToken() {
    try {
      return await tokenRequest({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        refresh_token: this.refreshToken,
        grant_type: 'refresh_token',
      });
    } catch (e) {
      if (e.code === 'invalid_grant') {
        throw new Error('Вхід у Google більше не дійсний. Відкрийте ⚙︎ Налаштування на комп\'ютері з сервером і увійдіть знову.');
      }
      throw new Error('Авторизація Google не вдалася: ' + e.message);
    }
  }
  accessHint() { return `Переконайтеся, що акаунт ${this.account} має доступ до цієї таблиці.`; }
}

// Приймає або Client ID + secret, або вміст завантаженого JSON-файлу OAuth-клієнта.
function parseOAuthClient(clientId, clientSecret) {
  const s = String(clientId || '').trim();
  let c;
  if (s.startsWith('{')) {
    let j;
    try { j = JSON.parse(s); } catch { throw new Error('JSON OAuth-клієнта некоректний.'); }
    c = j.installed || j.web || j;
  } else {
    c = { client_id: s, client_secret: String(clientSecret || '').trim() };
  }
  if (!c.client_id || !c.client_secret) throw new Error('Вкажіть Client ID і Client secret (або вставте JSON OAuth-клієнта).');
  return { client_id: c.client_id, client_secret: c.client_secret };
}

function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function authUrl({ clientId, redirectUri, state, challenge }) {
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: `${SHEETS_SCOPE} openid email`,
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
}

async function exchangeCode({ clientId, clientSecret, code, redirectUri, verifier }) {
  const d = await tokenRequest({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  });
  if (!d.refresh_token) throw new Error('Google не повернув refresh token. Спробуйте увійти ще раз.');
  if (d.scope && !d.scope.split(' ').includes(SHEETS_SCOPE)) {
    throw new Error('Не надано доступ до Google Sheets. Увійдіть ще раз і на екрані згоди поставте галочку «See, edit, create and delete your Google Sheets spreadsheets».');
  }
  let email = '';
  try { email = JSON.parse(Buffer.from(d.id_token.split('.')[1], 'base64url').toString()).email || ''; } catch { /* без email */ }
  return { refresh_token: d.refresh_token, email };
}

module.exports = { ServiceAccountAuth, OAuthAuth, parseOAuthClient, pkce, authUrl, exchangeCode };
