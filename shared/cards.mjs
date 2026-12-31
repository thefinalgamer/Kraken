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
import { tierFor, TIERS, pct } from './ui.mjs';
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
const floorPct = (v) => `${(Math.floor(Number(v ?? 0) * 100 + 1e-6) / 100).toFixed(2)}%`;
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
.hero .tab.dark{color:#0c1618;font-size:84px}.hero .face img{margin-top:0}.hero .face~.in h2{white-space:nowrap}.hero .up{color:#2ccbaa}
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
.list p{margin-top:4px;overflow:hidden;text-overflow:ellipsis;font-size:35px;line-height:42px;color:#a9bcc0;white-space:nowrap}
.list em{display:inline-block;padding:0 11px;margin-right:10px;background:#a53a36;color:#fff;font-style:normal}
.list .end{flex:none;padding-left:12px;font-size:56px;white-space:nowrap}
.list .end.said{font-size:46px}.end svg{width:20px;height:22px;margin:0 9px;fill:#73868a;vertical-align:5px}
.rows{padding:0 10px}
.rows li{display:flex;align-items:center;margin-bottom:7px;padding-right:38px;background:#16292e;
  clip-path:polygon(20px 0,100% 0,calc(100% - 20px) 100%,0 100%)}
.rows .rk{flex:none;display:flex;align-items:center;justify-content:center;align-self:stretch;width:136px;background:var(--c);
  color:#0c1618;font-size:50px;clip-path:polygon(20px 0,100% 0,calc(100% - 20px) 100%,0 100%)}
.rows .rk.long{font-size:42px}
.rows img{flex:none;width:60px;height:60px;margin-left:6px;border-radius:50%;object-fit:cover}
.rows .none{object-fit:contain;opacity:.3;border-radius:0}
.rows .nm{flex:1;min-width:0;padding-left:12px;font-size:44px;line-height:1.2;white-space:nowrap;overflow:hidden}
.rows .mv{flex:none;margin:0 14px 0 8px;font-size:30px}.mv svg{width:23px;height:20px;margin-right:3px;fill:currentColor}
.rows .pt{flex:none;font-size:47px}
.st{display:flex;height:122px}
.st span{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;margin-left:-20px;background:#1b4a43;
  font-size:34px;color:#b9cccd;clip-path:polygon(28px 0,100% 0,calc(100% - 28px) 100%,0 100%)}
.st span:first-child{margin-left:0;clip-path:polygon(0 0,100% 0,calc(100% - 28px) 100%,0 100%)}
.st span:last-child{clip-path:polygon(28px 0,100% 0,100% 100%,0 100%)}
.st span:only-child{clip-path:none}
.st b{font-size:58px;line-height:.95;color:#fff}
.top{display:flex;align-items:center;justify-content:center;gap:28px;height:200px;margin-bottom:12px;background:#1a4a43}
.top img{height:138px}.top .w{height:92px}
.how{padding:0 10px}
.how li{display:flex;align-items:center;height:158px;margin-bottom:10px;background:#16292e;
  clip-path:polygon(39px 0,100% 0,calc(100% - 39px) 100%,0 100%)}
.how b{flex:none;display:flex;align-items:center;justify-content:center;align-self:stretch;width:168px;background:var(--c);
  color:#0c1618;font-size:108px;clip-path:polygon(39px 0,100% 0,calc(100% - 39px) 100%,0 100%)}
.cups4{display:flex;height:92px;margin-bottom:8px}
.cups4 span{flex:1;display:flex;align-items:center;justify-content:center;margin-left:-15px;background:#16292e;font-size:46px;
  clip-path:polygon(23px 0,100% 0,calc(100% - 23px) 100%,0 100%)}
.cups4 span:first-child{margin-left:0;clip-path:polygon(0 0,100% 0,calc(100% - 23px) 100%,0 100%)}
.cups4 span:last-child{clip-path:polygon(23px 0,100% 0,100% 100%,0 100%)}
.cups4 svg{width:40px;height:40px;margin-right:10px;fill:currentColor}
.done{position:relative;display:flex;align-items:center;justify-content:space-between;height:92px;margin-bottom:8px;padding:0 26px;
  background:#16292e;font-size:46px}
.done i{position:absolute;left:0;top:0;bottom:0;width:var(--w);background:#17806b;clip-path:polygon(0 0,100% 0,calc(100% - 23px) 100%,0 100%)}
.done b,.done span{position:relative}.done span{font-size:38px;color:#dbe6e4}
.last{display:flex;height:176px}
.last div{position:relative;flex:1;margin-left:-34px;background:#1a4a43;overflow:hidden;clip-path:polygon(44px 0,100% 0,calc(100% - 44px) 100%,0 100%)}
.last div:first-child{margin-left:0;clip-path:polygon(0 0,100% 0,calc(100% - 44px) 100%,0 100%)}
.last div:last-child{clip-path:polygon(44px 0,100% 0,100% 100%,0 100%)}
.last div:only-child{clip-path:none}
.last img{width:100%;height:100%;object-fit:cover;display:block}
.last b{position:absolute;left:0;bottom:0;padding:7px 34px 5px 20px;background:#0d181b;font-size:32px;clip-path:polygon(0 0,100% 0,calc(100% - 12px) 100%,0 100%)}
.last .none{margin:auto}
.lab{padding:14px 26px 12px;font-size:38px;color:#a9bcc0}
.wait{position:relative;display:flex;align-items:center;height:240px;background:#16292e}
.wait .cap{flex:none;display:flex;align-items:center;justify-content:center;align-self:stretch;width:286px;padding-right:44px;background:var(--c);
  clip-path:polygon(0 0,100% 0,calc(100% - 60px) 100%,0 100%)}
.wait .cap img{height:128px}
.wait h1{font-size:84px;text-transform:uppercase}.wait p{margin-top:12px;font-size:42px;color:#a9bcc0}
.how h3{font-size:47px;white-space:nowrap}.how p{margin-top:8px;font-size:37px;color:#b9cccd;white-space:nowrap}
`;

/** A long name gets smaller before it gets cut. */
const TALL_FIT = `document.fonts.ready.then(()=>{
  const size=(e)=>parseFloat(getComputedStyle(e).fontSize);
  document.querySelectorAll('.list h3,.rows .nm').forEach((e)=>{while(e.scrollWidth>e.clientWidth&&size(e)>27)e.style.fontSize=size(e)-1+'px';});
  document.querySelectorAll('.hero h2').forEach((e)=>{while((e.scrollHeight>e.clientHeight+16||e.scrollWidth>e.clientWidth)&&size(e)>30)e.style.fontSize=size(e)-2+'px';});
});`;

const tall = (inner, assets) => `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Saira Semi Condensed";font-weight:800;src:url(${assets.font}) format("woff2")}
${TALL_CSS}</style></head><body>${inner}<script>${TALL_FIT}</script></body></html>`;
const art = (src, assets, cls = '') => `<div class="art${cls}">${src ? `<img src="${src}">` : `<img class="none" src="${assets.mark}">`}</div>`;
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

const ARROW = {
  up: '<svg viewBox="0 0 23 20"><path d="M11.5 0L23 20H0z"/></svg>',
  down: '<svg viewBox="0 0 23 20"><path d="M0 0h23L11.5 20z"/></svg>',
  to: '<svg viewBox="0 0 20 22"><path d="M0 0l20 11L0 22z"/></svg>',
};

/** Every leaderboard picture is this tall, so Discord draws them all the same width. */
const BOARD_HEIGHT = 1185;
const TOP_TEN = 10;
/* A message holds ten pictures. Rows get thinner after this many hunters rather than
   needing an eleventh, and past the last number the board goes back to words. */
const ROWS = 14;
const MOST_ROWS = 19;

const boardRow = (m, total, height, face) => {
  const by = m.prev_rank ? m.prev_rank - m.rank : 0;
  return `<li style="--c:${colour(m.rank, total)};height:${height}px"><b class="rk${m.rank > 99 ? ' long' : ''}">${ordinal(m.rank)}</b>${face}<span class="nm">${esc(
    m.psn_online_id,
  )}</span>${by ? `<span class="mv" style="color:${by > 0 ? '#43c57c' : '#ff6a5e'}">${by > 0 ? ARROW.up : ARROW.down}${Math.abs(by)}</span>` : ''}<span class="pt">${n(m.points)}</span></li>`;
};

/**
 * The whole board: the top ten, then everybody else shared out evenly.
 *
 * @param {Array} members  in rank order. `art` is an avatar, wanted on the first ten only
 * @returns {Array<{html, width, height, members}>}  empty if there are too many of us
 */
export const boardCards = (members, assets) => {
  const total = members.length;
  const [first, ...next] = members.slice(0, TOP_TEN);
  const rest = members.slice(TOP_TEN);
  const pages = Math.min(9, Math.ceil(rest.length / ROWS));
  if (!first || rest.length > pages * MOST_ROWS) return [];
  const size = { width: 800, height: BOARD_HEIGHT };
  const face = (m) => `<img${m.art ? '' : ' class="none"'} src="${m.art || assets.mark}">`;

  const cards = [
    {
      ...size,
      members: members.slice(0, TOP_TEN),
      html: tall(
        `<div class="hd"><h1>Leaderboard</h1><span>${n(total)} hunters</span></div>
<div class="hero" style="--c:${colour(first.rank, total)}">${art(first.art, assets, ' face')}
<div class="tab dark">${ordinal(first.rank)}</div>
<div class="in"><h2>${esc(first.psn_online_id)}</h2><p class="big up">${n(first.points)}</p><p class="sm">points</p></div></div>
<ul class="rows">${next.map((m) => boardRow(m, total, 78, face(m))).join('')}</ul>`,
        assets,
      ),
    },
  ];
  for (let page = 0, from = 0; page < pages; page += 1) {
    const some = rest.slice(from, from + Math.ceil((rest.length - from) / (pages - page)));
    from += some.length;
    const height = Math.min(84, Math.floor((BOARD_HEIGHT - 13) / some.length) - 7);
    cards.push({
      ...size,
      members: some,
      html: tall(
        `<ul class="rows" style="padding-top:10px">${some.map((m) => boardRow(m, total, height, '')).join('')}</ul>`,
        assets,
      ),
    });
  }
  return cards;
};

const totals = (list) =>
  list.length ? `<div class="st">${list.map(([v, what]) => `<span><b>${v}</b>${what}</span>`).join('')}</div>` : '';

/** The first thing anybody sees: how it works, in three. */
export const homeCard = (stats, assets) => {
  const step = (i, head, line, c) => `<li style="--c:${c}"><b>${i}</b><div><h3>${head}</h3><p>${line}</p></div></li>`;
  return {
    width: 800,
    height: 212 + 3 * 168 + 122,
    html: tall(
      `<div class="top"><img src="${assets.mark}"><img class="w" src="${assets.word}"></div>
<ul class="how">${step(1, 'Rare trophies pay big', 'Easy ones pay nothing', METAL.platinum)}${step(
        2, 'Finish your old games', 'Better completion, bigger payout', METAL.gold,
      )}${step(3, 'Stuck together? Worth more', 'Until the last of us finishes it', TEAL)}</ul>
${totals([[n(stats.members), 'hunters'], [n(stats.games), 'games'], [n(stats.platinums), 'platinums']])}`,
      assets,
    ),
  };
};

const day = (ms, month) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month });

/** "21 to 28 December", or "28 Dec to 4 Jan" when it crosses into another. */
const week = (from, to) =>
  new Date(from).getMonth() === new Date(to).getMonth()
    ? `${new Date(from).getDate()} to ${day(to, 'long')}`
    : `${day(from, 'short')} to ${day(to, 'short')}`;

/**
 * The week. Whatever did not happen is left out rather than drawn empty, as it is in words.
 *
 * @param {object} d  gatherWeek()'s, with `art` on whatever has a picture
 */
export const weekCard = (d, assets) => {
  // Somebody who climbed furthest and earned most is told once in words. Here they get both.
  const star = d.earner ?? (d.climber?.topEarner ? d.climber : null);
  // The same place both weeks is still a move, when somebody new landed above. See digestBlocks().
  const moved = (m) =>
    m.from === m.to
      ? `${m.moved > 0 ? 'up' : 'down'} ${Math.abs(m.moved)}`
      : `${ordinal(m.from)}${ARROW.to}${ordinal(m.to)}`;
  const line = (x, label, name, value, c) =>
    x
      ? `<li>${art(x.art, assets)}<div class="tx"><p>${esc(label)}</p><h3>${esc(plain(name))}</h3></div><b class="end said" style="color:${c}">${value}</b></li>`
      : '';
  const rows = [
    line(d.climber, 'Biggest climber', d.climber?.onlineId, d.climber && moved(d.climber), '#2ccbaa'),
    line(d.faller, 'Biggest fall', d.faller?.onlineId, d.faller && moved(d.faller), '#ff6a5e'),
    line(d.rarestPlat, `Rarest platinum, ${d.rarestPlat?.onlineId}`, d.rarestPlat?.title, d.rarestPlat && pct(d.rarestPlat.rate), METAL.platinum),
    line(d.toughest, `Biggest finish, ${d.toughest?.onlineId}`, d.toughest?.title, n(d.toughest?.points), '#2ccbaa'),
    line(d.contested, 'Most contested', d.contested?.title, `${n(d.contested?.stuck)} stuck`, METAL.gold),
  ].filter(Boolean);
  const sums = [
    d.completed > 0 && [n(d.completed), 'finished'],
    d.points > 0 && [signed(d.points), 'points'],
    d.joined > 0 && [n(d.joined), d.joined === 1 ? 'new face' : 'new faces'],
  ].filter(Boolean);
  return {
    width: 800,
    height: 102 + (star ? 310 : 0) + rows.length * 120 + (sums.length ? 122 : 0),
    html: tall(
      `<div class="hd"><h1>The week</h1><span>${week(d.since, d.until)}</span></div>
${star ? `<div class="hero" style="--c:${TEAL}">${art(star.art, assets, ' face')}
<div class="tab dark">${signed(star.points)}</div>
<div class="in"><h2>${esc(star.onlineId)}</h2><p class="sm">Biggest earner</p></div></div>` : ''}
<ul class="list">${rows.join('')}</ul>${totals(sums)}`,
      assets,
    ),
  };
};

/** One hunter, tall: who they are, how finished they are, and what they are proud of. */
export const profileCard = (m, total, { rarest = null, best = null, last = [] } = {}, assets) => {
  const line = (x, label, value, c) =>
    x
      ? `<li>${art(x.art, assets)}<div class="tx"><p>${label}</p><h3>${esc(plain(x.title))}</h3></div><b class="end said" style="color:${c}">${value}</b></li>`
      : '';
  const rows = [
    line(rarest, 'Rarest trophy', rarest && pct(rarest.rate), METAL.platinum),
    line(best, 'Best game', n(best?.points), '#2ccbaa'),
  ].filter(Boolean);
  return {
    width: 800,
    height: 310 + 100 + 100 + rows.length * 120 + (last.length ? 240 : 0),
    html: tall(
      `<div class="hero" style="--c:${colour(m.rank, total)}">${art(m.art, assets, ' face')}
<div class="tab dark">${ordinal(m.rank)}</div>
<div class="in"><h2>${esc(m.psn_online_id)}</h2><p class="big up">${n(m.points)}</p><p class="sm">points</p></div></div>
<div class="cups4">${Object.keys(METAL).map((k) => `<span style="color:${METAL[k]}">${CUP}${n(m[k])}</span>`).join('')}</div>
<div class="done" style="--w:${Math.min(100, Number(m.completion) || 0)}%"><i></i><b>${pct(m.completion)}</b><span>${n(m.completed)} of ${n(m.projects)} games</span></div>
<ul class="list">${rows.join('')}</ul>${last.length ? `<p class="lab">Just finished</p><div class="last">${last
        .map((g) => `<div><img${g.art ? '' : ' class="none"'} src="${g.art || assets.mark}"><b>${esc(g.console)}</b></div>`)
        .join('')}</div>` : ''}`,
      assets,
    ),
  };
};

/**
 * What an /update shows while it waits. The same three pictures for everybody, so they are
 * drawn once by tools/wait-pictures.mjs and live in public/. Discord needs them at once.
 */
export const WAITING = {
  now: { head: 'Scanning', line: 'Checking your trophies', c: TEAL },
  first: { head: 'First scan', line: 'Reading all your games', c: '#3b6fa8' },
  queue: { head: 'In the queue', line: 'Your turn is coming', c: '#a8741f' },
};
export const waitingCard = (kind, assets) => ({
  width: 800,
  height: 240,
  html: tall(
    `<div class="wait" style="--c:${WAITING[kind].c}"><div class="cap"><img src="${assets.mark}"></div><div><h1>${WAITING[kind].head}</h1><p>${WAITING[kind].line}</p></div></div>`,
    assets,
  ),
});
