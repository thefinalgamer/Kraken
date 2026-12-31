/**
 * How long do games really take us? A one-off measurement across the board.
 *
 * Pelzio, 30 December: a 97 hour JRPG paid 138 points while Astro's Playroom,
 * five hours, paid 563. PSN reports real playtime, so before anybody argues
 * about a length bonus this finds the MIDDLE time for every game.
 *
 * CHANGES NO SCORES. It writes the answer to kv under 'playtime_board:*' and
 * the refreshed PSN login, as every job does. Nothing else.
 *
 * NOBODY'S HOURS ARE KEPT OR PRINTED. This repo's logs are public, so the log
 * carries counts only. What is saved is per game, and a game with fewer than
 * MIN_FINISHERS saves a count and no time, because the middle of one person is
 * just that person.
 */
import { getUserPlayedGames, getUserTrophiesForSpecificTitle } from 'psn-api';
import { pathToFileURL } from 'node:url';
import { D1 } from './lib/d1.mjs';
import { PsnClient } from './lib/psn.mjs';

export const MIN_FINISHERS = 3;
/** Skip a game nobody has put this long into. It could not earn a length bonus. */
const MIN_HOURS = 10;
const PAGE = 200;
const LINK = 5; // Sony refuses more than five title ids in one request
const KV_ROWS = 1000;

export function hours(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(iso ?? '');
  if (!m) return 0;
  const [d, h, min, s] = m.slice(1).map((n) => Number(n || 0));
  return d * 24 + h + min / 60 + s / 3600;
}

export function median(list) {
  if (!list.length) return null;
  const a = [...list].sort((x, y) => x - y);
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

const round = (n) => (n == null ? null : Math.round(n * 10) / 10);

/**
 * One row per trophy list: [id, finishers, middle, shortest, longest,
 * platinums, middle to platinum]. Copies of a game that share a trophy list are
 * ADDED TOGETHER per member, because the trophies were earned across both.
 *
 * @param members [{ played: Map(titleId -> hours), done: Set, plat: Set }]
 * @param links   Map(titleId -> np_comm_id)
 */
export function summarise(members, links) {
  const full = new Map();
  const plat = new Map();
  const add = (map, id, h) => map.set(id, [...(map.get(id) ?? []), h]);
  for (const m of members) {
    const mine = new Map();
    for (const [title, h] of m.played) {
      const id = links.get(title);
      if (id && h > 0) mine.set(id, (mine.get(id) ?? 0) + h);
    }
    for (const [id, h] of mine) {
      if (m.done.has(id)) add(full, id, h);
      if (m.plat.has(id)) add(plat, id, h);
    }
  }
  return [...new Set([...full.keys(), ...plat.keys()])].sort().map((id) => {
    const f = full.get(id) ?? [];
    const p = plat.get(id) ?? [];
    const enough = f.length >= MIN_FINISHERS;
    return [id, f.length, enough ? round(median(f)) : null,
      enough ? round(Math.min(...f)) : null, enough ? round(Math.max(...f)) : null,
      p.length, p.length >= MIN_FINISHERS ? round(median(p)) : null];
  });
}

async function main() {
  const env = process.env;
  const deadline = Date.now() + Number(env.PLAYTIME_BUDGET_MINUTES || 320) * 60_000;
  const db = new D1({ accountId: env.CF_ACCOUNT_ID,
    databaseId: env.CF_D1_DATABASE_ID, apiToken: env.CF_API_TOKEN });
  const stored = await db.getState('psn_tokens');
  const psn = new PsnClient({ npsso: env.PSN_NPSSO || undefined,
    refreshToken: stored?.refreshToken,
    onTokens: (state) => db.setState('psn_tokens', state) });
  await psn.authenticate();

  const ask = async (fn, ...args) => {
    for (let attempt = 1; ; attempt++) {
      if (Date.now() > psn.accessTokenExpiresAt - 5 * 60_000) await psn.authenticate();
      await psn.limiter.take();
      try {
        const res = await fn(psn.auth, ...args);
        // Some psn-api calls hand Sony's error back as if it were an answer.
        if (res?.error) throw new Error(res.error.message ?? 'PSN error');
        return res;
      } catch (err) {
        const text = String(err?.message ?? err);
        // Real answers, not hiccups. Asking again only spends Sony's budget.
        if (/access control|not permitted|not found|bad request/i.test(text) || attempt >= 4) throw err;
        if (/expired|invalid.*token|unauthor/i.test(text)) await psn.authenticate();
        else await new Promise((r) => setTimeout(r, (/rate|too many|429/i.test(text) ? 60_000 : 3_000) * attempt));
      }
    }
  };

  const people = await db.query(
    `SELECT psn_account_id AS id FROM members
      WHERE verified_at IS NOT NULL AND last_update_at IS NOT NULL ORDER BY projects DESC`);
  const members = [];
  let blocked = 0;
  let late = 0;
  for (const { id } of people) {
    if (Date.now() > deadline) { late++; continue; }
    const m = { id, played: new Map(), done: new Set(), plat: new Set() };
    try {
      for (let offset = 0; ;) {
        const page = await ask(getUserPlayedGames, id, { limit: PAGE, offset });
        const titles = page?.titles ?? [];
        for (const t of titles) {
          const h = hours(t.playDuration);
          if (t.titleId && h > 0) m.played.set(t.titleId, h);
        }
        offset += titles.length;
        if (!titles.length || offset >= (page?.totalItemCount ?? Infinity)) break;
      }
    } catch {
      blocked++;
      continue;
    }
    const rows = await db.query(
      `SELECT np_comm_id AS id, progress, earned_platinum AS plat FROM member_games
        WHERE psn_account_id = ? AND (progress = 100 OR earned_platinum > 0)`, [id]);
    for (const r of rows) {
      if (r.progress === 100) m.done.add(r.id);
      if (r.plat > 0) m.plat.add(r.id);
    }
    members.push(m);
    if (members.length % 10 === 0) console.log(`${members.length} of ${people.length} members read`);
  }
  console.log(`${members.length} members read, ${blocked} could not be read`);

  const longest = new Map();
  for (const m of members) for (const [t, h] of m.played) longest.set(t, Math.max(h, longest.get(t) ?? 0));
  const todo = new Set([...longest].filter(([, h]) => h >= MIN_HOURS).map(([t]) => t));
  const wanted = todo.size;
  const links = new Map();
  let collections = 0;
  const link = async (m, ids) => {
    const res = await ask(getUserTrophiesForSpecificTitle, m.id, { npTitleIds: ids.join(',') });
    for (const t of res?.titles ?? []) {
      const lists = t.trophyTitles ?? [];
      if (!lists.length) continue; // this member never synced it; the next one may have
      todo.delete(t.npTitleId);
      // One download, several trophy lists: no telling which one the hours went on.
      if (lists.length > 1) collections++;
      else links.set(t.npTitleId, lists[0].npCommunicationId);
    }
  };
  // Members run biggest library first, which packs the batches of five. A title
  // is offered to at most three owners, or a game nobody synced is asked forever.
  const tries = new Map();
  for (const m of members) {
    const mine = [...m.played.keys()].filter((t) => todo.has(t) && (tries.get(t) ?? 0) < 3);
    for (let i = 0; i < mine.length && Date.now() < deadline; i += LINK) {
      const ids = mine.slice(i, i + LINK);
      for (const t of ids) tries.set(t, (tries.get(t) ?? 0) + 1);
      try {
        await link(m, ids);
      } catch {
        // One dead id fails all five, so ask for them singly.
        for (const t of ids) await link(m, [t]).catch(() => {});
      }
    }
  }
  console.log(`${links.size} of ${wanted} titles matched to a trophy list, ${collections} collections skipped`);

  const rows = summarise(members, links);
  const parts = Math.ceil(rows.length / KV_ROWS);
  for (let i = 0; i < parts; i++) {
    await db.setState(`playtime_board:${i}`, rows.slice(i * KV_ROWS, (i + 1) * KV_ROWS));
  }
  await db.setState('playtime_board:meta', { at: Date.now(), parts, games: rows.length,
    timed: rows.filter((r) => r[2] != null).length, members: members.length, blocked, late,
    wanted, linked: links.size, collections, outOfTime: Date.now() > deadline });
  console.log(`Saved ${rows.length} games. Tell Claude it has finished.`);
  if (!members.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
