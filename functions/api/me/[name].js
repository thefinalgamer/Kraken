/**
 * Where one hunter stands, and nothing else. GET /api/me/<psn online id>
 *
 * The box in the header remembers a name on this device and shows it at once from what
 * it last knew. This is how it finds out the place has moved. The endpoint next door
 * answers the whole Twitch panel and runs ten queries to do it; this reads one row and
 * a count, and the page asks at most once every ten minutes.
 *
 * Nothing in it is private: it is one row of the leaderboard.
 */
import { whoIs } from '../../_lib/board.js';

const ONE = `
  SELECT psn_online_id, avatar_url, rank,
         (SELECT COUNT(*) FROM members WHERE rank IS NOT NULL) AS total
    FROM members
   WHERE psn_online_id = ? COLLATE NOCASE AND rank IS NOT NULL
   LIMIT 1`;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${status === 200 ? 300 : 60}`,
      'x-content-type-options': 'nosniff',
    },
  });

export async function onRequestGet({ params, env }) {
  const name = decodeURIComponent(params.name || '').trim().slice(0, 40);
  const m = name ? await env.DB.prepare(ONE).bind(name).first() : null;
  if (!m) return json({ error: 'no such hunter' }, 404);
  return json(whoIs(m, m.total));
}
