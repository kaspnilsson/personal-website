// Bundles the Fieldnotes UI source (src/fieldnotes-ui) into src/lib/fieldnotes/assets.json,
// which the /fieldnotes routes serve. One UI for every collection; crawler repositories
// export data only. Run after editing the UI:  node scripts/build-fieldnotes-ui.mjs
// `--check` exits non-zero when the bundle is out of date (used by the tests).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src', 'fieldnotes-ui');
const out = join(root, 'src', 'lib', 'fieldnotes', 'assets.json');

export function bundle() {
  const files = readdirSync(src).filter((f) => /^[\w.-]+\.(js|css|html)$/.test(f)).sort();
  return `${JSON.stringify(Object.fromEntries(files.map((f) => [f, readFileSync(join(src, f), 'utf8').replace(/\r\n/g, '\n')])))}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const next = bundle();
  if (process.argv.includes('--check')) {
    const current = readFileSync(out, 'utf8');
    if (current !== next) { console.error('src/lib/fieldnotes/assets.json is out of date: run node scripts/build-fieldnotes-ui.mjs'); process.exit(1); }
    console.log('Fieldnotes UI bundle is current.');
  } else {
    writeFileSync(out, next);
    console.log(`Wrote ${out}`);
  }
}
