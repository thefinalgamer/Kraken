/**
 * Draws the pictures Discord shows with a link, and saves them.
 *
 * HERE AND NOT ON THE WEBSITE because a page on the free plan gets ten milliseconds of
 * thinking time and a picture takes about five hundred. The machine these jobs run on
 * already has Chrome on it, so there is nothing to install and nothing to pay for.
 *
 * WHO GETS ONE: every ranked hunter, and every game with an end date that somebody here
 * owns. Not the rest of the catalogue. A picture is about 100KB, and all of the games we
 * share would be bigger than the database is allowed to be.
 *
 * ONLY WHAT CHANGED is drawn. The stamp is a fingerprint of everything on the picture,
 * and it also goes on the picture's address, which is how Discord knows it is new.
 *
 * NOTHING HERE MAY FAIL A SCAN OR A RESCORE. A picture that cannot be drawn is a log
 * line, and the link falls back to the ordinary Platinum Intel one.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { hunterCard, closingCard, updateCard, gameCard, contestedCard, boardCards, homeCard, weekCard, profileCard, consolesOf, LOOK } from '../../shared/cards.mjs';
import { displayBanked } from '../../shared/scoring.mjs';
import { LIVE_CUPS_SQL } from '../../shared/on-stream.mjs';
import { daysLeft } from '../../shared/closing.mjs';
import { CONSOLES } from './consoles.mjs';

const run = promisify(execFile);

const HUNTERS_SQL = `
  SELECT psn_account_id, psn_online_id, avatar_url, rank, points, platinum, gold, silver, bronze
    FROM members
   WHERE rank IS NOT NULL AND last_update_at IS NOT NULL
   ORDER BY rank`;

const BOARDS_SQL = 'SELECT psn_account_id, console, rank FROM member_consoles WHERE rank IS NOT NULL';

const CLOSING_SQL = `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, g.max_points, g.closes_at, g.local_started,
         COALESCE((SELECT t.local_earned FROM trophies t
                    WHERE t.np_comm_id = g.np_comm_id AND t.type = 'platinum'), 0) AS platted
    FROM games g
   WHERE g.closes_at > ? AND COALESCE(g.unobtainable, 0) = 0 AND g.local_started > 0`;

const stampOf = (what) =>
  createHash('sha256').update(JSON.stringify([LOOK, what])).digest('hex').slice(0, 12);

/**
 * Everything that should have a picture, and what should be on it.
 *
 * @param {object} db
 * @param {string} accountId  one hunter and no games, for the end of a scan
 * @param {string[]} moved     names of anybody that scan pushed up or down, so theirs is not left behind
 */
export async function wantedCards(db, { accountId = null, moved = [], now = Date.now() } = {}) {
  const hunters = await db.query(HUNTERS_SQL);
  const boards = await db.query(BOARDS_SQL);
  const size = (c) => boards.filter((b) => b.console === c).length;

  const cards = hunters
    .filter((m) => !accountId || m.psn_account_id === accountId || moved.includes(m.psn_online_id))
    .map((m) => {
      const places = CONSOLES.flatMap((c) => {
        const b = boards.find((x) => x.console === c && x.psn_account_id === m.psn_account_id);
        return b ? [{ console: c, rank: b.rank, total: size(c) }] : [];
      });
      return {
        key: `hunter:${m.psn_account_id}`,
        name: m.psn_online_id,
        picture: m.avatar_url,
        /* The rank and the points go in front, where the bot can read them. It only shows
           this picture for My rank while it still agrees with the board. */
        stamp: `${m.rank}-${m.points}-${stampOf([m, hunters.length, places])}`,
        html: (assets) => hunterCard(m, hunters.length, places, assets),
      };
    });
  if (accountId) return cards;

  for (const g of await db.query(CLOSING_SQL, [now])) {
    cards.push({
      key: `game:${g.np_comm_id}`,
      name: g.title,
      picture: g.icon_url,
      // The days are on the picture, so it is a new one every night until it closes.
      stamp: stampOf([g, daysLeft(g.closes_at, now)]),
      html: (assets) => closingCard(g, assets, now),
    });
  }
  return cards;
}

const PLAYED_SQL = (which) => `
  SELECT g.title, g.platform, g.icon_url, mg.points
    FROM member_games mg JOIN games g ON g.np_comm_id = mg.np_comm_id
   WHERE mg.psn_account_id = ? AND ${which}`;
const BEST_SQL = PLAYED_SQL('mg.points > 0 ORDER BY mg.points DESC LIMIT 1');
const LAST_SQL = PLAYED_SQL('mg.progress = 100 ORDER BY mg.last_played_at DESC LIMIT 12');
const RAREST_SQL = PLAYED_SQL('g.title = ? LIMIT 1');

/**
 * The tall picture for View profile, one for every ranked hunter. Same rules as the ones
 * above, and the same stamp, so the bot can tell whether it still agrees with the board.
 *
 * ONE COVER PER GAME. Somebody who finishes the PS5 and the PS4 version together was
 * filling two of the three places with it.
 */
export async function wantedProfiles(db, { accountId = null, moved = [] } = {}) {
  const hunters = await db.query(`
    SELECT psn_account_id, psn_online_id, avatar_url, rank, points, platinum, gold, silver, bronze,
           completion, completed, projects, rarest_name, rarest_rate, rarest_game
      FROM members
     WHERE rank IS NOT NULL AND last_update_at IS NOT NULL
     ORDER BY rank`);
  const cards = [];
  for (const m of hunters) {
    if (accountId && m.psn_account_id !== accountId && !moved.includes(m.psn_online_id)) continue;
    const id = m.psn_account_id;
    const best = await db.one(BEST_SQL, [id]);
    const rarest = m.rarest_name ? await db.one(RAREST_SQL, [id, m.rarest_game]) : null;
    const last = new Map();
    for (const g of await db.query(LAST_SQL, [id])) {
      const on = last.get(g.title) ?? { icon_url: g.icon_url, on: [] };
      on.on.push(consolesOf(g.platform));
      last.set(g.title, on);
    }
    const games = [...last.values()].slice(0, 3).map((g) => ({ icon_url: g.icon_url, console: [...new Set(g.on)].join(' + ') }));
    cards.push({
      key: `profile:${id}`,
      name: `${m.psn_online_id}'s profile`,
      picture: m.avatar_url,
      also: [rarest?.icon_url, best?.icon_url, ...games.map((g) => g.icon_url)],
      stamp: `${m.rank}-${m.points}-${stampOf([m, hunters.length, best, rarest?.icon_url, games])}`,
      html: (assets, [rare, top, ...covers]) =>
        profileCard({ ...m, art: assets.picture }, hunters.length, {
          rarest: m.rarest_name ? { title: m.rarest_name, rate: m.rarest_rate, art: rare } : null,
          best: best && { title: best.title, points: best.points, art: top },
          last: games.map((g, i) => ({ ...g, art: covers[i] })),
        }, assets),
    });
  }
  return cards;
}

/** Draws whichever of those changed. */
export const drawProfiles = (db, opts = {}) => drawCards(db, { ...opts, want: wantedProfiles, mine: PROFILES });
const PROFILES = (key) => key.startsWith('profile:');

const dataUrl = (bytes, type) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;

export async function siteAssets() {
  const file = (name) => readFile(new URL(`../../public/${name}`, import.meta.url));
  return {
    font: dataUrl(await file('fonts/saira-semi-condensed-latin-800-normal.woff2'), 'font/woff2'),
    mark: dataUrl(await file('logo-mark.png'), 'image/png'),
    word: dataUrl(await file('logo-word.png'), 'image/png'),
  };
}

/** The avatar or the cover, carried inside the page so Chrome never has to wait for one. */
async function fetchPicture(url) {
  if (!url) return null;
  const res = await fetch(String(url).replace(/^http:/, 'https:'), { signal: AbortSignal.timeout(15000) });
  // Gone for good, not a bad minute. Drawn without one, or it would never be drawn again.
  if (res.status === 404 || res.status === 410) return null;
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !type.startsWith('image/')) throw new Error(`${res.status} ${type}`);
  return dataUrl(await res.arrayBuffer(), type);
}

const CHROMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];

/** One page in, one JPEG out, 1200 by 630 unless it says otherwise. */
export async function photograph(html, { chromes = CHROMES, width = 1200, height = 630 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'card-'));
  try {
    const page = join(dir, 'card.html');
    const shot = join(dir, 'card.jpg');
    await writeFile(page, html);
    for (const chrome of chromes) {
      try {
        await run(
          chrome,
          [
            '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
            `--window-size=${width},${height}`, '--force-device-scale-factor=1',
            `--user-data-dir=${join(dir, 'profile')}`, `--screenshot=${shot}`, `file://${page}`,
          ],
          { timeout: 30000 },
        );
        return await readFile(shot);
      } catch (err) {
        if (err.code !== 'ENOENT' || err.path === shot) throw err;
      }
    }
    throw Object.assign(new Error('no Chrome on this machine'), { code: 'NO_CHROME' });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

const SAVE_SQL = `
  INSERT INTO link_cards (key, stamp, image, made_at) VALUES (?, ?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET stamp = excluded.stamp, image = excluded.image, made_at = excluded.made_at`;

/**
 * @returns {Promise<{drawn: number, same: number, failed: number, removed: number}>}
 */
export async function drawCards(db, opts = {}) {
  const {
    accountId = null, log = console.log, shoot = photograph, getPicture = fetchPicture,
    want = wantedCards, mine = (key) => !PROFILES(key),
  } = opts;
  const out = { drawn: 0, same: 0, failed: 0, removed: 0 };

  const have = new Map((await db.query('SELECT key, stamp FROM link_cards')).map((r) => [r.key, r.stamp]));
  const cards = await want(db, opts);
  const assets = await siteAssets();

  for (const card of cards) {
    if (have.get(card.key) === card.stamp) {
      out.same += 1;
      continue;
    }
    try {
      /* PlayStation's picture servers have bad minutes. Keep a good old picture over a new
         one with a hole in it, and mark a first one so that tomorrow has another go. */
      let picture = null;
      let covers = [];
      let { stamp } = card;
      try {
        picture = await getPicture(card.picture);
        covers = await Promise.all((card.also ?? []).map((url) => getPicture(url)));
      } catch (err) {
        if (have.has(card.key) && !have.get(card.key).endsWith('x')) throw err;
        stamp += 'x';
      }
      const page = card.html({ ...assets, picture }, covers);
      const jpg = page.html ? await shoot(page.html, { width: page.width, height: page.height }) : await shoot(page);
      await db.run(SAVE_SQL, [card.key, stamp, Buffer.from(jpg).toString('base64'), Date.now()]);
      out.drawn += 1;
    } catch (err) {
      out.failed += 1;
      log(`  no link picture for ${card.name}: ${err?.message ?? err}`);
      if (err?.code === 'NO_CHROME') break;
    }
  }

  /* Somebody who left the board, or a game that has closed. Only on a full pass: one
     hunter's scan has no idea who else should be here. */
  if (!accountId) {
    const wanted = new Set(cards.map((c) => c.key));
    for (const key of have.keys()) {
      if (wanted.has(key) || !mine(key)) continue;
      await db.run('DELETE FROM link_cards WHERE key = ?', [key]);
      out.removed += 1;
    }
  }
  return out;
}

/** How long somebody was on, "8h 18m". */
const spell = (ms) => {
  const mins = Math.round(Number(ms) / 60000);
  if (!Number.isFinite(mins) || mins <= 0) return '';
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
};
const CUPS = ['platinum', 'gold', 'silver', 'bronze'];
const n = (v) => (Number(v) || 0).toLocaleString('en-GB');
const listCups = (by) =>
  CUPS.filter((k) => Number(by?.[k]) > 0).map((k) => `${n(by[k])} ${k}`).join(', ');

/** Draw one picture for a message, or give back null and let the words do it. */
async function drawFor(what, url, build, { log = console.log, shoot = photograph, getPicture = fetchPicture } = {}) {
  try {
    const picture = await getPicture(url).catch(() => null);
    return await shoot(build({ ...(await siteAssets()), picture }));
  } catch (err) {
    log(`  no picture for ${what}, posting the words instead: ${err?.message ?? err}`);
    return null;
  }
}

/**
 * The picture for a finished /update, and what it says for anybody who cannot see it.
 *
 * READ BACK FROM THE DATABASE, because the member the scan was given was loaded before it
 * ran, and the ranks have been worked out again since.
 *
 * @param {object|null} stream  the stream to announce, or null for an ordinary update
 * @returns {Promise<{jpg: Buffer, alt: string}|null>}
 */
export async function drawUpdate(db, member, result, stream, opts = {}) {
  try {
    const now = await db.one(
      `SELECT rank, points, completion, avatar_url,
              (SELECT COUNT(*) FROM members WHERE rank IS NOT NULL AND last_update_at IS NOT NULL) AS total
         FROM members WHERE psn_account_id = ?`,
      [member.psn_account_id],
    );
    const { before = {}, after = {} } = result;
    const diff = (k) => (Number(after[k]) || 0) - (Number(before[k]) || 0);
    let live = null;
    if (stream) {
      const rows = await db.query(LIVE_CUPS_SQL, [member.psn_account_id, stream.from, stream.to]);
      live = {
        count: stream.count,
        length: spell(stream.durationMs),
        still: stream.live === true,
        cups: Object.fromEntries(rows.map((r) => [r.type, r.n])),
      };
    }
    const u = {
      name: member.psn_online_id,
      rank: now?.rank,
      total: now?.total,
      points: now?.points ?? after.points,
      completion: now?.completion ?? after.completion,
      net: Number(result.delta?.net) || 0,
      cups: Object.fromEntries(CUPS.map((k) => [k, diff(k)])),
      finished: diff('completed'),
      started: diff('projects'),
      live,
    };
    const jpg = await drawFor(`update ${result.updateNo}`, now?.avatar_url ?? member.avatar_url, (a) => updateCard(u, a), opts);
    if (!jpg) return null;
    const cups = listCups(live ? live.cups : u.cups);
    const alt = [
      live
        ? `${u.name} ${live.still ? 'is streaming' : 'finished streaming'}: ${n(live.count)} earned live${live.length ? ` in ${live.length}` : ''}`
        : `${u.name}, update ${result.updateNo}`,
      cups,
      `${u.net >= 0 ? 'up' : 'down'} ${n(Math.abs(u.net))} points to ${n(u.points)}`,
    ].filter(Boolean).join('. ');
    return { jpg, alt };
  } catch (err) {
    (opts.log ?? console.log)(`  no picture for update ${result?.updateNo}: ${err?.message ?? err}`);
    return null;
  }
}

/** The picture for a game somebody finished or started. */
export async function drawGame(kind, member, g, opts = {}) {
  const started = kind === 'new';
  const card = {
    title: g.title,
    platform: g.platform,
    points: started ? Number(g.max_points) || 0 : displayBanked(g.member_points, member.completion, g.member_boost),
    worth: Number(g.max_points) || 0,
    owners: Number(g.local_started) || 0,
    done: Number(g.completed_here) || 0,
    closes_at: g.closes_at,
    dead: Number(g.unobtainable) === 1,
  };
  const jpg = await drawFor(g.title, g.icon_url, (a) => gameCard(kind, member.psn_online_id, card, a), opts);
  return jpg && {
    jpg,
    alt: `${member.psn_online_id} ${started ? 'started' : 'finished'} ${g.title}. ${
      started ? `Worth ${n(card.points)} points` : `${n(card.points)} points banked`
    }`,
  };
}

/** People, not lists: somebody with the PS5 and the PS4 version is stuck once. */
const PEOPLE_SQL = (count) => `
  SELECT COUNT(DISTINCT mg.psn_account_id) AS owners,
         COUNT(DISTINCT CASE WHEN mg.earned_platinum > 0 THEN mg.psn_account_id END) AS done
    FROM member_games mg
    JOIN members m ON m.psn_account_id = mg.psn_account_id
   WHERE mg.np_comm_id IN (${Array.from({ length: count }, () => '?').join(',')})
     AND mg.progress > 0 AND m.rank IS NOT NULL`;

/** One big one and eight rows. */
const CONTESTED_SHOWN = 9;

/**
 * The #contested picture.
 *
 * ONE PLACE PER GAME. LEGO 2K Drive has two lists and was taking two of the ten. The first
 * of the pair leads, which the order makes the one that closes sooner or has more of us
 * stuck, and the website does the same.
 *
 * @param {Array} rows  rankContested()'s, in its order, and more of them than are shown
 */
export async function drawContested(db, rows, opts = {}) {
  const { log = console.log, shoot = photograph, getPicture = fetchPicture, now = Date.now() } = opts;
  try {
    const byName = new Map();
    for (const g of rows) {
      const name = String(g.title).toLowerCase();
      if (byName.has(name)) byName.get(name).lists.push(g.np_comm_id);
      else byName.set(name, { ...g, lists: [g.np_comm_id] });
    }
    const games = [...byName.values()].slice(0, CONTESTED_SHOWN);
    if (!games.length) return null;
    for (const g of games) {
      g.owners = Number(g.local_started) || 0;
      g.stuck = Math.max(0, g.owners - (Number(g.platted_here) || 0));
      if (g.lists.length > 1) {
        const p = await db.one(PEOPLE_SQL(g.lists.length), g.lists);
        g.owners = Number(p?.owners) || g.owners;
        g.stuck = Math.max(0, g.owners - (Number(p?.done) || 0));
      }
    }
    const pictures = await Promise.all(games.map((g) => getPicture(g.icon_url).catch(() => null)));
    games.forEach((g, i) => { g.art = pictures[i]; });
    const { html, width, height } = contestedCard(games, await siteAssets(), now);
    return {
      jpg: await shoot(html, { width, height }),
      alt: `Contested. ${games.map((g) => `${g.title}, ${n(g.stuck)} of ${n(g.owners)} stuck`).join('. ')}`,
    };
  } catch (err) {
    log(`  no contested picture, posting the words instead: ${err?.message ?? err}`);
    return null;
  }
}

/** Null, and a line in the log, if it cannot be drawn. The words go out instead. */
async function orWords(what, log, build) {
  try {
    return await build();
  } catch (err) {
    log(`  no ${what} picture: ${err?.message ?? err}`);
    return null;
  }
}

/** #leaderboard: the top ten with their avatars, then everybody else. All of them or none. */
export const drawBoard = (members, { log = console.log, shoot = photograph, getPicture = fetchPicture } = {}) =>
  orWords('leaderboard', log, async () => {
    const faces = await Promise.all(members.slice(0, 10).map((m) => getPicture(m.avatar_url).catch(() => null)));
    const cards = boardCards(members.map((m, i) => ({ ...m, art: faces[i] })), await siteAssets());
    const drawn = [];
    for (const { html, width, height, members: on } of cards) {
      drawn.push({
        jpg: await shoot(html, { width, height }),
        alt: on.map((m) => `${m.rank}. ${m.psn_online_id} ${n(m.points)}`).join(', '),
      });
    }
    return drawn.length ? drawn : null;
  });

/** The welcome in the FAQ channel. */
export const drawHome = (stats, { log = console.log, shoot = photograph } = {}) =>
  orWords('welcome', log, async () => {
    const { html, width, height } = homeCard(stats, await siteAssets());
    return {
      jpg: await shoot(html, { width, height }),
      alt:
        'Platinum Intel. 1, rare trophies pay big, easy ones pay nothing. 2, finish your old games, better ' +
        'completion, bigger payout. 3, stuck together? Worth more until the last of us finishes it. ' +
        `${n(stats.members)} hunters, ${n(stats.games)} games, ${n(stats.platinums)} platinums.`,
    };
  });

/** The week, from gatherWeek(). `alt` is everything on it, for anybody who cannot see it. */
export const drawWeek = (d, { log = console.log, shoot = photograph, getPicture = fetchPicture } = {}) =>
  orWords('week', log, async () => {
    const lines = ['climber', 'faller', 'earner', 'rarestPlat', 'toughest', 'contested'];
    const withArt = { ...d };
    await Promise.all(
      lines.filter((k) => d[k]).map(async (k) => {
        withArt[k] = { ...d[k], art: await getPicture(d[k].picture).catch(() => null) };
      }),
    );
    const { html, width, height } = weekCard(withArt, await siteAssets());
    const star = d.earner ?? (d.climber?.topEarner ? d.climber : null);
    return {
      jpg: await shoot(html, { width, height }),
      alt: [
        'The week on Platinum Intel',
        star && `Biggest earner ${star.onlineId}, ${n(star.points)} points`,
        d.climber && `Biggest climber ${d.climber.onlineId}, now ${d.climber.to}`,
        d.faller && `Biggest fall ${d.faller.onlineId}, now ${d.faller.to}`,
        d.rarestPlat && `Rarest platinum ${d.rarestPlat.title}, ${d.rarestPlat.onlineId}`,
        d.toughest && `Biggest finish ${d.toughest.title}, ${d.toughest.onlineId}`,
        d.contested && `Most contested ${d.contested.title}, ${n(d.contested.stuck)} stuck`,
        `${n(d.completed)} finished, ${n(d.points)} points, ${n(d.joined)} joined`,
      ].filter(Boolean).join('. '),
    };
  });
