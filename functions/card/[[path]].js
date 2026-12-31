/**
 * The picture that goes with a link. GET /card/hunter/NAME.jpg, /card/game/LIST.jpg
 * and /card/profile/NAME.jpg, which is the bot's.
 *
 * Drawn by the jobs and saved in link_cards. This only hands it over. The address carries
 * the picture's stamp (?v=), so it can be kept for as long as anybody likes: a changed
 * picture is a different address.
 *
 * NO PICTURE IS NOT AN ERROR. Whoever asked gets the ordinary Platinum Intel one, because
 * a broken picture on somebody's message looks like a broken site.
 */
const OF_HUNTER = (kind) => `
  SELECT image FROM link_cards
   WHERE key = '${kind}:' || (SELECT psn_account_id FROM members
                              WHERE psn_online_id = ? COLLATE NOCASE LIMIT 1)`;
const GAME = "SELECT image FROM link_cards WHERE key = 'game:' || ?";

export async function onRequestGet({ env, params, request }) {
  const [kind, file = ''] = [params.path ?? []].flat();
  const sql = { hunter: OF_HUNTER('hunter'), profile: OF_HUNTER('profile'), game: GAME }[kind];
  let row = null;
  try {
    const id = decodeURIComponent(file).replace(/\.jpg$/i, '');
    if (sql && id) row = await env.DB.prepare(sql).bind(id).first();
  } catch {
    row = null;
  }
  if (!row?.image) return Response.redirect(new URL('/og.png?v=2', request.url).href, 302);

  return new Response(Uint8Array.from(atob(row.image), (c) => c.charCodeAt(0)), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=604800',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** Some sites ask whether a picture is there before they fetch it. */
export const onRequestHead = onRequestGet;
