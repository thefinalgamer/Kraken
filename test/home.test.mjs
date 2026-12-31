import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyOf } from './helpers.mjs';

/**
 * The front page.
 *
 * It is five queries fired together, so the stub answers by looking at the SQL
 * it is handed. The tests that matter are the ones asserting it PRINTS stored
 * numbers rather than working anything out: the contested line in particular is
 * a subtraction of two columns and must never become a scoring decision.
 */
const mod = await import('../functions/index.js');

const TOTALS = { hunters: 64, points: 12809536, platinum: 68060, projects: 25928, completed: 9871 };

const TOP = [
  { rank: 1, prev_rank: 1, psn_online_id: 'coregamer1998', country: 'GB', avatar_url: null,
    points: 847332, completion: 90.18 },
  { rank: 2, prev_rank: 1, psn_online_id: 'RobThanatos', country: null, avatar_url: 'https://x.test/a.png',
    points: 784515, completion: 85.55 },
  { rank: 3, prev_rank: 4, psn_online_id: 'JFL__Leon', country: 'GB', avatar_url: null,
    points: 186406, completion: 87.45 },
];

const CONTESTED = [
  { np_comm_id: 'N1', title: 'Sea of Thieves', platform: 'PS5', local_started: 9,
    platted_here: 3, unobtainable: 0 },
  { np_comm_id: 'N2', title: 'Neverwinter', platform: 'PS4', local_started: 5,
    platted_here: 0, unobtainable: 1 },
];

const FINISHED = [
  { title: 'Bloodborne', np_comm_id: 'N3', psn_online_id: 'JFL__Leon', update_id: 90,
    points_gained: 4200, finished_at: Date.now() - 86400000 },
  { title: 'Sekiro', np_comm_id: 'N4', psn_online_id: 'Ziune', update_id: 88,
    points_gained: 3100, finished_at: Date.now() - 5 * 86400000 },
];

/**
 * A FIRST SCAN, deliberately: one update, three games, all 'new'.
 *
 * This is the shape that breaks a naive feed — a member joining writes a row
 * for every game they own, so "the six newest" becomes one person's library six
 * times. The panel keeps one row per update, and these three exist to prove it.
 */
const STARTED = [
  { title: 'Elden Ring', np_comm_id: 'N5', psn_online_id: 'MRTheChez', update_id: 91,
    points_gained: 26500, finished_at: Date.now() - 3600000 },
  { title: 'Bunny Mahjo', np_comm_id: 'N6', psn_online_id: 'MRTheChez', update_id: 91,
    points_gained: 0, finished_at: Date.now() - 3600000 },
  { title: 'Hollow Knight', np_comm_id: 'N7', psn_online_id: 'MRTheChez', update_id: 91,
    points_gained: 7100, finished_at: Date.now() - 3600000 },
  { title: 'Sifu', np_comm_id: 'N8', psn_online_id: 'Wilko', update_id: 87,
    points_gained: 5400, finished_at: Date.now() - 4 * 86400000 },
];

/**
 * The two feeds share one SQL string and differ only by the bound `kind`, so
 * the stub has to read what was BOUND rather than what was prepared. A stub
 * that only looked at the SQL would hand both panels the same rows and every
 * assertion below would pass over a page showing completions twice.
 */
const fakeEnv = (o = {}) => ({
  DB: {
    prepare(sql) {
      const rows = (kind) => {
        if (sql.includes('member_consoles')) return o.consoles ?? [];
        if (sql.includes('COUNT(*)')) return null;
        if (sql.includes('FROM update_changelog')) {
          return kind === 'new' ? (o.started ?? STARTED) : (o.finished ?? FINISHED);
        }
        if (sql.includes('JOIN trophies')) return o.contested ?? CONTESTED;
        if (sql.includes('ROW_NUMBER')) return o.racers ?? [];
        if (sql.includes('earned_platinum')) return o.crowd ?? [];
        // The live strip. Routed explicitly, because falling through to TOP
        // would hand it rows with no twitch_login on them and the strip would
        // render nonsense while every assertion still passed.
        if (sql.includes('live_since IS NOT NULL')) return o.live ?? [];
        if (sql.includes('live_since IS NULL')) return o.channels ?? [];
        return o.top ?? TOP;
      };
      const answer = (kind) => ({
        first: async () => (sql.includes('FROM kv') ? { value: o.rarest } : (o.totals ?? TOTALS)),
        all: async () => ({ results: rows(kind) ?? [] }),
      });
      return { ...answer(), bind: (kind) => answer(kind) };
    },
  },
});


const render = async (o) => {
  const res = await mod.onRequestGet({ env: fakeEnv(o) });
  return { res, out: await res.text() };
};

test('the front page opens with finding yourself, under the same header as everywhere', async () => {
  const { res, out } = await render();
  assert.equal(res.status, 200);
  const body = bodyOf(out);

  assert.ok(out.includes('<header class="top">'), 'the same header as every other page');
  for (const label of ['Leaderboards', 'Games', 'Contested', 'FAQ', 'Discord']) {
    assert.ok(out.includes(`>${label}<`), `${label} missing from the header`);
  }
  assert.match(body, /<h1>Where do <em>you<\/em> rank\?<\/h1>/);
  assert.match(body, /placeholder="Type your PSN name"/);
  assert.match(body, /class="cut join" href="https:\/\/discord\.com\/invite\/gdSqDYrXaH"/);
  assert.match(body, /class="cut" href="\/leaderboard"/);

  // Martin took these out: people are told how scoring works in Discord.
  assert.ok(!body.includes('class="lede"'), 'no explanation under the headline');
  assert.ok(!body.includes('doormark'), 'and no big logo');
});

test('the search knows every hunter, while the board still shows ten', async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({
    ...TOP[0], rank: i + 1, psn_online_id: i === 28 ? '"><b>x' : `hunter${i + 1}`, points: 9000 - i,
  }));
  const body = bodyOf((await render({ top: many })).out);
  assert.equal([...body.matchAll(/<option /g)].length, 30, 'all thirty can find themselves');
  assert.match(body, /<option value="hunter21" data-r="21st" data-p="8,980" data-t="silver"/, 'with the answer on it');
  const board = body.slice(body.indexOf('slants lead"'), body.indexOf('Most contested'));
  assert.equal([...board.matchAll(/<tr /g)].length, 10);
  assert.ok(!body.includes('"><b>x'), 'and a hostile name stays a name');

  // Nobody outside the board can be looked up, so a miss is an invitation.
  assert.match(body, /is not on the board yet/);
  assert.match(body, /Join on Discord and find out where you land/);
});

test('the answer carries their place on each console, newest first', async () => {
  // Martin: the big All-time number stays, and "put the other ranks there
  // ps5/ps4/ps3" instead of the tier and the points.
  const name = TOP[0].psn_online_id;
  const { out } = await render({
    consoles: [
      { psn_online_id: name, console: 'PS3', rank: 1, total: 70 },
      { psn_online_id: name, console: 'PS5', rank: 60, total: 85 },
      { psn_online_id: name, console: 'PS4', rank: 12, total: 85 },
    ],
  });
  assert.ok(out.includes('data-c="PS5|60th|bronze,PS4|12th|silver,PS3|1st|platinum"'));
  assert.ok(out.includes('data-c=""'), 'and nobody without a console list breaks');
});

test('the search box never opens the browser list, which eats the Enter key', async () => {
  /**
   * Martin: "if you hit enter it should search but you HAVE to click the find me
   * button", and "would it not be better to auto fill in names when people are
   * typing rather showing a big fucking box?" One cause: a list attribute.
   */
  const { out } = await render();
  const box = out.match(/<input[^>]*id="who"[^>]*>/)[0];
  assert.ok(!/\blist=/.test(box), 'no list attribute');
  assert.match(box, /type="text"/, 'and no invisible white cross from type=search');
  assert.match(out, /function fillIn\(/);
});

test('the panels are still there, and level with the board they sit under', async () => {
  const { out } = await render();
  for (const h of ['Leading the board', 'Most contested', 'Just completed', 'Just started']) {
    assert.ok(out.includes(`<h2>${h}</h2>`), h);
  }
  assert.ok(!bodyOf(out).includes('Newest hunters'), 'that panel is gone');
});

test('a game with two lists is one card, with every console it is on', async () => {
  // LEGO 2K Drive took two of the six places, once for PS5 and once for PS4.
  const icon = 'https://x.test/lego.png';
  const lego = { ...CONTESTED[0], title: 'LEGO 2K Drive', icon_url: icon };
  const { out } = await render({
    contested: [
      { ...lego, np_comm_id: 'A', platform: 'PS4', local_started: 8, platted_here: 3 },
      { ...lego, np_comm_id: 'B', platform: 'PS5', local_started: 13, platted_here: 5 },
      { ...CONTESTED[0], np_comm_id: 'C', title: 'Shared', platform: 'PS3,PSVITA,PS4', icon_url: null },
    ],
    // Somebody with both lists is one person, and finished once is finished.
    crowd: [
      { np_comm_id: 'A', psn_account_id: 1, earned_platinum: 0 },
      { np_comm_id: 'B', psn_account_id: 1, earned_platinum: 1 },
      { np_comm_id: 'B', psn_account_id: 2, earned_platinum: 0 },
      { np_comm_id: 'A', psn_account_id: 3, earned_platinum: 0 },
    ],
  });
  const body = bodyOf(out);
  assert.equal(body.match(/>LEGO 2K Drive</g).length, 1);
  assert.match(body, /class="gtag">PS5<\/span><span class="gtag">PS4<\/span><span><b>2<\/b> of 3 still in it/);
  assert.match(body, /class="gtag">PS4<\/span><span class="gtag">PS3<\/span><span class="gtag">Vita</);
  assert.match(body, /src="https:\/\/x\.test\/lego\.png"/);
});

test('a game somebody owns and never started does not count them, like everywhere else', async () => {
  let seen = '';
  const env = fakeEnv({ contested: ['A', 'B'].map((id) => ({ ...CONTESTED[0], np_comm_id: id })) });
  await mod.onRequestGet({ env: { DB: { prepare(sql) {
    if (sql.includes('earned_platinum')) seen = sql;
    return env.DB.prepare(sql);
  } } } });
  assert.match(seen, /mg\.progress > 0/);
});

test('closing games come first, the soonest is big, and the last month is red', async () => {
  const day = 86400000;
  const game = (id, days) => ({ ...CONTESTED[0], np_comm_id: id, title: `Game ${id}`, plat_points: 355,
    closes_at: days ? Date.now() + days * day - 1000 : null });
  const { out } = await render({
    contested: [game('A', 28), game('B', 72), game('C'), game('D'), game('E')],
    racers: [{ np_comm_id: 'A', progress: 78, psn_online_id: 'ShindigKage' }],
  });
  const body = bodyOf(out);
  assert.match(body, /<h2>Running out of time<\/h2>/);
  const cards = body.slice(body.indexOf('class="race ends"')).split('<li class="rcard').slice(1);
  assert.equal(cards.length, 4, 'four, whatever there is');
  assert.ok(cards[0].startsWith(' big urgent"') && cards[0].includes('<span>28 days</span>'));
  assert.ok(cards[0].includes('ShindigKage') && cards[0].includes('78%'), 'with who is nearest');
  assert.ok(cards[1].startsWith('"') && cards[1].includes('<b>72</b>days'));
  assert.ok(cards[2].includes('left calm') && cards[2].includes('<b>6</b>stuck'), 'then what we are most stuck on');
});

test('with nothing closing it is the most contested list, and never empty', async () => {
  const body = bodyOf((await render()).out);
  assert.match(body, /<h2>Most contested<\/h2>/);
  assert.ok(!/days<\/span>/.test(body));
});

test('your own row is copied from one that is there, and only ever as text', async () => {
  const { out } = await render();
  assert.match(out, /body\.rows\[0\]\.cloneNode\(true\)/);
  assert.match(out, /a\.textContent=opt\.value/);
});

test('asking for money is one box, at the very bottom, naming no supporters', async () => {
  /**
   * Martin on a big gold band in the middle of the page: "HATE HHATE HATE". It
   * stays small, last, and shows the stars rather than who holds them.
   */
  const body = bodyOf((await render()).out);
  const at = body.indexOf('class="alive"');
  assert.ok(at > body.indexOf('Just started'), 'after everything else');
  const box = body.slice(at, body.indexOf('</section>', at));
  assert.match(box, /Keep it alive!/);
  assert.match(box, /class="all" href="https:\/\/ko-fi\.com\/happysquidstudios"/, 'the whole box is the link');
  assert.match(box, /href="https:\/\/happysquidstudios\.com"/);
  for (const k of ['b', 's', 'g', 'p']) assert.ok(box.includes(`class="star ${k}"`), `the ${k} star`);
  assert.ok(!box.includes('/hunter/'), 'nobody is named');
  assert.equal([...body.matchAll(/Buy us a coffee<\//g)].length, 1, 'and it is not asked twice');
});

test('a first scan cannot fill the Just started row', async () => {
  // A member joining writes a "new" row for every game they own — fifteen
  // hundred for the biggest library here. One row per UPDATE means that scan
  // contributes one line, exactly as it does in Discord.
  const { out } = await render();
  const panel = out.slice(out.indexOf('Just started'));
  assert.equal(
    (panel.match(/MRTheChez/g) || []).length,
    2,
    'one line for their whole first scan — the name appears once in it, twice in the row',
  );
  assert.ok(panel.includes('Elden Ring'), 'and it is the most valuable game in that scan');
  assert.ok(!panel.includes('Bunny Mahjo'), 'not the shovelware they also installed');
  assert.ok(panel.includes('Sifu'), 'a different update still gets its own line');
});

test('the two feeds ask for different kinds of event', async () => {
  // Both panels share one SQL string and differ only by the bound value. If the
  // binding is ever dropped they silently become the same list.
  const { out } = await render();
  const done = out.slice(out.indexOf('Just completed'), out.indexOf('Just started'));
  assert.ok(done.includes('Bloodborne'), 'completions in the completed panel');
  assert.ok(!done.includes('Elden Ring'), 'and nothing that was merely started');
});

test('the totals are the stored ones, grouped', async () => {
  const { out } = await render();
  /**
   * Read off the aria-label, because the digits themselves are now odometer
   * strips and every one of them contains 0123456789. The label is the
   * canonical value in every sense - it is what a screen reader says, and it is
   * what the number resolves to whether the animation runs or not.
   */
  assert.match(out, /aria-label="12,809,536"/, 'points');
  assert.match(out, /aria-label="68,060"/, 'platinums');
  assert.match(out, /aria-label="64"/, 'hunters');

  // These two are SUMS ACROSS MEMBERS, so the labels must not claim distinct
  // counts. 83,809 games owned between 64 people is true; "83,809 games
  // tracked" was not, when the database holds about 26,000.
  assert.ok(out.includes('Games owned'), 'sum, and labelled as one');
  assert.ok(out.includes('100% completions'), 'completions, not distinct games');
  assert.ok(!out.includes('Games tracked'), 'the misleading label is gone');
  assert.ok(!out.includes('Taken to 100%'));
});

test('the top five link through to their pages, with tiers', async () => {
  const { out } = await render();
  for (const m of TOP) {
    assert.ok(out.includes(`/hunter/${encodeURIComponent(m.psn_online_id)}`), `${m.psn_online_id} link`);
  }
  assert.ok(out.includes('1st') && out.includes('3rd'), 'ordinals');
  assert.ok(out.includes('847,332'), 'points');

  // The place wears the colour of the tier, so the tier is not said again.
  assert.match(bodyOf(out), /--c:#5fc0f0"[\s\S]{0,80}class="rank">1st</);
  assert.ok(!bodyOf(out).includes('class="tierb"'));
  assert.ok(out.includes('RobThanatos'), 'names print in full');
});

test('contested never suggests a game nobody can finish', async () => {
  // Asserted on the QUERY, not on the stub's rows: the stub returns whatever it
  // is handed, so checking the output would only prove the fake behaved. The
  // clause is the thing that has to exist.
  let seen = '';
  const env = {
    DB: {
      prepare(sql) {
        if (sql.includes('JOIN trophies')) seen = sql;
        const pick = () => ({
          first: async () => TOTALS,
          all: async () => ({ results: sql.includes('JOIN trophies') ? CONTESTED : [] }),
        });
        return { ...pick(), bind: () => pick() };
      },
    },
  };
  await mod.onRequestGet({ env });
  assert.match(seen, /g\.unobtainable = 0/);
});

test('contested prints two stored numbers and works nothing out', async () => {
  const { out } = await render();
  // 9 own it, 3 have platted it. The page subtracts, and that is the whole of
  // its arithmetic — no multiplier, no re-pricing.
  assert.ok(out.includes('<b>6</b> of 9 still in it'), 'Sea of Thieves');
  assert.ok(out.includes('<b>5</b> of 5 still in it'), 'nobody has finished Neverwinter');
  // The flag markup still exists for anywhere else it is needed; the board
  // itself simply never selects a flagged game any more.
});

test('a hostile game title cannot inject markup', async () => {
  const { out } = await render({
    contested: [{ ...CONTESTED[0], title: '<script>alert(1)</script>' }],
  });
  assert.ok(out.includes('&lt;script&gt;'));
  assert.ok(!out.includes('<script>alert(1)</script>'));
});

test('an empty server renders rather than crashing', async () => {
  const { res, out } = await render({
    totals: { hunters: 0, points: 0, platinum: 0, projects: 0, completed: 0 },
    top: [], contested: [], finished: [], newest: [],
  });
  assert.equal(res.status, 200);
  assert.ok(out.includes('Nobody has finished a scan yet'));
  assert.ok(out.includes('Nothing contested right now'));
});

test('the link previews properly, and the card names nobody', async () => {
  /**
   * Everything else on that page is written for members. This one line is for
   * somebody who followed a link out of a stream, and the unfurl is what they
   * see before the page itself.
   */
  const { out } = await render();
  const body = bodyOf(out);

  /**
   * AND IT NAMES NOBODY. A line about one member was added here and removed
   * within the hour. Whose name is on the front of a website is that person's
   * call, and nobody had asked him.
   */
  assert.ok(!body.includes('class="headline"'), 'no pitch line about a member');
  assert.ok(!/in the world on/.test(out), 'and no claim about anybody in the unfurl either');

  // The card. og:image MUST be absolute or the unfurler has nothing to resolve
  // it against and shows a blank space where the picture goes.
  assert.match(out, /<meta property="og:image" content="https:\/\/platinumintel\.co\.uk\/og\.png\?v=2">/);
  assert.match(out, /<meta name="twitter:card" content="summary_large_image">/, 'the wide card');
  assert.match(out, /<meta property="og:description" content="[^"]+hunters[^"]+"/, 'with real counts');
  assert.ok(!/content="\/og\.png"/.test(out), 'never a relative image');
});

const LIVE = [
  { psn_online_id: 'Pelzio', avatar_url: null, twitch_login: 'pelzio', rank: 2, points: 748220,
    live_since: Date.now() - 135 * 60000, live_game: 'Elden Ring', live_viewers: 37,
    live_thumb: 'https://static-cdn.jtvnw.net/x-640x360.jpg', live_mature: 0 },
  { psn_online_id: 'JFL__Leon', avatar_url: 'https://x.test/l.png', twitch_login: 'jfl__leon',
    rank: 5, points: 412880, live_since: Date.now() - 5 * 60000, live_game: null,
    live_viewers: 12, live_thumb: 'https://static-cdn.jtvnw.net/y-640x360.jpg', live_mature: 0 },
];

test('with nobody live, the section names who to expect instead of vanishing', async () => {
  /**
   * A "Live now" heading over nothing is a dead zone, but hiding the whole
   * section means somebody visiting on a quiet Tuesday never learns that people
   * here stream at all. Naming the regulars answers "come back when" without
   * anybody having to write it.
   */
  const channels = [
    { psn_online_id: 'Pelzio', avatar_url: null, twitch_login: 'pelzio' },
    { psn_online_id: 'JFL__Leon', avatar_url: null, twitch_login: 'jfl__leon' },
  ];
  const body = bodyOf((await render({ channels })).out);

  assert.match(body, /class="live off"/, 'the section stays');
  assert.match(body, /Nobody is streaming/);
  assert.match(body, /twitch\.tv\/pelzio/, 'with a way to find them');
  assert.ok(!body.includes('class="lv '), 'but no cards for streams that are not happening');
});

test('seventy channels do not become seventy pins', async () => {
  /**
   * Martin, looking ahead: "what if 70 streamers sign up and thats 70 pins".
   * Eight names is a line and a half; the rest become a number, and the query
   * reads a few more than it shows so the number can exist at all.
   */
  const many = Array.from({ length: 20 }, (_, i) => ({
    psn_online_id: `hunter${i}`, avatar_url: null, twitch_login: `hunter${i}`,
  }));
  const body = bodyOf((await render({ channels: many })).out);

  const pins = [...body.matchAll(/class="lvwho"[\s\S]*?<\/div>/g)][0][0];
  assert.equal([...pins.matchAll(/twitch\.tv\//g)].length, 8, 'eight names, not twenty');
  assert.match(body, /and 12 more/, 'and the rest are a count');
});

test('and it disappears completely when nobody has connected a channel', async () => {
  // Which is the state of the board until people start running /twitch.
  const body = bodyOf((await render()).out);
  assert.ok(!body.includes('class="live'), 'no empty box');
  assert.ok(!/Live now/.test(body), 'and no heading over nothing');
});

test('a live stream is a card, not a line', async () => {
  /**
   * The first version was a name and a dot, and it read as an afterthought next
   * to the trophy cards. Martin: "kinda lack lust, kinda beneath me, we have
   * done better". Everything asserted here arrives in the same Twitch response
   * the live check already makes, so the card costs no extra requests.
   */
  const body = bodyOf((await render({ live: LIVE })).out);

  assert.match(body, /class="live"/);
  assert.match(body, /<img src="https:\/\/static-cdn\.jtvnw\.net\/x-640x360\.jpg"/,
    'what is actually on their screen');
  assert.match(body, /37 watching/, 'how many are there');
  assert.match(body, /2h 15m/, 'and how long they have been on');
  assert.match(body, /Elden Ring/, 'what they are playing');
  assert.match(body, /href="https:\/\/twitch\.tv\/pelzio"/, 'straight to their channel');
  assert.match(body, /rel="noopener noreferrer"/, 'no window.opener handle back to us');

  // The one thing Twitch could never put on this card.
  assert.match(body, /class="pos"><b>2nd/, 'where they sit on the board');
  assert.match(body, /748,220/);

  // A stream with no game set still renders rather than showing an empty line.
  assert.match(body, /Streaming now/);
});

test('a mature stream keeps its name and loses its picture', async () => {
  /**
   * The thumbnail is a frame of somebody else's broadcast hotlinked onto the
   * front of this site. Twitch's own flag is the only warning available, and
   * the honest answer to it is to print the words without the picture rather
   * than to hide that they are live.
   */
  const body = bodyOf(
    (await render({ live: [{ ...LIVE[0], live_mature: 1 }] })).out,
  );
  assert.ok(!body.includes('<img src="https://static-cdn.jtvnw.net'), 'no still');
  assert.match(body, /class="noshot"/, 'a plain tile in its place');
  assert.match(body, /Pelzio/, 'and they are still shown as live');
});

test('a live answer nobody has confirmed lately is not shown', async () => {
  /**
   * `live_since` on its own would be a lie the moment the five minute cron
   * stopped: a stream that ended while the check was broken would sit on the
   * front page all week. The query only takes rows checked in the last fifteen
   * minutes, and this pins that the bound cutoff is real.
   */
  const src = await (await import('node:fs/promises'))
    .readFile(new URL('../functions/index.js', import.meta.url), 'utf8');
  assert.match(src, /live_checked_at > \?/, 'the freshness cutoff is in the query');
  assert.match(src, /LIVE_STALE_MS = 15 \* 60 \* 1000/);
  assert.match(src, /bind\(Date\.now\(\) - LIVE_STALE_MS\)/, 'and it is what gets bound');
});

test('the strip survives a database that has not run migration 019', async () => {
  // One un-run migration disables one strip, never the front page.
  const env = {
    DB: {
      prepare(sql) {
        const answer = () => ({
          first: async () => ({ hunters: 64, points: 1, platinum: 1, projects: 1, completed: 1 }),
          all: async () => {
            if (sql.includes('live_since IS NOT NULL')) throw new Error('no such column');
            return { results: [] };
          },
        });
        return { ...answer(), bind: () => answer() };
      },
    },
  };
  const res = await mod.onRequestGet({ env });
  assert.equal(res.status, 200);
  const out = await res.text();
  assert.ok(!bodyOf(out).includes('class="live"'));
});

// --------------------------------------------------- the shelf controls ----

/** n live streamers, so the page count can be dialled. */
const manyLive = (count) =>
  Array.from({ length: count }, (_, i) => ({
    psn_online_id: `Streamer${i}`,
    avatar_url: null,
    twitch_login: `streamer${i}`,
    rank: i + 1,
    points: 1000 - i,
    live_since: Date.now() - (i + 1) * 60000,
    live_game: 'Ghost of Yotei',
    live_viewers: 10 + i,
    live_thumb: `https://static-cdn.jtvnw.net/${i}-640x360.jpg`,
    live_mature: 0,
  }));

const places = (body) => [...body.matchAll(/class="lv (\w+)"/g)].map((m) => m[1]);

test('one stream in front, the rest tucked behind it on both sides', async () => {
  /**
   * Martin asked for these to tuck like the PS5, PS4 and PS3 tabs. The page
   * places them itself, so the first view is right before any script runs.
   */
  const at = async (count) => places(bodyOf((await render({ live: manyLive(count) })).out));
  assert.deepEqual(await at(1), ['p0']);
  assert.deepEqual(await at(2), ['p0', 'r1']);
  assert.deepEqual(await at(3), ['p0', 'r1', 'l1']);
  assert.deepEqual(await at(5), ['p0', 'r1', 'r2', 'l2', 'l1']);
  const twelve = await at(12);
  assert.equal(twelve.filter((x) => x === 'off').length, 7, 'the rest wait out of sight');
  assert.equal(new Set(twelve.filter((x) => x !== 'off')).size, 5, 'and no two share a place');
});

test('the arrows go both ways, and one stream gets none', async () => {
  const five = bodyOf((await render({ live: manyLive(5) })).out);
  assert.match(five, /class="lvgo back" data-by="-1" aria-label="Previous stream" hidden/);
  assert.match(five, /class="lvgo fwd" data-by="1" aria-label="Next stream" hidden/);
  assert.match(five, /5 streaming/);
  const one = bodyOf((await render({ live: manyLive(1) })).out);
  assert.ok(!one.includes('class="lvgo'), 'nowhere to go');
});

test('the page carries two scripts, and it never writes a name as markup', async () => {
  /**
   * This page had none until the search and the tucked streams, both of which
   * Martin asked for and neither of which works without one. It is the same
   * trade the leaderboard search already made.
   */
  const { out } = await render({ live: manyLive(6) });
  const scripts = [...out.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 2, 'who you are, in the header, and the search with the arrows');
  for (const code of scripts) {
    assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(code));
    new Function(code); // parses
  }
  assert.ok(!/onclick=/i.test(out), 'and nothing inline');
});

test('the arrows do not spend the VS colours', async () => {
  /**
   * The teal-to-brass pair means one thing on this site: you on one side, them
   * on the other, split down the middle. Left and right on a shelf are not two
   * opposing parties, they are the same list twice, and spending that pair here
   * would spend the one place it means something.
   */
  const { out } = await render({ live: manyLive(6) });
  const css = out.slice(out.indexOf('<style'), out.indexOf('</style>'));
  const rule = css.slice(css.indexOf('.lvgo{'), css.indexOf('.lvgo svg'));
  assert.ok(rule.length > 100, 'the slice covers the rule');
  assert.ok(!rule.includes('--brass'), 'no brass on the arrows');
  assert.match(rule, /var\(--kraken\)/, 'the site accent instead');
});

// ------------------------------------------------------- the odometer ----

test('a headline figure resolves correctly with no animation at all', async () => {
  /**
   * THE POINT OF THE WHOLE BUILD. The resting transform puts the right digit in
   * the window and the animation only changes where it starts, so reduced
   * motion, an old engine or a screenshot tool shows the number and simply does
   * not spin.
   *
   * The usual way to build this animates a counter up from zero, and every one
   * of those failure cases renders a zero instead. This asserts the digits are
   * positioned by markup rather than by keyframes.
   */
  const { out } = await render();
  const body = bodyOf(out);

  // 12,809,536 -> the strips carry the digits in order, separators between.
  const odo = body.slice(body.indexOf('aria-label="12,809,536"'));
  const set = [...odo.slice(0, 3000).matchAll(/--d:(\d);/g)].map((m) => m[1]).join('');
  assert.equal(set.slice(0, 8), '12809536', 'each digit is placed by its own --d');

  const css = out.slice(out.indexOf('<style'), out.indexOf('</style>'));
  assert.match(css, /\.ost\{[^}]*transform:translateY\(calc\(var\(--d\) \* -1em\)\)/,
    'the resting state is the answer');
  assert.match(css, /prefers-reduced-motion:reduce\)\{\s*\.ost\{animation:none\}/,
    'and motion switches off cleanly');
});

test('only the five headline figures roll', async () => {
  /**
   * Seventy-five leaderboard rows spinning at once is a slot machine. Five,
   * once, at the top of the page.
   */
  const body = bodyOf((await render()).out);
  assert.equal([...body.matchAll(/class="odo"/g)].length, 5);

  const board = body.slice(body.indexOf('slants lead"'));
  assert.ok(!board.includes('class="odo"'), 'nothing in the leaderboard rolls');
});

test('the odometer is one label to a screen reader, not ten digits ten times', async () => {
  const body = bodyOf((await render()).out);
  const one = body.slice(body.indexOf('<span class="odo"'));
  assert.match(one.slice(0, 200), /role="img" aria-label="/, 'labelled as one thing');
  assert.match(one.slice(0, 400), /class="od" aria-hidden="true"/, 'and the strips are hidden');
});


/* ---- rarest this week ---- */
const RARE = (over = {}) => ({
  hunter: 'Brucemaan', avatar: 'http://img/b.png', game_id: 'NPWR1', trophy_id: 4, earned_at: Date.now() - 1000,
  on_stream: null, name: 'Hell & Back', detail: 'Pass the 4th set', type: 'silver', icon: 'http://img/i.png',
  rate: 0.1, points: 773, game: 'Halo', cover: 'http://img/c.png', ...over,
});
const rareSection = (out) => out.match(/<h2>Rarest this week<\/h2>[\s\S]*?<\/section>/)?.[0] ?? '';

test('rarest this week shows the first big and the rest as rows, and shares a trophy', async () => {
  const rows = [
    RARE(),
    RARE({ hunter: 'Ray', trophy_id: 5, name: 'Shared', points: 606, on_stream: 1 }),
    RARE({ hunter: 'Pelz', trophy_id: 5, name: 'Shared', points: 606 }),
    RARE({ hunter: 'Leon', trophy_id: 6, name: 'On camera', on_stream: 1 }),
    RARE({ hunter: 'Old', trophy_id: 7, name: 'Last week', earned_at: Date.now() - 8 * 86400000 }),
    RARE({ hunter: 'Hush', trophy_id: 8, secret: 1, name: null, icon: null, detail: null, type: 'platinum' }),
  ];
  const out = rareSection((await render({ rarest: JSON.stringify(rows) })).out);
  assert.equal((out.match(/class="rcup big/g) ?? []).length, 1);
  assert.equal((out.match(/<li class="rcup/g) ?? []).length, 3);
  assert.match(out, /Hell &amp; Back[\s\S]*Pass the 4th set[\s\S]*Halo, 0\.10%/);
  assert.equal((out.match(/0\.10%/g) ?? []).length, 1, 'only on the big one');
  assert.match(out, /Ray<\/a> and <a[^>]*>Pelz/);
  assert.doesNotMatch(out, /Last week/, 'eight days old');
  assert.equal((out.match(/rcup aired/g) ?? []).length, 1, 'purple needs everybody on it to have been live');
  assert.match(out, /Hidden trophy/);
  assert.match(out, /\/trophy\/plat\.png/);
});

test('with nothing saved, or something broken, the section is simply not there', async () => {
  for (const rarest of [undefined, '[]', 'not json', '{}', JSON.stringify([RARE({ earned_at: 1 })])]) {
    const { res, out } = await render({ rarest });
    assert.equal(res.status, 200);
    assert.ok(!out.includes('Rarest this week'), String(rarest));
  }
  const one = rareSection((await render({ rarest: JSON.stringify([RARE({ name: '<script>x' })]) })).out);
  assert.match(one, /class="rarest solo"/);
  assert.ok(!one.includes('<script>x'));
});

test('its style names belong to nothing else on the site', async () => {
  // It was .rare for an hour, which is the rarity column on every trophy card.
  const css = await (await import('node:fs/promises')).readFile(new URL('../functions/_lib/page.js', import.meta.url), 'utf8');
  const own = css.slice(css.indexOf('RAREST THIS WEEK.'), css.indexOf('/* What people just finished'));
  const rest = css.replace(own, '');
  for (const name of new Set([...own.matchAll(/^\s*\.([a-z]\w*)/gm)].map((m) => m[1]))) {
    assert.ok(!new RegExp(`\\.${name}\\b`).test(rest), name);
  }
});
