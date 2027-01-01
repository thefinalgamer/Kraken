/**
 * Rate-limited PlayStation Network client.
 *
 * Sony has no public trophy API. Everyone — PSNProfiles, PSN100, every trophy
 * bot — reads the same private endpoints the PlayStation website uses, via an
 * NPSSO cookie taken from a logged-in browser session. The refresh token that
 * comes from it lasts roughly two months, after which a human must paste in a
 * fresh NPSSO. That is the one chore in this system that cannot be automated.
 *
 * Pacing: the community-accepted safe ceiling is 300 requests / 15 minutes.
 * The original bot ran at roughly 420/15min (280 games in 10 minutes), which
 * worked but sat above that line. We pace at 280/15min, so a 280-game first
 * scan lands around 14 minutes instead of 10. Repeat updates are unaffected —
 * they only touch games whose trophy count actually moved.
 */

import {
  exchangeNpssoForAccessCode,
  exchangeAccessCodeForAuthTokens,
  exchangeRefreshTokenForAuthTokens,
  getUserTitles,
  getTitleTrophies,
  getUserTrophiesEarnedForTitle,
  getUserTrophyProfileSummary,
  getProfileFromUserName,
  makeUniversalSearch,
} from 'psn-api';
/**
 * The trophy-group endpoint, imported by NAMESPACE rather than by name.
 *
 * A named import of something the installed version of psn-api does not export
 * is a MODULE-LOAD failure: not "groups do not work", but every job that
 * imports this file refusing to start, including the scan. Group names are a
 * heading on a web page. They do not get to take the bot down, so the export is
 * looked up at call time and its absence is an empty answer.
 */
import * as psnApi from 'psn-api';

const WINDOW_MS = 15 * 60 * 1000;

/**
 * Requests per 15 minutes.
 *
 * 280 was the community library's self-imposed default and it turned out to be
 * far too cautious: the original Nahasis bot scanned 280 games in 10 minutes,
 * which at two calls a game is roughly 840 per 15 minutes, sustained for years
 * without trouble. 600 sits comfortably below that while being more than twice
 * as fast as where this started.
 *
 * Override with PSN_RATE_LIMIT if Sony ever starts pushing back — the client
 * already backs off hard on a 429, so the failure mode is slowness, not a ban.
 */
const MAX_IN_WINDOW = Number(process.env.PSN_RATE_LIMIT) || 600;

export class RateLimiter {
  constructor(max = MAX_IN_WINDOW, windowMs = WINDOW_MS) {
    this.max = max;
    this.windowMs = windowMs;
    this.hits = [];
    /**
     * Optional wall-clock stop, in ms since epoch. Null for every caller that
     * does not set it, which is all of them except the rarity sweep.
     *
     * A job that budgets its own time by checking the clock BETWEEN calls can
     * overrun by a whole rate-limit window, because the sleep below happens
     * INSIDE the call. The first rarity sweep ran 165 minutes against a 155
     * minute budget for exactly that reason, and its header comment claimed the
     * stop "guarantees" it is clear of the 03:00 rescore. It did not.
     *
     * With this set, a wait that would cross the deadline throws instead of
     * sleeping through it, so the job stops at the time it said it would.
     */
    this.deadlineAt = null;
  }

  async take() {
    for (;;) {
      const now = Date.now();
      this.hits = this.hits.filter((t) => now - t < this.windowMs);
      if (this.hits.length < this.max) {
        this.hits.push(now);
        return;
      }
      const waitMs = this.windowMs - (now - this.hits[0]) + 50;
      if (this.deadlineAt !== null && now + waitMs > this.deadlineAt) {
        throw new PsnBudgetError(
          `Rate-limit wait of ${Math.round(waitMs / 1000)}s would cross the time budget.`,
        );
      }
      await sleep(waitMs);
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * PSN splits its trophy endpoints across two "services". PS5 titles live on the
 * newer one and must send NO npServiceName; everything older (PS3, PS4, Vita)
 * must send "trophy". Sending the raw value from the title object doesn't work —
 * PS5 titles report "trophy2", which these endpoints reject.
 */
const serviceNameFor = (platform = '') =>
  String(platform).includes('PS5') ? undefined : 'trophy';

export class PsnClient {
  /**
   * @param {object} opts
   * @param {string} [opts.npsso]        - fresh NPSSO cookie (first run / re-auth)
   * @param {string} [opts.refreshToken] - stored refresh token (normal path)
   * @param {(state:object)=>Promise<void>} [opts.onTokens] - persist new tokens
   */
  constructor(opts = {}) {
    this.npsso = opts.npsso;
    this.refreshToken = opts.refreshToken;
    this.onTokens = opts.onTokens || (async () => {});
    this.auth = null;
    this.limiter = new RateLimiter();
    this.requestCount = 0;
  }

  /**
   * Saved login first, then the NPSSO.
   *
   * SONY SAYING NO IS NOT AN EXCEPTION. psn-api never checks the reply, so a
   * refused login comes back as a normal object with every field undefined. On
   * 1 January 2027 that blank was saved over the real login, the NPSSO was never
   * tried, and no member could update for eight hours. So a login only counts
   * with an access token in it, and nothing is saved until one does.
   */
  async authenticate() {
    let auth = null;
    let refused = null;
    const attempt = async (login) => {
      try {
        const res = await login();
        if (res?.accessToken) auth = res;
        else refused = new Error('Sony refused the login.');
      } catch (err) {
        refused = err;
      }
    };

    if (this.refreshToken) {
      await attempt(() => exchangeRefreshTokenForAuthTokens(this.refreshToken));
    }
    if (!auth && this.npsso) {
      if (this.refreshToken) console.log('Saved PSN login refused, trying the NPSSO');
      await attempt(async () =>
        exchangeAccessCodeForAuthTokens(await exchangeNpssoForAccessCode(this.npsso)));
    }
    if (!auth) {
      if (!refused) throw new PsnAuthError('No NPSSO and no refresh token available.');
      throw new PsnAuthError(
        'PSN would not sign the bot in. A human needs to paste a fresh NPSSO into ' +
          'the PSN_NPSSO secret, see SETUP.md step 5.',
        { cause: refused },
      );
    }
    this.auth = auth;

    // No new refresh token means the saved one still stands, so leave it alone.
    if (auth.refreshToken) {
      const expiresAt = Date.now() + (Number(auth.refreshTokenExpiresIn) || 0) * 1000;
      await this.onTokens({
        refreshToken: auth.refreshToken,
        refreshTokenExpiresAt: expiresAt,
      });
      this.refreshToken = auth.refreshToken;
      this.refreshTokenExpiresAt = expiresAt;
    }

    // The ACCESS token is the short-lived one — about an hour. That never
    // mattered while every scan finished in minutes, but a member with 15,000
    // games takes six hours, and the token died at the sixty-minute mark
    // taking the whole run with it. Track it so we can refresh before it goes.
    this.accessTokenExpiresAt =
      Date.now() + (this.auth.expiresIn ?? 3600) * 1000;
    return this.auth;
  }

  /** Days until a human has to intervene. The bot warns in Discord at <= 3. */
  daysUntilReauth() {
    if (!this.refreshTokenExpiresAt) return null;
    return Math.floor((this.refreshTokenExpiresAt - Date.now()) / 86_400_000);
  }

  /** True when the access token is gone, or close enough that it will be. */
  #accessTokenStale() {
    if (!this.accessTokenExpiresAt) return false;
    return Date.now() > this.accessTokenExpiresAt - 5 * 60_000; // 5 min of slack
  }

  /** Every PSN call funnels through here: paced, retried, and counted. */
  async #call(fn, ...args) {
    const MAX_ATTEMPTS = 5;
    for (let attempt = 1; ; attempt++) {
      // Renew BEFORE it expires rather than after. On a long scan the
      // alternative is one guaranteed failure per hour, and the retry below
      // only papers over it.
      if (this.#accessTokenStale()) {
        console.log('PSN access token near expiry — renewing mid-scan');
        await this.authenticate();
      }

      await this.limiter.take();
      this.requestCount++;
      try {
        return await fn(this.auth, ...args);
      } catch (err) {
        const status = err?.response?.status ?? err?.status;

        // Private profile / not permitted — a real answer, not a failure to retry.
        if (status === 403 || status === 404) throw new PsnPrivateError(status);

        // psn-api throws "Expired token" as a plain Error with no HTTP status
        // attached, so a status check alone never catches it — which is how a
        // six-hour scan died at 2,350 games with a stack trace instead of a
        // retry. Match the message too.
        const expired = /expired|invalid.*token|unauthor/i.test(String(err?.message ?? ''));

        if ((status === 401 || expired) && attempt <= 2) {
          console.log(`Re-authenticating with PSN (${err?.message ?? status})`);
          await this.authenticate();
          continue;
        }
        if (attempt >= MAX_ATTEMPTS) throw err;

        // 429 and 5xx: back off hard. Better a slow refresh than a throttled account.
        const backoff = status === 429 ? 60_000 * attempt : 2_000 * 2 ** attempt;
        await sleep(backoff);
      }
    }
  }

  // ---------------------------------------------------------------- lookups --

  /** Resolve a PSN online ID to the stable numeric account id. */
  async findAccount(onlineId) {
    const search = await this.#call(makeUniversalSearch, onlineId, 'SocialAllAccounts');
    const hit = search?.domainResponses?.[0]?.results?.find(
      (r) => r.socialMetadata?.onlineId?.toLowerCase() === onlineId.toLowerCase(),
    );
    if (!hit) return null;
    const meta = hit.socialMetadata;
    return {
      accountId: meta.accountId,
      onlineId: meta.onlineId,
      avatarUrl: meta.avatarUrl,
    };
  }

  async profile(onlineId) {
    return this.#call(getProfileFromUserName, onlineId);
  }

  /** Overall trophy counts and level. One call — the cheap per-member signal. */
  async summary(accountId) {
    return this.#call(getUserTrophyProfileSummary, accountId);
  }

  /**
   * A member's played games with per-game progress. Paginated at 800.
   * This is the change-detection layer: if earnedTrophies here hasn't moved
   * since last time, that game needs no deep scan at all.
   */
  async titles(accountId) {
    const all = [];
    let offset = 0;
    for (;;) {
      const page = await this.#call(getUserTitles, accountId, { limit: 800, offset });
      const batch = page?.trophyTitles ?? [];
      all.push(...batch);
      const total = page?.totalItemCount ?? all.length;
      if (!batch.length || all.length >= total) break;
      offset += batch.length;
    }
    return all;
  }

  /**
   * A game's trophy definitions plus WORLDWIDE earn rates.
   * Identical for every member, so this is cached globally and fetched once
   * per game rather than once per member per game.
   *
   * groupId defaults to "all", which is what every caller wants and what this
   * method always hardcoded. It is a parameter now because "all" turns out not
   * to mean all: Warhawk is a PS3 title whose three operation packs do not come
   * back that way, and the only way to see them is to name the pack. See
   * nameByPack() in jobs/names.mjs.
   */
  async titleTrophies(npCommunicationId, platform, groupId = 'all') {
    const res = await this.#call(
      getTitleTrophies,
      npCommunicationId,
      groupId,
      { npServiceName: serviceNameFor(platform) },
    );
    return res?.trophies ?? [];
  }

  /**
   * A game's trophy GROUPS — the base game and each DLC pack, with the names
   * the console shows: "Expansion Pack 4", not "Pack 4".
   *
   * The group ID of every trophy already rides along on titleTrophies(), so
   * SPLITTING a game into packs costs nothing. This call exists only to learn
   * what the packs are CALLED, which is why it is worth running solely for
   * games whose trophies span more than one group — a few dozen out of five
   * hundred here, not five hundred out of five hundred.
   *
   * Returns [] rather than throwing when the endpoint is missing from this
   * version of psn-api. A game then shows "Pack 1" instead of its real name,
   * which is the difference between a slightly worse heading and no headings.
   */
  async titleTrophyGroups(npCommunicationId, platform) {
    const fn = psnApi.getTitleTrophyGroups;
    if (typeof fn !== 'function') return [];
    const res = await this.#call(fn, npCommunicationId, {
      npServiceName: serviceNameFor(platform),
    });
    return res?.trophyGroups ?? [];
  }

  /** Which trophies in a game this specific member has earned. */
  async earnedForTitle(accountId, npCommunicationId, platform) {
    const res = await this.#call(
      getUserTrophiesEarnedForTitle,
      accountId,
      npCommunicationId,
      'all',
      { npServiceName: serviceNameFor(platform) },
    );
    return res?.trophies ?? [];
  }
}

/**
 * The rate limiter would have had to sleep past a caller's deadline.
 *
 * Not a failure of the request — the request was never made. A job that sets
 * `limiter.deadlineAt` should catch this and stop cleanly rather than counting
 * it against the game it happened to be holding.
 */
export class PsnBudgetError extends Error {
  constructor(message, opts) {
    super(message, opts);
    this.name = 'PsnBudgetError';
  }
}

export class PsnAuthError extends Error {
  constructor(message, opts) {
    super(message, opts);
    this.name = 'PsnAuthError';
  }
}

export class PsnPrivateError extends Error {
  constructor(status) {
    super(
      'This PSN profile is not readable. The member needs to set ' +
        'Settings → Users and Accounts → Privacy → Trophies to "Anyone".',
    );
    this.name = 'PsnPrivateError';
    this.status = status;
  }
}
