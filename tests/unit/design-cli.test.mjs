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
  // The queued note is a problem of the stage's check until the rewrite takes the stale mark.
  const { CHECKS, queuedRewrite } = await import('../../src/design/spec.mjs');
  const dir = join(p.workspace, p.project);
  assert.deepEqual(queuedRewrite(dir, 'section-plan'), ['The operator queued a rewrite of this stage: Every section needs a visual']);
  assert.ok(CHECKS['section-plan'](dir).includes('The operator queued a rewrite of this stage: Every section needs a visual'));
  const stale = JSON.parse(readFileSync(join(dir, 'design', 'reference', 'stale.json'), 'utf8'));
  writeFileSync(join(dir, 'design', 'reference', 'stale.json'), JSON.stringify({ ...stale, stages: ['design-system'] }));
  assert.deepEqual(queuedRewrite(dir, 'section-plan'), [], 'taken by the rewrite');
  const queued = ledger.read(p.project, p.opts).filter((e) => e.data?.event === 'design_rewrite_queued');
  assert.deepEqual(queued.map((e) => [e.data.stage, e.data.message]), [['design-system', 'New B2 fonts'], ['section-plan', 'Every section needs a visual']]);
});

test('a B2 that changes the direction marks every plan written for the old one for a rewrite', async () => {
  const { chooseDirection } = await import('../../src/design/choose.mjs');
  const { mkdirSync } = await import('node:fs');
  const p = newProject();
  const dir = join(p.workspace, p.project);
  const direction = (id, display, bg) => ({ id, typography: { display: { family: display }, body: { family: 'Lora' } }, colour: { mode: 'light', tokens: { bg, fg: '#111111' } } });
  mkdirSync(join(dir, 'design'), { recursive: true });
  writeFileSync(join(dir, 'design', 'directions.json'), JSON.stringify({ status: 'proposed', directions: [direction('dir-a', 'Fraunces', '#ffffff'), direction('dir-b', 'Big Shoulders Display', '#f1ebdf')] }));
  for (const s of ['design-system', 'section-plan', 'asset-plan']) writeFileSync(join(dir, 'design', `${s}.json`), JSON.stringify({ typography: { display: 'Fraunces (OFL-1.1) set at 700' } }));
  const stale = () => { try { return JSON.parse(readFileSync(join(dir, 'design', 'reference', 'stale.json'), 'utf8')); } catch { return null; } };
  chooseDirection(p.project, 'dir-a', p.opts);
  assert.equal(stale(), null, 'the plans were written for this direction');
  chooseDirection(p.project, 'dir-b', { ...p.opts, note: 'The operator chose B' });
  assert.deepEqual(stale(), { direction: { from: 'dir-a', to: 'dir-b' }, stages: ['design-system', 'section-plan', 'asset-plan'] });
  // Choosing the same direction again changes nothing.
  writeFileSync(join(dir, 'design', 'reference', 'stale.json'), JSON.stringify({ stages: [] }));
  chooseDirection(p.project, 'dir-b', p.opts);
  assert.deepEqual(stale(), { stages: [] });
});

test('the operator can reopen a design stage after quality review; nobody else can send work back past it', async () => {
  const { returnToPhase } = await import('../../src/core/project.mjs');
  const { listTasks } = await import('../../src/core/board.mjs');
  const { mkdirSync } = await import('node:fs');
  const p = newProject();
  const dir = join(p.workspace, p.project);
  mkdirSync(join(dir, 'intake'), { recursive: true });
  writeFileSync(join(dir, 'intake', 'brief.json'), readFileSync(new URL('../../samples/briefs/business.json', import.meta.url), 'utf8'));
  const state = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  writeFileSync(join(dir, 'project.json'), JSON.stringify({ ...state, phase: 'QUALITY_REVIEW', repairLoops: 3 }));
  for (const code of ['B1', 'B2', 'B3']) ledger.append(p.project, { actor: 'operator', type: 'approval', data: { approval: code, phase: 'X' } }, p.opts);
  assert.throws(() => returnToPhase(p.project, 'APPROACH_SELECTION', { actor: 'design-manager', reopen: true, ...p.opts }), /before quality review/, 'only the operator reopens');
  const root = mkdtempSync(join(tmpdir(), 'forge-root-'));
  writeFileSync(join(root, 'forge.config.json'), JSON.stringify({ workspaceDir: p.workspace }));
  const [log, err] = [console.log, console.error];
  const said = [];
  console.log = (m) => said.push(m);
  console.error = (m) => said.push(m);
  try {
    assert.equal(await cmdDesign(root, ['reopen', p.project, 'direction', '--note', 'The operator wants a new look']), 0);
  } finally {
    console.log = log;
    console.error = err;
  }
  assert.match(said.join('\n'), /Reopened direction for demo from QUALITY_REVIEW: fix attempt 1; voided B2, B3, B6, B7/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).phase, 'APPROACH_SELECTION');
  const events = ledger.read(p.project, p.opts);
  assert.deepEqual(events.filter((e) => e.data?.event === 'approval_voided').map((e) => e.data.approval), ['B2', 'B3']);
  assert.ok(events.some((e) => e.data?.event === 'design_reopened' && e.data.from === 'QUALITY_REVIEW'));
  assert.ok(listTasks(p.project, p.opts).some((t) => t.id === 'direction-fix-1'));
  assert.equal(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).repairLoops, 0, 'a reopened design gets a fresh repair budget');
  assert.ok(events.some((e) => e.data?.event === 'repair_loops_reset' && e.data.was === 3));
});

test('the review and the page builder refuse placeholder tiles, empty magnifiers and clipped labels', async () => {
  const { SLOP_REVIEW } = await import('../../src/core/planner.mjs');
  assert.match(readFileSync(new URL('../../src/core/planner.mjs', import.meta.url), 'utf8'), /Never ship placeholder tiles: every tile, frame or chip shows real content/);
  assert.match(SLOP_REVIEW.join('\n'), /number-only or grey placeholder tiles, a loupe or lens that magnifies nothing, a label clipped by a round mask/);
});

test('accept-licence clears a photo already in the register instead of adding a package row beside it', async () => {
  const p = newProject();
  const root = mkdtempSync(join(tmpdir(), 'forge-root-'));
  writeFileSync(join(root, 'forge.config.json'), JSON.stringify({ workspaceDir: p.workspace }));
  const file = join(p.workspace, p.project, 'assets', 'register.json');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(p.workspace, p.project, 'assets'), { recursive: true });
  writeFileSync(file, JSON.stringify({ assets: [{ file: 'images/a.jpg', licence: 'client', status: 'uncertain' }] }));
  const log = console.log;
  console.log = () => {};
  try {
    assert.equal(await cmdDesign(root, ['accept-licence', p.project, 'images/a.jpg', '--note', 'Client photo, brands allowed for review']), 0);
    assert.equal(await cmdDesign(root, ['accept-licence', p.project, 'left-pad', '--note', 'MIT, checked']), 0);
  } finally {
    console.log = log;
  }
  const rows = JSON.parse(readFileSync(file, 'utf8')).assets;
  assert.equal(rows.length, 2);
  const photo = rows.find((r) => r.file === 'images/a.jpg');
  assert.equal(photo.status, 'cleared');
  assert.equal(photo.licence, 'client', 'the photo keeps its own licence');
  assert.match(photo.evidence, /^ledger\.jsonl #\d+$/);
  assert.equal(rows.find((r) => r.package === 'left-pad').status, 'cleared');
});
