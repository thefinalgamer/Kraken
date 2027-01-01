import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { iconOwner, checkNames, untangle, repairNames } from '../jobs/lib/identity.mjs';

/**
 * Leon, 1 January: "its retro city rampage DX not Sly cooper". Real rows, as they were
 * in the database that day.
 */
let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  /* An older Node. */
}
const icon = (id) => `https://image.api.playstation.com/trophy/np/${id}_00166D98/442C.PNG`;
const row = (np_comm_id, title, title_psn, platform, wears, title_locked = null) =>
  ({ np_comm_id, title, title_psn, platform, icon_url: wears && icon(wears), title_locked });

const SLY = 'NPWR03581_00', RETRO = 'NPWR07688_00', GHOST = 'NPWR50362_00';
const chain = () => [
  row(SLY, 'Sly Cooper: Thieves in Time™', 'Water Sort Challenge', 'PS4', SLY, 1),
  row(RETRO, 'Sly Cooper: Thieves in Time™', 'Sly Cooper: Thieves in Time™', 'PS3', SLY),
  row(GHOST, 'Ghost Shooter', 'Retro City Rampage™ DX', 'PS3,PSVITA,PS4', RETRO, 1),
];

test('the game a picture belongs to is read from its address', () => {
  assert.equal(iconOwner(icon(SLY)), SLY);
  assert.equal(iconOwner('https://psnobj.prod.dl.playstation.net/psnobj/NPWR22859_00/d7213b2e.png'), 'NPWR22859_00');
  assert.equal(iconOwner('https://psnobj.prod.dl.playstation.net/psnobj/abc/x.png'), null);
  assert.equal(iconOwner(null), null);
});

test('a crossed row gets its own name, console and picture back', () => {
  const fixes = Object.fromEntries(untangle(chain()).map((f) => [f.id, f]));
  assert.equal(fixes[RETRO].title, 'Retro City Rampage™ DX');
  assert.equal(fixes[RETRO].platform, 'PS3,PSVITA,PS4');
  assert.equal(iconOwner(fixes[RETRO].icon), RETRO);
  assert.equal(fixes[SLY].platform, 'PS3', 'renamed in December, still on the wrong board');
});

test('a borrowed picture is not evidence', () => {
  // Ghost of Tsushima on PS4 was given the PS5 picture by hand in December.
  const rows = [
    row('NPWR22859_00', 'Ghost of Tsushima', 'Ghost of Tsushima', 'PS5,PSPC', 'NPWR22859_00'),
    row('NPWR15120_00', 'Ghost of Tsushima', 'Nickelodeon All-Star Brawl', 'PS4', 'NPWR22859_00', 1),
  ];
  assert.deepEqual(untangle(rows), []);
});

test('two neighbours that disagree settle nothing', () => {
  const rows = [
    row(RETRO, 'x', 'x', 'PS3', SLY),
    row('NPWR00001_00', 'a', 'One', 'PS4', RETRO),
    row('NPWR00002_00', 'b', 'Two', 'PS4', RETRO),
  ];
  assert.ok(!untangle(rows).some((f) => f.id === RETRO));
});

test('the nightly repair, on a real database', { skip: !DatabaseSync && 'no SQLite' }, async () => {
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE games (np_comm_id TEXT PRIMARY KEY, title TEXT, title_psn TEXT, title_search TEXT, title_locked INTEGER, platform TEXT, icon_url TEXT)');
  for (const r of [...chain(), row('NPWR00009_00', 'Fine', 'Fine', 'PS5', 'NPWR00009_00')]) {
    d.prepare('INSERT INTO games VALUES (?,?,?,?,?,?,?)').run(r.np_comm_id, r.title, r.title_psn, 'old', r.title_locked, r.platform, r.icon_url);
  }
  const db = { query: async (s, p = []) => d.prepare(s).all(...p), run: async (s, p = []) => d.prepare(s).run(...p) };
  assert.equal(await repairNames(db), 2);
  const get = (id) => d.prepare('SELECT * FROM games WHERE np_comm_id = ?').get(id);
  assert.equal(get(RETRO).title, 'Retro City Rampage™ DX');
  assert.match(get(RETRO).title_search, /retro/);
  assert.equal(get(SLY).platform, 'PS3');
  assert.equal(get(SLY).title, 'Sly Cooper: Thieves in Time™', 'a name typed by hand is kept');
  assert.equal(get('NPWR00009_00').title_search, 'old', 'a good row is not touched');
  assert.equal(await repairNames(db), 0, 'and it does not go round again');
});

const psn = (id, name, platform, wears = id) =>
  ({ npCommunicationId: id, trophyTitleName: name, trophyTitlePlatform: platform, trophyTitleIconUrl: wears && icon(wears) });
const held = (rows) => new Map(rows.map((r) => [r.np_comm_id, r]));

test('an update corrects a wrong row, and leaves the right ones alone', () => {
  const { fixes, crossed } = checkNames(
    [psn(SLY, 'Sly Cooper: Thieves in Time™', 'PS3'), psn(RETRO, 'Retro City Rampage™ DX', 'PS3,PSVITA,PS4'), psn('NPWR00009_00', ' Fine ', 'PS5')],
    held([...chain(), row('NPWR00009_00', 'Fine', 'Fine', 'PS5', 'NPWR00009_00')]),
  );
  assert.equal(crossed, 0);
  assert.deepEqual(fixes.map((f) => f.id), [SLY, RETRO]);
});

test('a name with "Trophies" taken off the end is not put back', () => {
  const id = 'NPWR00009_00';
  // PSN's raw name against a row stored before, and after, the suffix was dropped.
  for (const kept of ['Battlefield 4 Trophies', 'Battlefield 4', null]) {
    const { fixes } = checkNames(
      [psn(id, 'Battlefield 4 Trophies', 'PS4')],
      held([row(id, 'Battlefield 4', kept, 'PS4', id)]),
    );
    assert.deepEqual(fixes, [], String(kept));
  }
  const { fixes } = checkNames(
    [psn(id, 'Battlefield 4 Trophies', 'PS4')], held([row(id, 'Sly', 'Sly', 'PS3', SLY)]),
  );
  assert.equal(fixes[0].title, 'Battlefield 4', 'and a repaired row gets the clean one');
});

test('a crossed answer from PSN is never saved over a good row', () => {
  const rows = [
    psn(RETRO, 'Sly Cooper: Thieves in Time™', 'PS3', SLY),
    { ...psn('NPWR22859_00', 'Retro City Rampage™ DX', 'PS4'), trophyTitleIconUrl: 'https://psnobj.prod.dl.playstation.net/a.png' },
  ];
  const { fixes, crossed } = checkNames(rows, held([
    row(RETRO, 'Retro City Rampage™ DX', 'Retro City Rampage™ DX', 'PS4', RETRO),
    row('NPWR22859_00', 'Ghost of Tsushima', 'Ghost of Tsushima', 'PS5', null),
  ]));
  assert.equal(crossed, 1);
  assert.deepEqual(fixes, []);
  assert.equal(rows[0].trophyTitleName, 'Retro City Rampage™ DX');
  assert.equal(rows[0].trophyTitlePlatform, 'PS4');
  assert.equal(rows[1].trophyTitleName, 'Ghost of Tsushima', 'no id in its picture, so not trusted either');
});

test('both jobs use it, before anything reads the names', async () => {
  const scan = await readFile(new URL('../jobs/scan.mjs', import.meta.url), 'utf8');
  assert.ok(scan.indexOf('checkNames(gameRows') < scan.indexOf('const stale = new Set('));
  const rescore = await readFile(new URL('../jobs/rescore.mjs', import.meta.url), 'utf8');
  assert.ok(rescore.indexOf('await repairNames(db)') < rescore.indexOf('await settleConsoles('));
});
