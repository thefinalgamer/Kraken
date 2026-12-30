import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * KRAKEN IS GONE FROM EVERYTHING A PERSON CAN SEE.
 *
 * Martin, 30 December: "we need to start removing the name and logo of kraken
 * from things, and just have it being Platnuim intel". The name also matches a
 * crypto exchange, and got the first address the site had blocked as phishing.
 *
 * Comments keep it, because they are the history and only we read them. So do
 * three things nobody is shown: the --kraken colour variable, the overlay's
 * user-agent, and the repository itself.
 */
const files = [];
const walk = async (dir) => {
  for (const name of await readdir(dir)) {
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) await walk(p);
    else if (/\.(m?js|html|css)$/.test(p)) files.push(p);
  }
};
for (const root of ['functions', 'shared', 'worker', 'jobs', 'twitch']) await walk(root);

test('nobody is shown the name, anywhere', async () => {
  assert.ok(files.length > 30, `walked ${files.length} files`);
  const found = [];
  for (const p of files) {
    const code = (await readFile(p, 'utf8'))
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/--kraken\b/g, '')
      .replace(/'kraken-overlay'/g, '');
    for (const line of code.split('\n')) if (/kraken|🐙/i.test(line)) found.push(`${p}: ${line.trim().slice(0, 90)}`);
  }
  assert.deepEqual(found, []);
});

test('every picture the site points at is really there', async () => {
  const wanted = new Set();
  for (const p of files.filter((f) => f.startsWith('functions'))) {
    const src = await readFile(p, 'utf8');
    for (const m of src.matchAll(/(?:src|href)="(\/[\w-]+\.png)"/g)) wanted.add(m[1]);
  }
  for (const name of ['/logo-mark.png', '/logo-word.png', '/icon.png', '/icon-180.png']) {
    assert.ok(wanted.has(name), `${name} is used`);
  }
  wanted.add('/logo-square.png'); // the Discord home message
  for (const name of wanted) assert.ok((await stat(`public${name}`)).size > 200, name);
});
