// Simulátor externého systému Google (OAuth 2.0 + Calendar API) pre prototyp Zoznam úloh.
// Nepotrebuje žiadne balíčky – stačí Node.js 18+:  node server.mjs
//
//   GET  /auth                                    súhlasná obrazovka (Povoliť / Zamietnuť)
//   POST /token                                   výmena autorizačného kódu / refresh tokenu za access token
//   POST /calendar/v3/calendars/primary/events    vytvorenie udalosti (Calendar API)
//   DELETE /calendar/v3/calendars/primary/events/:id
//   GET  /                                        prehľad: udalosti, záznam komunikácie, prepínač výpadku
//
// Stav (udalosti, tokeny, záznam) je len v pamäti – po reštarte kontajnera sa vymaže.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 4000);
const codes = new Map();          // autorizačný kód -> čas vydania
const tokens = new Set();         // platné access tokeny
const refreshTokens = new Set();
const events = new Map();         // id -> { id, summary, description, start, end }
const log = [];
let outage = false;               // simulovaný výpadok Calendar API

const id = (p) => p + randomBytes(4).toString('hex');
const time = () => new Date().toLocaleTimeString('sk-SK', { timeZone: 'Europe/Bratislava' });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function note(kind, text) {
  log.unshift({ t: time(), kind, text });
  log.length = Math.min(log.length, 50);
  console.log(`[google-sim] ${kind}: ${text}`);
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
function redirect(res, url) {
  res.writeHead(302, { Location: url });
  res.end();
}
async function readBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if ((req.headers['content-type'] ?? '').includes('json')) return raw ? JSON.parse(raw) : {};
  return Object.fromEntries(new URLSearchParams(raw));
}
function authorized(req) {
  const t = String(req.headers.authorization ?? '').replace('Bearer ', '');
  return tokens.has(t);
}

const page = (title, body, refresh = false) => `<!doctype html><html lang="sk"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? '<meta http-equiv="refresh" content="5">' : ''}
<title>${title}</title><style>
h1{font-size:1.6rem}body{font-family:Inter,system-ui,sans-serif;background:#f1f2f4;color:#1f2329;margin:0;padding:1rem}
.card{background:#fff;border-radius:12px;box-shadow:0 1px 3px #0002;padding:1.2rem 1.5rem;max-width:720px;margin:0 auto 1rem}
.badge{display:inline-block;background:#fbbc04;border-radius:999px;padding:.15rem .6rem;font-size:.8rem;font-weight:700}
.muted{color:#5f6368}button{font:inherit;padding:.5rem 1.2rem;border-radius:999px;border:1px solid #dadce0;background:#fff;cursor:pointer}
button.primary{background:#1a73e8;border-color:#1a73e8;color:#fff}button.danger{color:#d93025}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:.4rem;border-bottom:1px solid #e3e3e3;vertical-align:top}
.ok{color:#188038;font-weight:700}.bad{color:#d93025;font-weight:700}form{display:inline}
</style></head><body>${body}</body></html>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;
  try {
    // ---------- OAuth 2.0: súhlasná obrazovka ----------
    if (req.method === 'GET' && path === '/auth') {
      const q = url.searchParams;
      const back = (extra) => `${q.get('redirect_uri')}?${new URLSearchParams({ ...extra, state: q.get('state') ?? '' })}`;
      return send(res, 200, page('Simulátor Google – súhlas', `<div class="card">
        <span class="badge">SIMULÁTOR GOOGLE</span>
        <h1>Aplikácia Zoznam úloh požaduje prístup k vášmu kalendáru</h1>
        <p class="muted">Rozsah: ${esc(q.get('scope'))}</p>
        <p>Aplikácia bude môcť vytvárať, meniť a mazať udalosti vo vašom kalendári.</p>
        <form method="post" action="/auth/decision"><input type="hidden" name="back_deny" value="${esc(back({ error: 'access_denied' }))}">
          <input type="hidden" name="redirect_uri" value="${esc(q.get('redirect_uri'))}"><input type="hidden" name="state" value="${esc(q.get('state'))}">
          <button name="decision" value="deny">Zamietnuť</button>
          <button name="decision" value="allow" class="primary">Povoliť</button></form></div>`), 'text/html; charset=utf-8');
    }
    if (req.method === 'POST' && path === '/auth/decision') {
      const b = await readBody(req);
      if (b.decision !== 'allow') {
        note('ZAMIETNUTIE', 'používateľ zamietol prístup');
        return redirect(res, b.back_deny);
      }
      const code = id('code-');
      codes.set(code, Date.now());
      note('SÚHLAS', 'používateľ povolil prístup ku kalendáru');
      return redirect(res, `${b.redirect_uri}?${new URLSearchParams({ code, state: b.state ?? '' })}`);
    }

    // ---------- OAuth 2.0: token ----------
    if (req.method === 'POST' && path === '/token') {
      const b = await readBody(req);
      if (b.grant_type === 'authorization_code' && codes.delete(b.code)) {
        const access = id('at-'), refresh = id('rt-');
        tokens.add(access); refreshTokens.add(refresh);
        note('TOKEN', 'vydaný access token (authorization_code)');
        return send(res, 200, { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'Bearer' });
      }
      if (b.grant_type === 'refresh_token' && refreshTokens.has(b.refresh_token)) {
        const access = id('at-');
        tokens.add(access);
        note('TOKEN', 'obnovený access token (refresh_token)');
        return send(res, 200, { access_token: access, expires_in: 3600, token_type: 'Bearer' });
      }
      return send(res, 400, { error: 'invalid_grant' });
    }

    // ---------- Calendar API ----------
    const m = path.match(/^\/calendar\/v3\/calendars\/primary\/events(?:\/([^/]+))?$/);
    if (m) {
      if (!authorized(req)) return send(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
      if (outage) {
        note('VÝPADOK', `${req.method} odmietnutý – služba je nedostupná`);
        return send(res, 503, { error: { code: 503, message: 'The service is currently unavailable.' } });
      }
      if (req.method === 'POST' && !m[1]) {
        const b = await readBody(req);
        // klient môže poslať vlastné ID (ako v Google Calendar API) – opakovaný zápis tej istej úlohy vráti 409
        if (b.id && events.has(b.id)) {
          note('DUPLICITA', `udalosť ${b.id} už existuje`);
          return send(res, 409, { error: { code: 409, message: 'The requested identifier already exists.' } });
        }
        const ev = { id: b.id ?? id('ev-'), summary: b.summary, description: b.description ?? '', start: b.start, end: b.end };
        events.set(ev.id, ev);
        note('VYTVORENIE', `udalosť „${ev.summary}“`);
        return send(res, 200, ev);
      }
      if (req.method === 'DELETE' && m[1]) {
        const ev = events.get(m[1]);
        if (!ev) return send(res, 404, { error: { code: 404, message: 'Not Found' } });
        events.delete(m[1]);
        note('ODSTRÁNENIE', `udalosť „${ev.summary}“`);
        res.writeHead(204); return res.end();
      }
      if (req.method === 'GET' && !m[1]) return send(res, 200, { items: [...events.values()] });
    }

    // ---------- prehľad simulátora ----------
    if (req.method === 'POST' && path === '/outage') {
      outage = !outage;
      note('NASTAVENIE', `výpadok kalendára ${outage ? 'ZAPNUTÝ' : 'VYPNUTÝ'}`);
      return redirect(res, '/');
    }
    if (req.method === 'POST' && path === '/api/outage') {   // pre automatizované testy
      outage = (await readBody(req)).outage === true;
      note('NASTAVENIE', `výpadok kalendára ${outage ? 'ZAPNUTÝ' : 'VYPNUTÝ'}`);
      return send(res, 200, { outage });
    }
    if (req.method === 'GET' && path === '/api/state') return send(res, 200, { outage, events: [...events.values()], log });
    if (req.method === 'GET' && path === '/') {
      const fmt = (d) => new Date(d).toLocaleString('sk-SK', { timeZone: 'Europe/Bratislava' });
      const rows = [...events.values()]
        .sort((a, b) => String(a.start?.dateTime).localeCompare(String(b.start?.dateTime)))
        .map((e) => `<tr><td>${fmt(e.start?.dateTime)}</td><td><b>${esc(e.summary)}</b>${e.description ? `<br><span class="muted">${esc(e.description)}</span>` : ''}</td><td class="muted" title="${esc(e.id)}">${esc(e.id.slice(0, 8))}…</td></tr>`)
        .join('');
      return send(res, 200, page('Simulátor Google – kalendár', `<div class="card"><span class="badge">SIMULÁTOR GOOGLE</span>
        <h1>Simulovaný kalendár</h1><p class="muted">Externý systém Google Calendar je v prototype nahradený týmto simulátorom.</p>
        <p>Stav Calendar API: ${outage ? '<span class="bad">výpadok (503)</span>' : '<span class="ok">dostupné</span>'}
        <form method="post" action="/outage"><button class="${outage ? '' : 'danger'}">${outage ? 'Ukončiť výpadok' : 'Simulovať výpadok'}</button></form></p></div>
        <div class="card"><h2>Udalosti (${events.size})</h2>${events.size ? `<table><tr><th>Začiatok</th><th>Udalosť</th><th>ID</th></tr>${rows}</table>` : '<p class="muted">Zatiaľ žiadne udalosti.</p>'}</div>
        <div class="card"><h2>Záznam komunikácie</h2>${log.map((l) => `<div class="muted">${l.t} · <b>${l.kind}</b> · ${esc(l.text)}</div>`).join('') || '<p class="muted">Prázdny.</p>'}</div>`, true),
        'text/html; charset=utf-8');
    }
    send(res, 404, { error: 'Not Found' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: String(e) });
  }
});
server.listen(PORT, () => console.log(`Simulátor Google beží na http://localhost:${PORT}`));
