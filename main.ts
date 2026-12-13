// Lytoos Launch Radar v2 hand-in program.
//
// Reads the sealed DefiLlama snapshot (--input or /input/snapshot.json),
// fits the model in lib/model.ts, and writes board.json, data.js,
// dashboard/, screenshots/ and finally dossier.json into MAKEFUN_OUTPUT_DIR
// (or /output). Deterministic: same snapshot in, same bytes out.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import { buildRadar, type Snapshot } from './lib/model.ts';

const here = dirname(fileURLToPath(import.meta.url));
const MIN_SCREENSHOTS = 3;
const DOSSIER_CAPS = {
  text_max_bytes: 65536,
  screenshots: { max: 4, max_bytes: 524288 },
  dashboard: { max_files: 400, max_bytes: 4194304 },
};

function argValue(flag: string): string | null {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag) return i + 1 < args.length ? args[i + 1] : null;
    if (args[i].startsWith(flag + '=')) return args[i].slice(flag.length + 1);
  }
  return null;
}

const inputPath = argValue('--input') ?? '/input/snapshot.json';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const snapshot = JSON.parse(readFileSync(inputPath, 'utf8')) as Snapshot;
const { rows, meta } = buildRadar(snapshot);

const screenshotsDir = join(here, 'screenshots');
if (!existsSync(screenshotsDir)) {
  throw new Error('screenshots/ is missing: the hand-in needs its dashboard screenshots');
}
const screenshotCount = readdirSync(screenshotsDir, { withFileTypes: true }).filter(
  (entry) => entry.isFile() && !entry.name.startsWith('.') && /\.(png|jpe?g)$/i.test(entry.name),
).length;
if (screenshotCount < MIN_SCREENSHOTS) {
  throw new Error(
    `screenshots/ holds ${screenshotCount} image(s); at least ${MIN_SCREENSHOTS} are required`,
  );
}
mkdirSync(outputDir, { recursive: true });
// A reused output directory must not keep stale files from an older run.
for (const name of ['board.json', 'data.js', 'dossier.json', 'dashboard', 'screenshots']) {
  rmSync(join(outputDir, name), { recursive: true, force: true });
}

const board = {
  rows: rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied,
    farm_steps: r.farmSteps,
  })),
};
writeFileSync(join(outputDir, 'board.json'), JSON.stringify(board, null, 2) + '\n');

const data = { rows, meta };
writeFileSync(
  join(outputDir, 'data.js'),
  'window.RADAR_DATA = ' + JSON.stringify(data) + ';\n',
);

cpSync(join(here, 'dashboard'), join(outputDir, 'dashboard'), { recursive: true });
cpSync(join(here, 'screenshots'), join(outputDir, 'screenshots'), { recursive: true });

// Dossier must be written last after board.json, data.js, dashboard/ and screenshots/.
const dossier = buildDossier(outputDir, DOSSIER_CAPS);
writeFileSync(join(outputDir, 'dossier.json'), dossier);

console.log(
  `radar-v2 fitted: ${rows.length} candidates, watchlist ` +
    `${meta.watchlistCovered}/${meta.watchlistTotal}, ` +
    `beta ${JSON.stringify(meta.beta)}`,
);
