-- One row per member per console: the numbers behind the PS5, PS4 and PS3 boards.
--
-- THE RULE (Martin, 30 December 2026): "its going to be leaderboard but only
-- ps5 games". So a console board is the All-time board worked out again from
-- one console's games, and everything on the row comes from that console:
-- points, completion, trophies, projects and position.
--
-- STORED RATHER THAN WORKED OUT ON THE PAGE. Answering it live reads about
-- 345,000 rows, every member's whole library, for each view that misses the
-- cache. The rescore already has the whole board in hand once a night.
--
-- IT NEVER TOUCHES members. All-time is the only board that counts for a
-- Discord rank or a role, and keeping these in their own table is what makes
-- that true by construction rather than by remembering.
--
-- No row means no points on that console, so there is no badge to draw.
-- Nothing to backfill: the next rescore fills it.

CREATE TABLE IF NOT EXISTS member_consoles (
  psn_account_id    TEXT NOT NULL,
  console           TEXT NOT NULL,        -- 'PS5' | 'PS4' | 'PS3'
  raw_points        INTEGER NOT NULL DEFAULT 0,
  completion        REAL    NOT NULL DEFAULT 0,
  points            INTEGER NOT NULL DEFAULT 0,
  trophies          INTEGER NOT NULL DEFAULT 0,
  projects          INTEGER NOT NULL DEFAULT 0,
  completed         INTEGER NOT NULL DEFAULT 0,
  rank              INTEGER,
  prev_rank         INTEGER,
  PRIMARY KEY (psn_account_id, console)
);

CREATE INDEX IF NOT EXISTS idx_member_consoles_board ON member_consoles(console, rank);
