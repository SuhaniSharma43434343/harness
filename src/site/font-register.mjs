import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadDesignCatalog } from '../design/catalog.mjs';

const OPEN = ['OFL-1.1', 'Apache-2.0', 'MIT'];
const slug = (family) => family.toLowerCase().replace(/[^a-z0-9]+/g, '-');

// registerChosenFonts(dir) => rows added. The B2 direction's two faces ship in site/dist/_astro as
// Fontsource files, and their licence is known from the font catalog, so the harness records them in
// assets/register.json itself (one glob row per face) with a line in assets/evidence/fonts.md. Asset
// Rights writes the register once, in the licensing phase; a later B2 with other faces would
// otherwise ship fonts with no record (forge-site: Big Shoulders Display and Newsreader after Inter
// and Lora). A face that is already recorded is left alone; one with a licence outside the open set
// is recorded as uncertain, which blocks B7 until someone clears it.
export function registerChosenFonts(dir, { catalog = loadDesignCatalog() } = {}) {
  const directionsFile = join(dir, 'design', 'directions.json');
  if (!existsSync(directionsFile)) return [];
  const decision = JSON.parse(readFileSync(directionsFile, 'utf8'));
  const chosen = decision.directions?.find((d) => d.id === decision.chosen);
  if (!chosen?.typography) return [];
  const registerFile = join(dir, 'assets', 'register.json');
  const register = existsSync(registerFile) ? JSON.parse(readFileSync(registerFile, 'utf8')) : { assets: [] };
  const added = [];
  for (const [role, font] of [['display', chosen.typography.display], ['body', chosen.typography.body]]) {
    if (!font?.family || font.source !== 'fontsource') continue;
    const file = `_astro/${slug(font.family)}-*.{woff,woff2}`;
    if (register.assets.some((r) => r.file === file) || added.some((r) => r.file === file)) continue;
    const licence = catalog.fonts.find((f) => f.family === font.family)?.licence ?? font.licence ?? 'unknown';
    const row = { file, licence, source: `Fontsource @fontsource/${slug(font.family)}`, evidence: 'assets/evidence/fonts.md', status: OPEN.includes(licence) ? 'cleared' : 'uncertain', recordedBy: 'harness', role };
    added.push(row);
  }
  if (!added.length) return [];
  mkdirSync(join(dir, 'assets', 'evidence'), { recursive: true });
  writeFileSync(registerFile, `${JSON.stringify({ ...register, assets: [...register.assets, ...added] }, null, 2)}\n`);
  const evidence = join(dir, 'assets', 'evidence', 'fonts.md');
  if (!existsSync(evidence)) writeFileSync(evidence, '# Font licence evidence\n');
  appendFileSync(evidence, `\n## Recorded by the harness for B2 direction ${decision.chosen}\n\n${added.map((r) => `- ${r.source.replace('Fontsource ', '')} (${r.role}): licence ${r.licence}, from the Forge font catalog (registry/design/fonts.json). https://fontsource.org/fonts/${r.source.split('/').pop()}`).join('\n')}\n`);
  return added;
}
