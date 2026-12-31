/**
 * Draws the three strips an /update shows while it waits, into public/.
 *
 *   node tools/wait-pictures.mjs
 *
 * Only when their design changes. They are the same for everybody, and the bot needs them the
 * instant somebody types the command, so nothing draws them as it goes.
 */
import { writeFile } from 'node:fs/promises';
import { photograph, siteAssets } from '../jobs/lib/cards.mjs';
import { WAITING, waitingCard } from '../shared/cards.mjs';

for (const kind of Object.keys(WAITING)) {
  const { html, ...size } = waitingCard(kind, await siteAssets());
  await writeFile(new URL(`../public/wait-${kind}.jpg`, import.meta.url), await photograph(html, size));
}
