/**
 * PSN's name for the TROPHY LIST, not the game.
 *
 * Leon, 1 January: "WipEout HD Trophies > WipEout HD". He found two; there are
 * 944. PSN hands back "Battlefield 4 Trophies", "Fallout Shelter Trophy Set",
 * "Foreclosed base game trophy set", "CATHERINE Trophy" -- the name of the
 * trophy SET rather than the thing people played -- and we have been printing
 * it verbatim on every game page and feeding it to search.
 *
 * Stripped here rather than fixed in the database, because the database needs
 * `title_locked` to make a correction stick, and locking a title also freezes
 * its artwork (see the icon note in the upsert below). Locking 944 games would
 * trade a naming bug for a worse art bug. Doing it at the point of ingestion
 * needs no locks, survives re-scans, and covers every game added from now on.
 *
 * THE SINGULAR FORM IS NOT SAFE ON ITS OWN. "Big Buck Hunter: Ultimate Trophy"
 * is genuinely called that. PSN lists it as "...Ultimate Trophy Trophies", so
 * stripping the PLURAL gets it right and stripping the singular would not --
 * which is why the two are separate rules and the singular carries a list of
 * titles it must not touch. Add to that list rather than weakening the regex.
 *
 * `title_psn` keeps the raw value either way, so nothing here loses data and
 * any bad strip is visible and reversible.
 */
const KEEPS_ITS_TROPHY = [
  'big buck hunter: ultimate trophy',
];

/**
 * " Trophies", " Trophy Set", " All Trophies." and friends. Never the bare word.
 *
 * THE LEADING \s+ IS LOAD-BEARING. An earlier version allowed the separator to
 * be empty, which let the optional "all" match the end of a real word:
 * "Firewall Trophy Set" became "Firew" and "Horror Pinball Trophy Set" became
 * "Horror Pinb". The suffix has to start at whitespace or at the start of the
 * string, so "all" can only ever be its own word.
 */
const TROPHY_SUFFIX =
  /(?:\s+|^)(?:[\-\u2013\u2014:,]\s*)?(?:(?:the\s+)?base\s+game\s+)?(?:all\s+)?troph(?:y|ies)(?:\s+set)?\s*\.?$/i;

export function stripTrophySuffix(s) {
  const t = String(s ?? '').trim();
  if (!t) return t;

  const m = TROPHY_SUFFIX.exec(t);
  if (!m) return t;

  // Singular "Trophy" with nothing after it can be part of a real name.
  const singular = /troph(?:y)(?:\s*\.)?\s*$/i.test(m[0]) && !/set/i.test(m[0]);
  if (singular && KEEPS_ITS_TROPHY.includes(t.toLowerCase())) return t;

  /*
   * Trailing separators go too. "Duskfade - Trophy Set" and "Interaction Isn't
   * Explicit。- Trophy Set" both leave a dangling dash otherwise, because the
   * match starts at the space before "Trophy" rather than at the dash.
   */
  const stripped = t.slice(0, m.index).replace(/[\s\-\u2013\u2014:,]+$/, '').trim();
  // Never strip a title down to nothing: a game called only "Trophies" keeps it.
  return stripped || t;
}

/**
 * The title as it should be stored.
 *
 * PSN SHIPS TRAILING WHITESPACE and we stored it verbatim. Uncharted 2 on PS3
 * came down as "Uncharted 2: Among Thieves\u2122 " with a space on the end,
 * and it broke JFL__Leon's /flag in a way nobody could see: the game dropdown
 * offered it, he picked it, and the version and trophy dropdowns underneath
 * came back empty. Discord trims what it sends, so the trimmed value no longer
 * equalled the stored title, and every exact match on that title missed.
 *
 * It also quietly splits groups. The autocomplete groups by title, so one game
 * with a stray space is two entries in the list, both looking identical, which
 * is the same symptom the WWE stacks had for a completely different reason.
 *
 * Runs of whitespace collapse to one space as well, which catches the
 * non-breaking spaces PSN uses in a handful of Japanese titles. `|| null`
 * because an empty title must stay NULL rather than become the empty string,
 * which the autocomplete already has a filter for.
 */
export const cleanTitle = (s) =>
  stripTrophySuffix(String(s ?? '').replace(/\s+/g, ' ').trim()) || null;
