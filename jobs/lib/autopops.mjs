/**
 * Find every auto pop. The rule is in shared/autopop.mjs, and what it costs is in
 * shared/times.mjs (`unpaidBoostSql`) and ./times.mjs (`unpaidBoosts`).
 *
 * It fills `auto_pops` (migration 050). A full run also saves a list in kv under
 * 'autopop_report': who popped what, and everybody's place before and after.
 *
 * Dates have to be asked for again because most libraries were scanned before the
 * board kept them. One PSN call per version, and a second only when there is a burst
 * worth explaining. It picks up where it left off, so it can be stopped at any time.
 *
 * One member at the end of their own /update, or everybody from Admin -> backfill-names,
 * which already has a PSN login and does nothing once everything has been looked at.
 */
import { D1 } from './d1.mjs';
import { PsnPrivateError } from './psn.mjs';
import { AUTO_POP, autoPopped, blocked, bursts } from '../../shared/autopop.mjs';
import { TIME_BOOST, isTimed, shareBoost, timeBoost, versionHours } from '../../shared/times.mjs';

export const REPORT_KEY = 'autopop_report';

const parse = (raw) => {
  try { const v = JSON.parse(raw ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
};

/** Every row of `sql(ids)` for a long list of ids, a statement's worth at a time. */
async function forIds(db, ids, sql) {
  const rows = [];
  const per = D1.chunkSize(1);
  for (let i = 0; i < ids.length; i += per) {
    const part = ids.slice(i, i + per);
    rows.push(...await db.query(sql(part.map(() => '?').join(',')), part));
  }
  return rows;
}

async function loadGames(db) {
  return (await db.query(
    `SELECT np_comm_id, title, title_search, platform, trophy_count, boost,
            time_hours, time_typed, time_idle
       FROM games WHERE max_points > 0 AND points_locked = 0`,
  )).filter((g) => isTimed(g.platform));
}

/** Map(name -> its versions) for games on two lists or more where a version pays a boost. */
export function versionGroups(games, hours) {
  const groups = new Map();
  for (const g of games) {
    if (g.title_search) groups.set(g.title_search, [...(groups.get(g.title_search) ?? []), g]);
  }
  for (const [name, list] of groups) {
    const pays = list.some((g) => (hours.get(g.np_comm_id)?.hours ?? 0) >= TIME_BOOST.from);
    if (list.length < 2 || !pays) groups.delete(name);
  }
  return groups;
}

/**
 * @param getPsn  called only when there is something to ask, so a finished job never logs in
 * @returns null before migration 050, else { looked, left, failed, found }
 */
export async function findAutoPops(db, getPsn, { account = null, deadline = Infinity, log = console.log } = {}) {
  let seen;
  try {
    seen = account === null
      ? await db.query('SELECT psn_account_id, np_comm_id, earned FROM auto_pops')
      : await db.query('SELECT psn_account_id, np_comm_id, earned FROM auto_pops WHERE psn_account_id = ?', [account]);
  } catch (err) {
    if (/no such table/i.test(String(err?.message ?? err))) return null;
    throw err;
  }
  const done = new Map(seen.map((r) => [`${r.psn_account_id} ${r.np_comm_id}`, Number(r.earned)]));

  const games = await loadGames(db);
  const hours = versionHours(games);
  const groups = versionGroups(games, hours);
  const nameOf = new Map();
  for (const [name, list] of groups) for (const g of list) nameOf.set(g.np_comm_id, { name, g });
  const ids = [...nameOf.keys()];

  const owned = await forIds(db, ids, (q) =>
    `SELECT psn_account_id, np_comm_id, earned_total FROM member_games
      WHERE np_comm_id IN (${q}) AND earned_total >= ${AUTO_POP.atLeast}${
        account === null ? '' : ` AND psn_account_id = ${D1.lit(account)}`}`);
  const sets = new Map();
  for (const r of owned) {
    const key = `${r.psn_account_id} ${nameOf.get(r.np_comm_id).name}`;
    sets.set(key, [...(sets.get(key) ?? []), r]);
  }
  const todo = [];
  for (const rows of sets.values()) {
    if (rows.length < 2) continue;
    for (const r of rows) {
      if ((hours.get(r.np_comm_id)?.hours ?? 0) < TIME_BOOST.from) continue;
      if (done.get(`${r.psn_account_id} ${r.np_comm_id}`) === Number(r.earned_total)) continue;
      todo.push({ ...r, others: rows.filter((o) => o !== r) });
    }
  }

  const tally = { looked: 0, left: todo.length, failed: 0, found: 0 };
  if (todo.length) {
    log(`Auto pops: ${todo.length} to check`);
    const extra = new Map();
    const asked = [...new Set(todo.flatMap((r) => [r.np_comm_id, ...r.others.map((o) => o.np_comm_id)]))];
    for (const r of await forIds(db, asked, (q) =>
      `SELECT np_comm_id, trophy_id FROM trophies
        WHERE np_comm_id IN (${q}) AND group_id IS NOT NULL AND group_id <> 'default'`)) {
      if (!extra.has(r.np_comm_id)) extra.set(r.np_comm_id, new Set());
      extra.get(r.np_comm_id).add(Number(r.trophy_id));
    }

    const psn = await getPsn();
    // A rate limit wait happens inside a call, so the clock has to be known in there too.
    if (psn.limiter && Number.isFinite(deadline)) psn.limiter.deadlineAt = deadline;
    // Sony says the same thing for a private profile and for one delisted game, so it
    // takes three in a row before a member is left alone.
    const refused = new Map();
    const kept = new Map(); // one member's lists, so the pair is not asked for twice
    const dates = async (account, id) => {
      const key = `${account} ${id}`;
      if (!kept.has(key)) {
        const all = await psn.earnedForTitle(account, id, nameOf.get(id).g.platform);
        kept.set(key, all
          .filter((t) => t.earned && t.earnedDateTime && !extra.get(id)?.has(Number(t.trophyId)))
          .map((t) => ({ id: Number(t.trophyId), at: Date.parse(t.earnedDateTime) })));
      }
      return kept.get(key);
    };

    let last = null;
    for (const r of todo) {
      if (Date.now() > deadline) break;
      const account = r.psn_account_id;
      if (account !== last) { kept.clear(); last = account; }
      if ((refused.get(account) ?? 0) >= 3) { tally.failed++; tally.left--; continue; }
      try {
        const mine = await dates(account, r.np_comm_id);
        let popped = new Set();
        if (bursts(mine).length) {
          const others = [];
          for (const o of r.others) others.push(await dates(account, o.np_comm_id));
          popped = autoPopped(mine, others);
        }
        const at = mine.filter((t) => popped.has(t.id)).map((t) => t.at);
        await db.run(
          `INSERT OR REPLACE INTO auto_pops
             (psn_account_id, np_comm_id, earned, popped, popped_at, checked_at) VALUES (?,?,?,?,?,?)`,
          [account, r.np_comm_id, Number(r.earned_total), JSON.stringify([...popped]),
            at.length ? Math.min(...at) : null, Date.now()],
        );
        refused.delete(account);
        tally.looked++;
        if (popped.size) tally.found++;
      } catch (err) {
        if (err?.name === 'PsnBudgetError') break;
        if (err instanceof PsnPrivateError) refused.set(account, (refused.get(account) ?? 0) + 1);
        else if (err?.name === 'PsnAuthError') throw err;
        tally.failed++;
      }
      tally.left--;
      // Counts only. This repo's logs are public.
      if (tally.looked % 100 === 0) log(`  ${tally.looked} checked, ${tally.found} auto pops, ${tally.left} to go`);
    }
  }
  if (account === null) await writeReport(db, games, hours, tally);
  else if (tally.found) await settlePops(db, { account, games, hours });
  return tally;
}

/** Map(version -> Set of trophy ids) one member auto popped. Empty before migration 050. */
export async function poppedBy(db, account) {
  try {
    const rows = await db.query(
      `SELECT np_comm_id, popped FROM auto_pops WHERE psn_account_id = ? AND popped <> '[]'`, [account]);
    return new Map(rows.map((r) => [r.np_comm_id, new Set(parse(r.popped).map(Number))]));
  } catch (err) {
    if (/no such table/i.test(String(err?.message ?? err))) return new Map();
    throw err;
  }
}

/**
 * Go over the auto pops so every trophy is paid on one version, and save any that change.
 *
 * Runs in every rescore as well, because which versions pay a boost moves as times do.
 * @returns Map("account version" -> Set of ids paid no boost there), or null before 050
 */
export async function settlePops(db, { account = null, games = null, hours = null } = {}) {
  let pops;
  try {
    pops = await db.query(
      `SELECT psn_account_id, np_comm_id, popped, popped_at FROM auto_pops
        WHERE popped <> '[]'${account === null ? '' : ' AND psn_account_id = ?'}`,
      account === null ? [] : [account]);
  } catch (err) {
    if (/no such table/i.test(String(err?.message ?? err))) return null;
    throw err;
  }
  const out = new Map();
  if (!pops.length) return out;
  const list = games ?? await loadGames(db);
  const due = boostsDue(list, hours ?? versionHours(list));
  const raw = new Map(pops.map((p) => [`${p.psn_account_id} ${p.np_comm_id}`, p]));
  const nameOf = new Map(list.map((g) => [g.np_comm_id, g.title_search]));
  const names = new Set(pops.map((p) => nameOf.get(p.np_comm_id)).filter(Boolean));
  const ids = list.filter((g) => names.has(g.title_search)).map((g) => g.np_comm_id);
  const who = new Set(pops.map((p) => p.psn_account_id));
  const sets = new Map();
  for (const r of await forIds(db, ids, (q) =>
    `SELECT psn_account_id, np_comm_id, earned_ids FROM member_games
      WHERE np_comm_id IN (${q}) AND earned_total > 0${account === null ? '' : ` AND psn_account_id = ${D1.lit(account)}`}`)) {
    if (!who.has(r.psn_account_id)) continue;
    const key = `${r.psn_account_id} ${nameOf.get(r.np_comm_id)}`;
    const pop = raw.get(`${r.psn_account_id} ${r.np_comm_id}`);
    sets.set(key, [...(sets.get(key) ?? []), { account: r.psn_account_id, id: r.np_comm_id,
      pays: due.get(r.np_comm_id) > 0, earned: parse(r.earned_ids).map(Number),
      popped: parse(pop?.popped).map(Number), at: pop?.popped_at ?? null }]);
  }
  for (const versions of sets.values()) {
    for (const [id, blockedIds] of blocked(versions)) {
      const key = `${versions[0].account} ${id}`;
      const was = versions.find((v) => v.id === id).popped;
      if (blockedIds.size) out.set(key, blockedIds);
      if (blockedIds.size === was.length) continue;
      await db.run('UPDATE auto_pops SET popped = ? WHERE psn_account_id = ? AND np_comm_id = ?',
        [JSON.stringify([...blockedIds]), versions[0].account, id]);
    }
  }
  return out;
}

/** What each version's boost should be, borrowed times and all. */
const boostsDue = (games, hours) => new Map(games.map((g) => [g.np_comm_id,
  timeBoost({ time_hours: hours.get(g.np_comm_id)?.hours ?? null, time_idle: g.time_idle })]));

/**
 * What would happen to everybody if it was switched on.
 *
 * Completion never touches the boost, so a change in boost IS the change in score,
 * point for point. "Before" is the board as it stands.
 */
export async function writeReport(db, games, hours, tally) {
  const byId = new Map(games.map((g) => [g.np_comm_id, g]));
  const due = boostsDue(games, hours);
  const noBoost = await settlePops(db, { games, hours });

  const pops = (await db.query(
    `SELECT psn_account_id, np_comm_id, popped, popped_at FROM auto_pops WHERE popped <> '[]'`,
  )).filter((p) => byId.has(p.np_comm_id));

  const ids = [...new Set([
    ...games.filter((g) => due.get(g.np_comm_id) !== Number(g.boost || 0)).map((g) => g.np_comm_id),
    ...pops.map((p) => p.np_comm_id),
  ])];
  const now = new Map();
  const then = new Map();
  for (const t of await forIds(db, ids, (q) =>
    `SELECT np_comm_id, trophy_id, type, group_id, boost FROM trophies WHERE np_comm_id IN (${q})`)) {
    if (!now.has(t.np_comm_id)) { now.set(t.np_comm_id, new Map()); then.set(t.np_comm_id, []); }
    now.get(t.np_comm_id).set(Number(t.trophy_id), Number(t.boost) || 0);
    then.get(t.np_comm_id).push({ id: Number(t.trophy_id), type: t.type, group: t.group_id ?? 'default', points: 0 });
  }
  for (const [id, list] of then) {
    then.set(id, new Map(shareBoost(list, due.get(id)).map((t) => [t.id, t.boost])));
  }

  const members = await db.query(
    'SELECT psn_account_id, psn_online_id, points, rank FROM members WHERE rank IS NOT NULL');
  const people = new Map(members.map((m) => [m.psn_account_id,
    { who: m.psn_online_id, points: Number(m.points) || 0, place: m.rank, gained: 0, lost: 0 }]));

  const lines = [];
  for (const r of await forIds(db, ids, (q) =>
    `SELECT psn_account_id, np_comm_id, earned_ids FROM member_games
      WHERE np_comm_id IN (${q}) AND earned_total > 0`)) {
    const p = people.get(r.psn_account_id);
    if (!p) continue;
    const popped = noBoost.get(`${r.psn_account_id} ${r.np_comm_id}`);
    let was = 0;
    let will = 0;
    let missed = 0;
    for (const raw of parse(r.earned_ids)) {
      const id = Number(raw);
      if (!popped?.has(id)) was += now.get(r.np_comm_id)?.get(id) ?? 0;
      const share = then.get(r.np_comm_id)?.get(id) ?? 0;
      if (popped?.has(id)) missed += share;
      else will += share;
    }
    if (will > was) p.gained += will - was;
    else p.lost += was - will;
    if (popped) {
      const g = byId.get(r.np_comm_id);
      lines.push({ who: p.who, game: g.title, platform: g.platform, id: r.np_comm_id,
        popped: popped.size, was, will, missed,
        at: pops.find((x) => x.psn_account_id === r.psn_account_id && x.np_comm_id === r.np_comm_id)?.popped_at ?? null });
    }
  }

  const board = [...people.values()].map((p) => ({ ...p, after: p.points + p.gained - p.lost }))
    .sort((a, b) => b.after - a.after || a.place - b.place);
  board.forEach((p, i) => { p.placeAfter = i + 1; });
  const borrowed = games
    .filter((g) => hours.get(g.np_comm_id)?.from)
    .map((g) => ({ id: g.np_comm_id, game: g.title, platform: g.platform,
      had: g.time_hours ?? null, hours: hours.get(g.np_comm_id).hours, boost: due.get(g.np_comm_id) }));

  await db.setState(REPORT_KEY, { at: Date.now(), ...tally, pops: lines, board, borrowed });
}
