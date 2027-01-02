import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bodyOf } from './helpers.mjs';

/** Same thousands separator the page uses, so expectations read like the bar. */
const n = (v) => Number(v).toLocaleString('en-GB');
import { displayBanked, applyCompletion, boostWithin } from '../shared/scoring.mjs';

/**
 * The stream overlay. GET /overlay/<name>
 *
 * This one is not a page, it is a browser source sitting on top of somebody
 * else's gameplay, and almost every test here is about that difference: no
 * branding on it, no background behind it, no error card across their screen,
 * and no query that reads a library to print one line.
 */
const mod = await import('../functions/overlay/[name].js');

const MEMBER = {
  psn_account_id: 'acct-1', psn_online_id: 'Pelzio', rank: 2, points: 148220,
  completion: 92.55, platinum: 143, gold: 1050, silver: 1203, bronze: 2201,
  projects: 159, completed: 144,
};

// Nine own it here, three have the platinum, so the multiplier is real.
const PLAYING = {
  np_comm_id: 'NPWR_INDY', title: 'Indiana Jones and the Great Circle',
  platform: 'PS5', icon_url: 'https://x.test/indy.png', trophy_count: 46,
  max_points: 3948, local_started: 9, unobtainable: 0,
  points: 1410, progress: 90, earned_total: 43,
};

let lastPlayingSql = '';
let lastPlayingBind = [];
let lastConsole = null;
let priced = 0;

const fakeEnv = ({ member = MEMBER, playing = PLAYING, total = 70, ahead = null, onStream = 0,
  elsewhere = 0, prices = [], place = null } = {}) => ({
  DB: {
    prepare(sql) {
      return {
        bind: (...args) => ({
          first: async () => {
            if (sql.includes('FROM member_trophies')) return { c: onStream + elsewhere, here: onStream };
            if (sql.includes('FROM member_consoles')) {
              lastConsole = args[1];
              return place;
            }
            // The rank lookup and the member lookup are both FROM members, so
            // the stub has to tell them apart by what they select.
            if (sql.includes('SELECT rank, points')) return ahead;
            if (sql.includes('FROM members')) return member;
            lastPlayingSql = sql;
            lastPlayingBind = args;
            return playing;
          },
          all: async () => {
            priced += 1;
            return { results: prices };
          },
        }),
        // Only the ranked-count query is bound to nothing.
        first: async () => ({ c: total }),
      };
    },
  },
});

const render = async (opts = {}, qs = '') => {
  const res = await mod.onRequestGet({
    env: fakeEnv(opts),
    request: new Request(`https://platinumintel.co.uk/overlay/Pelzio${qs}`),
    params: { name: 'Pelzio' },
  });
  return { res, out: await res.text() };
};

test('it carries no branding of any kind', async () => {
  /**
   * THE RULE THE WHOLE FEATURE HANGS ON. Martin: "i dont want it to be OH LET
   * ME BRAND YOUR CHANNEL". An overlay that advertises a Discord comes off the
   * layout in a week, and the thing that actually spreads it is chat asking
   * the streamer what the bar is.
   *
   * This checks the WHOLE document rather than the body, because a logo hidden
   * in a background-image in the stylesheet would be just as visible on screen
   * as one in the markup.
   */
  const { out } = await render();
  for (const brand of ['Platinum Intel', 'platinumintel', 'Kraken', 'discord.gg', 'kofi', 'Ko-fi']) {
    assert.ok(!out.toLowerCase().includes(brand.toLowerCase()), `"${brand}" is on the overlay`);
  }
  assert.ok(!out.includes('<img src="/Kraken'), 'no mark');
});

test('the background is transparent, so it does not black out the gameplay', async () => {
  const { out } = await render();
  assert.match(out, /html,body\{margin:0;background:transparent\}/, 'the body paints nothing');
  // The bar itself is allowed a surface. That is the point of it.
  assert.match(out, /\.bar\{[\s\S]*?background:linear-gradient/, 'but the bar has one');
});

test('it repaints itself without any JavaScript', async () => {
  const { out } = await render();
  assert.match(out, /<meta http-equiv="refresh" content="60">/, 'a meta refresh, not a script');
  assert.ok(!out.includes('<script'), 'no script tag anywhere');
  assert.ok(!/on(load|click|error)=/.test(out), 'and no inline handlers');
});

test('the three zones, in the order they were asked for', async () => {
  const body = bodyOf((await render()).out);
  const game = body.indexOf('Indiana Jones');
  const points = body.indexOf('class="pts"');
  const rank = body.indexOf('class="rank"');
  const cups = body.indexOf('class="cups"');

  assert.ok(game > 0 && points > game, 'the game comes before ours');
  assert.ok(cups > rank, 'and the cabinet comes last');

  /**
   * POINTS LEAD THE MIDDLE, NOT RANK. Martin: "i wouldnt start with rank i
   * would start with points since its next to the game". The points are about
   * the game, so they belong beside it; the rank is about the person.
   */
  assert.ok(points < rank, 'points before rank inside the middle');
});

test('the middle is the only part that can be switched off', async () => {
  const on = bodyOf((await render()).out);
  const off = bodyOf((await render({}, '?mid=0')).out);

  assert.match(on, /class="rank"/, 'rank shows by default');
  assert.ok(!off.includes('class="rank"'), 'and goes with the middle');
  assert.ok(!off.includes('class="pts"'), 'so do the points');

  // The two ends must survive, and the gap they leave must be a spacer rather
  // than a jump.
  assert.match(off, /Indiana Jones/, 'the game stays');
  assert.match(off, /class="cups"/, 'so does the cabinet');
  assert.match(off, /class="spacer"/, 'and the middle leaves a hole, not a shuffle');
});

test('the hours slot is gone, and so is the clock that drew it', async () => {
  /**
   * IT WAS RESERVED SPACE and it is not any more. Martin asked for the slot so
   * the streaming board would have somewhere to land: "just have a space ready
   * for it". It then sat at half opacity reading 00.0h on every bar for weeks,
   * which is a feature announcing that it does not work.
   *
   * He went off the metric as well, which is the better reason: "i dont think
   * it makes much sense, wow this guy streams more than me ? so what". Hours
   * measure endurance, not hunting. When the streaming board lands it wants
   * what happened in those hours rather than the hours, and none of that fits
   * a slot shaped like a clock.
   */
  const body = bodyOf((await render()).out);
  assert.ok(!body.includes('00.0h'), 'no placeholder');
  assert.ok(!body.includes('class="seg hold"'), 'and no empty segment holding its place');

  const src = readFileSync(fileURLToPath(new URL('../functions/overlay/[name].js', import.meta.url)), 'utf8');
  assert.ok(!/const CLOCK =/.test(src), 'the icon it used went with it');
});

test('what nobody watching could read is not on the bar', async () => {
  /**
   * The multiplier and the game's own cups, both off since 1 January. Martin, on his own
   * overlay: "whats the bronze 17 trophy?" If he had to ask, so does everybody watching.
   */
  const { out } = await render({ playing: { ...PLAYING, earned_gold: 3, earned_bronze: 40 } });
  const body = bodyOf(out);
  assert.ok(!/boost|&times;/.test(body));
  assert.ok(!body.includes('gcups'));
  assert.ok(!lastPlayingSql.includes('plat_local'), 'and nothing is read for them');
});

test('points are banked through the completion, like every other surface', async () => {
  /**
   * The same trap the hunter page fell into: `mg.points` is the price list for
   * the game, identical for everybody holding those trophies, and printing it
   * raw tells two members with very different completions that they are
   * getting the same number.
   */
  const body = bodyOf((await render()).out);
  const got = displayBanked(PLAYING.points, MEMBER.completion);
  const max = displayBanked(PLAYING.max_points, MEMBER.completion);
  assert.ok(got < PLAYING.points, 'the fixture actually exercises the multiplier');
  assert.match(body, new RegExp(got.toLocaleString('en-GB')), 'banked, not raw');
  assert.match(body, new RegExp(max.toLocaleString('en-GB')), 'out of the banked full');
});

test('the cabinet is started against completed, with the account percent', async () => {
  const body = bodyOf((await render()).out);
  assert.match(body, /144\/159/, 'completed out of started');
  assert.match(body, /92\.55%/, 'and their completion');
  assert.match(body, /143/, 'platinums');
  assert.match(body, /2,201/, 'and bronzes, formatted');
});

test('a name nobody has shows nothing at all, and is not cached', async () => {
  /**
   * A visible "no such hunter" card would sit across somebody's gameplay for a
   * whole stream, and they would have no idea where it came from. Empty is the
   * only safe failure for something living in another person's layout.
   */
  const { res, out } = await render({ member: null });
  assert.equal(res.status, 404);
  // Two stylesheets now: the sheet, then the one line carrying the size dial.
  const empty = out.slice(out.lastIndexOf('</style>'))
    .replace(/<\/style>|<\/head>|<body>|<\/body>|<\/html>|\s/g, '');
  assert.equal(empty, '', 'nothing between body and the end of the document');
  assert.match(res.headers.get('cache-control'), /no-store/, 'a typo must not stick');
});

test('one row for the game, and it leans on the index that makes that possible', async () => {
  /**
   * THIS IS THE COST TEST. It runs every sixty seconds for as long as somebody
   * streams. MRTheChez owns 1,512 games, so a query that sorted a library to
   * find one row would read close to a million rows over one evening, against
   * a free tier of five million a day for the entire board.
   */
  await render();
  assert.match(lastPlayingSql, /LIMIT 1/, 'one row');
  assert.match(lastPlayingSql, /ORDER BY COALESCE\(mg\.last_played_at/, 'newest first');
  assert.deepEqual(lastPlayingBind, ['acct-1'], 'scoped to one member');
  assert.ok(!/COUNT\(\*\)[\s\S]*FROM member_games/.test(lastPlayingSql), 'nothing counted');

  const migration = await readFile(
    new URL('../migrations/017-overlay-recent.sql', import.meta.url), 'utf8',
  );
  assert.match(
    migration,
    /ON member_games\(psn_account_id, last_played_at DESC\)/,
    'and the index that ORDER BY needs actually exists',
  );
});

test('it caches for less time than it refreshes', async () => {
  // A five minute cache on a bar that repaints every sixty seconds would mean
  // four out of five repaints showed the same numbers back.
  const { res } = await render();
  const max = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control'))?.[1]);
  assert.ok(max > 0 && max <= 30, `cache ${max}s should sit under the refresh`);
});

test('position is a whitelist, not a string from the query', async () => {
  const bottom = bodyOf((await render()).out);
  assert.match(bottom, /class="bar bottom"/, 'bottom by default');

  const top = bodyOf((await render({}, '?pos=top')).out);
  assert.match(top, /class="bar top"/);

  const junk = bodyOf((await render({}, '?pos=" onload="alert(1)')).out);
  assert.match(junk, /class="bar bottom"/, 'anything else falls back');
  assert.ok(!junk.includes('onload'), 'and never reaches the markup');
});

test('a member the scan has not reached yet still renders', async () => {
  /**
   * Somebody registers, adds the overlay before their first scan finishes, and
   * goes live. Their cabinet is known from their member row; the game is not.
   * The bar has to survive that rather than throw a 500 into OBS.
   */
  const { res, out } = await render({ playing: null });
  const body = bodyOf(out);
  assert.equal(res.status, 200);
  assert.match(body, /Nothing scanned yet/);
  assert.match(body, /class="cups"/, 'the cabinet still shows');
  assert.ok(!body.includes('class="pts"'), 'and the middle has nothing to say');
});

test('a flagged game says so on the bar', async () => {
  const body = bodyOf((await render({ playing: { ...PLAYING, unobtainable: 1 } })).out);
  assert.match(body, /class="warn"/, 'the mark is there');
});

test('the ordinal is right, including the teens', async () => {
  for (const [rank, mark] of [[1, 'st'], [2, 'nd'], [3, 'rd'], [4, 'th'],
    [11, 'th'], [12, 'th'], [13, 'th'], [21, 'st'], [22, 'nd'], [23, 'rd']]) {
    const body = bodyOf((await render({ member: { ...MEMBER, rank } })).out);
    assert.match(body, new RegExp(`>${rank}<sup>${mark}</sup>`), `${rank}${mark}`);
  }
});

test('the size dial is a dial, and it is clamped', async () => {
  /**
   * "text is very small" came back from more than one person, and no single
   * number fixes it: people stream at 1080 and at 1440 with layouts of every
   * size. The bar is sized in em off one root value, so this is one parameter
   * rather than a redesign. Clamped, because a URL handed to a streamer must
   * not be able to draw a bar taller than their game.
   */
  assert.match((await render()).out, /--s:1\}/, 'normal by default');
  assert.match((await render({}, '?scale=125')).out, /--s:1\.25\}/);
  assert.match((await render({}, '?scale=900')).out, /--s:2\}/, 'clamped at the top');
  assert.match((await render({}, '?scale=10')).out, /--s:0\.7\}/, 'and at the bottom');
  assert.match((await render({}, '?scale=nonsense')).out, /--s:1\}/, 'junk falls back');
});

test('nothing on the bar is grey', async () => {
  /**
   * Martin: "the gray text is almost impossible to see with backgrounds so keep
   * it white". The site's palette does not transfer here, because a page has a
   * dark surface behind it and this has whatever the game is doing. Hierarchy
   * is carried by weight and size, and every scrap of text sits on its own
   * shadow so it never depends on the panel behind it.
   */
  const { out } = await render();
  const vars = out.slice(out.indexOf(':root{'), out.indexOf('}', out.indexOf(':root{')));
  assert.match(vars, /--ink:#ffffff/);
  assert.match(vars, /--soft:#eaf2f0/, 'the second tier is still nearly white');
  assert.match(out, /text-shadow:0 1px 2px rgba\(0,0,0,\.9\)/, 'and it carries its own edge');
});

const LIVE = () => ({
  ...MEMBER, live_since: Date.now() - 3600000, live_checked_at: Date.now() - 20000,
});

test('the bar says how the stream is going, across every game', async () => {
  const t = { earned_at: Date.now() - 60000, points: 100, local_earned: null, local_started: null };
  const on = { member: LIVE(), onStream: 2, elsewhere: 1, prices: [t, t, t] };
  const body = bodyOf((await render(on)).out);
  assert.match(body, /This stream<\/span><span class="tally">\+3</, 'not only the game on screen');
  assert.match(body, new RegExp(`\\+${3 * displayBanked(100, MEMBER.completion)} pts`), 'banked, like the pops');

  const hidden = bodyOf((await render(on, '?mid=0')).out);
  assert.match(hidden, /This stream/);
  assert.ok(!hidden.includes(' pts'), 'the points are ours, so they go with the middle');

  assert.ok(!bodyOf((await render({ member: LIVE() })).out).includes('This stream'), 'never a nought');
  assert.ok(!bodyOf((await render({ onStream: 9 })).out).includes('This stream'), 'nor off air');
});

test('their place on the console they are playing', async () => {
  const place = { rank: 27, total: 85 };
  const body = bodyOf((await render({ place })).out);
  assert.match(body, /<b>27th<\/b> on PS5/);
  assert.match(body, /class="con" style="--t:#b9bbbe"/, 'in the colour of that tier');
  await render({ place, playing: { ...PLAYING, platform: 'PS3,PSVITA' } });
  assert.equal(lastConsole, 'PS3', 'a shared list counts on the newest, as the boards do');
  assert.ok(!bodyOf((await render()).out).includes('class="con"'), 'not on that board, not shown');
});

/* ---- a trophy landing ---- */

const nextOf = (out) =>
  /http-equiv="refresh" content="\d+;url=([^"]+)"/.exec(out)?.[1].replace(/&amp;/g, '&') ?? null;
const qsOf = (url) => url.slice(url.indexOf('?'));

test('each repaint tells the next one what it showed, and a new trophy plays once', async () => {
  const before = { ...PLAYING, progress: 36, earned_total: 17, points: 200 };
  const after = { ...PLAYING, progress: 43, earned_total: 18, points: 320 };
  const first = await render({ member: LIVE(), playing: before, onStream: 2 }, '?pos=top&scale=125');
  const go = nextOf(first.out);
  assert.match(go, /^\/overlay\/Pelzio\?pos=top&scale=125&was=/, 'the settings ride along');
  assert.ok(!bodyOf(first.out).includes('class="dg'), 'nothing to roll from on the first');

  const same = await render({ member: LIVE(), playing: before, onStream: 2 }, qsOf(go));
  assert.ok(!/class="dg|level [^"]* up"/.test(bodyOf(same.out)), 'nothing landed, nothing plays');

  const hit = await render({ member: LIVE(), playing: after, onStream: 3 }, qsOf(go));
  const body = bodyOf(hit.out);
  assert.match(body, /class="level lv-s streaming up"/, '43 is silver');
  assert.match(body, /class="before lv-b"/, 'and it was bronze');
  assert.match(body, /<s>8<\/s><em><q style="--k:0">7<\/q><q style="--k:1">8<\/q>/, '17 rolls to 18');

  const settled = await render({ member: LIVE(), playing: after, onStream: 3 }, qsOf(nextOf(hit.out)));
  assert.ok(!/class="dg|level [^"]* up"/.test(bodyOf(settled.out)), 'and it is over');
});

test('another game, or a made up note, plays nothing', async () => {
  const note = (id) => `?was=${id}~1~1~1~1~1~1~1~1~1~1~1~1`;
  for (const was of [note('NPWR_OTHER'), '?was=junk', '?was=NPWR_INDY~1~2', '?was=%3Cscript%3E']) {
    const { out } = await render({ member: LIVE(), onStream: 5 }, was);
    assert.ok(!/class="dg/.test(bodyOf(out)), was);
    assert.ok(!out.includes('<script'), was);
  }
});

test('the gap counts down, and a number getting longer makes room', async () => {
  const was = `?was=NPWR_INDY~42~88~4~900~1~1~50~3900~143~1050~1203~2201`;
  const body = bodyOf((await render({ member: LIVE(), onStream: 2, ahead: { rank: 1, points: 152000 } }, was)).out);
  const gap = body.slice(body.indexOf('s-gap'), body.indexOf('to 1st'));
  // 3,900 to 3,780: the 9 goes 9, 8, 7.
  assert.match(gap, /<q style="--k:0">9<\/q><q style="--k:1">8<\/q><q style="--k:2">7<\/q>/);
  assert.match(body, /class="wider">,</, '900 to 1,304');
});

test('the note comes off again once nobody is watching', async () => {
  const note = '?was=NPWR_INDY~1~1~1~1~1~1~1~1~1~1~1~1';
  const { out } = await render({}, note);
  assert.equal(nextOf(out), '/overlay/Pelzio', 'or one old trophy plays all day');
  assert.ok(!bodyOf(out).includes('class="dg'));
});

test('the stream is only priced when something has landed', async () => {
  const on = { member: LIVE(), onStream: 2, prices: [] };
  priced = 0;
  const { out } = await render(on);
  assert.equal(priced, 1);
  await render(on, qsOf(nextOf(out)));
  assert.equal(priced, 1, 'three hundred trophies is nine hundred rows, every ten seconds');
  await render({ ...on, onStream: 3 }, qsOf(nextOf(out)));
  assert.equal(priced, 2);
});

test('it is see-through, and nothing solid sits on it', async () => {
  // "the overlay was faded so it looked apart of the game not slapped on top"
  const { out } = await render();
  const rule = /\.bar\{[^}]*\}/.exec(out)[0];
  const alphas = [...rule.matchAll(/rgba\(8,16,15,(\.\d+)\)/g)].map((m) => Number(m[1]));
  assert.equal(alphas.length, 2);
  assert.ok(alphas.every((a) => a < 1) && alphas[0] < alphas[1], 'and it fades');
  assert.ok(!/\.(cups|pts|rank|num|onstream|gap)[^{]*\{[^}]*background/.test(out));
});

test('the rank and the chase are one segment, and the chase wins the space', async () => {
  /**
   * Martin: "add rank 31st xxxx points to 30?". They were two segments, which
   * spent a divider and two lots of padding saying one thing in two halves,
   * and meant the useful half went first when the bar ran out of room.
   *
   * "OF 71" IS THE FALLBACK, NOT THE DEFAULT. It says how big the field is;
   * the chase says what to do about it, in the same space. Somebody in first
   * has nobody to chase, so they get the field size rather than "0 to 0th".
   */
  const body = bodyOf((await render({ ahead: { rank: 1, points: 152000 } })).out);
  assert.match(body, /class="gap s-gap"/, 'the chase is inside the rank segment');
  assert.match(body, /3,780<\/b> to 1st/, 'the difference of two stored numbers');
  assert.ok(!body.includes('of 71'), 'and it has taken the field size\'s place');

  const first = bodyOf((await render({ member: { ...MEMBER, rank: 1 } })).out);
  assert.ok(!first.includes('class="gap'), 'nobody to chase');
  assert.match(first, /class="of"/, 'so the field size comes back rather than nothing');
});

test('the game points sit on the left but belong to the middle', async () => {
  /**
   * Martin: "could we have the game points ... on the left hand side next to
   * the time, still count it as the middle section so if people hide our side
   * of things it hides". So position and ownership are different things here,
   * and the switch has to respect ownership.
   */
  const on = bodyOf((await render()).out);
  const left = on.indexOf('class="pts"');
  const mid = on.indexOf('class="zone mid"');
  assert.ok(left > 0 && left < mid, 'printed before the middle zone starts');

  const off = bodyOf((await render({}, '?mid=0')).out);
  assert.ok(!off.includes('class="pts"'), 'and it goes when the middle goes');
});

test('the games icon is a controller, not three rectangles', async () => {
  const { out } = await render();
  assert.match(out, /class="ic pad"/);
  assert.ok(!out.includes('<rect x="3" y="4"'), 'the old stacked bars are gone');
});

test('the bar climbs through the bands, and matches the website exactly', async () => {
  /**
   * SAME RULE AS THE WEBSITE, from the same function. These two had already
   * drifted once: a finished game went green on the site and stayed platinum
   * blue here, and Leon has both open at the same time. The colours below are
   * the overlay's own palette, but the DECISION comes from barShade, so the
   * only way for these to disagree again is for somebody to stop calling it.
   *
   * Bronze to 39, silver 40 to 69, gold 70 to 99, green at 100, platinum
   * overriding at any percentage because no percentage can say it.
   */
  const at = (progress, cups = {}) => render({ playing: { ...PLAYING, progress, ...cups } });
  const fillOf = (out) => /class="level lv-(\w+)/.exec(bodyOf(out))?.[1];

  const cups = { earned_platinum: 0, earned_gold: 4, earned_silver: 6, earned_bronze: 20 };

  assert.equal(fillOf((await at(4, cups)).out), 'b', '4% is bronze despite the golds');
  assert.equal(fillOf((await at(39, cups)).out), 'b', '39 is the top of bronze');
  assert.equal(fillOf((await at(40, cups)).out), 's', '40 is the floor of silver');
  assert.equal(fillOf((await at(69, cups)).out), 's', '69 is the top of silver');
  assert.equal(fillOf((await at(70, cups)).out), 'g', '70 is the floor of gold');
  assert.equal(fillOf((await at(99, cups)).out), 'g', '99 is the top of gold');

  /**
   * THE GAP THIS CLOSED. There was no green case on this bar at all, so a
   * finished game sat here in platinum blue while the hunter page two tabs
   * across showed it green.
   */
  assert.equal(fillOf((await at(100, cups)).out), 'ok', '100 is teal, as on the site');

  assert.equal(
    fillOf((await at(84, { ...cups, earned_platinum: 1 })).out),
    'p',
    'the platinum outranks the band',
  );
  assert.equal(
    fillOf((await at(0, { earned_platinum: 0, earned_gold: 0, earned_silver: 0, earned_bronze: 0,
      earned_total: 0 })).out),
    'none',
    'and a game with nothing earned yet is not painted bronze',
  );
});

test('every game bar on the project asks the same function', async () => {
  /**
   * THE ACTUAL FIX, and the reason this test is here rather than a comment.
   *
   * Three files drew a game progress bar and all three worked out the colour
   * themselves. They drifted, quietly, and the way anybody found out was Leon
   * having the overlay and his own hunter page open at once and seeing one game
   * in two colours. A comment saying "keep these in sync" is a comment. This
   * fails the build.
   */
  const { readFile } = await import('node:fs/promises');
  const files = [
    'functions/hunter/[name].js',
    // Not the game page any more: since 31 December it prints a percentage and
    // draws no bar, so it has no colour to get wrong.
    'functions/overlay/[name].js',
  ];

  for (const f of files) {
    const src = await readFile(f, 'utf8');
    assert.match(src, /barShade/, `${f} does not use the shared shade`);
    // The old ladder, in any of its spellings. If this comes back, so does the
    // drift.
    assert.ok(
      !/earned_gold\)\s*>\s*0\s*$/m.test(src) && !/\?\s*'g'\s*$/m.test(src),
      `${f} is working the colour out for itself again`,
    );
  }
});

test("Leon's link with two question marks still works", async () => {
  /**
   * THE REAL ONE, from a real morning. `?pos=top?scale=150` loses BOTH
   * settings and says nothing: `pos` arrives as the string "top?scale=150",
   * which is not "top", so the bar drops to the bottom edge; and `scale`
   * arrives as null, so the size is ignored. It looked exactly like OBS
   * refusing to resize, and that is where the twenty minutes went.
   *
   * A 44 pixel tall source hid half of it, because at that height the top edge
   * and the bottom edge are the same place.
   */
  const bad = await render({}, '?pos=top?scale=150');
  const good = await render({}, '?pos=top&scale=150');

  assert.match(bad.out, /--s:1\.5/, 'the scale is read');
  assert.match(bad.out, /class="bar top"/, 'and so is the position');
  assert.equal(bodyOf(bad.out), bodyOf(good.out), 'it renders as the link he meant');
});

test('a normal link is not touched by the mending', async () => {
  const plain = await render();
  assert.match(plain.out, /--s:1}/, 'no scale means no scale, not 70 per cent');
  assert.match(plain.out, /class="bar bottom"/, 'and the default edge');
});

test('segments hold their size instead of sliding over each other', async () => {
  /**
   * THE BUG MARTIN SAW: "the middle is fucked". At scale 150 the bar wanted
   * 2,640 pixels of content in a 1,920 pixel canvas, and because every segment
   * is white-space:nowrap AND allowed to shrink, they did not wrap and did not
   * clip. They kept their text at full width and slid it over the neighbour, so
   * "00.0h" printed on top of the boost chip and the chase printed on top of
   * the cabinet.
   *
   * flex:none is the whole fix. Everything else below is about what to shed
   * once the segments refuse to squash.
   */
  const { out } = await render();
  assert.match(out, /\.seg\{flex:none\}/, 'segments cannot be squashed');
  assert.match(out, /\.bar\{overflow:hidden\}/, 'and clipping is the last resort');
});

test('the bar sheds what it cannot fit, in order, and says so in the CSS', async () => {
  const { out } = await render({
    member: LIVE(), onStream: 3, place: { rank: 27, total: 85 }, ahead: { rank: 1, points: 152000 },
  }, '?scale=150');
  const css = out.slice(out.indexOf('--s:'));
  const order = ['padding:0 .46em', '.con{display', '.seg.s-comp .num', '.game{max-width',
    '.seg.s-comp{display', '.plat-chip{display', '.seg.s-stream{display', '.s-gap{display',
    '.seg.s-cab{display', '.pts .max{display'].map((rule) => css.indexOf(rule));
  assert.ok(order.every((at) => at > -1), String(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'padding first');

  /**
   * THE CABINET IS LAST of the things a viewer looks for. Value per pixel put it third,
   * because it is the biggest thing on the bar. It went, Martin saw his own overlay
   * without it, and: "the trophies need to be on the right where they were!"
   */
  // The game, the progress, its points and the rank are never in the ladder at all.
  for (const kept of ['.game', '.rank', '.level', '.pts']) {
    assert.ok(!css.includes(`${kept}{display:none`), `${kept} is never dropped`);
  }
});

test('the game name is quieter than the numbers', async () => {
  // 1 January: "maybe the game title text be a bit smaller the rest keep as is"
  const { out } = await render();
  const size = Number(/\.game\{[^}]*font-size:([\d.]+)em/.exec(out)?.[1]);
  assert.ok(size > 0.9 && size < 1, String(size));
});

test('what does not fit is worked out from the numbers on this bar', async () => {
  // RobThanatos has 121,055 golds. A ladder measured on one person spills for another.
  const first = (out) => Number(/@media \(max-width:(\d+)px\)/.exec(out)?.[1]);
  const small = first((await render()).out);
  const big = first((await render({
    member: { ...MEMBER, platinum: 15143, gold: 121055, silver: 84897, bronze: 167802 },
  })).out);
  assert.ok(big > small + 60);
});

test('the breakpoints are in real pixels, because a media query cannot see the scale', async () => {
  /**
   * `em` inside a media query is the browser's INITIAL font size, not the
   * page's, so the whole em-based sizing of this bar is invisible to one. The
   * server knows the scale and does the arithmetic instead, which also means it
   * works in whatever Chromium somebody's OBS shipped with rather than only in
   * the ones new enough for container queries.
   */
  const first = (out) => Number(/@media \(max-width:(\d+)px\)/.exec(out)?.[1]);

  const one = first((await render({}, '?scale=100')).out);
  const two = first((await render({}, '?scale=200')).out);

  assert.ok(one > 0 && two > 0, 'both emit breakpoints');
  assert.ok(two > one * 1.9 && two < one * 2.1, 'twice the scale is twice the breakpoint');
});

test('a short game title keeps more of the bar than a long one', async () => {
  /**
   * "2XKO" and "Indiana Jones and the Great Circle" are two hundred pixels
   * apart. A ladder built for the worst case would strip the cabinet off the
   * 2XKO bar to make room for characters it does not have, so the estimate uses
   * the title the page is actually about to draw.
   */
  const first = (out) => Number(/@media \(max-width:(\d+)px\)/.exec(out)?.[1]);

  const short = first((await render({ playing: { ...PLAYING, title: '2XKO' } })).out);
  const long = first(
    (await render({ playing: { ...PLAYING, title: 'Indiana Jones and the Great Circle' } })).out,
  );

  assert.ok(long > short, 'the long title reaches its first breakpoint sooner');
});

test('the controller ring is the green one', async () => {
  // Martin picked the console card icon for the ring, and the ring is the part
  // that makes it read at a glance.
  assert.match((await render()).out, /<circle[^>]*stroke="var\(--accent\)"/);
});


test('a fresh live note beats the scan, but only for the counts', async () => {
  /**
   * Leon popped a trophy, the card appeared, and the bar still said 10 of 18.
   * The poll was writing the trophy log and nothing else, so the counts stayed
   * on whatever his last update knew.
   *
   * The live note fixes the COUNTS and deliberately does not touch the POINTS.
   * Points are the rescore's to decide; an overlay guessing at them would be
   * the one place on this project where a number is invented rather than
   * printed.
   */
  const live = JSON.stringify({
    id: 'NPWR_INDY', at: Date.now() - 4000,
    progress: 61, platinum: 0, gold: 2, silver: 3, bronze: 6,
  });
  const body = bodyOf((await render({ member: { ...MEMBER, live_play: live } })).out);

  assert.match(body, />11\/46</, 'the counts are the poll\'s, seconds old');
  assert.match(body, />61%</, 'and so is the progress');
  assert.equal((body.match(/class="on/g) ?? []).length, 7, 'six blocks lit and a bit of the seventh');

  // The price list is untouched: still the scan's banked figure.
  const got = displayBanked(PLAYING.points, MEMBER.completion);
  assert.match(body, new RegExp(got.toLocaleString('en-GB')), 'points stay the scan\'s');
});

test('a stale live note is ignored and the scan takes over again', async () => {
  /**
   * The poll only writes while somebody is streaming with the overlay up, so
   * the note stops the moment they stop. Fifteen minutes later the bar goes
   * back to what the scan knows rather than insisting forever that they are
   * still on last night's game.
   */
  const stale = JSON.stringify({
    id: 'NPWR_INDY', at: Date.now() - 40 * 60000,
    progress: 61, platinum: 0, gold: 2, silver: 3, bronze: 6,
  });
  const body = bodyOf((await render({ member: { ...MEMBER, live_play: stale } })).out);
  assert.match(body, />43\/46</, 'back to the stored counts');
  assert.match(body, />90%</);
});

test('a live note that is not valid JSON is simply no note', async () => {
  // There is no version of a broken blob that is worth an exception on
  // somebody's stream.
  const { res, out } = await render({ member: { ...MEMBER, live_play: '{not json' } });
  assert.equal(res.status, 200);
  assert.match(bodyOf(out), />43\/46</);
});

test('the live note never writes to the scan\'s own numbers', async () => {
  /**
   * THE TRAP THIS AVOIDS. Writing fresh counts into `member_games` was the
   * obvious fix and it would have been quietly catastrophic: the scan decides
   * whether to re-fetch a game by comparing its stored count against PSN's, so
   * an updated count there would make it skip the game and never award the
   * points. Right for an evening, wrong forever.
   */
  const live = readFileSync(
    fileURLToPath(new URL('../worker/src/live.mjs', import.meta.url)), 'utf8',
  );
  assert.match(live, /UPDATE members SET live_play/, 'the note goes on the member row');
  assert.ok(!/UPDATE member_games/.test(live), 'and nothing here touches the scan\'s record');
  assert.ok(!/INSERT INTO member_games/.test(live));
});


test('the bar shows how much of it happened tonight', async () => {
  /**
   * Martin: "if someone has earned a trophy on stream show the bar gold/and
   * purple that way we can see what % we have earned on stream".
   *
   * Purple is the one colour on this bar that belongs to Twitch rather than to
   * PlayStation, which is exactly the point: it is the part of the game that
   * an audience watched happen.
   */
  const live = { ...MEMBER, live_since: Date.now() - 3600000, live_checked_at: Date.now() - 20000 };
  const body = bodyOf((await render({ member: live, onStream: 6 })).out);

  // Six of the forty three earned is 12.6 of the 90, so purple starts at 77.4.
  assert.match(body, /class="had" style="width:74\.4%"><\/i><i class="live" style="left:74\.4%;width:25\.6%"/);
  assert.match(body, /This stream/, 'and it says so in words too');

  // What is lit still adds up to the percentage printed beside it. Only the split
  // inside it is by count.
  assert.equal((body.match(/class="on full/g) ?? []).length, 9);
  assert.match(body, />90%<\/span>/);
});

test('no purple when nothing landed tonight, and none when they are off air', async () => {
  const live = { ...MEMBER, live_since: Date.now() - 3600000, live_checked_at: Date.now() - 20000 };
  const quiet = bodyOf((await render({ member: live, onStream: 0 })).out);
  assert.ok(!quiet.includes('class="live"'), 'a stream with no trophies yet is just the bar');
  assert.ok(!quiet.includes('This stream'), 'and no count either');

  // Off air there is no "tonight" to count at all.
  const off = bodyOf((await render({ onStream: 9 })).out);
  assert.ok(!off.includes('class="live"'));
});


test('the bar rings the poll, not just the trophy pop', async () => {
  /**
   * THE BUG. The doorbell lived only in the pop, so a streamer who added the
   * bar and not the pop was never polled: their bar showed whatever their last
   * /update saw and sat there for the whole broadcast.
   *
   * Martin, watching somebody else's stream: "this guy is playing on ps3 and
   * just synced, overlay hasnt updated and its showing an old ps5 game". He had
   * synced, so PSN knew. Nothing had asked PSN.
   *
   * It is also the quiet half of OBS's "shutdown source when not visible": a
   * pop in an off-air scene stops refreshing and used to take the bar's live
   * data down with it.
   */
  const rung = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { rung.push(String(url)); return new Response('ok'); };

  try {
    await mod.onRequestGet({
      env: fakeEnv(),
      request: new Request('https://platinumintel.co.uk/overlay/Pelzio'),
      params: { name: 'Pelzio' },
      waitUntil: (p) => p,
    });
  } finally {
    globalThis.fetch = realFetch;
  }

  assert.equal(rung.length, 1, 'exactly one knock');
  assert.match(rung[0], /\/poll\/Pelzio$/, 'and it names the hunter whose bar this is');
});

test('a bar with no waitUntil still renders', async () => {
  // Whatever the runtime hands us, an overlay must never fail to draw because
  // a background nicety was unavailable.
  const { res, out } = await render();
  assert.equal(res.status, 200);
  assert.ok(out.includes('class="bar'), 'the bar is there without a doorbell');
});

// ------------------------------------------------------- the live chase ----

/**
 * The gold figure moves while they play, which it did not.
 *
 * Martin: "leons points to earn to the next rank never moved untill he
 * /update". Same complaint he made about the game's points days earlier - a
 * segment where half the numbers are live and half are frozen, with nothing
 * saying which, is worse than one that is honestly stale all over. The game
 * points were fixed then and the rank segment was left behind.
 */
const RAW = { ...MEMBER, raw_points: 160150 };

/** A live note for the game being played, priced by the poll. */
const playNote = (points) =>
  JSON.stringify({
    id: PLAYING.np_comm_id, at: Date.now(), counts: true,
    progress: 90, platinum: 0, gold: 8, silver: 12, bronze: 23, points,
  });

test('earning points in the game closes the gap without an update', async () => {
  /**
   * The arithmetic is the board's own: swap the game's stale share of the raw
   * total for its live one, then run the WHOLE thing through applyCompletion
   * exactly as the rescore does. Flooring once, where the rescore floors once,
   * is what makes the bar agree with the update that follows it.
   */
  const live = 1410 + 300; // the poll priced 300 more than the scan stored
  const expected = applyCompletion(
    160150 - 1410 + live, MEMBER.completion, boostWithin(160150, MEMBER.points, MEMBER.completion),
  );
  const body = bodyOf(
    (await render({
      member: { ...RAW, live_play: playNote(live) },
      ahead: { rank: 1, points: 152000 },
    })).out,
  );

  assert.match(body, new RegExp(`${n(152000 - expected)}</b> to 1st`), 'the live gap');
  assert.ok(!body.includes('3,780</b> to 1st'), 'and not the stored one');
});

test('with no live note the chase is exactly what it always was', async () => {
  // The fallback has to be the old behaviour, not an approximation of it.
  const body = bodyOf((await render({ member: RAW, ahead: { rank: 1, points: 152000 } })).out);
  assert.match(body, /3,780<\/b> to 1st/);
});

test('a member with no raw_points falls back rather than reading NaN', async () => {
  // Mid-first-scan, or a row an older build left behind. Every part of the sum
  // has to be present or the stored total stands.
  const body = bodyOf(
    (await render({
      member: { ...MEMBER, live_play: playNote(9999) },
      ahead: { rank: 1, points: 152000 },
    })).out,
  );
  assert.match(body, /3,780<\/b> to 1st/, 'the stored figure, not a broken one');
});

test('overtaking on points says so, and does not award the rank', async () => {
  /**
   * Ranks are the rescore's to give and nothing else's, so a bar that promoted
   * somebody before the board had would be the one number on this project that
   * is a claim rather than a reading. What it can say honestly is that the gap
   * is gone - which is the most interesting thing that happens on this bar all
   * night.
   */
  const body = bodyOf(
    (await render({
      member: { ...RAW, live_play: playNote(1410 + 40000) },
      ahead: { rank: 1, points: 152000 },
    })).out,
  );

  assert.match(body, /class="gap s-gap past"/, 'the segment changes state');
  assert.match(body, /<b>past<\/b> 1st/, 'and says what happened');
  assert.match(body, /class="rank"[^>]*>2<sup>/, 'while the rank itself stays put');
});

/* ---- 13 September: a white error page on a live stream ---- */

test('a database that falls over shows nothing, not an error page', async () => {
  /**
   * LEON'S STREAM, and the worst kind of bug: a Pages Function that throws
   * hands the browser source Cloudflare's own error page -- white, full width,
   * across the top of the game -- and that page carries no refresh, so one bad
   * second sits on the channel until somebody restarts the source. Chat asked
   * him what was going on. Martin: *"i have zero clue"*.
   *
   * The empty overlay is the correct output for every failure here. It draws
   * nothing, and it keeps the sixty second refresh, so the next tick repairs
   * itself with nobody touching OBS.
   */
  const env = {
    DB: {
      prepare() {
        throw new Error('D1_ERROR: Network connection lost');
      },
    },
  };
  const res = await mod.onRequestGet({
    env,
    request: new Request('https://kraken.test/overlay/Pelzio'),
    params: { name: 'Pelzio' },
  });
  const out = await res.text();

  assert.equal(res.status, 200, 'not a status a browser source might dress up itself');
  assert.match(out, /http-equiv="refresh"/, 'and it heals on the next tick');
  assert.ok(!/class="bar/.test(out), 'nothing is drawn');
  assert.ok(!/Something went wrong|error/i.test(out), 'and nothing is said');
});

test('a query that fails mid-render still draws the rest of the bar', async () => {
  // The member row is the only thing the page cannot do without. Everything
  // else already falls back, and now the board total does too.
  const good = fakeEnv();
  const env = {
    DB: {
      prepare(sql) {
        if (sql.includes('COUNT(*)')) {
          const boom = async () => { throw new Error('D1_ERROR: storage kaput'); };
          return { first: boom, bind: () => ({ first: boom, all: boom }) };
        }
        return good.DB.prepare(sql);
      },
    },
  };
  const res = await mod.onRequestGet({
    env,
    request: new Request('https://kraken.test/overlay/Pelzio'),
    params: { name: 'Pelzio' },
  });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /class="bar/, 'the bar still renders');
});

/* ---- 16 September: the bar stops asking when nobody is watching ---- */

test('off air, the bar still draws but backs off to a minute', async () => {
  /**
   * CHANGED 2 October 2026: this asserted five minutes.
   *
   * The saving Martin asked for, without the thing that would have gone wrong:
   * an empty bar. Somebody dragging the source into a scene at four in the
   * afternoon still needs to see it, so it renders as normal.
   *
   * Five minutes came down to one because of the case five could not serve -
   * "if the person does /setgame off stream and is waiting for it to change
   * before going live". The page on screen when the command is typed was loaded
   * before the pin existed, so nothing can shorten its timer afterwards; the
   * only lever is how long that timer was to begin with.
   */
  const { out } = await render({
    member: { ...MEMBER, twitch_login: 'pelzio', live_since: null, live_checked_at: Date.now() - 60000 },
  });
  assert.match(out, /http-equiv="refresh" content="60"/);
  assert.match(out, /class="bar/, 'and it is still a bar');
});

test('off air, the bar does not ring the Worker', async () => {
  /**
   * The poll refuses anybody Twitch says is dark, so the doorbell could only
   * ever be answered "not live" — and it was being rung once a minute, per
   * person, all day, by OBS sources sitting in scenes nobody was on.
   */
  const calls = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response(''); };

  // waitUntil is what carries the doorbell, so the fake has to provide one.
  const ring = async (member) => {
    const res = await mod.onRequestGet({
      env: fakeEnv({ member }),
      request: new Request('https://platinumintel.co.uk/overlay/Pelzio'),
      params: { name: 'Pelzio' },
      waitUntil: (p) => p,
    });
    await res.text();
  };

  try {
    await ring({ ...MEMBER, twitch_login: 'pelzio', live_since: null,
      live_checked_at: Date.now() - 60000 });
    assert.deepEqual(calls.filter((u) => u.includes('/poll/')), [], 'no doorbell');

    await ring({ ...MEMBER, twitch_login: 'pelzio', live_since: Date.now() - 600000,
      live_checked_at: Date.now() - 30000 });
    assert.equal(calls.filter((u) => u.includes('/poll/')).length, 1, 'but it rings when they are live');
  } finally {
    globalThis.fetch = saved;
  }
});

test('no channel linked means no assumption: the bar keeps its minute', async () => {
  const { out } = await render({ member: { ...MEMBER, twitch_login: null } });
  assert.match(out, /http-equiv="refresh" content="60"/);
});

/* ---- 18 September: /setgame, and nine minutes of nothing ---- */

const DARK = { twitch_login: 'pelzio', live_since: null, live_checked_at: Date.now() - 60000 };

test('a pin typed seconds ago refreshes in ten, not in five minutes', async () => {
  /**
   * JFL__Leon, in #general:
   *
   *   "also the overlay takes longer then 10 seconds to update with set game"
   *   "i did /set game prestream nothing, then did it about 4 or 5 mins in again"
   *   "well im 9 minutes in and still nothing"
   *   "starting to see why esto gave up on this shit lol"
   *
   * The off-air backoff was mine, added to stop twenty thousand requests a day
   * from sources sitting in scenes nobody was watching. Its comment claimed the
   * bar only changes when a scan runs. /setgame changes it the moment somebody
   * types it, and typing it BEFORE going live is the normal way to use it, so
   * the backoff caught the exact case it should have exempted.
   */
  const { out } = await render({ member: { ...MEMBER, ...DARK, live_pin_at: Date.now() - 5000 } });
  assert.match(out, /http-equiv="refresh" content="10[;"]/, 'ten seconds, which is what he expected');
});

test('a pin a few minutes old is still on ten seconds', async () => {
  /**
   * CHANGED 2 October 2026: this asserted sixty.
   *
   * There used to be two tiers - ten seconds for two minutes, then sixty for
   * thirteen more - and the second tier put Leon straight back where he
   * started the moment his two minutes were up. Fifteen minutes at ten seconds
   * covers typing the command, finding the scene and going live, and costs
   * ninety requests to do it.
   */
  const { out } = await render({ member: { ...MEMBER, ...DARK, live_pin_at: Date.now() - 5 * 60000 } });
  assert.match(out, /http-equiv="refresh" content="10[;"]/);
});

test('an old pin lets the backoff come back', async () => {
  // Otherwise one /setgame would hold the source fast forever, and the saving
  // this was all built around would leak away a streamer at a time.
  const { out } = await render({ member: { ...MEMBER, ...DARK, live_pin_at: Date.now() - 60 * 60000 } });
  assert.match(out, /http-equiv="refresh" content="60"/);
});

test('no pin at all still backs off', async () => {
  const { out } = await render({ member: { ...MEMBER, ...DARK, live_pin_at: null } });
  assert.match(out, /http-equiv="refresh" content="60"/);
});

test('being on air is itself a reason to refresh fast', async () => {
  /**
   * Leon typed /setgame mid-stream and it still did not move. A live streamer
   * is the one person guaranteed to be looking at the bar, and he was sitting
   * on a sixty second timer with a thirty second cache behind it - a minute and
   * a half of "it still not changed".
   */
  const { out } = await render({
    member: { ...MEMBER, twitch_login: 'pelzio', live_since: Date.now() - 3600000, live_checked_at: Date.now() - 5000 },
  });
  assert.match(out, /http-equiv="refresh" content="10[;"]/);
});

test('nothing is cached while somebody is watching it change', async () => {
  /**
   * The other half of Leon's minute and a half. `public, max-age=30` is shared
   * with Cloudflare's edge, so a bar that refreshed on time could still be
   * handed a copy of itself from before the pin was typed.
   */
  const onAir = { twitch_login: 'pelzio', live_since: Date.now() - 3600000, live_checked_at: Date.now() - 5000 };
  const { res } = await render({ member: { ...MEMBER, ...onAir } });
  assert.equal(res.headers.get('cache-control'), 'no-store', 'live: ask every time');

  const { res: pinned } = await render({ member: { ...MEMBER, ...DARK, live_pin_at: Date.now() - 5000 } });
  assert.equal(pinned.headers.get('cache-control'), 'no-store', 'just pinned: ask every time');

  const { res: idle } = await render({ member: { ...MEMBER, ...DARK, live_pin_at: null } });
  assert.match(idle.headers.get('cache-control'), /max-age=30/, 'and the idle source still shares a hit');
});

test('a fresh pin rings the doorbell even though Twitch last said dark', async () => {
  /**
   * This is the half that actually ends Leon's nine minutes. Refreshing faster
   * only helps if something notices he has gone live, and the doorbell is what
   * does that. Skipping it off air meant the page could not find out.
   */
  const calls = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response(''); };
  try {
    const res = await mod.onRequestGet({
      env: fakeEnv({ member: { ...MEMBER, ...DARK, live_pin_at: Date.now() - 5000 } }),
      request: new Request('https://platinumintel.co.uk/overlay/Pelzio'),
      params: { name: 'Pelzio' },
      waitUntil: (p) => p,
    });
    await res.text();
    assert.equal(calls.filter((u) => u.includes('/poll/')).length, 1,
      'a pin means they are about to go live, so ask');
  } finally {
    globalThis.fetch = saved;
  }
});

/* ---- 2 October: the pin that nothing could act on ---- */

test('a pin names the game on its own, with no note and Twitch saying dark', async () => {
  /**
   * THE BUG THIS CLOSES. A pin used to reach the bar only through the Worker's
   * note, and pollMember refuses anybody isLive() says is dark. So the normal
   * way to use the command - type it before going live - wrote a pin that
   * nothing could act on. Leon gave up at nine minutes. UncleUrbi waited
   * forty-five and re-ran it, which worked only because by then he was live.
   *
   * Martin, 2 October: "once a person /setgame change the game instantly, even
   * if they aint playing that game".
   */
  await render({ member: { ...MEMBER, ...DARK, live_pin: 'NPWR_PIN', live_pin_at: Date.now() } });

  assert.match(lastPlayingSql, /WHERE g\.np_comm_id = \?/, 'the named game, not the recent one');
  assert.ok(!/ORDER BY COALESCE\(mg\.last_played_at/.test(lastPlayingSql),
    'PSN ordering is not consulted at all');
  assert.deepEqual(lastPlayingBind, ['acct-1', 'NPWR_PIN'], 'bound to what they typed');
});

test('the pin beats a fresh note about a different game', async () => {
  // The poll is seconds old and still wrong: PSN has not reordered yet, which
  // is the entire reason somebody reached for /setgame.
  const note = JSON.stringify({
    id: 'NPWR_OTHER', at: Date.now() - 3000, counts: true,
    progress: 61, platinum: 0, gold: 2, silver: 3, bronze: 6,
  });
  await render({ member: { ...MEMBER, live_pin: 'NPWR_PIN', live_play: note } });
  assert.deepEqual(lastPlayingBind, ['acct-1', 'NPWR_PIN'], 'the person wins over the poll');
});

test('a note about another game lends the pinned game none of its counts', async () => {
  /**
   * The guard that had to come with the change above. The old test was "is
   * there a note at all", which would now paint one game's trophy counts onto
   * a different game's row - 11 of 46 under a title that has 43.
   */
  const note = JSON.stringify({
    id: 'NPWR_OTHER', at: Date.now() - 3000, counts: true,
    progress: 61, platinum: 0, gold: 2, silver: 3, bronze: 6,
  });
  const body = bodyOf((await render({
    member: { ...MEMBER, live_pin: 'NPWR_PIN', live_play: note },
  })).out);

  assert.match(body, />43\/46</, 'the stored counts stand');
  assert.ok(!/>11\/46</.test(body), 'and the other game\'s counts are nowhere near it');
});

test('a note about the pinned game still lends its counts', async () => {
  // The pin must not cost the live counts once the poll catches up to it.
  const note = JSON.stringify({
    id: PLAYING.np_comm_id, at: Date.now() - 3000, counts: true,
    progress: 61, platinum: 0, gold: 2, silver: 3, bronze: 6,
  });
  const body = bodyOf((await render({
    member: { ...MEMBER, live_pin: PLAYING.np_comm_id, live_play: note },
  })).out);
  assert.match(body, />11\/46</, 'seconds old, and about this game');
});

test('no pin leaves the recently played query exactly as it was', async () => {
  await render({ member: { ...MEMBER, live_pin: null } });
  assert.match(lastPlayingSql, /ORDER BY COALESCE\(mg\.last_played_at/);
  assert.deepEqual(lastPlayingBind, ['acct-1']);
});

/* ---- 18 September: the index that was never used for the sort ---- */

test('every "what are they playing" query sorts by exactly what 035 indexes', async () => {
  /**
   * Migration 017 indexed (psn_account_id, last_played_at DESC). Every caller
   * sorts by COALESCE(last_played_at, last_earned_at, 0) DESC, and SQLite
   * cannot use an index on a COLUMN to order by an EXPRESSION over it. So it
   * found the member's rows with 017 and then read and sorted their whole
   * library, once a minute, for as long as they streamed: 184 million rows a
   * day, the largest thing left on the D1 bill.
   *
   * 035 indexes the expression. The catch is that it only works while the two
   * are character-identical -- SQLite does not warn, it just goes back to the
   * temp b-tree. So this pins them together across all four callers.
   */
  const { readFile } = await import('node:fs/promises');
  const squash = (s) => s.replace(/\s+/g, ' ');

  const mig = squash(await readFile(new URL('../migrations/035-recent-play-index.sql', import.meta.url), 'utf8'));
  const indexed = 'COALESCE(last_played_at, last_earned_at, 0) DESC';
  assert.ok(mig.includes(`ON member_games(psn_account_id, ${indexed})`),
    'the migration no longer indexes the expression the queries use');

  for (const file of [
    '../functions/overlay/[name].js',
    '../functions/hunter/[name].js',
    '../functions/api/hunter/[name].js',
    '../worker/src/db.mjs',
  ]) {
    const src = squash(await readFile(new URL(file, import.meta.url), 'utf8'));
    assert.ok(src.includes(`COALESCE(mg.last_played_at, mg.last_earned_at, 0) DESC`),
      `${file} no longer sorts the way 035 indexes, so it is back to a full scan`);
  }

  // 017 is still load-bearing for the two queries that sort on the bare column,
  // so it must not be dropped on the grounds that 035 replaces it.
  const old = await readFile(new URL('../migrations/017-overlay-recent.sql', import.meta.url), 'utf8');
  assert.match(old, /idx_member_games_recent/);
  const worker = await readFile(new URL('../worker/src/db.mjs', import.meta.url), 'utf8');
  assert.match(worker, /ORDER BY mg\.last_played_at (ASC|DESC)/,
    'nothing sorts on the bare column any more, so 017 could go');
});

/* ---- 5 October: the cabinet was the last stale thing on the bar ---- */

const cabNote = (counts, id = PLAYING.np_comm_id) =>
  JSON.stringify({ id, at: Date.now() - 2000, counts: true, progress: 95, ...counts });

test('the cabinet counts the session the poll has seen', async () => {
  /**
   * JFL__Leon, 5 October: "dont know how it took me this long to notice but
   * these dont update live". Third time this complaint has been made and the
   * third place it was true - the game's counts went live in September, the gap
   * to the next rank a few days later, and his four cups were still a platinum,
   * three golds, three silvers and four bronzes behind.
   *
   * The arithmetic is their stored total plus the difference the poll measured
   * in the one game it has fresh counts for. Nothing is calculated here that
   * the scan would not reach the same way.
   */
  const body = bodyOf((await render({
    member: {
      ...MEMBER,
      platinum: 143, gold: 1050, silver: 1203, bronze: 2201,
      live_play: cabNote({ platinum: 1, gold: 3, silver: 5, bronze: 8 }),
    },
    playing: { ...PLAYING, earned_platinum: 0, earned_gold: 2, earned_silver: 4, earned_bronze: 7 },
  })).out);

  assert.match(body, /class="c-plat"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*(?:<[a-z][^>]*>)*144</, 'one platinum this session');
  assert.match(body, /class="c-gold"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*(?:<[a-z][^>]*>)*1,051</, 'and one gold');
  assert.match(body, /class="c-silv"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*(?:<[a-z][^>]*>)*1,204</);
  assert.match(body, /class="c-bron"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*(?:<[a-z][^>]*>)*2,202</);
});

test('a note about another game never touches the cabinet', async () => {
  // Otherwise one game's session lands on a different game's row and the
  // difference ends up on somebody's lifetime totals.
  const body = bodyOf((await render({
    member: {
      ...MEMBER,
      live_play: cabNote({ platinum: 9, gold: 9, silver: 9, bronze: 9 }, 'NPWR_OTHER'),
    },
  })).out);
  assert.match(body, /class="c-plat"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*(?:<[a-z][^>]*>)*143</, 'the stored cabinet stands');
});

test('a scan that got ahead of the poll never takes trophies away', async () => {
  /**
   * They run /update mid-session: member_games catches up while the note is
   * still the one from before it, so the difference goes negative. Clamped,
   * because that is the one direction a cabinet must never move.
   */
  const body = bodyOf((await render({
    member: { ...MEMBER, live_play: cabNote({ platinum: 0, gold: 0, silver: 0, bronze: 0 }) },
    playing: { ...PLAYING, earned_platinum: 1, earned_gold: 9, earned_silver: 9, earned_bronze: 9 },
  })).out);
  assert.match(body, /class="c-plat"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*(?:<[a-z][^>]*>)*143</, 'never below the scan');
});

/* ---- 9 October: the failure that would not come back ---- */

test('a failed render recovers at the speed of the bar it replaced', async () => {
  /**
   * JFL__Leon, 9 October: "everytime he earns a trophy his overlay is
   * disapears he has to refresh".
   *
   * The empty page has carried a refresh since 13 September, so a bad second
   * repairs itself. That was written when every overlay ran on sixty seconds.
   * On 2 October the live bar went to ten and nobody moved this, so the page
   * that recovers became six times slower than the page it recovers — a full
   * minute of nothing, which is far longer than anybody waits before reaching
   * for refresh.
   */
  const boom = {
    DB: { prepare() { throw new Error('D1 had a moment'); } },
  };
  const res = await mod.onRequestGet({
    env: boom,
    request: new Request('https://platinumintel.co.uk/overlay/Pelzio'),
    params: { name: 'Pelzio' },
  });
  const out = await res.text();

  assert.equal(res.status, 200, 'never an error status, which browser sources draw over');
  assert.match(out, /http-equiv="refresh" content="10[;"]/, 'one tick is a flicker, a minute is a question in chat');
  assert.doesNotMatch(out, /class="bar/, 'and it still draws nothing rather than something wrong');
});

test('a failure is written down, and writing it down cannot fail', async () => {
  // Migration 041. It runs inside the handler whose whole job is that nothing
  // gets out of this file but an overlay, so a broken table must not matter.
  const writes = [];
  const env = {
    DB: {
      prepare(sql) {
        if (sql.includes('overlay_errors')) {
          return { bind: (...a) => ({ run: async () => writes.push(a) }) };
        }
        throw new Error('kaboom');
      },
    },
  };
  const res = await mod.onRequestGet({
    env,
    request: new Request('https://platinumintel.co.uk/overlay/Pelzio'),
    params: { name: 'Pelzio' },
    waitUntil: (p) => p,
  });

  assert.equal(res.status, 200);
  assert.equal(writes.length, 1, 'the reason is recorded');
  assert.equal(writes[0][1], 'Pelzio');
  assert.match(String(writes[0][2]), /kaboom/, 'with what actually threw');
});

test('a diagnostic that cannot write still shows an overlay', async () => {
  const env = { DB: { prepare() { throw new Error('no such table: overlay_errors'); } } };
  const res = await mod.onRequestGet({
    env,
    request: new Request('https://platinumintel.co.uk/overlay/Pelzio'),
    params: { name: 'Pelzio' },
    waitUntil: (p) => p,
  });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /http-equiv="refresh"/);
});

test('the account percentage moves during a stream', async () => {
  const note = (over = {}) => JSON.stringify({
    id: PLAYING.np_comm_id, at: Date.now(), counts: true, progress: 100,
    platinum: 1, gold: 8, silver: 12, bronze: 30, points: 1710, completion: 77.77,
    rest: { earned: 1, defined: 2, upto: 500 }, ...over,
  });
  const show = async (live_play) =>
    bodyOf((await render({ member: { ...RAW, last_update_at: 500, live_play }, ahead: { rank: 1, points: 152000 } })).out);

  const live = await show(note());
  assert.match(live, /class="pctv">77\.77%/);
  assert.match(live, new RegExp(`${n(MEMBER.completed + 1)}/${n(MEMBER.projects)}<`), 'and a game just finished counts');
  const gap = 152000 - applyCompletion(160150 - 1410 + 1710, 77.77, boostWithin(160150, MEMBER.points, MEMBER.completion));
  assert.ok(gap <= 0 || live.includes(`${n(gap)}</b> to 1st`), 'the chase uses it too');

  // A note from before their last update is out of date, and the scan's figure wins.
  const old = await show(note({ rest: { earned: 1, defined: 2, upto: 400 } }));
  assert.match(old, new RegExp(`class="pctv">${MEMBER.completion.toFixed(2)}%`));
});
