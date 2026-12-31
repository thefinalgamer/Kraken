/**
 * The FAQ. GET /faq
 *
 * ONE SOURCE, TWO SURFACES. This imports `shared/faq.mjs` — the same module the
 * bot answers `/faq` from — rather than keeping a second copy of the text. Every
 * other shared thing on this site (tiers, the closing clock, supporter steps) is
 * mirrored because it is a dozen lines and mirroring is cheaper than the build
 * config. A FAQ is not a dozen lines. Two copies of a thousand words of prose
 * would disagree within a month, and the half nobody reread would be the wrong
 * half.
 *
 * REACHING OUTSIDE functions/ IS SAFE TO TRY, and that is worth saying because
 * the comment in _lib/page.js warns against it. If Cloudflare's bundler cannot
 * resolve this import, the BUILD fails — and a failed build deploys nothing, so
 * Pages carries on serving the last good version. That is a completely
 * different risk from a bad query, which deploys happily and takes the site down
 * at request time. Worst case here is a red tick and a one-line revert.
 *
 * NO DATABASE. This page reads nothing and can be cached hard: the text only
 * changes when somebody edits the file and pushes.
 *
 * ONE QUESTION, ONE BAR, since 31 December. It was eight folders, each opening on
 * a wall of up to fifteen answers, and beside the new pages Martin's verdict was
 * short. The questions are found in the text itself: a line that is bold from end
 * to end is a question, and everything under it is the answer. So nobody has to
 * edit two places, and Discord's version does not change shape.
 */

import { FAQ, faqSection } from '../shared/faq.mjs';
import { page, html, esc } from './_lib/page.js';

/** The tabs are narrower than the headings, so the long ones have a short name. */
const SHORT = {
  board: 'Board, roles, commands',
  streaming: 'Streaming and overlay',
  panel: 'Twitch panel and votes',
  supporting: 'Supporting us',
};

const DISCORD = 'https://discord.com/invite/gdSqDYrXaH';

/**
 * Discord's markdown, rendered as HTML.
 *
 * Deliberately NOT a markdown library. The input is not arbitrary markdown, it
 * is one file in this repo written by us, using a handful of constructs.
 *
 * ESCAPED FIRST, ALWAYS. The source is trusted today, but "trusted input" is a
 * property of a file that anybody can edit, and the escaping costs nothing.
 * Everything below builds tags from the escaped text, never around raw input.
 */
const inline = (t) =>
  esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    // Italics AFTER bold, so the doubled markers are already gone and a lone
    // asterisk can only mean emphasis.
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    // A bare channel id has no meaning outside Discord.
    .replace(/&lt;#\d+&gt;/g, 'the board channel')
    // Bare domains in the text, made clickable, subdomain and all.
    .replace(
      /\b((?:[a-z0-9-]+\.)+(?:dev|com|co\.uk))\b(?![^<]*>)/g,
      '<a href="https://$1" target="_blank" rel="noopener noreferrer">$1</a>',
    );

const METALS = { platinum: 'p', gold: 'g', silver: 's', bronze: 'b' };

/**
 * What a line of the source is, and how a run of them is drawn. The first match
 * wins and a plain line is the last resort.
 */
const KINDS = [
  { is: /^▫️\s*(.*)/, one: ([, t]) => `<li>${inline(t)}</li>`, all: (x) => `<ul class="fbul">${x}</ul>` },
  {
    is: /^`(\/[^`]+)` - (.*)/,
    one: ([, name, t]) => `<li><code>${esc(name)}</code><span>${inline(t)}</span></li>`,
    all: (x) => `<ul class="fcmd">${x}</ul>`,
  },
  {
    is: /^🏆 \*\*(Platinum|Gold|Silver|Bronze)\*\* - (.*)/,
    one: ([, name, t]) =>
      `<li><span class="gcup ${METALS[name.toLowerCase()]}"><span>${name}</span></span><span>${inline(t)}</span></li>`,
    all: (x) => `<ul class="frole">${x}</ul>`,
  },
  // "-#" is Discord's small text, and only ever starts a line.
  { is: /^-#\s*(.*)/, one: ([, t]) => `<p class="fine">${inline(t)}</p>`, all: (x) => x },
];

/**
 * The scoring table, as bars. In Discord it is a block of text, "1%  →  59
 * points" a line, and the numbers come from the live config. A line that is not
 * that shape puts the whole block back to plain text rather than guessing.
 */
function table(chunk) {
  const rows = chunk.trim().split('\n').map((l) => l.match(/^(.*?)\s+→\s+([\d,]+) points$/));
  if (!rows.every(Boolean)) return `<pre>${esc(chunk.trim())}</pre>`;
  const worth = rows.map((r) => Number(r[2].replace(/,/g, '')));
  const max = Math.max(...worth, 1);
  return `<ul class="fbars">${rows
    .map((r, i) => {
      const [label, ...note] = r[1].split(' - ');
      const width = worth[i] ? Math.max(1.5, (worth[i] / max) * 100).toFixed(1) : 0;
      return `<li><span>${esc(label)}${
        note.length ? `<small>${esc(note.join(' - '))}</small>` : ''
      }</span><i style="width:${width}%"></i><b>${esc(r[2])}<small> points</small></b></li>`;
    })
    .join('')}</ul>`;
}

function render(md) {
  return md
    .split('```')
    .map((chunk, i) => {
      if (i % 2 === 1) return table(chunk);
      return chunk
        .split(/\n{2,}/)
        .map((block) => {
          /*
           * A BLOCK IS NOT ALL ONE THING. The bullets sit directly under their
           * heading line in the source with no blank line between, so this walks
           * the lines and starts a new run each time the kind changes.
           */
          const out = [];
          let run = [];
          let kind = null;
          const flush = () => {
            if (run.length) out.push(kind ? kind.all(run.join('')) : `<p>${run.join('<br>')}</p>`);
            run = [];
          };
          for (const line of block.split('\n').filter((l) => l.trim())) {
            const next = KINDS.find((k) => k.is.test(line)) ?? null;
            if (next !== kind) flush();
            kind = next;
            run.push(next ? next.one(line.match(next.is)) : inline(line));
          }
          flush();
          return out.join('');
        })
        .join('');
    })
    .join('');
}

/** A section's text, as an opening line and its questions. */
export function questionsIn(md) {
  // Its own "## Getting on the board" goes: the heading above already says that.
  const lines = md.replace(/^##[^\n]*\n+/, '').split('\n');
  const lead = [];
  const questions = [];
  let fenced = false;
  for (const line of lines) {
    if (line.startsWith('```')) fenced = !fenced;
    const q = fenced ? null : line.match(/^\*\*([^*]+)\*\*$/);
    if (q) questions.push({ q: q[1], a: [] });
    else (questions.at(-1)?.a ?? lead).push(line);
  }
  return {
    lead: lead.join('\n').trim(),
    questions: questions.map(({ q, a }) => ({ q, a: a.join('\n').trim() })),
  };
}

const ARROW =
  '<svg viewBox="0 0 18 18" aria-hidden="true"><path fill="currentColor" d="M5 1l9 8-9 8z"/></svg>';

/**
 * One topic at a time, and a search across all of them.
 *
 * WITHOUT THIS SCRIPT THE PAGE STILL WORKS: every topic is on it, one after the
 * other, the boxes are links down to them, and each bar is a <details> that opens
 * on its own. The class goes on before the topics are drawn, so nobody sees the
 * whole list flash past first. The topic lives in the address, so /faq#scoring
 * can be pasted into Discord.
 */
const SCRIPT_TOP = "document.documentElement.classList.add('faqjs');";
const SCRIPT = `
(function(){
  var all=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s));};
  var secs=all('.fsec'),tabs=all('.ftopics a'),box=document.getElementById('faqq'),none=document.getElementById('faqnone');
  var text=new Map();all('.fq').forEach(function(d){text.set(d,d.textContent.toLowerCase());});
  function topic(){
    var want=location.hash.slice(1),i=secs.findIndex(function(s){return s.id===want;});
    return i<0?0:i;
  }
  function show(){
    var words=box.value.toLowerCase().split(/\\s+/).filter(Boolean),at=topic(),hits=0;
    document.documentElement.classList.toggle('faqfind',words.length>0);
    secs.forEach(function(s,i){
      var some=0;
      all('.fq',s).forEach(function(d){
        var hit=!words.length||words.every(function(w){return text.get(d).indexOf(w)>-1;});
        d.hidden=!hit;if(hit)some++;
      });
      var on=words.length?some>0:i===at;
      s.classList.toggle('on',on);if(on)hits+=some;
      var lit=!words.length&&i===at;
      tabs[i].classList.toggle('on',lit);
      if(lit)tabs[i].setAttribute('aria-current','true');else tabs[i].removeAttribute('aria-current');
    });
    none.hidden=hits>0;
  }
  function shut(){all('.fq[open]').forEach(function(d){d.open=false;});}
  function first(){var d=document.querySelector('.fsec.on .fq:not([hidden])');if(d)d.open=true;}
  box.addEventListener('input',function(){shut();show();if(!box.value.trim())first();});
  box.form.addEventListener('submit',function(e){e.preventDefault();show();shut();first();});
  function go(){box.value='';shut();show();first();}
  tabs.forEach(function(a,i){a.addEventListener('click',function(e){
    e.preventDefault();history.pushState(null,'','#'+secs[i].id);go();
  });});
  window.addEventListener('popstate',go);window.addEventListener('hashchange',go);
  show();
  if(topic()>0){shut();first();}
})();`;

export async function onRequestGet() {
  const topics = FAQ.map((f) => ({ ...f, ...questionsIn(faqSection(f.value, {})) }));

  const body = `
    <section class="gtop">
      <h1 class="gh1">FAQ</h1>
      <form class="who-am-i" role="search" action="/faq">
        <input type="search" id="faqq" placeholder="What do you want to know?"
               aria-label="Search the FAQ" maxlength="60" autocomplete="off" enterkeyhint="search">
        <button type="submit" class="cut go"><span>Find</span></button>
      </form>
    </section>
    <script>${SCRIPT_TOP}</script>

    <div class="fgrid">
      <nav class="ftopics" aria-label="Topics">${topics
        .map((t) => `<a href="#${esc(t.value)}"><span>${esc(SHORT[t.value] ?? t.label)}</span></a>`)
        .join('')}</nav>
      <div>
        ${topics
          .map(
            (t, i) => `<section class="fsec${i ? '' : ' on'}" id="${esc(t.value)}">
          <h2>${esc(t.label)}</h2>
          ${t.lead ? `<div class="flead">${render(t.lead)}</div>` : ''}
          ${t.questions
            .map(
              // The shared name is what shuts one answer when the next one opens.
              ({ q, a }, j) => `<details class="fq" name="faq-${esc(t.value)}"${i || j ? '' : ' open'}>
            <summary><span class="fcap" aria-hidden="true">${ARROW}</span><span class="fask">${inline(
              q,
            )}</span></summary>
            <div class="fans">${render(a)}</div>
          </details>`,
            )
            .join('')}
        </section>`,
          )
          .join('')}
        <p class="gnone" id="faqnone" hidden>Nothing in here about that. Ask in Discord, somebody will know.</p>
        <p class="fstill">Still stuck? <a href="${DISCORD}" target="_blank"
          rel="noopener noreferrer">Ask in Discord</a></p>
      </div>
    </div>
    <script>${SCRIPT}</script>`;

  return html(
    page({
      title: 'FAQ · Platinum Intel',
      description:
        'How Platinum Intel scores PlayStation trophies: rarity, your completion percentage, ' +
        'and how the rest of the server changes what your games are worth.',
      here: 'faq',
      alive: true,
      body,
    }),
    // An hour. Nothing here is live data: it changes when somebody edits the
    // file, which is a deploy, which busts the cache anyway.
    { maxAge: 3600 },
  );
}
