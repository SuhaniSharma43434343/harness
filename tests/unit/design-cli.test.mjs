import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdDesign } from '../../src/cli/design.mjs';
import * as ledger from '../../src/core/ledger.mjs';
import { newProject } from './helpers.mjs';

test('a fresh retry of a stage the project has not reached yet is queued as a rewrite', async () => {
  const p = newProject();
  const root = mkdtempSync(join(tmpdir(), 'forge-root-'));
  writeFileSync(join(root, 'forge.config.json'), JSON.stringify({ workspaceDir: p.workspace }));
  const said = [];
  const [log, err] = [console.log, console.error];
  console.log = (m) => said.push(m);
  console.error = (m) => said.push(m);
  try {
    assert.equal(await cmdDesign(root, ['retry', p.project, 'design-system', '--note', 'New B2 fonts']), 2, 'a patch retry of a stage ahead is refused');
    assert.match(said.join('\n'), /ahead of the project \(CREATED\): it cannot be sent back yet\. Use --fresh/);
    assert.equal(await cmdDesign(root, ['retry', p.project, 'design-system', '--fresh', '--note', 'New B2 fonts']), 0);
    assert.equal(await cmdDesign(root, ['retry', p.project, 'section-plan', '--fresh', '--note', 'Every section needs a visual']), 0);
  } finally {
    console.log = log;
    console.error = err;
  }
  assert.deepEqual(JSON.parse(readFileSync(join(p.workspace, p.project, 'design', 'reference', 'stale.json'), 'utf8')).stages, ['design-system', 'section-plan']);
  const queued = ledger.read(p.project, p.opts).filter((e) => e.data?.event === 'design_rewrite_queued');
  assert.deepEqual(queued.map((e) => [e.data.stage, e.data.message]), [['design-system', 'New B2 fonts'], ['section-plan', 'Every section needs a visual']]);
});
