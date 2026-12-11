// Lytoos Launch Radar v2 hand-in program.
//
// Reads the sealed DefiLlama snapshot, fits the model in lib/model.ts,
// and writes board.json, data.js, dashboard/, screenshots/ and finally
// dossier.json into the output directory. Deterministic: same snapshot
// in, same bytes out.

import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import { buildRadar, type Snapshot } from './lib/model.ts';

const here = dirname(fileURLToPath(import.meta.url));

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const inputPath = argValue('--input') ?? '/input/snapshot.json';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const snapshot = JSON.parse(readFileSync(inputPath, 'utf8')) as Snapshot;
const { rows, meta } = buildRadar(snapshot);

mkdirSync(outputDir, { recursive: true });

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

const dossier = buildDossier(outputDir, {
  text_max_bytes: 65536,
  screenshots: { max: 4, max_bytes: 524288 },
  dashboard: { max_files: 400, max_bytes: 4194304 },
});
writeFileSync(join(outputDir, 'dossier.json'), dossier);

console.log(
  `radar-3 fitted: ${rows.length} candidates, watchlist ` +
    `${meta.watchlistCovered}/${meta.watchlistTotal}, ` +
    `beta ${JSON.stringify(meta.beta)}`,
);
