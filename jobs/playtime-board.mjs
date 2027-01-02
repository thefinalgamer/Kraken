/**
 * How long do games really take us? A one-off measurement across the board.
 *
 * Pelzio, 30 December: a 97 hour JRPG paid 138 points while Astro's Playroom,
 * five hours, paid 563. PSN reports real playtime, so before anybody argues
 * about a length bonus this finds the MIDDLE time for every game.
 *
 * CHANGES NO SCORES. It writes the answer to kv under 'playtime_clean:*' and
 * the refreshed PSN login, as every job does. Nothing else. The first run, which
 * counted everybody's total hours, stays under 'playtime_board:*' to compare.
 *
 * ONLY PEOPLE WHO STOPPED ARE TIMED. PSN gives total hours, so somebody who
 * finished FIFA 15 and played another 600 hours of matches looked like a 600
 * hour finish. If the day they last played is the day of their last trophy, the
 * total IS the time it took. Everybody else is counted and not timed.
 *
 * MAIN GAME AND DLC ARE TIMED APART. The main game is timed on people with no
 * DLC trophies at all, the whole game on people at 100%. The gap is the DLC.
 *
 * NOBODY'S HOURS ARE KEPT OR PRINTED. This repo's logs are public, so the log
 * carries counts only. What is saved is per game and never says whose it is.
 *
 * TWO FINISHERS START A GAME OFF, THREE SETTLE IT (Martin, 1 January 2027:
 * "yeah 2, and then 3 for middle ground ... the lowest of the 2"). One saves a
 * count and no time, so nobody sets the price of a game on their own.
 */
import { getUserPlayedGames, getUserTrophiesForSpecificTitle } from 'psn-api';
import { pathToFileURL } from 'node:url';
import { D1 } from './lib/d1.mjs';
import { PsnClient } from './lib/psn.mjs';
import { searchKey } from '../shared/search.mjs';

/** Enough for a starting time. */
export const MIN_START = 2;
/** Enough for a real middle. */
export const MIN_FINISHERS = 3;
/** Skip a game nobody has put this long into. It could not earn a length bonus. */
const MIN_HOURS = 10;
const PAGE = 200;
const LINK = 5; // Sony refuses more than five title ids in one request
const KV_ROWS = 1000;
/** Last played and last trophy this close together means they stopped there. */
export const STOPPED_WITHIN = 48 * 60 * 60_000;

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

/** The time a game goes by: the lower of two, the middle of three or more. */
export const gameTime = (list) => (list.length < MIN_FINISHERS ? Math.min(...list) : median(list));

/**
 * What a member has finished in one game, from their member_games row.
 *
 * No platinum (Apex Legends) means the main game is done when every main game
 * trophy is. `dlc` is the game's { total, ids } when it has DLC, else undefined.
 */
export function finish(row, dlc) {
  const full = row.progress === 100;
  if (!dlc) return { main: full, full, last: row.last ?? null };
  let earned = [];
  try { earned = JSON.parse(row.ids ?? '[]') ?? []; } catch { /* unreadable: nothing earned */ }
  const extra = earned.filter((id) => dlc.ids.has(Number(id))).length;
  const mainDone = row.plat > 0 || earned.length - extra >= dlc.total - dlc.ids.size;
  // Hours spent on DLC cannot be taken back out, so one DLC trophy rules them out.
  return { main: mainDone && extra === 0, full, last: row.last ?? null };
}

/**
 * One row per trophy list: [id, main finishers timed, middle, shortest, longest,
 * 100% finishers timed, middle, shortest, longest, left out for playing on,
 * left out for having no trophy date, rough main, rough 100%]. The rough ones are
 * the SHORTEST time among people who were left out, for a game where nobody
 * stopped (Sea of Thieves): playing on only ever adds hours, so the shortest is
 * the nearest to the truth. Copies of a game that share a trophy list
 * are ADDED TOGETHER per member, because the trophies were earned across both.
 *
 * @param members [{ played: Map(titleId -> { h, last }), finished: Map(np_comm_id -> finish()) }]
 * @param links   Map(titleId -> np_comm_id)
 */
export function summarise(members, links) {
  const games = new Map();
  for (const m of members) {
    const mine = new Map();
    for (const [title, { h, last }] of m.played) {
      const id = links.get(title);
      if (!id || !(h > 0)) continue;
      const sum = mine.get(id) ?? { h: 0, last: 0 };
      mine.set(id, { h: sum.h + h, last: Math.max(sum.last, last || 0) });
    }
    for (const [id, { h, last }] of mine) {
      const f = m.finished.get(id);
      if (!f || !(f.main || f.full)) continue;
      const g = games.get(id) ?? { main: [], full: [], playedOn: 0, noDate: 0, roughMain: [], roughFull: [] };
      games.set(id, g);
      const leaveOut = () => {
        if (f.main) g.roughMain.push(h);
        if (f.full) g.roughFull.push(h);
      };
      if (!f.last || !last) { g.noDate++; leaveOut(); continue; }
      // Both ways round: last played long BEFORE the last trophy means the hours
      // are on a copy we could not match, so the total is missing some.
      if (Math.abs(last - f.last) > STOPPED_WITHIN) {
        g.playedOn++;
        if (last > f.last) leaveOut();
        continue;
      }
      if (f.main) g.main.push(h);
      if (f.full) g.full.push(h);
    }
  }
  const times = (list) => (list.length >= MIN_START
    ? [list.length, round(gameTime(list)), round(Math.min(...list)), round(Math.max(...list))]
    : [list.length, null, null, null]);
  const least = (list) => (list.length >= MIN_START ? round(Math.min(...list)) : null);
  return [...games].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, g]) =>
    [id, ...times(g.main), ...times(g.full), g.playedOn, g.noDate,
      least(g.roughMain), least(g.roughFull)]);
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
  // Which trophies are DLC, for the games that have any.
  const dlc = new Map();
  for (const r of await db.query(
    `SELECT np_comm_id AS id, COUNT(*) AS total,
            json_group_array(CASE WHEN group_id <> 'default' THEN trophy_id END) AS ids
       FROM trophies
      WHERE np_comm_id IN (SELECT np_comm_id FROM trophies WHERE group_id <> 'default')
      GROUP BY np_comm_id`)) {
    dlc.set(r.id, { total: r.total, ids: new Set(JSON.parse(r.ids).filter((n) => n != null)) });
  }
  console.log(`${dlc.size} games have DLC`);

  const names = new Map(); // titleId -> what PSN calls it
  const members = [];
  let blocked = 0;
  let late = 0;
  for (const { id } of people) {
    if (Date.now() > deadline) { late++; continue; }
    const m = { id, played: new Map(), finished: new Map() };
    try {
      for (let offset = 0; ;) {
        const page = await ask(getUserPlayedGames, id, { limit: PAGE, offset });
        const titles = page?.titles ?? [];
        for (const t of titles) {
          const h = hours(t.playDuration);
          if (t.titleId && t.name) names.set(t.titleId, t.name);
          if (t.titleId && h > 0) m.played.set(t.titleId, { h, last: Date.parse(t.lastPlayedDateTime) || 0 });
        }
        offset += titles.length;
        if (!titles.length || offset >= (page?.totalItemCount ?? Infinity)) break;
      }
    } catch {
      blocked++;
      continue;
    }
    const rows = await db.query(
      `SELECT mg.np_comm_id AS id, mg.progress, mg.earned_platinum AS plat,
              mg.earned_ids AS ids, mg.last_earned_at AS last
         FROM member_games mg JOIN games g ON g.np_comm_id = mg.np_comm_id
        WHERE mg.psn_account_id = ? AND g.max_points > 0
          AND (mg.progress = 100 OR mg.earned_platinum > 0 OR g.has_platinum = 0)`, [id]);
    for (const r of rows) m.finished.set(r.id, finish(r, dlc.get(r.id)));
    members.push(m);
    if (members.length % 10 === 0) console.log(`${members.length} of ${people.length} members read`);
  }
  console.log(`${members.length} members read, ${blocked} could not be read`);

  const longest = new Map();
  for (const m of members) for (const [t, { h }] of m.played) longest.set(t, Math.max(h, longest.get(t) ?? 0));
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
    await db.setState(`playtime_clean:${i}`, rows.slice(i * KV_ROWS, (i + 1) * KV_ROWS));
  }
  await db.setState('playtime_clean:meta', { at: Date.now(), parts, games: rows.length,
    timed: rows.filter((r) => r[2] != null || r[6] != null).length,
    settled: rows.filter((r) => Math.max(r[1], r[5]) >= MIN_FINISHERS).length,
    playedOn: rows.reduce((n, r) => n + r[9], 0), noDate: rows.reduce((n, r) => n + r[10], 0), members: members.length, blocked, late,
    // Long games with no trophy list to hang a time on. Saved by name so the
    // rescore does not read "not in the answer" as "quick". See lib/times.mjs.
    unlinked: [...new Set([...longest].filter(([t, h]) => h >= MIN_HOURS && !links.has(t))
      .map(([t]) => searchKey(names.get(t) ?? '')).filter(Boolean))],
    wanted, linked: links.size, collections, outOfTime: Date.now() > deadline });
  console.log(`Saved ${rows.length} games. Tell Claude it has finished.`);
  if (!members.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
