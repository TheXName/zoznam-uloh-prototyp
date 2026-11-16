import { BadRequestException, Controller, Get, Injectable, Query, Res, UseGuards } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { Repository } from 'typeorm';
import { AuthGuard, UserId } from './auth';
import { GoogleAccount, Task, User } from './entities';

/*
 * Prepojenie s Google Calendar cez OAuth 2.0:
 *  1. /api/google/connect  -> adresa súhlasnej obrazovky Google
 *  2. používateľ povolí prístup, Google ho vráti na /api/google/callback?code=...
 *  3. kód vymeníme za access token + refresh token a uložíme ich do databázy
 *  4. s tokenom zapisujeme úlohy ako udalosti do kalendára používateľa
 */
/*
 * GOOGLE_MODE=simulator – externý systém Google nahrádza služba google-sim (docker compose),
 * GOOGLE_MODE=google    – skutočné adresy Google (treba GOOGLE_CLIENT_ID a GOOGLE_CLIENT_SECRET).
 * Ak GOOGLE_MODE nie je nastavený, použije sa simulátor vtedy, keď chýbajú kľúče Google.
 */
const HAS_KEYS = !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;
export const GOOGLE_MODE = (process.env.GOOGLE_MODE || (HAS_KEYS ? 'google' : 'simulator')) as 'google' | 'simulator';
const SIM_URL = process.env.GOOGLE_SIM_URL ?? 'http://localhost:4000';               // adresa pre backend
const SIM_PUBLIC_URL = process.env.GOOGLE_SIM_PUBLIC_URL ?? 'http://localhost:4000'; // adresa pre prehliadač
const SIM = GOOGLE_MODE === 'simulator';

const AUTH_URL = SIM ? `${SIM_PUBLIC_URL}/auth` : 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = SIM ? `${SIM_URL}/token` : 'https://oauth2.googleapis.com/token';
const CALENDAR_URL = SIM
  ? `${SIM_URL}/calendar/v3/calendars/primary/events`
  : 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
export const CALENDAR_VIEW_URL = SIM ? SIM_PUBLIC_URL : 'https://calendar.google.com';

const CLIENT_ID = SIM ? 'zoznam-uloh-simulator' : (process.env.GOOGLE_CLIENT_ID ?? '');
const CLIENT_SECRET = SIM ? 'simulator' : (process.env.GOOGLE_CLIENT_SECRET ?? '');

/** Chyba Calendar API zrozumiteľná pre používateľa */
export class CalendarError extends Error {}
const REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI ?? 'http://localhost:3000/api/google/callback';
const FRONTEND_URL = process.env.FRONTEND_URL ?? 'http://localhost:5173';

@Injectable()
export class GoogleService {
  constructor(@InjectRepository(GoogleAccount) private accounts: Repository<GoogleAccount>) {}

  /** Požiadavka na Google o token (prvý raz z kódu, neskôr obnovenie cez refresh token) */
  private async requestToken(params: Record<string, string>) {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params }),
    });
    if (!res.ok) throw new Error(`Google token: ${await res.text()}`);
    return (await res.json()) as { access_token: string; refresh_token?: string; expires_in: number };
  }

  async saveTokens(userId: string, code: string) {
    const t = await this.requestToken({ code, redirect_uri: REDIRECT_URI, grant_type: 'authorization_code' });
    await this.accounts.delete({ user: { id: userId } });
    await this.accounts.save({
      user: { id: userId } as User,
      accessToken: t.access_token,
      refreshToken: t.refresh_token ?? null,
      expiresAt: new Date(Date.now() + t.expires_in * 1000),
    });
  }

  /** Platný access token používateľa, alebo null ak Google nemá prepojený */
  private async accessToken(userId: string) {
    const acc = await this.accounts.findOneBy({ user: { id: userId } });
    if (!acc) return null;
    if (acc.expiresAt.getTime() < Date.now() + 60_000 && acc.refreshToken) {
      const t = await this.requestToken({ refresh_token: acc.refreshToken, grant_type: 'refresh_token' });
      acc.accessToken = t.access_token;
      acc.expiresAt = new Date(Date.now() + t.expires_in * 1000);
      await this.accounts.save(acc);
    }
    return acc.accessToken;
  }

  isConnected(userId: string) {
    return this.accounts.existsBy({ user: { id: userId } });
  }

  /**
   * Zapíše úlohu do kalendára ako 1-hodinovú udalosť (Flow „Udalosť kalendára“) a vráti ID udalosti
   * (Flow „Výsledok zápisu“). ID udalosti je odvodené z ID úlohy, takže opakovaný zápis tej istej úlohy
   * (napr. keď sa stratila odpoveď) nevytvorí druhú udalosť – kalendár odpovie 409 a použije sa existujúce ID.
   */
  async createEvent(userId: string, task: Task): Promise<string | null> {
    if (!task.dueAt) return null;
    let token: string | null;
    try {
      token = await this.accessToken(userId);
    } catch {
      throw new CalendarError('kalendárová služba je dočasne nedostupná');
    }
    if (!token) return null;
    const eventId = task.id.replace(/-/g, ''); // povolené znaky ID udalosti v Google: 0-9 a a-v
    let res: globalThis.Response;
    try {
      res = await fetch(CALENDAR_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: eventId,
          summary: task.title,
          description: task.description,
          start: { dateTime: task.dueAt.toISOString() },
          end: { dateTime: new Date(task.dueAt.getTime() + 3600_000).toISOString() },
        }),
      });
    } catch {
      throw new CalendarError('kalendárová služba je dočasne nedostupná');
    }
    if (res.status === 409) return eventId; // udalosť už existuje
    if (res.status >= 500) throw new CalendarError('kalendárová služba je dočasne nedostupná');
    if (res.status === 401 || res.status === 403) throw new CalendarError('prístup ku kalendáru bol odvolaný – prepojte kalendár znova');
    if (!res.ok) throw new CalendarError(`kalendár odmietol udalosť (${res.status})`);
    return ((await res.json()) as { id: string }).id;
  }

  async deleteEvent(userId: string, eventId: string) {
    const token = await this.accessToken(userId);
    if (token) await fetch(`${CALENDAR_URL}/${eventId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  }
}

@Controller('google')
export class GoogleController {
  constructor(private google: GoogleService, private jwt: JwtService) {}

  @Get('status')
  @UseGuards(AuthGuard)
  async status(@UserId() userId: string) {
    return {
      configured: !!CLIENT_ID && !!CLIENT_SECRET,
      connected: await this.google.isConnected(userId),
      mode: GOOGLE_MODE,
      calendarUrl: CALENDAR_VIEW_URL,
    };
  }

  @Get('connect')
  @UseGuards(AuthGuard)
  connect(@UserId() userId: string) {
    if (!CLIENT_ID || !CLIENT_SECRET) throw new BadRequestException('Chýba GOOGLE_CLIENT_ID alebo GOOGLE_CLIENT_SECRET v súbore .env');
    // state = podpísané ID používateľa, aby sme ho v callbacku spoznali
    const state = this.jwt.sign({ sub: userId }, { expiresIn: '10m' });
    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/calendar.events',
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return { url: `${AUTH_URL}?${params}` };
  }

  /** Sem Google vráti používateľa po udelení súhlasu */
  @Get('callback')
  async callback(@Query('code') code: string, @Query('state') state: string, @Query('error') error: string, @Res() res: Response) {
    // používateľ súhlas zamietol (UC.13 E1) – prepojenie ani tokeny sa nevytvoria
    if (error) return res.redirect(`${FRONTEND_URL}/?google=zamietnute`);
    try {
      await this.google.saveTokens(this.jwt.verify(state).sub, code);
      res.redirect(`${FRONTEND_URL}/?google=ok`);
    } catch (e) {
      console.error('Prepojenie s Google zlyhalo:', e);
      res.redirect(`${FRONTEND_URL}/?google=chyba`);
    }
  }
}
