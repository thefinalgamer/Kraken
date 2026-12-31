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
export const LOOK = 1;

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
.cups{display:flex;gap:20px;margin-top:24px;font-size:41px;white-space:nowrap}
.cups span{display:flex;align-items:center;gap:6px}
.cups svg{width:33px;height:33px}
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
.pic .none{width:300px;height:auto;margin:130px 0 0 110px;opacity:.22}
`;

/** Smaller until it fits: across for one line, down for a title that wraps. */
const FIT = `
const b=document.querySelector('.body'),h=b.querySelector('h1');
document.fonts.ready.then(()=>{
  const size=(e)=>parseFloat(getComputedStyle(e).fontSize);
  const across=(e)=>{while(e.scrollWidth>b.clientWidth&&size(e)>30)e.style.fontSize=size(e)-2+'px';};
  across(h);b.querySelectorAll('p').forEach(across);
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
<div class="body"><span class="tag">${esc(consolesOf(g.platform))}</span><h1>${esc(g.title)}</h1><p class="pts" style="font-size:138px">${n(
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

/** "PS3,PSVITA,PS4" as a person would say it. */
export const consolesOf = (platform) =>
  String(platform ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (/vita/i.test(p) ? 'Vita' : p))
    .join(' / ');
