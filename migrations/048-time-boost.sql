-- The time boost: long games pay extra on top of their rarity points.
--
-- Martin, 1 January 2027. 100 points for every full 10 hours a game takes, from
-- 20 hours up, no cap, earned through the main game trophies. DLC pays its own
-- points and no boost. Idle games get nothing. The rule is in shared/times.mjs.
--
-- time_hours is measured by jobs/playtime-board.mjs and copied here by the
-- rescore. time_typed is a mod's figure from /time and always wins. games.boost
-- and trophies.boost are what the last re-price paid out, and are already inside
-- max_points and points, so nothing that adds points up has to know about them.

ALTER TABLE games ADD COLUMN time_hours REAL;
ALTER TABLE games ADD COLUMN time_people INTEGER NOT NULL DEFAULT 0;
ALTER TABLE games ADD COLUMN time_typed REAL;
ALTER TABLE games ADD COLUMN time_idle INTEGER NOT NULL DEFAULT 0;
ALTER TABLE games ADD COLUMN time_by TEXT;
ALTER TABLE games ADD COLUMN time_at INTEGER;
ALTER TABLE games ADD COLUMN boost INTEGER NOT NULL DEFAULT 0;
ALTER TABLE trophies ADD COLUMN boost INTEGER NOT NULL DEFAULT 0;

-- The times Martin checked by hand before launch, mostly against HowLongToBeat.
-- Sea of Thieves is the main game only. The 100% is nearer 900.
UPDATE games SET time_typed = 500, time_by = 'launch' WHERE np_comm_id = 'NPWR40455_00';
-- Grand Theft Auto V PS4
UPDATE games SET time_typed = 190, time_by = 'launch' WHERE np_comm_id = 'NPWR06221_00';
-- Destiny 2 PS4
UPDATE games SET time_typed = 150, time_by = 'launch' WHERE np_comm_id = 'NPWR11056_00';
-- Final Fantasy XV, all four PS4 lists
UPDATE games SET time_typed = 95, time_by = 'launch'
 WHERE np_comm_id IN ('NPWR10876_00', 'NPWR10877_00', 'NPWR10875_00', 'NPWR10144_00');
-- Killzone Shadow Fall
UPDATE games SET time_typed = 87, time_by = 'launch' WHERE np_comm_id = 'NPWR05506_00';
-- Black Ops Cold War PS4
UPDATE games SET time_typed = 80, time_by = 'launch' WHERE np_comm_id = 'NPWR17407_00';
-- Dying Light
UPDATE games SET time_typed = 64, time_by = 'launch' WHERE np_comm_id = 'NPWR05659_00';
-- Call of Duty WWII
UPDATE games SET time_typed = 53, time_by = 'launch' WHERE np_comm_id = 'NPWR11595_00';
-- Batman Arkham Knight
UPDATE games SET time_typed = 51, time_by = 'launch' WHERE np_comm_id = 'NPWR05542_00';
-- Return to Arkham, Arkham City
UPDATE games SET time_typed = 45, time_by = 'launch' WHERE np_comm_id = 'NPWR10584_00';
-- HITMAN 2016, without the episodes, which are DLC on this list
UPDATE games SET time_typed = 44, time_by = 'launch' WHERE np_comm_id = 'NPWR08864_00';
-- Need for Speed 2015
UPDATE games SET time_typed = 30, time_by = 'launch' WHERE np_comm_id = 'NPWR08538_00';
-- Shadow of the Colossus 2018
UPDATE games SET time_typed = 27, time_by = 'launch' WHERE np_comm_id = 'NPWR13427_00';
-- Idle games: Idle Champions and Clicker Heroes
UPDATE games SET time_idle = 1, time_by = 'launch' WHERE np_comm_id IN ('NPWR16035_00', 'NPWR11120_00');
