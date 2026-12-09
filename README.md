# Zoznam úloh – prototyp s Google Calendar

Prototyp webovej aplikácie na správu úloh, ktorá po prepojení s **Google Calendar** cez **OAuth 2.0** zapisuje úlohy s termínom priamo do kalendára používateľa.

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-E0234E?logo=nestjs&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)
![Google Calendar API](https://img.shields.io/badge/Google_Calendar_API-4285F4?logo=googlecalendar&logoColor=white)

<p align="center">
  <img src="docs/screenshots/02-ulohy.png" alt="Zoznam úloh s prepojeným Google kalendárom" width="720">
</p>

Projekt vznikol v predmete **Softvérové inžinierstvo I** na Ekonomickej univerzite v Bratislave (zadanie B – *Aplikácia Zoznam úloh*). Prototyp overuje najrizikovejšiu časť návrhu: prepojenie s externým kalendárom (požiadavky S.18 a E.05 v dokumente *Detailný návrh riešenia*).

## Funkcie

- registrácia a prihlásenie (heslo uložené ako bcrypt hash, prihlásenie cez JWT),
- vytvorenie úlohy s názvom, termínom a popisom – uloží sa do PostgreSQL,
- prepojenie s Google kalendárom jedným súhlasom (OAuth 2.0),
- úloha s termínom sa automaticky zapíše do kalendára ako udalosť,
- zmazanie úlohy odstráni aj udalosť v kalendári,
- automatické obnovenie prístupového tokenu cez refresh token,
- **simulátor Google** (míľnik W2) – bez kľúčov Google beží celé prepojenie proti lokálnemu simulátoru,
- pri výpadku kalendárovej služby sa úloha uloží a do kalendára ju možno **zapísať znova**; opakovaný zápis nevytvorí duplicitnú udalosť.

## Ukážka

| Registrácia | Úlohy a Google kalendár | Mobilný telefón |
|:---:|:---:|:---:|
| <img src="docs/screenshots/01-registracia.png" width="260"> | <img src="docs/screenshots/02-ulohy.png" width="260"> | <img src="docs/screenshots/03-mobil.png" width="150"> |

Úloha „Odovzdať DNR“ s termínom 21. 10. 10:00 vytvorená v aplikácii a automaticky zapísaná do Google kalendára:

<p align="center">
  <img src="docs/screenshots/04-google-kalendar.png" alt="Udalosť vytvorená v Google kalendári" width="640">
</p>

## Rýchle spustenie

Potrebný je iba [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
git clone https://github.com/TheXName/zoznam-uloh-prototyp.git
cd zoznam-uloh-prototyp
docker compose up
```

Keď sa vo výpise objaví `Backend beží na http://localhost:3000/api`, otvorte **http://localhost:5173**.

- Prvé spustenie trvá niekoľko minút (sťahujú sa obrazy a inštalujú balíčky). Ďalšie spustenia inštaláciu preskočia, kým sa nezmení `package-lock.json`.
- Zastavenie: `Ctrl + C`. Vymazanie všetkého aj s databázou: `docker compose down -v`.
- Balíčky sa inštalujú aj do priečinkov projektu, takže VS Code rozpozná importy bez inštalácie Node.js.

Spustia sa štyri kontajnery: `db` (PostgreSQL), `backend` (NestJS), `frontend` (React) a `google-sim` (simulátor Google). Bez kľúčov Google sa prepojenie s kalendárom vykoná proti simulátoru – pozri nižšie.

## Simulátor Google (míľnik W2)

Externý systém Google (OAuth 2.0 a Calendar API) nahrádza služba `google-sim` (`google-sim/server.mjs`, bez závislostí). Prehľad simulátora je na **http://localhost:4000**:

- súhlasná obrazovka s tlačidlami **Povoliť** a **Zamietnuť**,
- rozhranie `/token` a `/calendar/v3/calendars/primary/events` s rovnakým formátom ako Google,
- zoznam vytvorených udalostí a záznam komunikácie s backendom,
- tlačidlo **Simulovať výpadok** – Calendar API potom odpovedá chybou 503.

Režim určuje premenná `GOOGLE_MODE` v súbore `.env`: `simulator` alebo `google`. Ak nie je nastavená, použije sa simulátor vtedy, keď chýbajú `GOOGLE_CLIENT_ID` a `GOOGLE_CLIENT_SECRET`. Stav simulátora (udalosti, tokeny) je len v pamäti – po reštarte kontajnera `google-sim` sa vymaže; v databáze aplikácie však ostanú úlohy aj uložené tokeny, preto po reštarte simulátora kalendár znova prepojte.

### Overené scenáre

| Scenár | Postup | Výsledok |
|---|---|---|
| Úspešný – zápis do kalendára | Prepojiť kalendár → Povoliť → pridať úlohu s termínom | „Úloha uložená a zapísaná do kalendára.“, udalosť je v simulátore |
| Neúspešný 1 – zamietnutý súhlas | Prepojiť kalendár → Zamietnuť | „Prístup ku kalendáru ste zamietli – kalendár nie je prepojený.“, žiadne tokeny |
| Neúspešný 2 – výpadok kalendára | V simulátore Simulovať výpadok → pridať úlohu s termínom | úloha je uložená, pri nej „Nie je v kalendári. Zapísať znova“; po ukončení výpadku zápis prejde |

## Automatizovaný test

`tests/e2e.mjs` prejde scenáre v prehliadači (Playwright) proti bežiacemu `docker compose up` v režime simulátora a uloží snímky do `tests/screenshots`:

```bash
cd tests
npm install
npx playwright install chromium
node e2e.mjs
```

Test overuje 12 situácií: registrácia s krátkym a platným heslom, úloha bez názvu, zamietnutý a povolený súhlas, úloha s termínom a bez termínu, výpadok kalendára, opakovaný zápis (aj to, že druhý pokus nevytvorí duplicitu), zápis cudzej úlohy (odmietnutý) a obnovenie stránky.

### Obmedzenia prototypu

- Prihlásenie len e-mailom a heslom (bez overenia e-mailu a bez prihlásenia účtom Google).
- Úlohu možno zmazať, archivácia nie je. Ak pri zmazaní zlyhá odstránenie udalosti v kalendári, úloha sa aj tak zmaže a udalosť v kalendári zostane.
- Zápis do kalendára prebieha hneď pri vytvorení úlohy; automatické opakovanie plánovačom nie je – zápis sa zopakuje tlačidlom „Zapísať znova“.

## Automatizované testy bez GUI (míľnik W3)

`tests/api.test.mjs` volá priamo REST API backendu a simulátor Google (OAuth 2.0 prejde bez prehliadača). Nepotrebuje žiadne balíčky – stačí Node.js 22 a bežiaci `docker compose up`:

```bash
node --test tests/api.test.mjs
```

Overuje 33 prípadov (TA-01 – TA-33) vrátane chýb používateľa a hraničných prípadov: registráciu (UC.01), prihlásenie (UC.02), vytvorenie a zoznam úloh (UC.03, UC.05), zmazanie úlohy s udalosťou (UC.09), povolený, zamietnutý a podvrhnutý súhlas (UC.13), zápis do kalendára, výpadok a opakovaný zápis bez duplicity (UC.14). Názov každého testu odkazuje na krok alebo vetvu testovacieho prípadu v dokumentácii (napr. „TA-02 · TC-01/1a“). Rovnaké testy spúšťa GitHub Actions pri každom `push` (`.github/workflows/ci.yml`).

## Nasadenie mimo počítača (míľnik W3)

`Dockerfile` zostaví frontend aj backend do jedného obrazu – backend posiela aj stránku aplikácie, takže aplikácia je jedna webová služba. `render.yaml` je Blueprint pre [Render](https://render.com): **New + → Blueprint → tento repozitár** vytvorí databázu PostgreSQL, aplikáciu a simulátor Google. Po prvom nasadení skontrolujte v nastaveniach služby adresy `FRONTEND_URL`, `GOOGLE_REDIRECT_URI` a `GOOGLE_SIM_*` podľa adries, ktoré Render pridelil.

## Spustenie na mobile

Aplikácia beží na počítači, telefón ju otvorí v prehliadači cez lokálnu sieť.

1. Na počítači spustite `docker compose up`.
2. Zistite IP adresu počítača – v PowerShelli `ipconfig`, riadok **IPv4 Address** pri Wi-Fi adaptéri (napr. `192.168.1.25`).
3. Pripojte telefón do tej istej siete (Wi-Fi, alebo počítač pripojte na hotspot telefónu).
4. V prehliadači telefónu otvorte `http://192.168.1.25:5173` (s vašou IP adresou).

Ak sa stránka neotvorí, povoľte Docker v bráne Windows Firewall pre súkromné siete. Univerzitné siete (napr. eduroam) často nedovolia zariadeniam vidieť sa navzájom – vtedy použite hotspot telefónu.

> [!IMPORTANT]
> **Prepojiť Google kalendár sa dá len na počítači.** Google po súhlase vráti používateľa na `http://localhost:3000`, čo na telefóne znamená samotný telefón, a súkromnú IP adresu ako návratovú adresu nepovoľuje. Stačí však kalendár prepojiť raz na počítači – udalosti potom zapisuje backend, takže úlohy vytvorené z telefónu sa do kalendára dostanú tiež. Prepojenie priamo z telefónu by vyžadovalo nasadenie na verejnú doménu s HTTPS.

## Prepojenie s Google kalendárom

1. Na [console.cloud.google.com](https://console.cloud.google.com/) vytvorte projekt.
2. **APIs & Services → Library** → **Google Calendar API** → **Enable**.
3. **Google Auth Platform → Get started**: názov aplikácie, váš e-mail, Audience **External**. V časti **Audience → Test users** pridajte Gmail účty, s ktorými budete testovať.
4. **Clients → Create client**: typ **Web application**, *Authorized redirect URI*:
   ```
   http://localhost:3000/api/google/callback
   ```
5. Skopírujte `.env.example` ako `.env` a doplňte **Client ID** a **Client secret**:
   ```env
   GOOGLE_CLIENT_ID=...apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=GOCSPX-...
   ```
6. Reštartujte `docker compose up`, v aplikácii kliknite **Prepojiť Google kalendár** a povoľte prístup.

> [!NOTE]
> Aplikácia je v testovacom režime Google: prihlásiť sa môžu len účty zapísané ako *Test users* a prepojenie platí 7 dní (potom stačí kliknúť „Prepojiť znova“).

> [!WARNING]
> Súbor `.env` obsahuje tajný kľúč – nikdy ho nenahrávajte do repozitára (je v `.gitignore`).

## Architektúra

```mermaid
flowchart LR
    U([Používateľ]) -->|http://localhost:5173| F
    subgraph Docker Compose
        F[frontend<br/>React + Vite] -->|/api| B[backend<br/>NestJS]
        B -->|TypeORM| D[(db<br/>PostgreSQL)]
        B -->|GOOGLE_MODE=simulator| S[google-sim<br/>simulátor Google]
    end
    B -->|GOOGLE_MODE=google| G1[Google OAuth + Calendar API]
```

## Ako funguje OAuth 2.0

```mermaid
sequenceDiagram
    actor U as Používateľ
    participant F as Frontend
    participant B as Backend
    participant G as Google

    U->>F: klik „Prepojiť Google kalendár“
    F->>B: GET /api/google/connect
    B-->>F: adresa súhlasnej obrazovky (+ state)
    F->>G: presmerovanie prehliadača
    U->>G: prihlásenie a súhlas s prístupom ku kalendáru
    G->>B: GET /api/google/callback?code=...&state=...
    B->>G: výmena kódu za access + refresh token
    B->>B: uloženie tokenov do google_accounts
    B-->>F: presmerovanie späť (?google=ok)
    U->>F: nová úloha s termínom
    F->>B: POST /api/tasks
    B->>G: POST calendars/primary/events
    G-->>B: ID udalosti
```

## Dátový model

```mermaid
erDiagram
    USERS ||--o{ TASKS : "vlastní"
    USERS ||--o| GOOGLE_ACCOUNTS : "prepojil"
    USERS {
        uuid id PK
        string name
        string email
        string password_hash
    }
    TASKS {
        uuid id PK
        uuid user_id FK
        string title
        text description
        timestamptz due_at
        string google_event_id
        timestamptz created_at
    }
    GOOGLE_ACCOUNTS {
        uuid id PK
        uuid user_id FK
        text access_token
        text refresh_token
        timestamptz expires_at
    }
```

## API

| Metóda | Cesta | Popis |
|---|---|---|
| `POST` | `/api/auth/register` | registrácia (meno, e-mail, heslo ≥ 10 znakov) |
| `POST` | `/api/auth/login` | prihlásenie, vráti JWT token |
| `GET` | `/api/auth/me` | prihlásený používateľ |
| `GET` | `/api/tasks` | úlohy prihláseného používateľa |
| `POST` | `/api/tasks` | nová úloha (a udalosť v kalendári, ak má termín) |
| `DELETE` | `/api/tasks/:id` | zmazanie úlohy aj udalosti v kalendári |
| `GET` | `/api/google/status` | či je Google nastavený a prepojený, režim (`simulator` / `google`) |
| `GET` | `/api/google/connect` | adresa súhlasnej obrazovky Google |
| `GET` | `/api/google/callback` | návrat z Google, výmena kódu za tokeny (pri zamietnutí `?error=access_denied`) |
| `POST` | `/api/tasks/:id/calendar` | opakovaný zápis úlohy do kalendára (len vlastná úloha, bez duplicít) |

## Štruktúra projektu

```
├── backend/src/
│   ├── main.ts        spustenie servera, pripojenie k databáze
│   ├── entities.ts    tabuľky users, tasks, google_accounts
│   ├── auth.ts        registrácia, prihlásenie, overenie JWT
│   ├── tasks.ts       úlohy
│   └── google.ts      OAuth 2.0 a Google Calendar API
├── frontend/src/
│   └── App.tsx        celé používateľské rozhranie
├── google-sim/
│   └── server.mjs     simulátor Google (OAuth 2.0 + Calendar API)
├── tests/
│   └── e2e.mjs        automatizovaný test scenárov (Playwright)
├── docs/screenshots/
├── docker-compose.yml
└── .env.example
```

## Technológie

| Oblasť | Voľba |
|---|---|
| Backend | TypeScript, Node.js 22, NestJS 10 (kompilácia cez SWC) |
| Frontend | React 18, Vite 5 |
| Databáza | PostgreSQL 16, TypeORM |
| Integrácia | Google Calendar API, OAuth 2.0 |
| Prihlásenie | JWT, bcrypt |
| Spustenie | Docker Compose |

## Tím

- Mark Kapchikaev ([@TheXName](https://github.com/TheXName))
- Yan Denysov
- Maksym Tiutiunnyk

---

Projekt do predmetu Softvérové inžinierstvo I · Ekonomická univerzita v Bratislave · 2026
