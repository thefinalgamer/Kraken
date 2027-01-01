/**
 * Which game a row really is: its name, its console and its picture.
 *
 * On 28 December 2026, between 13:07 and 14:56, PSN's list of somebody's games
 * came back with the name, console and picture of each game moved onto its
 * neighbour. The ids and the trophies were right. About sixty rows were saved
 * like that, and a game is only re-saved every thirty days, so they stayed.
 * Leon and Primal kept finding them by hand. claude/swapped-game-titles.md has
 * the whole story.
 *
 * The console matters more than the name: it decides which board a game's points
 * go on. Sly Cooper (PS3) was saved as PS4, for fourteen people.
 *
 * Picture addresses contain the id of the game they belong to, in both of PSN's
 * formats (27,593 of our 27,595 on 1 January), and name, console and picture arrive
 * together. So a picture naming another game proves a row is wearing that OTHER
 * game's details.
 */
import { searchKey } from '../../shared/search.mjs';
import { cleanTitle } from './titles.mjs';

/** The game id written into a picture's address, or null if there is none. */
export const iconOwner = (url) => /\/(NPWR\d+_\d+)[_/]/.exec(String(url ?? ''))?.[1] ?? null;

/** Without "Trophies" on the end, or this would put it back on every name it saved. */
const tidy = (s) => cleanTitle(s) ?? '';

/** No update may rewrite more rows than this. The rest wait for the next one. */
const MOST = 200;

/**
 * PSN's list for one member against what we hold.
 *
 * A row PSN has crossed is given back the details we already had, so a bad answer
 * can never be saved over a good row. If ANY row is crossed then a row whose
 * picture carries no id cannot be trusted either.
 *
 * @param {object[]} rows    getUserTitles rows. Crossed ones are corrected in place.
 * @param {Map<string, {title, title_psn, platform, icon_url}>} stored
 * @returns {{fixes: object[], crossed: number}} rows of OURS that need correcting
 */
export function checkNames(rows, stored) {
  const foreign = (t) => {
    const owner = iconOwner(t.trophyTitleIconUrl);
    return owner !== null && owner !== t.npCommunicationId;
  };
  const crossed = rows.filter(foreign).length;
  const fixes = [];

  for (const t of rows) {
    const id = t.npCommunicationId;
    const had = stored.get(id);
    const owner = iconOwner(t.trophyTitleIconUrl);
    if (!had) continue;

    if (owner ? owner !== id : crossed > 0) {
      t.trophyTitleName = had.title_psn || had.title || t.trophyTitleName;
      t.trophyTitlePlatform = had.platform || t.trophyTitlePlatform;
      t.trophyTitleIconUrl = had.icon_url || t.trophyTitleIconUrl;
      continue;
    }

    const title = tidy(t.trophyTitleName);
    const platform = t.trophyTitlePlatform;
    if (!title || !platform) continue;
    const worn = iconOwner(had.icon_url);
    if (
      title !== tidy(had.title_psn || had.title) ||
      platform !== had.platform ||
      (worn !== null && worn !== id)
    ) {
      fixes.push({ id, title, platform, icon: t.trophyTitleIconUrl });
    }
  }
  return { fixes: fixes.slice(0, MOST), crossed };
}

/**
 * The same repair from our own rows, with no PSN call: if row B is wearing A's
 * picture, then B is also holding A's name and A's console.
 *
 * A row in order is left alone, with one exception: one renamed by hand in December
 * may still have the wrong console, and is corrected when the name we kept for it
 * agrees with the name its neighbour holds. That agreement also throws out the two
 * rows that were given a borrowed picture by hand.
 */
export function untangle(rows) {
  const byId = new Map(rows.map((r) => [r.np_comm_id, r]));
  const claims = new Map();
  for (const r of rows) {
    const owner = iconOwner(r.icon_url);
    if (!owner || owner === r.np_comm_id || !byId.has(owner)) continue;
    if (!tidy(r.title_psn) || !r.platform) continue;
    if (!claims.has(owner)) claims.set(owner, []);
    claims.get(owner).push(r);
  }

  const fixes = [];
  for (const [id, from] of claims) {
    const [first] = from;
    const title = tidy(first.title_psn);
    // Two neighbours telling different stories is not evidence.
    if (from.some((r) => tidy(r.title_psn) !== title || r.platform !== first.platform)) continue;
    const row = byId.get(id);
    const worn = iconOwner(row.icon_url);
    if (worn !== null && worn !== id) {
      fixes.push({ id, title, platform: first.platform, icon: first.icon_url });
    } else if (
      Number(row.title_locked) === 1 && tidy(row.title) === title && row.platform !== first.platform
    ) {
      fixes.push({ id, title, platform: first.platform, icon: row.icon_url });
    }
  }
  return fixes;
}

/** A name somebody typed in by hand is kept. Everything else is corrected. */
export async function saveNames(db, fixes) {
  for (const f of fixes) {
    await db.run(
      `UPDATE games
          SET title_psn = ?,
              title = CASE WHEN title_locked = 1 THEN title ELSE ? END,
              title_search = CASE WHEN title_locked = 1 THEN title_search ELSE ? END,
              platform = ?,
              icon_url = COALESCE(?, icon_url)
        WHERE np_comm_id = ?`,
      [f.title, f.title, searchKey(f.title), f.platform,
        f.icon ? String(f.icon).replace(/^http:/, 'https:') : null, f.id],
    );
  }
  return fixes.length;
}

/** Run by the nightly rescore, before the console boards are added up. */
export async function repairNames(db) {
  // Only rows wearing somebody else's picture, and the rows those pictures belong to.
  const rows = await db.query(
    `WITH worn AS (
       SELECT np_comm_id, SUBSTR(icon_url, INSTR(icon_url, '/NPWR') + 1, 12) AS owner
         FROM games
        WHERE icon_url LIKE '%/NPWR%' AND INSTR(icon_url, np_comm_id) = 0)
     SELECT np_comm_id, title, title_psn, title_locked, platform, icon_url
       FROM games
      WHERE np_comm_id IN (SELECT np_comm_id FROM worn)
         OR np_comm_id IN (SELECT owner FROM worn)`,
  );
  return saveNames(db, untangle(rows));
}
