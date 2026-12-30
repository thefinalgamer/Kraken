/**
 * The board. GET /leaderboard
 *
 * ONE QUERY, and this page must never get cleverer than that. Everything shown
 * here is already computed and stored: `points` is the final score with the
 * completion multiplier applied, `rank` is the position the bot assigned, and
 * ordering by rank is the whole of the logic.
 *
 * The rule from the plan, restated because this is the file most likely to
 * break it: THE SITE COMPUTES NOTHING. If a number here ever disagrees with
 * Discord, that is a bug in this file, always. The scoring spec exists so the
 * figures can be checked, not so they can be recalculated.
 *
 * The row and the table are in _lib/board.js, shared with the console boards.
 *
 * Sorting and filtering happen in the browser rather than in SQL. Sixty-odd
 * rows is nothing to sort client-side, and it means the page stays one cached
 * read no matter how many different ways people look at it.
 */

import { page, html, n, boardHead, boardTabs } from './_lib/page.js';
import { boardTable } from './_lib/board.js';

const BOARD = `
  SELECT rank, prev_rank, psn_online_id, country, avatar_url,
         points, completion, platinum, gold, silver, bronze,
         projects, completed, supporter_months
    FROM members
   WHERE rank IS NOT NULL AND last_update_at IS NOT NULL
   ORDER BY rank ASC`;

export async function onRequestGet({ env }) {
  const { results = [] } = await env.DB.prepare(BOARD).all();
  const total = results.length;

  const body = total
    ? `<div class="board">
       ${boardHead('Leaderboards', `<b>${n(total)}</b> hunters`)}

       ${boardTabs('all')}

       ${boardTable(results)}
       </div>
       <footer>
         Every trophy is priced on how rare it is worldwide, multiplied by how many of
         us are still stuck on that game, and the lot is scaled by your completion.
         Click a column to sort, or a name to see what they are playing.<br>
         Joining happens in Discord. This page is the window, not the door.
       </footer>`
    : `<div class="tablewrap"><p class="empty">Nobody has finished a scan yet.</p></div>`;

  return html(
    page({
      title: 'Leaderboards \u00b7 Platinum Intel',
      description: `The Platinum Intel trophy leaderboard. ${total} hunters ranked by how hard their trophies were.`,
      here: 'board',
      alive: true,
      body,
    }),
  );
}
