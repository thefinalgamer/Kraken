-- The picture Discord shows when somebody pastes a link to the site.
--
-- Drawn by the jobs, because drawing takes far more thinking time than a page on
-- the free plan is allowed, and served by functions/card/. Martin approved the look
-- on 31 December 2026.
--
-- ONE ROW PER PICTURE. The key is 'hunter:ACCOUNT' or 'game:LIST'. The stamp says
-- what was drawn, so a picture is only drawn again when something on it changed,
-- and it rides on the address so Discord fetches the new one.
--
-- The picture is text (base64) because the jobs reach the database over HTTP, which
-- carries text. About 100KB each, so this is for the hunters and the few games that
-- are closing, never for the whole catalogue.

CREATE TABLE IF NOT EXISTS link_cards (
  key      TEXT PRIMARY KEY,
  stamp    TEXT NOT NULL,
  image    TEXT NOT NULL,
  made_at  INTEGER NOT NULL
);
