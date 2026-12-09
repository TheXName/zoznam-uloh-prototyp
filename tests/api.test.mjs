// Automatizované testy prototypu bez GUI – volajú priamo REST API backendu a simulátor Google.
// Každý test zodpovedá kroku alebo vetve testovacieho prípadu v DNR (kapitola 14), napr. „TC-01/1a“.
// Predpoklad: beží `docker compose up` v režime simulátora (bez kľúčov Google).
// Spustenie:  node --test tests/api.test.mjs      (Node.js 22, bez ďalších balíčkov)
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const API = process.env.API_URL ?? 'http://localhost:3000/api';
const SIM = process.env.SIM_URL ?? 'http://localhost:4000';
const PASSWORD = 'Bezpecne-26';

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const simEvents = async () => (await (await fetch(`${SIM}/api/state`)).json()).events;
const setOutage = (outage) =>
  fetch(`${SIM}/api/outage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ outage }) });

let seq = 0;
const uniqueEmail = (p = 'test') => `${p}.${Date.now()}.${process.pid}.${++seq}@example.com`;

async function newUser() {
  const email = uniqueEmail();
  const r = await call('POST', '/auth/register', { name: 'Test API', email, password: PASSWORD });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { email, token: r.body.token };
}

/** OAuth 2.0 bez prehliadača: /google/connect → súhlasná obrazovka simulátora → /google/callback backendu */
async function connectCalendar(token, decision = 'allow') {
  const { body } = await call('GET', '/google/connect', null, token);
  const q = new URL(body.url).searchParams;
  const back = `${q.get('redirect_uri')}?${new URLSearchParams({ error: 'access_denied', state: q.get('state') })}`;
  const dec = await fetch(`${SIM}/auth/decision`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ decision, redirect_uri: q.get('redirect_uri'), state: q.get('state'), back_deny: back }),
  });
  const cb = await fetch(dec.headers.get('location'), { redirect: 'manual' });
  return new URL(cb.headers.get('location')).searchParams.get('google');
}
const connected = async (token) => (await call('GET', '/google/status', null, token)).body.connected;

before(() => setOutage(false));
after(() => setOutage(false));

// ------------------------------------------------------------------------------------------- UC.01
describe('UC.01 Zaregistrovať sa', () => {
  test('TA-01 · TC-01/1 registrácia s platnými údajmi vráti JWT token', async () => {
    const email = uniqueEmail('novak');
    const r = await call('POST', '/auth/register', { name: 'Ján Novák', email, password: PASSWORD });
    assert.equal(r.status, 201);
    assert.ok(r.body.token);
    assert.equal(r.body.user.email, email);
  });

  test('TA-02 · TC-01/1a heslo s presne 10 znakmi je prijaté (hranica S.01)', async () => {
    const r = await call('POST', '/auth/register', { name: 'Hranica', email: uniqueEmail(), password: 'Heslo-1234' });
    assert.equal(r.status, 201);
  });

  test('TA-03 · TC-01/1b medzery sa orežú a e-mail sa uloží malými písmenami', async () => {
    const email = uniqueEmail('velke');
    const r = await call('POST', '/auth/register', { name: '  Ján Novák  ', email: `  ${email.toUpperCase()}  `, password: PASSWORD });
    assert.equal(r.status, 201);
    assert.equal(r.body.user.name, 'Ján Novák');
    assert.equal(r.body.user.email, email);
  });

  test('TA-04 · TC-02/1, 1a existujúci e-mail (aj s inými veľkými písmenami) je odmietnutý', async () => {
    const { email } = await newUser();
    for (const variant of [email, email.toUpperCase()]) {
      const r = await call('POST', '/auth/register', { name: 'Iný', email: variant, password: PASSWORD });
      assert.equal(r.status, 400);
      assert.match(r.body.message, /už existuje/);
    }
  });

  test('TA-05 · TC-02/2 heslo s 9 znakmi je odmietnuté', async () => {
    const r = await call('POST', '/auth/register', { name: 'Ján', email: uniqueEmail(), password: 'Heslo-123' });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /10 znakov/);
  });

  test('TA-06 · TC-02/3 neplatný e-mail alebo prázdne meno sú odmietnuté', async () => {
    for (const body of [{ name: 'Ján', email: 'novak.test', password: PASSWORD }, { name: '   ', email: uniqueEmail(), password: PASSWORD }]) {
      const r = await call('POST', '/auth/register', body);
      assert.equal(r.status, 400);
      assert.match(r.body.message, /meno a platný e-mail/);
    }
  });
});

// ------------------------------------------------------------------------------------------- UC.02
describe('UC.02 Prihlásiť sa', () => {
  let user;
  before(async () => { user = await newUser(); });

  test('TA-07 · TC-03/1 prihlásenie správnym heslom vráti token', async () => {
    const r = await call('POST', '/auth/login', { email: user.email, password: PASSWORD });
    assert.equal(r.status, 201);
    assert.ok(r.body.token);
  });

  test('TA-08 · TC-03/1a e-mail s veľkými písmenami a medzerou na konci', async () => {
    const r = await call('POST', '/auth/login', { email: `${user.email.toUpperCase()} `, password: PASSWORD });
    assert.equal(r.status, 201);
  });

  test('TA-09 · TC-03/2 token zostáva platný – /auth/me vráti používateľa', async () => {
    const r = await call('GET', '/auth/me', null, user.token);
    assert.equal(r.status, 200);
    assert.equal(r.body.email, user.email);
  });

  test('TA-10 · TC-03/2a pozmenený token je odmietnutý (401)', async () => {
    const r = await call('GET', '/auth/me', null, user.token.slice(0, -3) + 'abc');
    assert.equal(r.status, 401);
  });

  test('TA-11 · TC-04/1 nesprávne heslo – 401', async () => {
    const r = await call('POST', '/auth/login', { email: user.email, password: 'Zle-heslo-01' });
    assert.equal(r.status, 401);
  });

  test('TA-12 · TC-04/1a neexistujúci e-mail – rovnaké hlásenie ako pri zlom hesle', async () => {
    const bad = await call('POST', '/auth/login', { email: user.email, password: 'Zle-heslo-01' });
    const none = await call('POST', '/auth/login', { email: uniqueEmail('nikto'), password: 'Zle-heslo-01' });
    assert.equal(none.status, 401);
    assert.equal(none.body.message, bad.body.message);
  });
});

// ------------------------------------------------------------------------------------------- UC.03, UC.05
describe('UC.03 Vytvoriť úlohu a UC.05 Prezerať úlohy', () => {
  let user;
  before(async () => {
    user = await newUser();
    assert.equal(await connectCalendar(user.token), 'ok');
  });

  test('TA-13 · TC-05/1 úloha s termínom sa uloží', async () => {
    const r = await call('POST', '/tasks', { title: 'Odovzdať DNR W3', dueAt: '2026-12-14T09:00:00.000Z' }, user.token);
    assert.equal(r.status, 201);
    assert.equal(r.body.title, 'Odovzdať DNR W3');
    assert.equal(new Date(r.body.dueAt).toISOString(), '2026-12-14T09:00:00.000Z');
  });

  test('TA-14 · TC-05/1a diakritika a emotikon, orezané medzery', async () => {
    const r = await call('POST', '/tasks', { title: '  Zápočet 🎓 – SWI  ' }, user.token);
    assert.equal(r.status, 201);
    assert.equal(r.body.title, 'Zápočet 🎓 – SWI');
  });

  test('TA-15 · TC-05/2 úloha bez termínu sa uloží a do kalendára sa nezapisuje', async () => {
    const r = await call('POST', '/tasks', { title: 'Kúpiť toner' }, user.token);
    assert.equal(r.status, 201);
    assert.equal(r.body.googleEventId, null);
    assert.equal(r.body.calendarError, null);
  });

  test('TA-16 · TC-06/1, 1a prázdny názov alebo len medzery – 400, nič sa neuloží', async () => {
    const before = (await call('GET', '/tasks', null, user.token)).body.length;
    for (const title of ['', '    ', undefined]) {
      const r = await call('POST', '/tasks', { title }, user.token);
      assert.equal(r.status, 400);
      assert.equal(r.body.message, 'Zadajte názov úlohy');
    }
    assert.equal((await call('GET', '/tasks', null, user.token)).body.length, before);
  });

  test('TA-17 · TC-06/3 bez prihlásenia – 401', async () => {
    const r = await call('POST', '/tasks', { title: 'Bez tokenu' });
    assert.equal(r.status, 401);
  });

  test('TA-18 · TC-09/1 zoznam je zoradený podľa termínu, úloha bez termínu je na konci', async () => {
    const list = (await call('GET', '/tasks', null, user.token)).body;
    const withDue = list.filter((t) => t.dueAt).map((t) => t.dueAt);
    assert.deepEqual(withDue, [...withDue].sort());
    assert.equal(list.at(-1).dueAt, null);
  });

  test('TA-19 · TC-10/2 používateľ nevidí úlohy iného používateľa', async () => {
    const other = await newUser();
    await call('POST', '/tasks', { title: 'Tajná úloha' }, other.token);
    const list = (await call('GET', '/tasks', null, user.token)).body;
    assert.equal(list.some((t) => t.title === 'Tajná úloha'), false);
  });
});

// ------------------------------------------------------------------------------------------- UC.09
describe('UC.09 Trvalo odstrániť úlohu', () => {
  test('TA-20 · TC-17/2 odstránenie úlohy odstráni aj udalosť v kalendári', async () => {
    const { token } = await newUser();
    assert.equal(await connectCalendar(token), 'ok');
    const t = await call('POST', '/tasks', { title: 'Na odstránenie', dueAt: '2026-12-16T08:00:00.000Z' }, token);
    assert.ok(t.body.googleEventId);
    assert.equal((await call('DELETE', `/tasks/${t.body.id}`, null, token)).status, 200);
    assert.equal((await simEvents()).some((e) => e.id === t.body.googleEventId), false);
    assert.equal((await call('GET', '/tasks', null, token)).body.length, 0);
  });

  test('TA-21 · TC-17/2a úloha bez termínu sa odstráni bez volania kalendára', async () => {
    const { token } = await newUser();
    const t = await call('POST', '/tasks', { title: 'Bez termínu' }, token);
    assert.equal((await call('DELETE', `/tasks/${t.body.id}`, null, token)).status, 200);
  });

  test('TA-22 · TC-18/2 cudziu úlohu nemožno odstrániť (404), úloha ostáva', async () => {
    const a = await newUser();
    const b = await newUser();
    const t = await call('POST', '/tasks', { title: 'Úloha používateľa A' }, a.token);
    assert.equal((await call('DELETE', `/tasks/${t.body.id}`, null, b.token)).status, 404);
    assert.equal((await call('GET', '/tasks', null, a.token)).body.length, 1);
  });

  test('TA-23 · TC-18/3 opakované odstránenie – 404', async () => {
    const { token } = await newUser();
    const t = await call('POST', '/tasks', { title: 'Raz a dosť' }, token);
    await call('DELETE', `/tasks/${t.body.id}`, null, token);
    assert.equal((await call('DELETE', `/tasks/${t.body.id}`, null, token)).status, 404);
  });
});

// ------------------------------------------------------------------------------------------- UC.13
describe('UC.13 Prepojiť externý účet (kalendár)', () => {
  test('TA-24 · TC-25/2 povolený súhlas – kalendár je prepojený', async () => {
    const { token } = await newUser();
    assert.equal(await connected(token), false);
    assert.equal(await connectCalendar(token, 'allow'), 'ok');
    assert.equal(await connected(token), true);
  });

  test('TA-25 · TC-25/2a opakované prepojenie – prepojenie ostane jedno a funkčné', async () => {
    const { token } = await newUser();
    assert.equal(await connectCalendar(token), 'ok');
    assert.equal(await connectCalendar(token), 'ok');
    const t = await call('POST', '/tasks', { title: 'Po opätovnom prepojení', dueAt: '2026-12-17T10:00:00.000Z' }, token);
    assert.ok(t.body.googleEventId);
  });

  test('TA-26 · TC-26/1, 2 zamietnutý súhlas – kalendár nie je prepojený, úloha sa uloží bez zápisu', async () => {
    const { token } = await newUser();
    assert.equal(await connectCalendar(token, 'deny'), 'zamietnute');
    assert.equal(await connected(token), false);
    const t = await call('POST', '/tasks', { title: 'Bez kalendára', dueAt: '2026-12-18T10:00:00.000Z' }, token);
    assert.equal(t.status, 201);
    assert.equal(t.body.googleEventId, null);
  });

  test('TA-27 · TC-26/3 podvrhnutý parameter state – prepojenie sa nevytvorí', async () => {
    const { token } = await newUser();
    const { body } = await call('GET', '/google/connect', null, token);
    const redirect = new URL(body.url).searchParams.get('redirect_uri');
    const cb = await fetch(`${redirect}?code=podvrh&state=neplatny.jwt.token`, { redirect: 'manual' });
    assert.equal(new URL(cb.headers.get('location')).searchParams.get('google'), 'chyba');
    assert.equal(await connected(token), false);
  });
});

// ------------------------------------------------------------------------------------------- UC.14
describe('UC.14 Synchronizovať úlohy s kalendárom', () => {
  let user;
  before(async () => {
    user = await newUser();
    assert.equal(await connectCalendar(user.token), 'ok');
  });

  test('TA-28 · TC-27/1, 2 úloha s termínom sa zapíše do kalendára', async () => {
    const r = await call('POST', '/tasks', { title: 'Odovzdať DNR W3', dueAt: '2026-12-15T08:00:00.000Z' }, user.token);
    assert.equal(r.body.calendarError, null);
    const ev = (await simEvents()).find((e) => e.id === r.body.googleEventId);
    assert.equal(ev.summary, 'Odovzdať DNR W3');
  });

  test('TA-29 · TC-27/3 opakovaný zápis nevytvorí druhú udalosť', async () => {
    const r = await call('POST', '/tasks', { title: 'Bez duplicity', dueAt: '2026-12-15T09:00:00.000Z' }, user.token);
    const again = await call('POST', `/tasks/${r.body.id}/calendar`, null, user.token);
    assert.equal(again.body.googleEventId, r.body.googleEventId);
    assert.equal((await simEvents()).filter((e) => e.id === r.body.googleEventId).length, 1);
  });

  test('TA-30 · TC-28/1, 2 výpadok – úloha ostane uložená, po obnovení sa zapíše práve raz', async () => {
    await setOutage(true);
    try {
      const r = await call('POST', '/tasks', { title: 'Stretnutie tímu', dueAt: '2026-12-16T10:00:00.000Z' }, user.token);
      assert.equal(r.status, 201);
      assert.match(r.body.calendarError, /nedostupná/);
      assert.equal(r.body.googleEventId, null);
      await setOutage(false);
      const again = await call('POST', `/tasks/${r.body.id}/calendar`, null, user.token);
      assert.ok(again.body.googleEventId);
      await call('POST', `/tasks/${r.body.id}/calendar`, null, user.token);
      assert.equal((await simEvents()).filter((e) => e.id === again.body.googleEventId).length, 1);
    } finally {
      await setOutage(false);
    }
  });

  test('TA-31 · TC-28/2a opakovaný zápis úlohy bez termínu – 400', async () => {
    const t = await call('POST', '/tasks', { title: 'Bez termínu' }, user.token);
    const r = await call('POST', `/tasks/${t.body.id}/calendar`, null, user.token);
    assert.equal(r.status, 400);
    assert.match(r.body.message, /nemá termín/);
  });

  test('TA-32 · TC-28/2b opakovaný zápis bez prepojeného kalendára – 400', async () => {
    const other = await newUser();
    const t = await call('POST', '/tasks', { title: 'Termín bez kalendára', dueAt: '2026-12-19T10:00:00.000Z' }, other.token);
    const r = await call('POST', `/tasks/${t.body.id}/calendar`, null, other.token);
    assert.equal(r.status, 400);
    assert.match(r.body.message, /prepojte kalendár/);
  });

  test('TA-33 · TC-28/2c cudziu úlohu nemožno zapísať do kalendára – 404', async () => {
    const other = await newUser();
    const t = await call('POST', '/tasks', { title: 'Cudzia', dueAt: '2026-12-20T10:00:00.000Z' }, other.token);
    assert.equal((await call('POST', `/tasks/${t.body.id}/calendar`, null, user.token)).status, 404);
  });
});
