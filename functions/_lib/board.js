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

import { esc, n, pct, flag, tierFor, TIER, ordinal, supporterStar, secureUrl } from './page.js';

/** ▲ 3 / ▼ 2 / a dot, since the last time ranks were recomputed. */
function movement(rank, prev) {
  if (!prev || !rank || prev === rank) return '<td class="move s">·</td>';
  const by = prev - rank;
  return by > 0
    ? `<td class="move u" title="up ${by}">▲${by}</td>`
    : `<td class="move d" title="down ${-by}">▼${-by}</td>`;
}

/**
 * The tier, in its metal. Outlined on All-time; on a console board the console's
 * name is joined to the front, filled in the same metal.
 *
 * The word is always there as well as the colour, because silver and platinum
 * are close at this size and some people cannot tell gold from bronze at all.
 */
export const tierBadge = (tier, label = '') => {
  const { name, color } = TIER[tier];
  return (
    `<span class="tierb" style="--c:${color}">` +
    (label ? `<b><span>${esc(label)}</span></b>` : '') +
    `<i><span>${name}</span></i></span>`
  );
};

function row(m, total, label) {
  const country = flag(m.country);
  const trophies =
    m.trophies ?? (m.platinum ?? 0) + (m.gold ?? 0) + (m.silver ?? 0) + (m.bronze ?? 0);

  return `<tr>
    <td class="rank">${ordinal(m.rank)}</td>
    ${movement(m.rank, m.prev_rank)}
    <td>
      <span class="hunter">
        ${m.avatar_url ? `<img class="av" src="${esc(secureUrl(m.avatar_url))}" alt="" loading="lazy" width="26" height="26">` : '<span class="av"></span>'}
        <span class="name">${country ? `${country} ` : ''}<a href="/hunter/${encodeURIComponent(
          m.psn_online_id,
        )}">${esc(m.psn_online_id)}</a>${supporterStar(m.supporter_months)}</span>
      </span>
    </td>
    <td class="hide-s">${tierBadge(tierFor(m.rank, total), label)}</td>
    <td class="num pts" data-v="${Number(m.points) || 0}">${n(m.points)}</td>
    <td class="num" data-v="${Number(m.completion) || 0}">${pct(m.completion)}</td>
    <td class="num tro hide-s" data-v="${trophies}">${n(trophies)}</td>
    <td class="num tro hide-s" data-v="${Number(m.completed) || 0}">${n(m.completed)} / ${n(m.projects)}</td>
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

/** @param {string} label  the console's name, or nothing on All-time */
export const boardTable = (rows, label = '') => `<div class="tablewrap">
  <table>
    <thead><tr>
      <th>#</th><th><span class="hide-s">Move</span></th><th>Hunter</th>
      <th class="hide-s">${label ? `${esc(label)} tier` : 'Tier'}</th>
      <th class="num" aria-sort="descending">Points</th>
      <th class="num">Completion</th>
      <th class="num hide-s">Trophies</th>
      <th class="num hide-s">Finished</th>
    </tr></thead>
    <tbody>${rows.map((m) => row(m, rows.length, label)).join('')}</tbody>
  </table>
</div>
<script>${SORT_JS}</script>`;
