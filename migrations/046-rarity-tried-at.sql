/*
 * Separate "we tried this game" from "we read this game's rarity".
 *
 * The first rarity sweep stamped `refreshed_at` on every game it touched,
 * including the 1,651 it read nothing from. That is how a run that did nothing
 * at all still buried the backlog: owned games over 30 days stale appeared to
 * fall, because 1,651 stale games had been marked fresh without being read.
 *
 * The starvation guard behind that stamp is still right — a game that errors
 * every night and keeps its old timestamp stays the oldest forever, is picked
 * first every run, and starves everything behind it. Being TRIED has to be
 * enough to lose your turn.
 *
 * So it gets its own column. `refreshed_at` goes back to meaning only "rarity
 * was actually read", which is what the staleness figures and scan.mjs's TTL
 * both assume. `rarity_tried_at` carries the lost turn. The sweep orders by the
 * later of the two, so a failing game still drops down the queue, and the
 * backlog number stays honest.
 */
ALTER TABLE games ADD COLUMN rarity_tried_at INTEGER;
