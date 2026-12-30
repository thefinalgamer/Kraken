/**
 * What the All-time board and the console boards share: a row, a badge, a table.
 *
 * ONE FILE because "its going to be leaderboard but only ps5 games" is a promise
 * about the page as much as the scoring. A second copy of the row is the thing
 * that would eventually show a different column on PS4.
 *
 * The site still computes nothing. Points, completion and rank all arrive
 * stored, from `members` or from `member_consoles`.
 */

import {
  esc, n, pct, flag, tierFor, TIER, ordinal, supporterStar, secureUrl, BOARDS,
} from './page.js';

/** ▲ 3 / ▼ 2 / a dot, since the last time ranks were recomputed. */
function movement(rank, prev) {
  if (!prev || !rank || prev === rank) return '<td role="cell" class="move s">·</td>';
  const by = prev - rank;
  return by > 0
    ? `<td role="cell" class="move u" title="up ${by}">▲${by}</td>`
    : `<td role="cell" class="move d" title="down ${-by}">▼${-by}</td>`;
}

/**
 * The tier, in its metal, as a slashed badge. For the front page and a hunter's
 * own page: on the boards the cap at the front of the row carries the colour and
 * the tier is a plain word.
 *
 * The word is always there as well as the colour, because silver and platinum
 * are close at this size and some people cannot tell gold from bronze at all.
 */
export const tierBadge = (tier, label = '', { big = false } = {}) => {
  const { name, color } = TIER[tier];
  return (
    `<span class="tierb${big ? ' big' : ''}" style="--c:${color}">` +
    (label ? `<b><span>${esc(label)}</span></b>` : '') +
    `<i><span>${name}</span></i></span>`
  );
};

/**
 * PS5, PS4 and PS3 beside a hunter's name, each filled in the metal they hold
 * there.
 *
 * Martin picked colour alone over four equal badges, because the filled console
 * badges drowned out All-time, the one that counts. Colour alone cannot be the
 * whole answer though: silver could be a plain grey label, and not everybody
 * can tell the metals apart. So the words are one hover or one tap away, and a
 * screen reader always gets them.
 *
 * Buttons rather than links because a tap has to show the words, not leave.
 */
export const consoleChips = (rows) => {
  const chips = BOARDS.filter((b) => b.console)
    .map((b) => {
      const r = rows.find((x) => x.console === b.label);
      if (!r?.rank) return '';
      const { name, color } = TIER[tierFor(r.rank, r.total)];
      const words = `${b.label} ${name}, ${ordinal(r.rank)} of ${n(r.total)}`;
      return (
        `<span class="cchip" style="--c:${color}"><button type="button" aria-label="${esc(words)}">` +
        `<span>${esc(b.label)}</span></button><span class="ctip" aria-hidden="true">${esc(words)}</span></span>`
      );
    })
    .join('');
  return chips && `<span class="cchips">${chips}</span>`;
};

function row(m, total) {
  const { name: tier, color } = TIER[tierFor(m.rank, total)];
  const country = flag(m.country);
  const trophies =
    m.trophies ?? (m.platinum ?? 0) + (m.gold ?? 0) + (m.silver ?? 0) + (m.bronze ?? 0);

  return `<tr role="row" style="--c:${color}">
    <td role="cell" class="rank" data-v="${Number(m.rank) || 0}">${ordinal(m.rank)}</td>
    ${movement(m.rank, m.prev_rank)}
    <td role="cell">
      <span class="hunter">
        ${m.avatar_url ? `<img class="av" src="${esc(secureUrl(m.avatar_url))}" alt="" loading="lazy" width="26" height="26">` : '<span class="av"></span>'}
        <span class="name">${country ? `${country} ` : ''}<a href="/hunter/${encodeURIComponent(
          m.psn_online_id,
        )}">${esc(m.psn_online_id)}</a>${supporterStar(m.supporter_months)}</span>
      </span>
    </td>
    <td role="cell" class="tw hide-s">${tier}</td>
    <td role="cell" class="num pts" data-v="${Number(m.points) || 0}">${n(m.points)}</td>
    <td role="cell" class="num hide-s" data-v="${Number(m.completion) || 0}">${pct(m.completion)}</td>
    <td role="cell" class="num tro hide-m" data-v="${trophies}">${n(trophies)}</td>
    <td role="cell" class="num tro hide-m" data-v="${Number(m.completed) || 0}">${n(m.completed)} / ${n(m.projects)}</td>
  </tr>`;
}

// Client-side sort. Reads data-v where a cell carries one, so "1,303" and
// "88.42%" sort as numbers rather than as strings beginning with 1 and 8.
const SORT_JS = `
const table=document.querySelector('table');
if(table){
  const tb=table.tBodies[0];
  table.tHead.querySelectorAll('th').forEach((th,i)=>{
    th.tabIndex=0;
    const go=()=>{
      const desc=th.getAttribute('aria-sort')!=='descending';
      table.tHead.querySelectorAll('th').forEach(o=>o.removeAttribute('aria-sort'));
      th.setAttribute('aria-sort',desc?'descending':'ascending');
      const val=tr=>{const c=tr.children[i];const d=c.dataset.v;
        return d!==undefined?parseFloat(d):c.textContent.trim().toLowerCase();};
      [...tb.rows].sort((a,b)=>{const x=val(a),y=val(b);
        const r=typeof x==='number'&&typeof y==='number'?x-y:String(x).localeCompare(String(y));
        return desc?-r:r;}).forEach(tr=>tb.appendChild(tr));
    };
    th.addEventListener('click',go);
    th.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();go();}});
  });
}`;

/**
 * SLANTED ROWS. Martin asked for them with "the end caps being their rank", chose
 * the one with a cap at the front only, and called it sick. Each row is a leaning
 * bar behind upright cells, with the position in a cap in the metal of its tier.
 *
 * STILL A TABLE, for the sort, the search and anybody using a screen reader. The
 * rows are laid out with grid, and a table told to stop displaying as one stops
 * being announced as one, which is what all the role attributes are putting back.
 *
 * @param {string} label  the console's name, or nothing on All-time
 */
export const boardTable = (rows, label = '') => `<div class="tablewrap slants">
  <table role="table">
    <thead role="rowgroup"><tr role="row">
      <th role="columnheader" class="rank">Rank</th><th role="columnheader" class="move">Move</th>
      <th role="columnheader">Hunter</th>
      <th role="columnheader" class="hide-s">${label ? `${esc(label)} tier` : 'Tier'}</th>
      <th role="columnheader" class="num" aria-sort="descending">Points</th>
      <th role="columnheader" class="num hide-s">Completion</th>
      <th role="columnheader" class="num hide-m">Trophies</th>
      <th role="columnheader" class="num hide-m">Finished</th>
    </tr></thead>
    <tbody role="rowgroup">${rows.map((m) => row(m, rows.length)).join('')}</tbody>
  </table>
</div>
<script>${SORT_JS}</script>`;
