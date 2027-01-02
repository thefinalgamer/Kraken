import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { bodyOf } from './helpers.mjs';
import { displayBanked } from '../shared/scoring.mjs';

/**
 * The trophy pop. GET /overlay/<name>/pop
 *
 * Its own source, so it can be placed anywhere, which means it has to survive
 * being empty for hours at a time and must never leave anything on the screen
 * it did not mean to.
 */
const mod = await import('../functions/overlay/[name]/pop.js');

const MIN = 60000;
const NOW = Date.now();

const MEMBER = {
  psn_account_id: 'acct-1', psn_online_id: 'Pelzio', completion: 92.55,
  rank: 2, prev_rank: 3, overlay_seen_at: NOW - 60 * MIN,
};

const TROPHY = {
  np_comm_id: 'NPWR_INDY', trophy_id: 12, earned_at: NOW - 2 * MIN,
  name: 'Grail Diary Complete', type: 'gold', points: 445,
  game: 'Indiana Jones and the Great Circle',
};

let writes = [];

const fakeEnv = ({ member = MEMBER, trophy = TROPHY, throwOnLog = false } = {}) => ({
  DB: {
    prepare(sql) {
      return {
        bind: (...args) => ({
          first: async () => {
            if (sql.includes('FROM members')) return member;
            if (throwOnLog) throw new Error('no such table: member_trophies');
            return trophy;
          },
          run: async () => {
            writes.push({ sql, args });
            return { success: true };
          },
        }),
      };
    },
  },
});

const render = async (opts = {}, qs = '') => {
  writes = [];
  const res = await mod.onRequestGet({
    env: fakeEnv(opts),
    request: new Request(`https://platinumintel.co.uk/overlay/Pelzio/pop${qs}`),
    params: { name: 'Pelzio' },
  });
  return { res, out: await res.text(), writes };
};

const isEmpty = (out) =>
  bodyOf(out).replace(/<\/style>|<\/head>|<body>|<\/body>|<\/html>|\s/g, '') === '';

test('it shows a trophy earned two minutes ago', async () => {
  const { out } = await render();
  const body = bodyOf(out);
  assert.match(body, /Grail Diary Complete/);
  assert.match(body, /Indiana Jones/, 'and which game it came from');
  const paid = displayBanked(TROPHY.points, MEMBER.completion);
  assert.match(body, new RegExp(`\\+${paid.toLocaleString('en-GB')}`), 'banked, not raw');
  assert.match(body, /trophy\/gold\.png/, 'with the gold frames');
});

test('a trophy pops once and never again', async () => {
  /**
   * The page repaints every twenty seconds. Without the marker, a trophy
   * earned at 9:04 would pop again at 9:04:20 and 9:04:40, and a celebration
   * that repeats is not a celebration.
   */
  const { writes: w } = await render();
  const move = w.find((x) => x.sql.includes('overlay_seen_at'));
  assert.ok(move, 'the marker moves');
  assert.deepEqual(move.args, [TROPHY.earned_at, 'acct-1'], 'to this trophy, for this member');
});

test('the very first run shows nothing and starts the clock', async () => {
  /**
   * Adding the source must not fire their most recent platinum from March at
   * an audience with no idea what they are looking at.
   */
  const { out, writes: w } = await render({ member: { ...MEMBER, overlay_seen_at: null } });
  assert.ok(isEmpty(out), 'nothing on screen');
  const move = w.find((x) => x.sql.includes('overlay_seen_at'));
  assert.ok(move, 'but the marker is set');
  assert.ok(Math.abs(move.args[0] - Date.now()) < 5000, 'to now, not to zero');
});

test('a night of offline trophies is skipped, not queued', async () => {
  /**
   * Somebody plays offline and syncs forty trophies at midnight. Without a
   * ceiling the overlay would work through them one every twenty seconds for a
   * quarter of an hour, long after anybody watching had gone.
   */
  const stale = { ...TROPHY, earned_at: NOW - 90 * MIN };
  const { out, writes: w } = await render({ trophy: stale });
  assert.ok(isEmpty(out), 'too old to announce');
  assert.equal(
    w.find((x) => x.sql.includes('overlay_seen_at'))?.args[0],
    stale.earned_at,
    'and the marker still moves past it',
  );
});

test('nothing to show means an empty page, never a leftover card', async () => {
  const { out, res } = await render({ trophy: null });
  assert.ok(isEmpty(out));
  assert.match(res.headers.get('cache-control'), /no-store/, 'and it asks again next time');
  assert.match(out, /<meta http-equiv="refresh" content="10">/, 'still repainting');
});

test('the card removes itself rather than sitting there until the refresh', async () => {
  const { out } = await render();
  // One run, filling forwards, so the last keyframe (invisible) is what sticks.
  assert.match(out, /animation:popin [\d.]+s [^;]*1 forwards/, 'plays once and stays gone');
  const popin = /@keyframes popin\{.*/.exec(out)[0];
  assert.match(popin, /100\.00%\{opacity:0/, 'ending invisible');
  // And it is over before the page reloads, or the end would be cut off.
  const secs = Number(/animation:popin ([\d.]+)s/.exec(out)[1]);
  assert.ok(secs < Number(/content="(\d+)"/.exec(out)[1]), 'inside one refresh');
});

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  /* An older Node. */
}

test('the climb is the one this trophy won, and no other', { skip: !DatabaseSync && 'no SQLite' }, async () => {
  /**
   * Martin, 1 January: it "shows a new rank if they push to a new one". It used to show
   * whatever their last update had moved, on every trophy until the next one.
   *
   * Real SQL. Full completion, so a point is a point. Ahead of him: 1,000 and 1,300.
   */
  const d = new DatabaseSync(':memory:');
  d.exec(`CREATE TABLE members (psn_account_id TEXT, psn_online_id TEXT, completion REAL, rank INTEGER,
      prev_rank INTEGER, points INTEGER, raw_points INTEGER, overlay_seen_at INTEGER, last_update_at INTEGER,
      twitch_login TEXT, live_since INTEGER, live_checked_at INTEGER);
    CREATE TABLE trophies (np_comm_id TEXT, trophy_id INTEGER, name TEXT, type TEXT, points INTEGER,
      earned_rate REAL, local_earned INTEGER, boost INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE games (np_comm_id TEXT, title TEXT, local_started INTEGER);
    CREATE TABLE member_trophies (psn_account_id TEXT, np_comm_id TEXT, trophy_id INTEGER, earned_at INTEGER);
    INSERT INTO games VALUES ('G', 'Game', NULL);`);
  const who = d.prepare('INSERT INTO members VALUES (?,?,100,?,?,?,?,?,?,NULL,NULL,NULL)');
  who.run('top', 'Top', 1, 1, 1300, 1300, 0, 0);
  who.run('mid', 'Mid', 2, 2, 1000, 1000, 0, 0);
  // prev_rank 9: the last update moved him six places, which is not this trophy's doing.
  who.run('me', 'Pelzio', 3, 9, 800, 800, NOW - 60 * MIN, NOW - 60 * MIN);
  const env = { DB: { prepare: (sql) => ({ bind: (...a) => ({
    first: async () => d.prepare(sql).get(...a) ?? null,
    run: async () => d.prepare(sql).run(...a),
  }) }) } };
  let id = 0;
  const earn = async (points, minutesAgo, type = 'silver') => {
    id += 1;
    d.prepare('INSERT INTO trophies VALUES (?,?,?,?,?,5,NULL,0)').run('G', id, `T${id}`, type, points);
    d.prepare('INSERT INTO member_trophies VALUES (?,?,?,?)').run('me', 'G', id, NOW - minutesAgo * MIN);
    const res = await mod.onRequestGet({
      env, request: new Request('https://x/overlay/Pelzio/pop'), params: { name: 'Pelzio' },
    });
    return bodyOf(await res.text());
  };
  const climb = (body) => /<s>(\w+)<\/s><u><\/u><span>(\w+)<\/span>/.exec(body)?.slice(1).join(' to ') ?? null;

  assert.equal(climb(await earn(100, 9)), null, '900: nobody passed, so nothing said');
  assert.equal(climb(await earn(150, 8)), '3rd to 2nd', '1,050: past the 1,000');
  assert.equal(climb(await earn(50, 7)), null, '1,100: still 2nd, and not said twice');
  assert.equal(climb(await earn(400, 6)), '2nd to 1st', '1,500: top');

  // They ran /update: the total now holds everything, and is not added up again.
  d.prepare('UPDATE members SET raw_points = 1310, last_update_at = ? WHERE psn_account_id = ?').run(NOW, 'me');
  assert.equal(climb(await earn(20, 5)), '2nd to 1st', '1,290 without it, 1,310 with');

  // Two in the same second, which is how a platinum always lands.
  d.prepare('INSERT INTO trophies VALUES (?,?,?,?,?,5,NULL,0)').run('G', 90, 'The platinum', 'platinum', 5);
  d.prepare('INSERT INTO member_trophies VALUES (?,?,?,?)').run('me', 'G', 90, NOW - 4 * MIN);
  assert.match(await earn(5, 4, 'bronze'), /The platinum/, 'the platinum is the one to show');
});

test('a climb that cannot be worked out is left off, never guessed', async () => {
  const body = bodyOf((await render()).out);
  assert.match(body, /Grail Diary/);
  assert.ok(!body.includes('class="climb"'), 'no total to work from');
});

test('test mode loops, says it is a test, and touches nothing', async () => {
  /**
   * You cannot position a box you only see once every few hours. Martin: "i
   * dont know if i can set up a quick test thing or not".
   */
  const { out, writes: w } = await render({}, '?test=platinum');
  const body = bodyOf(out);
  assert.match(body, /class="pop demo"/, 'looping');
  assert.match(body, /Test trophy/i, 'and honest about what it is');
  assert.match(body, /trophy\/plat\.png/, 'in the metal asked for');
  assert.ok(!out.includes('http-equiv="refresh"'), 'no reload fighting the loop');
  assert.deepEqual(w, [], 'a test must not move anybody real marker');
});

test('a junk metal in test mode falls back rather than 404ing the image', async () => {
  const body = bodyOf((await render({}, '?test=../../etc/passwd')).out);
  assert.match(body, /trophy\/gold\.png/, 'whitelisted, never interpolated');
  assert.ok(!body.includes('passwd'), 'and nothing from the query reaches the markup');
});

// The logo plays the trophy in, for about a second. Martin's idea, 1 January. No name.
test('it carries no name or address, like the bar', async () => {
  const { out } = await render();
  for (const brand of ['Platinum Intel', 'platinumintel', 'kraken', 'discord.gg']) {
    assert.ok(!out.toLowerCase().includes(brand.toLowerCase()), `"${brand}" is on the pop`);
  }
});

test('the background is transparent and nothing scrolls', async () => {
  const { out } = await render();
  assert.match(out, /html,body\{margin:0;background:transparent;overflow:hidden\}/);
  assert.ok(!out.includes('<script'), 'no JavaScript in a browser source');
});

test('a database without the trophy log renders empty instead of erroring', async () => {
  /**
   * Migrations 016 and 018 might not have run. An overlay is the last place
   * that should turn into a stack trace on somebody's stream.
   */
  const { res, out } = await render({ throwOnLog: true });
  assert.equal(res.status, 200);
  assert.ok(isEmpty(out));
});

test('the turn runs fast enough not to read as a stutter', async () => {
  /**
   * Martin: "the trophy spin is a tad slow so it looks like its stuttering a
   * bit". He was right, and the number says why: thirty six frames over six
   * seconds is six a second. Frames per second is what matters here, not
   * either number on its own, so this asserts the product rather than the
   * duration somebody might tune in isolation.
   */
  const { out } = await render({}, '?test=gold');
  const [, secs, frames] = /animation:turn ([\d.]+)s steps\((\d+)\)/.exec(out) ?? [];
  const fps = Number(frames) / Number(secs);
  assert.ok(fps >= 15, `${fps.toFixed(1)} frames a second reads as stepping, not turning`);
});

test('the frames it points at are actually committed', async () => {
  for (const metal of ['plat', 'gold', 'silver', 'bronze']) {
    const buf = await readFile(new URL(`../public/trophy/${metal}.png`, import.meta.url));
    assert.ok(buf.length > 10000, `${metal}.png looks empty`);
    // 72 frames of 104px, so the strip is 7488 wide. The PNG header carries the
    // dimensions at a fixed offset, which is enough to catch a half-written or
    // resized strip without a decoder.
    assert.equal(buf.readUInt32BE(16), 104 * 72, `${metal}.png is not 72 frames`);
    assert.equal(buf.readUInt32BE(20), 104, `${metal}.png is not 104 tall`);
  }

  const gen = await readFile(new URL('../tools/trophy-frames.py', import.meta.url), 'utf8');
  assert.match(gen, /FRAMES = 72/, 'and the generator still agrees');
  assert.match(gen, /SIZE  = 104/);
});

test('nothing static is hidden underneath a dynamic route', async () => {
  /**
   * THE BUG THIS EXISTS FOR, and it cost an evening.
   *
   * The trophy frames were committed to public/overlay/. A Pages Function
   * beats a static file on the same path, so a request for /overlay/gold.png
   * went to the /overlay/<name> route, which looked for a hunter called
   * "gold.png", found nobody, and served an empty bar. Martin loaded it in
   * Chrome and got a black page whose tab said "overlay", which is the whole
   * diagnosis in one word: it was not a missing image, it was the wrong
   * handler answering.
   *
   * The rule: if functions/<x>/ takes a dynamic segment, then public/<x>/ is
   * unreachable and must not exist. This walks both trees rather than checking
   * the one directory that caught us.
   */
  const dynamic = [];
  for (const dir of await readdir('functions', { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith('_')) continue;
    const inside = await readdir(`functions/${dir.name}`);
    if (inside.some((f) => f.startsWith('['))) dynamic.push(dir.name);
  }
  assert.ok(dynamic.includes('overlay'), 'the walk found the route that caused this');

  for (const name of dynamic) {
    const hidden = await stat(`public/${name}`).then(() => true, () => false);
    assert.ok(
      !hidden,
      `public/${name}/ can never be served: functions/${name}/ answers that path first`,
    );
  }
});

test('a trophy that pays nothing says why instead of showing a gap', async () => {
  /**
   * Martin: "leon popped a trophy on stream, the pop up only showed the trophy,
   * but no points". Nothing was broken. A trophy half the world already has
   * pays zero here by design, and one worth a single raw point floors to zero
   * once a completion under 100% multiplies it. Both are correct and both left
   * an empty slot where the number goes, which in front of an audience reads as
   * the overlay failing.
   *
   * The rarity is the reason there are no points, so the rarity is what goes
   * there.
   */
  const { out } = await render({
    trophy: { ...TROPHY, points: 0, earned_rate: 62.4 },
  });

  assert.ok(out.includes('62.4%'), 'the rarity is shown');
  assert.ok(out.includes('have it'), 'and labelled');
  assert.ok(!out.includes('+0'), 'never a nought against somebody\'s name');
  assert.match(out, /class="gain none"/, 'and it is not wearing the gain colour');
});

test('points still win when there are any', async () => {
  const { out } = await render({
    trophy: { ...TROPHY, points: 300, earned_rate: 4.2 },
  });
  assert.ok(out.includes('points'), 'the points label');
  assert.ok(!out.includes('have it'), 'and no rarity competing with it');
});

test('an unpriced trophy shows neither rather than guessing', async () => {
  const { out } = await render({
    trophy: { ...TROPHY, points: 0, earned_rate: null },
  });
  assert.ok(!out.includes('have it'), 'nothing invented from a null');
  assert.ok(!out.includes('+0'), 'and still no nought');
});

/* ---- the pop and the website must agree (11 September) ---- */

const SAILOR = {
  np_comm_id: 'NPWR_SOT', trophy_id: 4, earned_at: NOW - 2 * MIN,
  name: 'Sailor of the Merchant Alliance', type: 'gold',
  earned_rate: 0.1, game: 'Sea of Thieves',
  points: 695,          // priced when 2 of the 15 owners had it
  local_earned: 2, local_started: 15,
};

test('the pop prices the trophy with the person who just earned it counted', async () => {
  /**
   * LEON'S CLIP. The pop said +604, the website said 587 and his own page said
   * 510, and all three were the same sum at different moments: the local
   * multiplier counts how many of US have a trophy, and the poll writes the row
   * before anything has counted him. 695 x 87% = 604 was the price from when he
   * did not have it; once counted it is 587, and 587 x 87% = 510.
   */
  const { out } = await render({
    member: { ...MEMBER, completion: 87.8, last_update_at: NOW - 3 * 60 * MIN },
    trophy: SAILOR,
  });
  const body = bodyOf(out);
  assert.match(body, /\+510/, 'the figure his own page will show');
  assert.ok(!body.includes('604'), 'not the price from before he had it');
  assert.ok(!body.includes('587'), 'and not the unmultiplied one either');
});

test('once their scan has counted it, the stored price is used as it stands', async () => {
  /**
   * A scan is the only thing that runs the settle, so a member who has updated
   * since the trophy landed already has the settled figure in the column.
   * Correcting it again would take the same 15% off twice.
   */
  const { out } = await render({
    member: { ...MEMBER, completion: 87.8, last_update_at: NOW - MIN },
    trophy: { ...SAILOR, points: 587, local_earned: 3 },
  });
  assert.match(bodyOf(out), /\+510/);
});

test('a database with no local counts is left exactly as it was', async () => {
  const { out } = await render({
    member: { ...MEMBER, completion: 87.8 },
    trophy: { ...SAILOR, local_earned: null, local_started: null },
  });
  assert.match(bodyOf(out), new RegExp(`\\+${displayBanked(695, 87.8)}`));
});

/* ---- 16 September: not paying for browser sources nobody is watching ---- */

const OFF_AIR = {
  ...MEMBER, twitch_login: 'pelzio', live_since: null, live_checked_at: NOW - 60000,
};

test('a channel Twitch says is dark gets one query and a slow refresh', async () => {
  /**
   * OBS keeps a browser source running whether or not the scene is on air, so
   * somebody who leaves it open all day was asking this page 8,640 times and
   * ringing the Worker another 8,640, for nothing. D1 metrics, 15 September:
   * two billion rows read in a day.
   */
  const { out, writes } = await render({ member: OFF_AIR });

  assert.match(out, /http-equiv="refresh" content="60"/, 'a minute, not ten seconds');
  assert.ok(isEmpty(out), 'and nothing is drawn');
  assert.deepEqual(writes, [], 'no marker write either');
});

test('a member with no channel linked keeps the fast refresh', async () => {
  /**
   * NO CHANNEL IS NOT EVIDENCE OF BEING OFF AIR. The overlay has always worked
   * for anybody with an account, and somebody streaming on YouTube would
   * otherwise get a pop that fires a minute late for no reason they could ever
   * work out.
   */
  const { out } = await render({ member: { ...MEMBER, twitch_login: null } });
  assert.match(out, /http-equiv="refresh" content="10"/);
});

test('a stale live check is treated as off air, not as live forever', async () => {
  // live_since set but nobody has asked Twitch in half an hour: that is a
  // check that stopped running, not a stream that never ends.
  const { out } = await render({
    member: { ...MEMBER, twitch_login: 'pelzio', live_since: NOW - 3 * 60 * MIN,
      live_checked_at: NOW - 40 * MIN },
  });
  assert.match(out, /content="60"/);
});

test('live means live: the pop still fires in ten seconds', async () => {
  const { out } = await render({
    member: { ...MEMBER, twitch_login: 'pelzio', live_since: NOW - 30 * MIN,
      live_checked_at: NOW - MIN },
  });
  assert.match(out, /content="10"/);
  assert.match(bodyOf(out), /Grail Diary Complete/, 'and still shows the trophy');
});

test('the card fits the box people were told to make', async () => {
  // 560 by 140, in the /overlay reply. Anything wider is cut off by OBS.
  const { out } = await render({}, '?test=gold');
  const px = (re) => Number(re.exec(out)[1]);
  const wide = 15 + px(/\.hub\{position:relative;width:(\d+)px/) +
    px(/\.body>div\{width:(\d+)px/) + 3 + px(/\.gain>div\{width:(\d+)px/) + 3;
  const lean = 112 * Math.tan((14 * Math.PI) / 180);
  assert.ok(wide + lean <= 560, `${Math.round(wide + lean)} is wider than 560`);
  const bot = await readFile(new URL('../worker/src/index.mjs', import.meta.url), 'utf8');
  assert.match(bot, /Width 560, height 140/);
});
