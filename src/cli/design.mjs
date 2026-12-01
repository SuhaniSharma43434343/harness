import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { loadConfig } from '../core/config.mjs';
import * as ledger from '../core/ledger.mjs';
import { approve, loadProject, PHASES, returnToPhase } from '../core/project.mjs';
import { stageById } from '../design/spec.mjs';
import { chooseDirection } from '../design/choose.mjs';
import { approachOptions, chooseApproach, describeOptions } from '../design/approach-guide.mjs';
import { releaseChecks } from '../design/release.mjs';
import { designStatus, retryBuildTask, retryStage, runDesignWorkflow } from '../design/manager.mjs';
import { openDefects } from '../qa/defects.mjs';
import { runRepairLoop } from '../qa/repair.mjs';
import { createClaudeCodeWorker } from '../workers/claude-code.mjs';

function workspaceFor(root) {
  const dir = loadConfig(root).config.workspaceDir;
  return isAbsolute(dir) ? dir : join(root, dir);
}

const flag = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const USAGE = 'Usage: forge design status|run|qa|release <project> [--model <m>] [--max-usd <n>] | forge design approach <project> [<APP-0N> --note <why>] | forge design choose <project> <direction id> [--note <text>] | forge design accept-licence <project> <package> --note <the decision> | forge design retry <project> <stage or build task> --note <the decision> [--fresh] | forge design reopen <project> <stage> --note <the decision> [--fresh]';

// The gates visual QA repairs against. The others (SEO, forms, licences, dependencies) can need
// something only the operator has, and are reported by forge design release.
export const DESIGN_QA_GATES = ['content-parity', 'claims', 'routes', 'accessibility', 'interactions', 'responsive', 'performance', 'design-fidelity', 'visual-review'];

// forge design: the Design Manager's workflow.
//   status  what the specification has and lacks
//   run     runs every phase up to visual QA; stops only for an approval or an escalation
//   qa      the render, review and repair loop, up to the retry limit
//   release every gate on the finished site: passed, failed, blocked or not applicable
//   approach the operator's approach pause (workflow 2): lists the approaches in plain words, or
//           records the one the site is built around
//   choose  the operator's B2: records the approval and the chosen direction
//   retry   the operator's answer to an escalation: the stage, or a build task (build-page-<page>,
//           build-foundation) that used up its retries, gets a fresh fix task
export async function cmdDesign(root, args) {
  const [action, project] = args;
  if (!project || !['status', 'run', 'qa', 'release', 'approach', 'choose', 'accept-licence', 'retry', 'reopen'].includes(action)) {
    console.error(USAGE);
    return 2;
  }
  const workspace = workspaceFor(root);
  loadProject(project, { workspace });

  if (action === 'status') {
    const s = designStatus(project, { workspace });
    console.log(`${project} is in ${s.phase}. The specification is ${s.ready ? 'complete' : 'not complete'}.`);
    for (const st of s.stages) {
      console.log(`${st.ok ? 'ok     ' : 'missing'} ${st.label}`);
      for (const p of st.problems) console.log(`          - ${p}`);
    }
    return s.ready ? 0 : 1;
  }

  if (action === 'approach') {
    const dir = join(workspace, project);
    const id = args[2] && !args[2].startsWith('--') ? args[2] : undefined;
    try {
      if (!id) {
        console.log(`How ${project} can be built. Each approach, in plain words:`);
        for (const l of describeOptions(approachOptions(dir))) console.log(`  ${l}`);
        console.log(`Choose with: forge design approach ${project} <APP-0N> --note "<why>"`);
        return 0;
      }
      const choice = chooseApproach(project, id, { workspace, note: flag(args, '--note') });
      console.log(`Recorded the approach for ${project}: ${choice.approach} (${choice.name}).`);
      return 0;
    } catch (err) {
      console.error(err.message);
      return 2;
    }
  }

  if (action === 'choose') {
    const id = args[2];
    let entry;
    try {
      entry = chooseDirection(project, id, { workspace, note: flag(args, '--note') });
    } catch (err) {
      console.error(err.message);
      return 2;
    }
    console.log(`Recorded B2 for ${project}: ${id} (ledger #${entry.seq}).`);
    return 0;
  }

  // The operator's decision on a licence the harness cannot verify. Only a person can make it, so
  // it goes in the ledger as theirs, and the register row points to that entry.
  if (action === 'accept-licence') {
    const pkg = args[2];
    const note = flag(args, '--note');
    if (!pkg || !note) {
      console.error(USAGE);
      return 2;
    }
    const entry = ledger.append(project, { actor: 'operator', type: 'note', data: { event: 'licence_accepted', package: pkg, message: note } }, { workspace });
    const file = join(workspace, project, 'assets', 'register.json');
    const register = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { assets: [] };
    // A file already in the register (a photo, a font) keeps its row and is marked cleared; anything else
    // (an npm package) gets a row of its own.
    const key = (a) => a.package ?? a.file ?? a.path;
    const existing = (register.assets ?? []).find((a) => key(a) === pkg);
    const row = existing
      ? { ...existing, status: 'cleared', usage: existing.usage ?? 'Operator decision', operatorNote: note, evidence: `ledger.jsonl #${entry.seq}` }
      : { package: pkg, licence: note, source: `npm ${pkg}`, usage: 'Operator decision', status: 'cleared', evidence: `ledger.jsonl #${entry.seq}` };
    register.assets = [...(register.assets ?? []).filter((a) => key(a) !== pkg), row];
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(register, null, 2) + '\n');
    console.log(`Recorded the licence decision for ${pkg} (ledger #${entry.seq}).`);
    return 0;
  }

  // reopen: the operator sends a finished design back to one of its stages, even after quality
  // review. Every approval from that stage's phase onward is voided, and the stage is retried.
  if (action === 'reopen') {
    const [stage, note] = [args[2], flag(args, '--note')];
    const def = stageById(stage);
    if (!def?.task || !note) {
      console.error('Usage: forge design reopen <project> <stage> --note <the decision> [--fresh]');
      return 2;
    }
    const at = (name) => PHASES.findIndex((p) => p.name === name);
    const voids = PHASES.filter((p, i) => p.exitApproval && i >= at(def.phase)).map((p) => p.exitApproval);
    const { phase } = loadProject(project, { workspace });
    if (at(phase) > at(def.phase)) returnToPhase(project, def.phase, { actor: 'operator', reopen: true, reason: note, voids, workspace });
    ledger.append(project, { actor: 'operator', type: 'note', data: { event: 'design_reopened', stage, from: phase, message: note } }, { workspace });
    const out = retryStage(project, stage, { note, fresh: args.includes('--fresh'), workspace });
    console.log(`Reopened ${stage} for ${project} from ${phase}: fix attempt ${out.attempt}; voided ${voids.join(', ') || 'nothing'}. Run the workflow again to do the work.`);
    return 0;
  }

  if (action === 'retry') {
    const [stage, note] = [args[2], flag(args, '--note')];
    if (!stage || stage.startsWith('-') || !note) {
      console.error(USAGE);
      return 2;
    }
    if (stage.startsWith('build-')) {
      const out = retryBuildTask(project, stage, { note, workspace });
      console.log(`Recorded the retry of ${stage} for ${project}: ${out.task}. Run the workflow again to do the work.`);
      return 0;
    }
    // A stage the project has not reached yet cannot be sent back to. With --fresh its rewrite is
    // queued: it is marked stale, so when the workflow reaches it and its check fails, the fix
    // rewrites it from scratch instead of patching it.
    const def = stageById(stage);
    const { phase } = loadProject(project, { workspace });
    const at = (name) => PHASES.findIndex((p) => p.name === name);
    if (def?.task && at(def.phase) > at(phase)) {
      if (!args.includes('--fresh')) {
        console.error(`${stage} is ahead of the project (${phase}): it cannot be sent back yet. Use --fresh to queue a rewrite for when the workflow reaches it.`);
        return 2;
      }
      const file = join(workspace, project, 'design', 'reference', 'stale.json');
      const stale = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { stages: [] };
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ ...stale, stages: [...new Set([...stale.stages, stage])], queued: { ...stale.queued, [stage]: note } }, null, 2)}\n`);
      ledger.append(project, { actor: 'operator', type: 'note', data: { event: 'design_rewrite_queued', stage, message: note } }, { workspace });
      console.log(`Queued a rewrite of ${stage} for ${project}: when the workflow reaches ${def.phase}, it is rewritten from scratch with this note.`);
      return 0;
    }
    const out = retryStage(project, stage, { note, fresh: args.includes('--fresh'), workspace });
    console.log(`Recorded the retry of ${stage} for ${project}: fix attempt ${out.attempt}. Run the workflow again to do the work.`);
    return 0;
  }

  if (action === 'release') {
    const r = await releaseChecks(project, { workspace });
    for (const row of r.rows) {
      console.log(`${row.outcome.padEnd(15)} ${row.gate}${row.reason ? `: ${row.reason}` : ''}`);
      for (const f of row.findings) console.log(`                  - ${f}`);
    }
    console.log(r.releasable ? 'Every check passed or does not apply.' : 'Not releasable.');
    return r.releasable ? 0 : 1;
  }

  const worker = createClaudeCodeWorker({ model: flag(args, '--model') });
  if (action === 'run') {
    const maxUsd = Number(flag(args, '--max-usd') ?? Infinity);
    const r = await runDesignWorkflow(project, { workspace, worker, maxUsd, onStep: (s) => console.log(`${s.phase}: done ${s.done.join(', ') || 'nothing'}`) });
    console.log(`Stopped in ${r.stoppedAt}: ${r.reason}. Spent $${r.spentUsd.toFixed(2)}.`);
    for (const b of r.blockers ?? []) console.log(`  - ${b}`);
    for (const p of r.problems ?? []) console.log(`  - ${p}`);
    return r.reason === 'reached' || r.reason === 'needs' ? 0 : 1;
  }

  const { outcome, loops, report } = await runRepairLoop(project, { workspace, worker, gates: DESIGN_QA_GATES });
  console.log(`Visual QA ${outcome} after ${loops} repair loop(s). Open defects: ${openDefects(report).length}.`);
  for (const d of openDefects(report)) console.log(`  - ${d.id} ${d.gate} ${d.finding}: ${d.message}`);
  return outcome === 'passed' ? 0 : 1;
}
