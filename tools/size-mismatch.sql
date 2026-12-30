/* Games where PSN's trophy count and ours have stopped agreeing.
 *
 * A game here is almost always a MISLABELLED RECORD: getUserTitles and
 * getUserTrophiesEarnedForTitle are describing different games under one
 * np_comm_id, so the title is wrong while the trophies are right. See
 * claude/swapped-game-titles.md.
 *
 * The platinum name is the cheap decisive test. If it has nothing to do with
 * the title, that is the bug.
 *
 * Fix one with:
 *
 *   /flag <game> version:<np_comm_id> namechange:<the real name>
 *
 * The version: option is NOT optional. renameGame() matches by title, so a
 * rename without it hits every row sharing the name, including the ones that
 * are currently correct, and locks the wrong name onto them.
 *
 * A game that is genuinely fine resets itself to zero the first time the two
 * counts agree, so anything sitting at three or more has been rescanned at
 * least that many times and has not budged.
 */
SELECT g.np_comm_id,
       g.title,
       g.title_psn,
       g.trophy_count,
       g.size_disagreements,
       g.local_started AS owners,
       COALESCE(g.title_locked, 0) AS title_locked,
       datetime(g.refreshed_at / 1000, 'unixepoch') AS refreshed,
       (SELECT t.name
          FROM trophies t
         WHERE t.np_comm_id = g.np_comm_id
           AND t.type = 'platinum'
         LIMIT 1) AS platinum_says
  FROM games g
 WHERE g.size_disagreements >= 3
 ORDER BY g.size_disagreements DESC, g.local_started DESC;
