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
import { hunterCard, closingCard, LOOK } from '../../shared/cards.mjs';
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
 */
export async function wantedCards(db, { accountId = null, now = Date.now() } = {}) {
  const hunters = await db.query(HUNTERS_SQL);
  const boards = await db.query(BOARDS_SQL);
  const size = (c) => boards.filter((b) => b.console === c).length;

  const cards = hunters
    .filter((m) => !accountId || m.psn_account_id === accountId)
    .map((m) => {
      const places = CONSOLES.flatMap((c) => {
        const b = boards.find((x) => x.console === c && x.psn_account_id === m.psn_account_id);
        return b ? [{ console: c, rank: b.rank, total: size(c) }] : [];
      });
      return {
        key: `hunter:${m.psn_account_id}`,
        name: m.psn_online_id,
        picture: m.avatar_url,
        stamp: stampOf([m, hunters.length, places]),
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

const dataUrl = (bytes, type) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;

async function siteAssets() {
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

/** One page in, one 1200 by 630 JPEG out. */
export async function photograph(html, { chromes = CHROMES } = {}) {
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
            '--window-size=1200,630', '--force-device-scale-factor=1',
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
  const { accountId = null, log = console.log, shoot = photograph, getPicture = fetchPicture } = opts;
  const out = { drawn: 0, same: 0, failed: 0, removed: 0 };

  const have = new Map((await db.query('SELECT key, stamp FROM link_cards')).map((r) => [r.key, r.stamp]));
  const cards = await wantedCards(db, opts);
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
      let { stamp } = card;
      try {
        picture = await getPicture(card.picture);
      } catch (err) {
        if (have.has(card.key) && !have.get(card.key).endsWith('x')) throw err;
        stamp += 'x';
      }
      const jpg = await shoot(card.html({ ...assets, picture }));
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
      if (wanted.has(key)) continue;
      await db.run('DELETE FROM link_cards WHERE key = ?', [key]);
      out.removed += 1;
    }
  }
  return out;
}
