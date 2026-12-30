/* Games wearing another game's identity.
 *
 * THE BETTER DETECTOR. tools/size-mismatch.sql and the platinum-name trick in
 * claude/swapped-game-titles.md between them found sixteen crossed records.
 * This finds forty-nine. The difference is that a platinum name only helps
 * when it is distinctive: "All Trophies Obtained", "Platinum" and "You got all
 * the trophies! Congratulations!" are shared by dozens of games each, and
 * every crossed record wearing one of those was invisible.
 *
 * Leon found NPWR22298 by eye on 30 December. It was titled DIRT5, its
 * platinum was the generic "All Trophies Obtained", and its trophies were
 * "Competitor (Puyo Puyo)" and "Competitor (Tetris)". Puyo Puyo Tetris.
 *
 * WHY THE ICON IS THE GOOD SIGNAL. PSN's older trophy icon URLs embed the
 * np_comm_id of the game they belong to:
 *
 *   https://image.api.playstation.com/trophy/np/NPWR06221_00_00943B.../A3E5...PNG
 *                                               ^^^^^^^^^^^^
 *
 * So a row whose icon names a DIFFERENT id is holding art that is not its own.
 * Title and icon arrive from PSN in the same object, so that is a reliable
 * flag that the whole record crossed. It needs no platinum, no trophy count
 * and no human judgement to raise.
 *
 * TWO THINGS IT CANNOT SEE, so this is a floor and not a total:
 *   - Newer icons on psnobj.prod.dl.playstation.net carry no id in the path.
 *   - A record crossed with a game we do not hold has nothing to compare to.
 *
 * DO NOT FILTER OUT THE SAME-TITLE ROWS. The first version of this query did,
 * reasoning that two stacks of one game legitimately share art. That was
 * wrong and it hid the two worst cases on the board.
 *
 * When a record is crossed, the WRONG title lands on it as well as the wrong
 * icon, so a crossed row and the row its icon came from often end up wearing
 * the SAME wrong name. NPWR13822 and NPWR06221 were both called Grand Theft
 * Auto V. One really was, the other was Assassin's Creed Odyssey with 34
 * owners. NPWR24284 and NPWR25328 were both Monopoly Madness, and one was
 * Nickelodeon All-Star Brawl with 17 owners. Both were filtered out as
 * "innocent" and only turned up when the filter was questioned.
 *
 * The same_title column below flags them instead of dropping them. Judge by
 * the platinum, not by the title.
 *
 * DO NOT AUTOMATE THE REPAIR. The crossings are not clean pairwise swaps.
 * NPWR15160 is titled Assassin's Creed Odyssey, its platinum says "Generation
 * Zero", and its icon belongs to Grand Theft Auto V: three different games on
 * one row. Any script confident enough to fix that is confident enough to make
 * it worse. Read the trophy names, decide, then fix one at a time:
 *
 *   /flag <game> version:<np_comm_id> namechange:<the real name>
 *
 * The version: option is mandatory. renameGame() matches by title, so without
 * it a rename hits every edition sharing the name, including correct ones.
 *
 * The icon needs its own fix and /flag does not do it. Where the real art is
 * still somewhere in the table it can be recovered exactly:
 *
 *   UPDATE games
 *      SET icon_url = (SELECT o.icon_url FROM games o
 *                       WHERE o.icon_url LIKE '%'||games.np_comm_id||'%' LIMIT 1)
 *    WHERE np_comm_id = '<the id>'
 *      AND EXISTS (SELECT 1 FROM games o2
 *                   WHERE o2.icon_url LIKE '%'||games.np_comm_id||'%')
 *
 * If that changes nothing, we do not hold the right picture at all, and
 * because title_locked now freezes the icon too the row will keep the wrong
 * one. That is cosmetic. Leave it rather than inventing art.
 */
WITH crossed AS (
  SELECT g.np_comm_id,
         g.title,
         g.title_psn,
         g.trophy_count,
         g.local_started,
         COALESCE(g.title_locked, 0) AS title_locked,
         SUBSTR(g.icon_url, INSTR(g.icon_url, 'NPWR'), 12) AS icon_owner_id
    FROM games g
   WHERE g.local_started > 0
     AND g.icon_url LIKE 'https://image.api.playstation.com/trophy/np/NPWR%'
     AND g.icon_url NOT LIKE '%' || g.np_comm_id || '%'
)
SELECT c.np_comm_id,
       c.title                AS wearing,
       c.trophy_count         AS trophies,
       c.local_started        AS owners,
       c.title_locked         AS already_fixed,
       c.icon_owner_id        AS icon_belongs_to,
       o.title                AS icon_owners_title,
       CASE WHEN o.title = c.title COLLATE NOCASE THEN 'yes' ELSE '' END AS same_title,
       (SELECT t.name
          FROM trophies t
         WHERE t.np_comm_id = c.np_comm_id
           AND t.type = 'platinum'
         LIMIT 1)             AS platinum_says,
       (SELECT GROUP_CONCAT(t2.name, ' | ')
          FROM (SELECT name
                  FROM trophies
                 WHERE np_comm_id = c.np_comm_id
                   AND type = 'gold'
                 LIMIT 3) t2) AS first_three_golds
  FROM crossed c
  JOIN games o ON o.np_comm_id = c.icon_owner_id
 ORDER BY c.title_locked ASC, c.local_started DESC;
