/**
 * The PS5, PS4, PS3 and Vita boards. GET /leaderboard/ps5, /ps4, /ps3, /vita
 *
 * Martin, 30 December: "its going to be leaderboard but only ps5 games". Same
 * table as All-time, read from member_consoles, which the rescore fills every
 * night and /update refreshes for whoever ran it. One query, nothing computed.
 *
 * TIERS HERE ARE BRAGGING RIGHTS. They come from this board's own positions and
 * never reach a Discord role. Only All-time does that.
 *
 * NO EXPLAINER UNDER THE TABLE. There was one in the mock-up and Martin asked
 * for it to go.
 *
 * /leaderboard/streamers has a file of its own, and Pages prefers an exact file
 * over a parameter, so this never sees it. The list of consoles is BOARDS in
 * page.js, so a tab and its page cannot exist without each other.
 */

import { page, html, n, BOARDS, boardHead, boardTabs } from '../_lib/page.js';
import { boardTable } from '../_lib/board.js';

const BOARD = `
  SELECT c.rank, c.prev_rank, m.psn_online_id, m.country, m.avatar_url,
         c.points, c.completion, c.trophies, c.projects, c.completed,
         m.supporter_months
    FROM member_consoles c
    JOIN members m ON m.psn_account_id = c.psn_account_id
   WHERE c.console = ?
   ORDER BY c.rank ASC`;

export async function onRequestGet({ env, params }) {
  const key = String(params.console ?? '').toLowerCase();
  const board = BOARDS.find((b) => b.console && b.key === key);
  if (!board) {
    return html(
      page({
        title: 'Not found',
        here: 'board',
        body: `<div class="tablewrap"><p class="empty">
                 There is no board here.<br>
                 <a href="/leaderboard">Back to the board</a>
               </p></div>`,
      }),
      { status: 404, maxAge: 60 },
    );
  }

  const { results = [] } = await env.DB.prepare(BOARD).bind(board.label).all();
  const total = results.length;

  return html(
    page({
      title: `${board.label} leaderboard \u00b7 Platinum Intel`,
      description: `The Platinum Intel ${board.label} leaderboard. ${total} hunters ranked on their ${board.label} games alone.`,
      here: 'board',
      alive: true,
      body: `<div class="board">
        ${boardHead('Leaderboards', `<b>${n(total)}</b> hunter${total === 1 ? '' : 's'}`, { find: total > 0 })}
        ${boardTabs(board.key)}
        ${
          total
            ? boardTable(results, board.label)
            : `<div class="tablewrap"><p class="empty">Nobody has any ${board.label} points yet.</p></div>`
        }
      </div>`,
    }),
  );
}
