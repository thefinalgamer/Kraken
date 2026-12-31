import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { faqSection, HOME_BLURB } from '../shared/faq.mjs';

/**
 * The FAQ page.
 *
 * The point of this file is the FIRST test. Everything the site and the bot
 * both say is mirrored rather than imported — tiers, the clock, supporter steps
 * — because those are a dozen lines each and mirroring beats a build-config
 * fight. A thousand words of prose is the case where that trade flips, and this
 * asserts the trade was actually made.
 */
const mod = await import('../functions/faq.js');
const { FAQ } = await import('../shared/faq.mjs');

const render = async () => {
  const res = await mod.onRequestGet();
  return { res, out: await res.text() };
};
const bodyOf = (out) => out.slice(out.indexOf('</style>'));

test('the page is built from the same module the bot answers from', async () => {
  // Not a copy. If somebody edits shared/faq.mjs, the website changes with it
  // or this fails.
  const { out } = await render();
  for (const f of FAQ) {
    assert.ok(bodyOf(out).includes(f.label), `${f.label} is missing from the page`);
  }
  assert.ok(FAQ.length >= 6, 'and every section is there');
});

test('the scoring numbers are the live ones', async () => {
  // That section is generated from the scoring config, not typed out. A
  // hand-written table would have been wrong within hours of the first tweak.
  const { out } = await render();
  const { trophyPoints } = await import('../shared/scoring.mjs');
  const bars = bodyOf(out).split('class="fbars"')[1].split('</ul>')[0];
  assert.ok(bars.includes(`<b>${trophyPoints(1)}<small> points`), '1% rarity pays what scoring says');
  assert.ok(bars.includes(`width:100.0%"></i><b>${trophyPoints(0.1)}<`), 'and 0.1% is the longest bar');
  assert.ok(bars.includes('width:0%"></i><b>0<'), 'and a common one draws no bar at all');
});

test('Discord markdown becomes HTML, not literal asterisks', async () => {
  const { out } = await render();
  const body = bodyOf(out);
  assert.ok(!body.includes('**'), 'no raw bold markers');
  assert.ok(!body.includes('-# '), 'no raw small-text markers');
  assert.ok(!body.includes('```'), 'no raw fences');
  assert.match(body, /<code>\/register<\/code>/, 'commands render as code');
  assert.match(body, /<ul class="fbul">/, 'bullets become a list');
  assert.match(body, /<em>now<\/em>/, 'single asterisks are italics, not literal stars');
  assert.ok(!/<em>\*/.test(body), 'and bold was consumed before italics ran');
});

test('every question is a bar of its own, and none of the text goes missing', async () => {
  const body = bodyOf((await render()).out);
  const asked = FAQ.flatMap((f) => mod.questionsIn(faqSection(f.value, {})).questions);
  assert.ok(asked.length > 50);
  assert.equal((body.match(/<details class="fq"/g) || []).length, asked.length);
  for (const { q, a } of asked) assert.ok(a.length > 10, `"${q}" has no answer under it`);

  // Whatever is not a heading or a question has to be in an answer or the lead.
  for (const f of FAQ) {
    const md = faqSection(f.value, {});
    const { lead, questions } = mod.questionsIn(md);
    const kept = (lead + questions.map((x) => x.q + x.a).join('')).replace(/[\s*]/g, '');
    assert.equal(kept, md.replace(/^##[^\n]*\n+/, '').replace(/[\s*]/g, ''), f.value);
  }
});

test('the first answer is open, and one at a time after that', async () => {
  const body = bodyOf((await render()).out);
  assert.equal((body.match(/<details class="fq"[^>]* open>/g) || []).length, 1);
  assert.match(body, /<details class="fq" name="faq-joining" open>[\s\S]{0,400}How do I join/);
});

test('it works with no script: every box goes to a section that exists', async () => {
  const body = bodyOf((await render()).out);
  const nav = body.split('class="ftopics"')[1].split('</nav>')[0];
  const to = [...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(to, FAQ.map((f) => f.value));
  for (const id of to) assert.ok(body.includes(`<section class="fsec${id === 'joining' ? ' on' : ''}" id="${id}">`), id);
});

test('commands are a list and roles wear their metals', async () => {
  const body = bodyOf((await render()).out);
  assert.match(body, /<ul class="fcmd"><li><code>\/rank<\/code><span>where you are/);
  assert.match(body, /<ul class="frole"><li><span class="gcup p"><span>Platinum</);
  assert.ok(!body.includes('🏆'), 'the metal says it');
});

test('a link in the text keeps its whole address', async () => {
  const body = bodyOf((await render()).out);
  assert.ok(body.includes('href="https://psnp-plus.huskycode.dev"'), 'subdomain and all');
  assert.ok(body.includes('href="https://platinumintel.co.uk"'));
});

test('the answers match the site as it is now', () => {
  // 31 December: the redesign made these wrong, and Discord reads the same words.
  const site = faqSection('website');
  assert.match(site, /PS5, PS4, PS3, Vita and streamers/);
  assert.ok(!/Streamer and seasonal boards are coming/.test(site));
  assert.match(site, /Hidden until you ask/);
  assert.match(site, /or on a game page/, 'game pages have a compare box');
});

test('a Discord channel mention does not leak a raw id', async () => {
  // `<#123456>` is meaningless outside Discord and looks like a broken tag.
  const { out } = await render();
  assert.ok(!/&lt;#\d+&gt;/.test(out), 'no channel id in the markup');
});

test('the text is escaped before any tag is built around it', async () => {
  // The source is a file in this repo, which is a thing anybody can edit. The
  // escaping costs nothing and removes the question.
  const { out } = await render();
  assert.ok(out.includes('&quot;About Me&quot;'), 'quotes in the copy are escaped');
});

test('the page reads nothing and is cached hard', async () => {
  // No database, no bindings. It changes when somebody pushes, and a push busts
  // the cache anyway.
  const { res } = await render();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Cache-Control'), /max-age=3600/);
});

test('the new sections are actually on it', async () => {
  const { out } = await render();
  const body = bodyOf(out);
  assert.ok(body.includes('The website'), 'the site explains itself');
  assert.ok(body.includes('Supporting Platinum Intel'));
  assert.ok(body.includes('⏳'), 'the closing clock is explained');
  assert.ok(body.includes('/supporter'), 'and the new mod command is listed');
});

test('the supporting section says plainly that the star buys nothing', async () => {
  // If this ever stops being true in the copy, it has probably stopped being
  // true in the code.
  const { out } = await render();
  const i = out.indexOf('id="supporting"');
  const section = out.slice(i, i + 4000);
  assert.match(section, /Not points, not rank, not tier/);
});

test('the FAQ points at the domain we own, never a pages.dev subdomain', async () => {
  /**
   * Both free subdomains this site has lived on were flagged by Google Safe
   * Browsing — kraken-ehu for the word "kraken" matching a crypto brand sweep,
   * and platinumintel.pages.dev for reasons never established. A member
   * (Cherrius) found the stale one in the FAQ and got a full-page "Dangerous
   * site" warning, which is the worst possible first impression.
   *
   * The FAQ is the single source for both Discord and /faq on the site, so this
   * one assertion covers both surfaces.
   */
  const src = await readFile(new URL('../shared/faq.mjs', import.meta.url), 'utf8');
  assert.ok(!src.includes('pages.dev'), 'no free subdomain anywhere in the FAQ');
  assert.match(faqSection('website'), /platinumintel\.co\.uk/, 'the real domain is named');
  assert.match(HOME_BLURB, /platinumintel\.co\.uk/, 'and the home blurb agrees with it');
});

test('the FAQ explains why a game page shows a smaller number than the game is worth', () => {
  // Martin found this by comparing Borderlands 2 with JFL__Leon and getting the
  // same figure. Now that the pages show banked values, two people WILL see
  // different numbers for the same game, and the FAQ has to say why first.
  const site = faqSection('website');
  assert.match(site, /not the game's/, 'names whose number it is');
  assert.match(site, /1,400 at 100% completion and 980 at 70%/, 'with the arithmetic shown');
});

test('rivals are documented, and documented as public', () => {
  const site = faqSection('website');
  assert.match(site, /\/rivals add/, 'says how to set them');
  assert.match(site, /Everyone can see everybody's/, 'and does not imply the list is private');
});

test('every section fits in one Discord text block', async () => {
  /**
   * Discord refuses a text display over 4,000 characters, and the FAQ dropdown
   * sends each section as one. The streaming section crossed that line on
   * 21 September when the panel and votes were added to it, which is why they
   * became a section of their own.
   */
  const { FAQ } = await import('../shared/faq.mjs');
  for (const s of FAQ) {
    const body = typeof s.body === 'function' ? s.body({}) : s.body;
    assert.ok(body.length <= 4000, `${s.value} is ${body.length} characters`);
  }
});

test('goals, votes and the panel are documented', async () => {
  const { FAQ } = await import('../shared/faq.mjs');
  const all = FAQ.map((s) => (typeof s.body === 'function' ? s.body({}) : s.body)).join('\n');
  assert.match(all, /How do goals work\?/);
  assert.match(all, /How do votes work\?/);
  assert.match(all, /Is there a Twitch panel\?/);
  assert.match(all, /no timer/i);
});
