-- Times Martin looked up on HowLongToBeat, 2 January 2027. The completionist median
-- unless it says otherwise. A time a mod has already typed is left alone.

-- Star Ocean The Second Story R, PS5 and PS4
UPDATE games SET time_typed = 58, time_by = 'launch'
 WHERE np_comm_id IN ('NPWR35698_00', 'NPWR38678_00') AND time_typed IS NULL;
-- Star Ocean The Divine Force, PS5 and both PS4 lists
UPDATE games SET time_typed = 80, time_by = 'launch'
 WHERE np_comm_id IN ('NPWR28604_00', 'NPWR28603_00', 'NPWR28602_00') AND time_typed IS NULL;
-- Star Ocean First Departure R
UPDATE games SET time_typed = 50, time_by = 'launch' WHERE np_comm_id = 'NPWR19233_00' AND time_typed IS NULL;
-- Star Ocean The Last Hope, both PS4 lists. HowLongToBeat says 145 from eight people, but the
-- trophy guide says 450 to 1,000 for the platinum, over three playthroughs. The low end of that.
UPDATE games SET time_typed = 450, time_by = 'launch'
 WHERE np_comm_id IN ('NPWR14334_00', 'NPWR14333_00') AND time_typed IS NULL;
-- Far Cry 6 PS4, to match the 90 hours our own members took on the same list on PS5
UPDATE games SET time_typed = 90, time_by = 'launch' WHERE np_comm_id = 'NPWR18434_00' AND time_typed IS NULL;
-- LEGO Star Wars The Skywalker Saga PS5, to match our own 67 hours on PS4
UPDATE games SET time_typed = 67, time_by = 'launch' WHERE np_comm_id = 'NPWR21757_00' AND time_typed IS NULL;
-- Mass Effect Andromeda
UPDATE games SET time_typed = 91, time_by = 'launch' WHERE np_comm_id = 'NPWR09187_00' AND time_typed IS NULL;
-- Trails in the Sky 1st Chapter
UPDATE games SET time_typed = 72, time_by = 'launch' WHERE np_comm_id = 'NPWR49976_00' AND time_typed IS NULL;
-- Yakuza Kiwami 2 PS5
UPDATE games SET time_typed = 80, time_by = 'launch' WHERE np_comm_id = 'NPWR53333_00' AND time_typed IS NULL;
-- These three go by the headline completionist figure, which sits an hour or two over the median.
-- Kingdom Come Deliverance, PS4 and PS5
UPDATE games SET time_typed = 136, time_by = 'launch'
 WHERE np_comm_id IN ('NPWR13993_00', 'NPWR51055_00') AND time_typed IS NULL;
-- Kingdoms of Amalur Re-Reckoning
UPDATE games SET time_typed = 102, time_by = 'launch' WHERE np_comm_id = 'NPWR18936_00' AND time_typed IS NULL;
-- Immortals Fenyx Rising, PS5 and PS4
UPDATE games SET time_typed = 62, time_by = 'launch'
 WHERE np_comm_id IN ('NPWR21237_00', 'NPWR18488_00') AND time_typed IS NULL;
