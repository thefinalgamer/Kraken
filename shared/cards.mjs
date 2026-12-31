/**
 * The pictures that go with a link, as a page 1200 by 630 for a browser to photograph.
 *
 * Martin, on the mock-up: "yeah looks good". Discord shows these about 500 wide and
 * less on a phone, so everything here is huge on purpose and there is not much of it.
 *
 * NOTHING THAT LEANS HAS AN OUTLINE, the same as the site. Every slant is a clip-path
 * with a fixed lean, so the pieces meet however long a name is.
 *
 * Words are fitted by a few lines of script at the bottom: a name is made smaller until
 * it fits its space. Guessing from the number of letters gets W and l both wrong.
 */
import { tierFor, TIERS } from './ui.mjs';
import { daysLeft, isUrgent } from './closing.mjs';

/** Change this when the look changes and every picture is drawn again overnight. */
export const LOOK = 2;

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const n = (v) => (Number(v) || 0).toLocaleString('en-GB');
const ordinal = (v) => {
  const r = Number(v) || 0;
  const t = r % 100;
  return `${r}${t > 10 && t < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[r % 10] ?? 'th'}`;
};
const hex = (c) => (typeof c === 'number' ? `#${c.toString(16).padStart(6, '0')}` : c);
const METAL = { platinum: '#5fc0f0', gold: '#f0c419', silver: '#b9bbbe', bronze: '#e07b39' };
const CUP =
  '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 3h10v2h3v3c0 2.600-1.700 4.600-4 5-.7 1.300-1.800 2.200-3 2.600V18h3v2H8v-2h3v-2.400c-1.200-.4-2.300-1.300-3-2.600-2.300-.4-4-2.400-4-5V5h3V3zm-1 4v1c0 1.200.5 2.200 1.300 2.700C7.100 9.700 7 8.500 7 7H6zm12 0h-1c0 1.500-.1 2.700-.3 3.700.8-.5 1.300-1.500 1.300-2.700V7z"/></svg>';

const CSS = `
*{box-sizing:border-box}
body{margin:0;width:1200px;height:630px;overflow:hidden}
.q{position:relative;width:1200px;height:630px;overflow:hidden;background:#0d181b;color:#e8f0ee;
  font:800 40px/1 "Saira Semi Condensed","Noto Sans CJK JP","Noto Sans",sans-serif}
.q.hot{background:#3d1719}
h1,p{margin:0;font:inherit}
.pic{position:absolute;left:0;top:0;width:590px;height:504px;background:#1a4a43;overflow:hidden;
  clip-path:polygon(0 0,100% 0,464px 100%,0 100%)}
.pic img{width:100%;height:100%;object-fit:cover;display:block}
/* A lot of PlayStation avatars are a circle in a square, so the corners are cropped off. */
.face img{width:640px;height:640px;margin:-58px 0 0 -52px}
.body{position:absolute;left:606px;width:566px;top:0;height:504px;display:flex;flex-direction:column;
  justify-content:center;align-items:flex-start}
h1{font-size:86px;line-height:.98;max-width:100%}
.one h1{white-space:nowrap}
.tag{padding:9px 18px;margin:0 0 16px;background:#27474d;font-size:36px}
.hot .tag{background:#6b2a2b}
.pts{margin-top:12px;font-size:158px;color:#2ccbaa;white-space:nowrap;letter-spacing:-.01em}
.small{font-size:44px;color:#a9bcc0;white-space:nowrap}
.hot .pts{color:#fff}.hot .small{color:#e0b9b8}
.cups{display:flex;gap:.49em;margin-top:24px;font-size:41px;white-space:nowrap}
.cups span{display:flex;align-items:center;gap:.15em}
.cups svg{width:.8em;height:.8em}
.cap{position:absolute;left:0;bottom:0;width:366px;height:196px;padding:6px 44px 0 0;background:#0d181b;
  clip-path:polygon(0 0,100% 0,317px 100%,0 100%);color:#0c1618;display:flex;align-items:center;
  justify-content:center;isolation:isolate;font-size:138px;letter-spacing:-.01em;white-space:nowrap}
.cap.long{font-size:116px}
.hot .cap{background:#3d1719}
.cap.light{color:#fff}
.cap::before{content:"";position:absolute;z-index:-1;inset:8px 0 0 0;background:var(--c);
  clip-path:polygon(0 0,356px 0,309px 100%,0 100%)}
.strip{position:absolute;left:319px;bottom:0;height:118px;display:flex}
.strip span{width:166px;margin-right:-22px;height:118px;display:flex;flex-direction:column;align-items:center;
  justify-content:center;color:#0c1618;font-size:30px;background:var(--c);
  clip-path:polygon(29px 0,100% 0,calc(100% - 29px) 100%,0 100%)}
.strip b{font-size:56px;line-height:.95}.strip b.long{font-size:47px;line-height:1.12}
.strip .word{width:290px;color:#fff;font-size:46px}
.logo{position:absolute;right:28px;bottom:26px;display:flex;align-items:center;gap:12px}
.logo img{height:67px}.logo .w{height:43px}
/* What an update brought in: the cups big, then three figures. */
.up{font-size:58px;gap:.38em;margin-top:26px}.up svg{width:.76em;height:.76em}
.up.few{font-size:84px;gap:.4em}
.facts{display:flex;gap:1.06em;max-width:100%;margin-top:38px;font-size:32px;color:#a9bcc0;white-space:nowrap}
.facts b{display:block;font-size:1.94em;line-height:1.02;color:#fff}
.strip .say{width:auto;padding:0 56px;color:#fff;font-size:46px;white-space:nowrap}
.tags{display:flex;gap:10px;margin:0 0 16px}.tags .tag{margin:0}
.cap b{font:inherit}
/* Purple is only ever trophies earned live. */
.q.air,.air .cap{background:#171226}.air .pic{background:#33264d}.air .facts{color:#b9aed0}
.pic .none{width:300px;height:auto;margin:130px 0 0 110px;opacity:.22}
`;

/** Smaller until it fits: across for one line, down for a title that wraps. */
const FIT = `
const b=document.querySelector('.body'),h=b.querySelector('h1');
document.fonts.ready.then(()=>{
  const size=(e)=>parseFloat(getComputedStyle(e).fontSize);
  const across=(e)=>{while(e.scrollWidth>b.clientWidth&&size(e)>18)e.style.fontSize=size(e)-1+'px';};
  const cap=document.querySelector('.cap b');
  while(cap&&cap.offsetWidth>272&&size(cap)>40)cap.style.fontSize=size(cap)-4+'px';
  across(h);b.querySelectorAll('p,.facts').forEach(across);
  const tall=()=>[...b.children].reduce((t,e)=>t+e.offsetHeight+parseFloat(getComputedStyle(e).marginTop)+parseFloat(getComputedStyle(e).marginBottom),0);
  while(tall()>470&&size(h)>34)h.style.fontSize=size(h)-2+'px';
});`;

const frame = (inner, assets, cls = '') => `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Saira Semi Condensed";font-weight:800;src:url(${assets.font}) format("woff2")}
${CSS}</style></head><body><div class="q ${cls}">${inner}<div class="logo"><img src="${assets.mark}"><img class="w" src="${
  assets.word
}"></div></div><script>${FIT}</script></body></html>`;

/** Their avatar or the cover, or our own logo, faded, when there is not one. */
const picture = (assets, cls = '') =>
  assets.picture
    ? `<div class="pic ${cls}"><img src="${assets.picture}"></div>`
    : `<div class="pic"><img class="none" src="${assets.mark}"></div>`;
const cups = (r) =>
  `<p class="cups">${Object.keys(METAL)
    .map((k) => `<span style="color:${METAL[k]}">${CUP}${n(r[k])}</span>`)
    .join('')}</p>`;
const colour = (rank, total) => hex(TIERS[tierFor(rank, total)].color);

/**
 * @param {object} m       a member row
 * @param {number} total   hunters on the board
 * @param {Array}  boards  [{ console, rank, total }] in the order they are shown
 * @param {object} assets  font, mark, word and picture, all as data addresses
 */
export const hunterCard = (m, total, boards, assets) =>
  frame(
    `${picture(assets, 'face')}
<div class="body one"><h1>${esc(m.psn_online_id)}</h1><p class="pts">${n(m.points)}</p><p class="small">points</p>${cups(m)}</div>
<div class="cap${ordinal(m.rank).length > 4 ? ' long' : ''}" style="--c:${colour(m.rank, total)}">${ordinal(m.rank)}</div>
<div class="strip">${boards
      .map((b) => `<span style="--c:${colour(b.rank, b.total)}"><b${ordinal(b.rank).length > 4 ? ' class="long"' : ''}>${ordinal(b.rank)}</b>${esc(b.console)}</span>`)
      .join('')}</div>`,
    assets,
  );

/** A game with an end date. Red all over in its last month, like the site. */
export const closingCard = (g, assets, now = Date.now()) => {
  const days = daysLeft(g.closes_at, now);
  const left = Math.max(0, (Number(g.local_started) || 0) - (Number(g.platted) || 0));
  const hot = isUrgent(g.closes_at, now);
  return frame(
    `${picture(assets)}
<div class="body"><span class="tag">${esc(consolesOf(g.platform))}</span><h1>${esc(plain(g.title))}</h1><p class="pts" style="font-size:138px">${n(
      g.max_points,
    )}</p><p class="small">points${
      left ? `, ${n(left)} of ${n(g.local_started)} still in it` : ''
    }</p></div>
<div class="cap light${String(days).length > 3 ? ' long' : ''}" style="--c:${hot ? '#e5342c' : '#a53a36'}">${days}</div>
<div class="strip"><span class="word" style="--c:#8e2f2c">${days === 1 ? 'day' : 'days'} left</span></div>`,
    assets,
    hot ? 'hot' : '',
  );
};

/** The little marks cost LEGO 2K Drive a second line and tell nobody anything. */
const plain = (title) => String(title ?? '').replace(/[\u00ae\u2122\u00a9]/g, '').replace(/\s+/g, ' ').trim();

/** "PS3,PSVITA,PS4" as a person would say it. */
export const consolesOf = (platform) =>
  String(platform ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (/vita/i.test(p) ? 'Vita' : p))
    .join(' / ');

const signed = (v) => `${v < 0 ? '\u2212' : v > 0 ? '+' : ''}${n(Math.abs(v))}`;
const facts = (list) =>
  `<div class="facts">${list
    .filter(Boolean)
    .map(([value, word]) => `<span><b>${esc(value)}</b>${esc(word)}</span>`)
    .join('')}</div>`;
/** Only the kinds that moved. Two of them can be a lot bigger than four. */
const gained = (by) => {
  const moved = Object.keys(METAL).filter((k) => Number(by?.[k]));
  if (!moved.length) return '';
  return `<p class="cups up${moved.length < 4 ? ' few' : ''}">${moved
    .map((k) => `<span style="color:${METAL[k]}">${CUP}${signed(Number(by[k]))}</span>`)
    .join('')}</p>`;
};
const floorPct = (v) => `${(Math.floor(Number(v ?? 0) * 100) / 100).toFixed(2)}%`;
const RED = '#e5342c';
const TEAL = '#20b899';

/**
 * How an /update went. Teal up, red down, purple when it was a stream.
 *
 * @param {object} u  { name, rank, total, points, completion, net, cups, finished, started }
 *                    and for a stream { live: { count, length, still, cups } }
 */
export const updateCard = (u, assets) => {
  const { live } = u;
  const down = u.net < 0;
  const flat = !u.net;
  const paint = live ? ['#b07dff', '#5a3e8c'] : down ? [RED, '#8e2f2c'] : flat ? ['#3b636c', '#27474d'] : [TEAL, '#1b4a43'];
  const word = live ? (live.still ? 'live so far' : 'earned live') : 'points';
  const did = u.finished > 0 ? [n(u.finished), 'finished'] : u.started > 0 ? [n(u.started), 'started'] : null;
  return frame(
    `${picture(assets, 'face')}
<div class="body one"><h1>${esc(u.name)}</h1>${gained(live ? live.cups : u.cups)}${facts(
      live
        ? [live.length && [live.length, 'on stream'], [signed(u.net), 'points'], did]
        : [[n(u.points), 'points'], [floorPct(u.completion), 'complete'], did],
    )}</div>
<div class="cap${!live && (down || flat) ? ' light' : ''}" style="--c:${paint[0]}"><b>${live ? n(live.count) : signed(u.net)}</b></div>
<div class="strip"><span class="say" style="--c:${paint[1]}">${word}</span>${
      u.rank
        ? `<span style="--c:${colour(u.rank, u.total)}"><b${ordinal(u.rank).length > 4 ? ' class="long"' : ''}>${ordinal(u.rank)}</b>overall</span>`
        : ''
    }</div>`,
    assets,
    live ? 'air' : '',
  );
};

/**
 * Somebody finished a game, or started one.
 *
 * FINISHED SAYS WHAT WAS BANKED, with the full worth beside it. The two differ until
 * they are at 100% overall, and the bigger one alone reads as a promise we did not keep.
 *
 * @param {'new'|'completed'} kind
 * @param {object} g  { title, platform, points, worth, owners, done, closes_at }
 */
export const gameCard = (kind, name, g, assets, now = Date.now()) => {
  const started = kind === 'new';
  const days = Number(g.closes_at) > now && !g.dead ? daysLeft(g.closes_at, now) : 0;
  const here = started
    ? g.owners <= 1
      ? 'first here to play it'
      : g.done > 0
        ? `${n(g.done)} of ${n(g.owners)} have finished it`
        : `none of ${n(g.owners)} have finished it`
    : g.done <= 1
      ? 'first here to finish it'
      : `${ordinal(g.done)} here to finish it`;
  const money = !started && g.worth > g.points ? `of ${n(g.worth)} points` : 'points';
  return frame(
    `${picture(assets)}
<div class="body"><p class="tags">${g.platform ? `<span class="tag">${esc(consolesOf(g.platform))}</span>` : ''}${
      days ? `<span class="tag" style="background:#a53a36">${n(days)} ${days === 1 ? 'day' : 'days'} left</span>` : ''
    }${g.dead ? '<span class="tag" style="background:#a53a36">Unobtainable</span>' : ''}</p><h1>${esc(plain(g.title))}</h1><p class="pts" style="font-size:138px">${
      started ? n(g.points) : signed(g.points)
    }</p><p class="small">${money}, ${here}</p></div>
<div class="cap${started ? ' light' : ''}" style="--c:${started ? '#3b636c' : TEAL}"><b>${started ? 'NEW' : '100%'}</b></div>
<div class="strip"><span class="say" style="--c:${started ? '#27474d' : '#1b4a43'}">${esc(name)}</span></div>`,
    assets,
  );
};

/* ---- the tall ones: lists, for messages that stay put ----

   800 wide and as tall as they need. Discord draws a picture about 250 wide in a narrow
   window, so a row has to be nearly the whole width before anybody can read it. Martin saw
   both shapes and picked this one. Same rule as above: fixed leans, no outlines. */

const TALL_CSS = `
*{box-sizing:border-box}
body{margin:0;width:800px;overflow:hidden;background:#0d181b;color:#e8f0ee;
  font:800 40px/1 "Saira Semi Condensed","Noto Sans CJK JP","Noto Sans",sans-serif}
h1,h2,h3,p,ul{margin:0;padding:0;font:inherit;list-style:none}
.hd{display:flex;align-items:baseline;justify-content:space-between;height:102px;padding:22px 26px 0}
.hd h1{font-size:64px;text-transform:uppercase}.hd span{font-size:38px;color:#a9bcc0}
.hero{position:relative;height:300px;margin-bottom:10px;background:#16292e}
.hero.hot{background:#4a1a1c}
.hero .art{position:absolute;left:0;top:0;width:400px;height:300px;overflow:hidden;background:#1a4a43;
  clip-path:polygon(0 0,100% 0,325px 100%,0 100%)}
.hero .art img{width:400px;height:400px;margin-top:-30px;object-fit:cover;display:block}
.hero .tab{position:absolute;left:0;bottom:0;padding:12px 52px 8px 24px;background:var(--c);color:#fff;font-size:72px;
  white-space:nowrap;clip-path:polygon(0 0,100% 0,calc(100% - 26px) 100%,0 100%)}
.hero .in{position:absolute;left:408px;right:14px;top:0;bottom:0;display:flex;flex-direction:column;justify-content:center}
.hero h2{flex:none;font-size:58px;line-height:1.04;max-height:126px;overflow:hidden}
.hero .big{margin-top:8px;font-size:92px}.hero .sm{margin-top:4px;font-size:38px;color:#a9bcc0}.hot .sm{color:#e8bdbb}
.list{padding:0 10px}
.list li{display:flex;align-items:center;height:112px;margin-bottom:8px;padding-right:46px;background:#16292e;
  clip-path:polygon(28px 0,100% 0,calc(100% - 28px) 100%,0 100%)}
.list li.closing{background:#2b1f22}
.list .art{flex:none;width:170px;height:112px;overflow:hidden;background:#1a4a43;
  clip-path:polygon(28px 0,100% 0,calc(100% - 28px) 100%,0 100%)}
.list .art img{width:100%;height:100%;object-fit:cover;display:block}
.art .none{width:auto!important;height:62%!important;margin:9% auto 0!important;object-fit:contain;opacity:.3}
.list .tx{flex:1;min-width:0;padding-left:8px}
.list h3{font-size:43px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.08}
.list p{margin-top:4px;font-size:35px;line-height:42px;color:#a9bcc0;white-space:nowrap}
.list em{display:inline-block;padding:0 11px;margin-right:10px;background:#a53a36;color:#fff;font-style:normal}
.list .end{flex:none;padding-left:12px;font-size:56px;white-space:nowrap}
`;

/** A long name gets smaller before it gets cut. */
const TALL_FIT = `document.fonts.ready.then(()=>{
  const size=(e)=>parseFloat(getComputedStyle(e).fontSize);
  document.querySelectorAll('.list h3').forEach((e)=>{while(e.scrollWidth>e.clientWidth&&size(e)>27)e.style.fontSize=size(e)-1+'px';});
  document.querySelectorAll('.hero h2').forEach((e)=>{while((e.scrollHeight>e.clientHeight+16||e.scrollWidth>e.clientWidth)&&size(e)>30)e.style.fontSize=size(e)-2+'px';});
});`;

const tall = (inner, assets) => `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Saira Semi Condensed";font-weight:800;src:url(${assets.font}) format("woff2")}
${TALL_CSS}</style></head><body>${inner}<script>${TALL_FIT}</script></body></html>`;
const art = (src, assets) => `<div class="art">${src ? `<img src="${src}">` : `<img class="none" src="${assets.mark}">`}</div>`;
/** 3 and not 3.00, but 1.10 stays 1.10. */
const times = (v) => `\u00d7${Number.isInteger(Number(v)) ? n(v) : Number(v).toFixed(2)}`;

/**
 * What the server is stuck on. The first is the big one, and the order is the caller's:
 * whatever closes next, then whatever we are most stuck on.
 *
 * @param {Array} games  { title, owners, stuck, multiplier, closes_at, art }
 * @returns {{html: string, width: number, height: number}}
 */
export const contestedCard = (games, assets, now = Date.now()) => {
  const [first, ...rest] = games;
  const days = (g) => (Number(g.closes_at) > now ? daysLeft(g.closes_at, now) : 0);
  const say = (d) => `${n(d)} ${d === 1 ? 'day' : 'days'}`;
  const hot = isUrgent(first.closes_at, now);
  const d = days(first);
  return {
    width: 800,
    height: 102 + 310 + rest.length * 120 + 8,
    html: tall(
      `<div class="hd"><h1>Contested</h1><span>what we are stuck on</span></div>
<div class="hero${hot ? ' hot' : ''}" style="--c:${hot ? RED : d ? '#a53a36' : '#3b636c'}">${art(first.art, assets)}
<div class="tab">${d ? say(d) : `${n(first.stuck)} stuck`}</div>
<div class="in"><h2>${esc(plain(first.title))}</h2><p class="big">${times(first.multiplier)}</p><p class="sm">${n(first.stuck)} of ${n(first.owners)} stuck</p></div></div>
<ul class="list">${rest
        .map((g) => {
          const left = days(g);
          return `<li${left ? ' class="closing"' : ''}>${art(g.art, assets)}<div class="tx"><h3>${esc(plain(g.title))}</h3><p>${
            left ? `<em>${say(left)}</em>` : ''
          }${n(g.stuck)} of ${n(g.owners)} stuck</p></div><b class="end">${times(g.multiplier)}</b></li>`;
        })
        .join('')}</ul>`,
      assets,
    ),
  };
};
