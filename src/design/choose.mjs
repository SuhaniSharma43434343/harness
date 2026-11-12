import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { approve } from '../core/project.mjs';
import { APPROACH_STAGES } from './manager.mjs';

export function readDirections(project, { workspace }) {
  return JSON.parse(readFileSync(join(workspace, project, 'design', 'directions.json'), 'utf8'));
}

// The operator's B2: records the approval and the chosen direction. Returns the ledger entry.
// Throws if the direction does not exist.
//
// A B2 that changes the direction (new colours or faces) makes every plan written for the old one
// stale (design/reference/stale.json): when the workflow reaches each and it needs a fix, the fix
// rewrites it instead of patching it, so no colour, face or treatment of the old direction survives.
// On the forge-site rebuild the asset plan kept the old palette and fonts through patch fixes.
export function chooseDirection(project, id, { workspace, note } = {}) {
  const dir = join(workspace, project);
  const file = join(dir, 'design', 'directions.json');
  const decision = JSON.parse(readFileSync(file, 'utf8'));
  const chosen = decision.directions.find((d) => d.id === id);
  if (!chosen) {
    throw new Error(`No direction ${id}. Directions: ${decision.directions.map((d) => d.id).join(', ')}`);
  }
  const changed = directionChanged(dir, chosen);
  const entry = approve(project, 'B2', { workspace, note: note ?? `Chose ${id}` });
  writeFileSync(file, JSON.stringify({ ...decision, status: 'chosen', chosen: id, approval: { code: 'B2', ledgerSeq: entry.seq } }, null, 2) + '\n');
  const reference = join(dir, 'design', 'reference');
  mkdirSync(reference, { recursive: true });
  writeFileSync(join(reference, 'b2.json'), `${JSON.stringify({ chosen: id, display: chosen.typography?.display?.family ?? null, body: chosen.typography?.body?.family ?? null, colours: chosen.colour?.tokens ?? null }, null, 2)}\n`);
  if (changed) {
    const staleFile = join(reference, 'stale.json');
    const stale = existsSync(staleFile) ? JSON.parse(readFileSync(staleFile, 'utf8')) : { stages: [] };
    const written = APPROACH_STAGES.filter((s) => existsSync(join(dir, 'design', `${s}.json`)));
    writeFileSync(staleFile, `${JSON.stringify({ ...stale, direction: { from: changed, to: id }, stages: [...new Set([...stale.stages, ...written])] }, null, 2)}\n`);
  }
  return entry;
}

// The earlier B2's direction when the new one differs from it, else null. The last choice is kept
// in design/reference/b2.json; for a project chosen before that file existed, the design system's
// display face stands in for it.
function directionChanged(dir, chosen) {
  const keep = join(dir, 'design', 'reference', 'b2.json');
  if (existsSync(keep)) {
    const prev = JSON.parse(readFileSync(keep, 'utf8'));
    const same = prev.chosen === chosen.id && prev.display === (chosen.typography?.display?.family ?? null) && JSON.stringify(prev.colours) === JSON.stringify(chosen.colour?.tokens ?? null);
    return same ? null : prev.chosen;
  }
  const system = join(dir, 'design', 'design-system.json');
  if (!existsSync(system)) return null;
  const display = String(JSON.parse(readFileSync(system, 'utf8')).typography?.display ?? '');
  const family = chosen.typography?.display?.family;
  return !family || display.toLowerCase().startsWith(family.toLowerCase()) ? null : 'an earlier direction';
}
