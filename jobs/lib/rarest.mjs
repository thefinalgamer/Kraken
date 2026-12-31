/**
 * Rarest this week, for the front page.
 *
 * WORKED OUT HERE AND SAVED, not looked up by the page. It means walking everything everybody
 * earned in seven days, about 20,000 rows, and the free plan allows five million a day: the
 * front page would spend that by itself. Trophies only arrive with a scan, so the end of a
 * scan is the only time the answer can change. The nightly job does it too.
 *
 * ONE EACH. PlayStation stops at 0.1%, and 158 trophies earned here in one week were sitting
 * on it, most of a page of them Leon's. So each hunter brings their best one, and a tie goes
 * to what the trophy pays, which already counts how few of us have it.
 *
 * A SECRET TROPHY IS SAVED WITHOUT ITS NAME OR PICTURE, so the page cannot spoil it by mistake.
 */
export const RAREST_KEY = 'rarest_week';
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** More than are shown, because the oldest fall off the end before the next scan. */
const KEPT = 16;

const RAREST_SQL = `
  WITH mine AS (
    SELECT m.psn_online_id AS hunter, m.avatar_url AS avatar, mt.np_comm_id AS game_id, mt.trophy_id,
           mt.earned_at, mt.on_stream, t.name, t.detail, t.type, t.icon_url AS icon, t.hidden,
           t.earned_rate AS rate, t.points, g.title AS game, g.icon_url AS cover,
           ROW_NUMBER() OVER (
             PARTITION BY m.psn_account_id ORDER BY t.earned_rate, t.points DESC, mt.earned_at DESC
           ) AS place
      FROM members m
     CROSS JOIN member_trophies mt ON mt.psn_account_id = m.psn_account_id AND mt.earned_at > ?
      JOIN trophies t ON t.np_comm_id = mt.np_comm_id AND t.trophy_id = mt.trophy_id
      JOIN games g ON g.np_comm_id = mt.np_comm_id
     WHERE m.rank IS NOT NULL AND t.earned_rate > 0 AND t.points > 0
  )
  SELECT * FROM mine WHERE place = 1 ORDER BY rate, points DESC, earned_at DESC LIMIT ${KEPT}`;

export async function settleRarest(db, { now = Date.now() } = {}) {
  const rows = (await db.query(RAREST_SQL, [now - WEEK_MS])).map(({ place, hidden, ...r }) =>
    Number(hidden) === 1 ? { ...r, secret: 1, name: null, detail: null, icon: null } : r,
  );
  await db.setState(RAREST_KEY, rows);
  return rows.length;
}
