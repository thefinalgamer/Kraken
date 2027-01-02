-- Who auto popped what. One row per member and version checked, so the job never asks
-- PlayStation twice about the same thing. `earned` is how many trophies they had when it
-- was checked: a different number now means it is checked again. `popped` is the trophy
-- ids, '[]' for a version that was played properly. Scores do not read this yet.

CREATE TABLE IF NOT EXISTS auto_pops (
  psn_account_id TEXT NOT NULL,
  np_comm_id     TEXT NOT NULL,
  earned         INTEGER NOT NULL,
  popped         TEXT NOT NULL DEFAULT '[]',
  popped_at      INTEGER,
  checked_at     INTEGER NOT NULL,
  PRIMARY KEY (psn_account_id, np_comm_id)
);
