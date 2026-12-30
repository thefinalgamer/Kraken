import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * The update card must not name a cause it cannot know.
 *
 * MRTHECHEZ, 19 DECEMBER. He lost 402 points on a day his completion moved
 * -0.08% and asked why. The split was earned +511, drift -913, backlog 0, and
 * update 3669 before it had lost 2,428 in a thirteen-second scan.
 *
 * Chasing it found that 3669 matched a WORLDWIDE rarity refresh on Clue
 * Trophies to the second, while 3705 and 3715 had no worldwide refresh at all
 * and really were local. Same bucket, opposite causes.
 *
 * `drift` is a residual in explainDelta(): rawAfter - rawBefore - earnedRaw.
 * It holds both local rarity (people HERE starting and finishing games you
 * own) and worldwide rarity (the whole PlayStation population). The card used
 * to assert the local one every time, in confident prose, which was simply
 * false whenever the cause was worldwide.
 *
 * The nightly rarity sweep sharpens this rather than softening it. Worldwide
 * refreshes go from roughly monthly to nightly, so a confident guess is now
 * wrong far more often.
 *
 * Until the two are recorded separately, the card names both and claims
 * neither. These tests pin that.
 */
const ui = await readFile(new URL('../shared/ui.mjs', import.meta.url), 'utf8');

/** Comments stripped: only what a member can actually read counts. */
const copy = ui.replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

/** The stretch of the card that explains a drift-only move. */
const driftBlock = (() => {
  const from = copy.indexOf('Rarity drift');
  const to = copy.indexOf('repaired', from);
  assert.ok(from > 0 && to > from, 'the drift branch is findable');
  return copy.slice(from, to);
})();

test('the drift copy never blames this server alone', () => {
  /**
   * The exact sentences that were wrong. A member whose points moved because
   * PlayStation as a whole caught up was told his mates had finished his
   * games.
   */
  assert.doesNotMatch(
    driftBlock,
    /other members picked up games you own/i,
    'no bare claim that local players caused a gain',
  );
  assert.doesNotMatch(
    driftBlock,
    /is other members finishing games you own/i,
    'no bare claim that local players caused a drop',
  );
});

test('both causes are named wherever drift is explained', () => {
  /**
   * Naming only one is the bug. Naming both is honest and costs a clause.
   * "here" for this server, "PlayStation" for the world.
   */
  // Four strings live here: gain and drop, each with a variant for "you did
  // earn something, it just paid zero". Every one of them has to offer both
  // causes, so counting is a fair proxy for checking each.
  // Matched on "across PlayStation" rather than the full phrase: these are
  // concatenated source strings, and one of them happens to break between
  // "as a " and "whole." A test that only passes on a particular line wrap is
  // a test about formatting, not about what the member reads.
  const world = (driftBlock.match(/across PlayStation/g) ?? []).length;
  const local = (driftBlock.match(/\bhere\b/g) ?? []).length;

  assert.ok(world >= 4, `the wider population is named in every branch (found ${world})`);
  assert.ok(local >= 4, `this server is named in every branch (found ${local})`);
});

test('a drop still says nothing was taken away', () => {
  /**
   * The reassurance predates all of this and is the reason the card works at
   * all when the number goes backwards. Rewording the cause must not drop it.
   */
  assert.match(driftBlock, /Nothing was taken away/, 'the drop branch keeps its reassurance');
});

test('a trophy that scored zero is still acknowledged', () => {
  /**
   * JFL__Leon earned a bronze on Sea of Thieves, gained 1,587 points, and was
   * told he had earned nothing. He had; it just paid zero because more than
   * half of PlayStation has that trophy. Every word was arithmetically true
   * and the sentence was a lie about his evening.
   */
  assert.match(copy, /common enough to score nothing/, 'the zero-paid explanation survives');
});
