// Automatizovaný test scenárov prototypu (kapitola 11 DNR) v prehliadači.
// Predpoklad: beží `docker compose up` v režime simulátora (bez kľúčov Google).
// Spustenie:  cd tests && npm install && npx playwright install chromium && node e2e.mjs
// Snímky obrazovky sa uložia do priečinka tests/screenshots.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const SIM = process.env.SIM_URL ?? 'http://localhost:4000';
const SHOTS = new URL('./screenshots/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(id, name, ok, detail = '') {
  results.push({ id, name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${name}${detail ? ' – ' + detail : ''}`);
}
const simState = async () => (await fetch(`${SIM}/api/state`)).json();
const setOutage = (outage) =>
  fetch(`${SIM}/api/outage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ outage }) });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 560, height: 900 }, deviceScaleFactor: 2 });
const api = (method, path, body) =>
  page.evaluate(
    async ({ method, path, body }) => {
      const r = await fetch(`/api${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('token')}` },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    { method, path, body },
  );
const message = () => page.locator('.message').innerText();
const email = `test${Date.now()}@example.com`;

try {
  await setOutage(false);
  // ---------- registrácia ----------
  await page.goto(APP);
  await page.getByRole('button', { name: 'Nemám účet – zaregistrovať sa' }).click();
  await page.getByLabel('Meno').fill('Mark Kapchikaev');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel(/Heslo/).fill('kratke');
  await page.getByRole('button', { name: 'Zaregistrovať sa' }).click();
  check('T03', 'Registrácia s heslom kratším ako 10 znakov je odmietnutá',
    (await page.locator('.error').innerText()).includes('aspoň 10 znakov'));
  await page.getByLabel(/Heslo/).fill('dlhe-heslo-123');
  await page.getByRole('button', { name: 'Zaregistrovať sa' }).click();
  await page.getByText('Moje úlohy').waitFor();
  check('T02', 'Registrácia s platným heslom prihlási používateľa', true);

  // ---------- úloha bez názvu ----------
  const noTitle = await api('POST', '/tasks', { title: '  ' });
  check('T04', 'Úloha bez názvu je odmietnutá (400)', noTitle.status === 400 && noTitle.body.message === 'Zadajte názov úlohy');

  // ---------- zamietnutý súhlas ----------
  await page.getByRole('button', { name: 'Prepojiť Google kalendár' }).click();
  await page.getByText('požaduje prístup k vášmu kalendáru').waitFor();
  await page.getByRole('button', { name: 'Zamietnuť' }).click();
  await page.locator('.message').waitFor();
  const denied = await api('GET', '/google/status');
  check('T06', 'Zamietnutý súhlas – kalendár nie je prepojený',
    (await message()).includes('zamietli') && denied.body.connected === false);
  await page.screenshot({ path: SHOTS + '19-zamietnuty-suhlas.png' });

  // ---------- povolený súhlas ----------
  await page.getByRole('button', { name: 'Prepojiť Google kalendár' }).click();
  await page.getByText('požaduje prístup k vášmu kalendáru').waitFor();
  await page.setViewportSize({ width: 600, height: 900 });
  await page.locator('.card').screenshot({ path: SHOTS + '16-suhlas-simulator.png' });
  await page.setViewportSize({ width: 560, height: 900 });
  await page.getByRole('button', { name: 'Povoliť' }).click();
  await page.locator('.message').waitFor();
  check('T05', 'Povolený súhlas – kalendár je prepojený', (await message()).includes('je prepojený'));

  // ---------- úloha s termínom -> kalendár ----------
  await page.getByLabel('Názov').fill('Odovzdať DNR W2');
  await page.getByLabel('Termín').fill('2026-11-23T10:00');
  await page.getByLabel('Popis').fill('Kapitoly 7 až 11');
  await page.getByRole('button', { name: 'Pridať úlohu' }).click();
  await page.getByText('Úloha uložená a zapísaná do kalendára.').waitFor();
  let st = await simState();
  check('T07', 'Úloha s termínom je uložená a zapísaná do kalendára',
    st.events.some((e) => e.summary === 'Odovzdať DNR W2'));
  await page.screenshot({ path: SHOTS + '17-uloha-zapisana.png', fullPage: true });

  // ---------- úloha bez termínu ----------
  const before = (await simState()).events.length;
  await page.getByLabel('Názov').fill('Kúpiť papier do tlačiarne');
  await page.getByRole('button', { name: 'Pridať úlohu' }).click();
  await page.getByText('Úloha uložená.', { exact: true }).waitFor();
  check('T08', 'Úloha bez termínu sa do kalendára nezapíše', (await simState()).events.length === before);
  await page.getByRole('listitem').filter({ hasText: 'Kúpiť papier' }).getByRole('button', { name: 'Zmazať' }).click();

  // ---------- výpadok Calendar API ----------
  await setOutage(true);
  await page.getByLabel('Názov').fill('Stretnutie tímu');
  await page.getByLabel('Termín').fill('2026-11-12T14:00');
  await page.getByRole('button', { name: 'Pridať úlohu' }).click();
  await page.getByText(/do kalendára sa nezapísala/).waitFor();
  const tasks = (await api('GET', '/tasks')).body;
  const meeting = tasks.find((t) => t.title === 'Stretnutie tímu');
  check('T09', 'Pri výpadku kalendára je úloha uložená a chyba je zobrazená oddelene',
    !!meeting && !meeting.googleEventId && (await message()).includes('dočasne nedostupná'));
  await page.screenshot({ path: SHOTS + '20-vypadok-kalendara.png', fullPage: true });

  // ---------- obnovenie a opakovaný zápis ----------
  await setOutage(false);
  await page.getByRole('button', { name: 'Zapísať znova' }).click();
  await page.getByText('Úloha je zapísaná do kalendára.').waitFor();
  st = await simState();
  check('T10', 'Po obnovení služby opakovaný zápis vytvorí udalosť', st.events.filter((e) => e.summary === 'Stretnutie tímu').length === 1);
  const again = await api('POST', `/tasks/${meeting.id}/calendar`);
  st = await simState();
  check('T11', 'Ďalší opakovaný zápis nevytvorí druhú udalosť',
    again.status === 201 && st.events.filter((e) => e.summary === 'Stretnutie tímu').length === 1);

  // ---------- obnovenie stránky ----------
  await page.reload();
  await page.getByText('Moje úlohy (2)').waitFor();
  const inCal = await page.getByText('· v kalendári').count();
  check('T13', 'Po obnovení stránky sa zobrazia uložené úlohy aj stav v kalendári', inCal === 2);

  // ---------- cudzia úloha ----------
  const other = await browser.newPage();
  await other.goto(APP);
  await other.getByRole('button', { name: 'Nemám účet – zaregistrovať sa' }).click();
  await other.getByLabel('Meno').fill('Iný používateľ');
  await other.getByLabel('E-mail').fill('iny' + email);
  await other.getByLabel(/Heslo/).fill('ine-heslo-1234');
  await other.getByRole('button', { name: 'Zaregistrovať sa' }).click();
  await other.getByText('Moje úlohy').waitFor();
  const foreign = await other.evaluate(async (id) => {
    const r = await fetch(`/api/tasks/${id}/calendar`, { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('token')}` } });
    return r.status;
  }, meeting.id);
  check('T12', 'Opakovaný zápis cudzej úlohy je odmietnutý (404)', foreign === 404);

  // ---------- prehľad simulátora ----------
  const sim = await browser.newPage({ viewport: { width: 574, height: 600 }, deviceScaleFactor: 2 });
  await sim.goto(SIM);
  await sim.screenshot({ path: SHOTS + '18-simulovany-kalendar.png', fullPage: true });
} catch (e) {
  check('ERR', 'Test skončil chybou', false, e.message);
} finally {
  await setOutage(false).catch(() => {});
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} kontrol prešlo.`);
process.exit(failed ? 1 : 0);
