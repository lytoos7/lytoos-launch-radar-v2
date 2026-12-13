/**
 * Lytoos Launch Radar v2 — Competition Entry Point (token-radar-01)
 *
 * Usage:
 *   node main.ts [--input /path/to/snapshot.json]
 *   MAKEFUN_OUTPUT_DIR=/output node main.ts
 *
 * Writes deterministically into MAKEFUN_OUTPUT_DIR (default /output):
 *   board.json, data.js, dashboard/, screenshots/, and dossier.json (written last via vendor/makefun-board.ts).
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runModel } from './lib/model.ts';
import type { SnapshotData } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));
const DEFAULT_INPUT_PATH = '/input/snapshot.json';
const DEFAULT_OUTPUT_DIR = '/output';
const MIN_SCREENSHOTS = 3;

const DOSSIER_CAPS = {
  text_max_bytes: 65536,
  screenshots: { max: 4, max_bytes: 524288 },
  dashboard: { max_files: 400, max_bytes: 4194304 },
};

function parseInputPath(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--input' && i + 1 < argv.length) {
      return argv[i + 1]!;
    }
    if (arg.startsWith('--input=')) {
      return arg.slice('--input='.length);
    }
  }
  return DEFAULT_INPUT_PATH;
}

function cmpCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function copyDirDeterministic(srcDir: string, dstDir: string): string[] {
  rmSync(dstDir, { recursive: true, force: true });
  mkdirSync(dstDir, { recursive: true });
  const copied: string[] = [];

  const entries = readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => cmpCodeUnit(a.name, b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      const sub = copyDirDeterministic(srcPath, dstPath);
      for (const rel of sub) copied.push(`${entry.name}/${rel}`);
    } else if (entry.isFile()) {
      writeFileSync(dstPath, readFileSync(srcPath));
      copied.push(entry.name);
    }
  }
  return copied;
}

function main(): void {
  const inputPath = parseInputPath(process.argv.slice(2));
  const outDir = resolve(process.env.MAKEFUN_OUTPUT_DIR || DEFAULT_OUTPUT_DIR);

  const rawSnapshot = readFileSync(inputPath, 'utf8');
  const snapshot = JSON.parse(rawSnapshot) as SnapshotData;
  if (!snapshot || !Array.isArray(snapshot.protocols) || snapshot.protocols.length === 0) {
    console.error(`Error: invalid snapshot format at ${inputPath}`);
    process.exit(1);
  }

  const { board, radarData } = runModel(snapshot);

  mkdirSync(outDir, { recursive: true });

  const boardJson = `${JSON.stringify(board, null, 2)}\n`;
  writeFileSync(join(outDir, 'board.json'), boardJson, 'utf8');

  const dataJs = `window.RADAR_DATA = ${JSON.stringify(radarData)};\n`;
  writeFileSync(join(outDir, 'data.js'), dataJs, 'utf8');

  copyDirDeterministic(join(REPO_ROOT, 'dashboard'), join(outDir, 'dashboard'));
  const copiedShots = copyDirDeterministic(join(REPO_ROOT, 'screenshots'), join(outDir, 'screenshots'));

  const validShots = copiedShots.filter((name) => /\.(?:png|jpe?g)$/i.test(name));
  if (validShots.length < MIN_SCREENSHOTS) {
    console.error(`Error: screenshots/ requires at least ${MIN_SCREENSHOTS} images, found ${validShots.length}`);
    process.exit(1);
  }

  const dossierBytes = buildDossier(outDir, DOSSIER_CAPS);
  writeFileSync(join(outDir, 'dossier.json'), dossierBytes);

  const m = radarData.meta;
  const v = m.counts.verdicts;
  console.log(
    `[lytoos-launch-radar] rows=${m.counts.candidates} peers=${m.counts.peers} watchlist=${m.counts.watchlistCovered}/${m.counts.watchlistTotal} verdicts=${v.PURSUE}P/${v.SELECTIVE}S/${v.WATCH}W totalImplied=$${(m.totals.impliedUsd / 1e9).toFixed(2)}B beta=[${m.beta.join(', ')}] factor=x/${m.intervalFactor}`,
  );
}

main();
