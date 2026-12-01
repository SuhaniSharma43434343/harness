#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ForgeError } from '../core/errors.mjs';
import { cmdAgents } from './agents.mjs';
import { cmdApproach } from './approach.mjs';
import { printDoctor, runDoctor } from './doctor.mjs';
import { exitWhenDone } from './exit.mjs';
import { cmdPlugins, pluginDoctorChecks } from './plugins.mjs';
import { cmdHooks, cmdScan } from './scan.mjs';
import { cmdTask } from './task.mjs';
import { cmdAdvance, cmdCheck, cmdDemo, cmdDeploy, cmdPlan, cmdPreview, cmdReport, cmdTest } from './deliver.mjs';
import { cmdAudit, cmdPackage, cmdUpgrade } from './package.mjs';
import { cmdDesign } from './design.mjs';
import { cmdApprove, cmdNew, cmdResume, cmdRun, cmdStatus } from './project.mjs';
import { cmdDirections } from './directions.mjs';
import { cmdFacts } from './facts.mjs';
import { cmdErrors, cmdReject } from './errors.mjs';
import { cmdGates } from './gates.mjs';
import { cmdGo } from './go.mjs';
import { cmdIntake } from './intake.mjs';
import { cmdQa } from './qa.mjs';
import { cmdScrollVideo } from './scroll-video.mjs';
import { cmdVideo } from './video.mjs';
import { cmdSelect } from './select.mjs';
import { cmdSite } from './site.mjs';
import { validateFile } from './validate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

// Commands that exist today. Everything else in PLANNED is reported honestly as not built yet.
const COMMANDS = {
  help: { summary: 'Show this help', run: () => printHelp() },
  version: { summary: 'Print the harness version', run: () => console.log(VERSION) },
  doctor: {
    summary: 'Check Node, npm, Git, Claude Code, config and workspace (--json for machine output)',
    run: async (args) => {
      const report = runDoctor(ROOT);
      const pluginChecks = await pluginDoctorChecks(ROOT).catch((err) => [
        { name: 'Plugins', status: 'fail', detail: err.message, hint: err.hint },
      ]);
      report.checks.push(...pluginChecks);
      report.ok = report.checks.every((c) => c.status !== 'fail');
      if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
      else printDoctor(report);
      return report.ok ? 0 : 1;
    },
  },
  validate: {
    summary: 'Validate a JSON file: forge validate <schema> <file> (run without arguments to list schemas)',
    run: (args) => validateFile(args[0], args[1]),
  },
  new: { summary: 'Create a project: forge new <project> [--brief <file>]', run: (args) => cmdNew(ROOT, args) },
  approve: { summary: 'Record an operator approval: forge approve <project> <B1-B7>', run: (args) => cmdApprove(ROOT, args) },
  status: { summary: 'Show phase, approvals and tasks: forge status <project> [--json]', run: (args) => cmdStatus(ROOT, args) },
  reject: { summary: 'Turn down an approval and teach the agent why: forge reject <project> <B1-B7|FACTS> --note <reason>', run: (args) => cmdReject(ROOT, args) },
  errors: { summary: 'The rules agents learned from past mistakes: forge errors [list [agent] | add <agent> --rule <text> | clear [agent] --yes]', run: (args) => cmdErrors(ROOT, args) },
  facts: { summary: 'Write the Truth Doc after research, or confirm its facts are real: forge facts <project> [confirm --note <text>]', run: (args) => cmdFacts(ROOT, args) },
  run: { summary: 'Run the tasks that can start: forge run <project> [--replay <dir>] [--model <m>]', run: (args) => cmdRun(ROOT, args) },
  agents: { summary: 'List agents by phase, or generate/check the Claude Code and Cursor files: forge agents [list|generate|check]', run: (args) => cmdAgents(args) },
  intake: {
    summary: 'Run intake (P1): forge intake <project> [--answers <file.json>] [--use-recommendations]',
    run: (args) => cmdIntake(ROOT, args),
  },
  directions: {
    summary: 'Propose and render 3 to 5 design directions (P4), or check them: forge directions <project> [--count n] [--check]',
    run: (args) => cmdDirections(ROOT, args),
  },
  approach: {
    summary: 'Apply a selected approach module to the site: forge approach <project> <APP-0N> [--no-install]',
    run: (args) => cmdApproach(ROOT, args),
  },
  gates: {
    summary: 'Run the automated quality gates on a built site: forge gates <project> [--gate <name>] [--preview] [--json]',
    run: (args) => cmdGates(ROOT, args),
  },
  qa: {
    summary: 'QA Verifier review, or the repair loop with --repair: forge qa <project> [--gate <name>] [--repair [--replay <dir>] [--max-loops <n>] [--full-retest]]',
    run: (args) => cmdQa(ROOT, args),
  },
  select: { summary: 'Show which approaches a brief selects, and why: forge select <brief.json> [--json]', run: (args) => cmdSelect(args) },
  plugins: { summary: 'List plugins, or enable, disable or health-check one: forge plugins [list|enable|disable|check] [id]', run: (args) => cmdPlugins(ROOT, args) },
  task: { summary: 'Step mode for Cursor: forge task <next|check|submit|abandon> <project> [task]', run: (args) => cmdTask(ROOT, args) },
  hooks: { summary: 'Add the secret-scan pre-commit hook to a repository: forge hooks install [dir]', run: (args) => cmdHooks(ROOT, args) },
  scan: { summary: 'Scan files for credentials and .env files: forge scan [path...] [--json]', run: (args) => cmdScan(ROOT, args) },
  package: { summary: 'Maintainers: build the portable ZIP and audit it: forge package [--out <dir>] [--verify]', run: (args) => cmdPackage(ROOT, args) },
  audit: { summary: 'Release security review: npm audit plus secret scans of the ZIP, workspace and logs: forge audit [--out <dir>]', run: (args) => cmdAudit(ROOT, args) },
  upgrade: { summary: 'Copy .env, config and workspace from an older Forge: forge upgrade --from <dir> [--dry-run]', run: (args) => cmdUpgrade(ROOT, args) },
  design: { summary: 'Run or inspect the design workflow: forge design status|run|qa <project> [--model <m>] [--max-usd <n>]', run: (args) => cmdDesign(ROOT, args) },
  go: {
    summary: 'One prompt to a built site: forge go <project> "<what the website is for>" [--approve B1,B3] [--direction <id>] [--deep]',
    run: (args) => cmdGo(ROOT, args),
  },
  plan: { summary: 'Write the task contracts for the current phase: forge plan <project>', run: (args) => cmdPlan(ROOT, args) },
  check: { summary: 'Run the verify check of a planned task, in the project folder: forge check <research|content|assets>', run: (args) => cmdCheck(ROOT, args) },
  advance: { summary: 'Move to the next phase when its exit gate holds: forge advance <project> [--check]', run: (args) => cmdAdvance(ROOT, args) },
  preview: { summary: 'Serve the built site locally: forge preview <project> [--port <n>] [--once]', run: (args) => cmdPreview(ROOT, args) },
  deploy: { summary: 'Deploy with the vercel plugin: forge deploy <project> --preview | --production', run: (args) => cmdDeploy(ROOT, args) },
  report: { summary: 'Write reports/final-report.md from the ledger: forge report <project>', run: (args) => cmdReport(ROOT, args) },
  test: { summary: 'Run the test suite; --mock puts every plugin in mock mode: forge test [--mock]', run: (args) => cmdTest(ROOT, args) },
  demo: { summary: 'Replay the sample project to a local preview, with no model or paid API: forge demo [--no-serve]', run: (args) => cmdDemo(ROOT, args) },
  resume: { summary: 'Requeue tasks left running by an interruption: forge resume <project>', run: (args) => cmdResume(ROOT, args) },
  video: {
    summary: 'Generate video clips from text or an image, or a whole storyboard (free providers by default): forge video providers|generate|storyboard',
    run: (args) => cmdVideo(ROOT, args),
  },
  'scroll-video': {
    summary: 'Scroll video engine (APP-02 ScrollVideo): forge scroll-video layouts|probe|new|prompts|add-video|stills|frames|check (see docs/scroll-video/)',
    run: (args) => cmdScrollVideo(ROOT, args),
  },
  site: {
    summary: 'Write the starter site from the brief and tokens: forge site <project> [--build] (see docs/starter.md)',
    run: (args) => cmdSite(ROOT, args),
  },
};

// Planned commands and the milestone that delivers them (see the project plan).
const PLANNED = {
};

function printHelp() {
  console.log(`forge ${VERSION}: portable AI website production harness\n`);
  console.log('Usage: forge <command> [options]\n');
  console.log('Available now:');
  for (const [name, cmd] of Object.entries(COMMANDS)) console.log(`  ${name.padEnd(10)} ${cmd.summary}`);
  if (!Object.keys(PLANNED).length) return;
  console.log('\nPlanned (not built yet):');
  console.log(
    '  ' +
      Object.entries(PLANNED)
        .map(([name, m]) => `${name} (${m})`)
        .join(', '),
  );
}

export async function main(argv) {
  const [name = 'help', ...args] = argv;
  if (name === '--help' || name === '-h') return printHelp() ?? 0;
  if (name === '--version' || name === '-v') return COMMANDS.version.run() ?? 0;

  const cmd = COMMANDS[name];
  if (cmd) return (await cmd.run(args)) ?? 0;

  if (PLANNED[name]) {
    console.error(`forge ${name} is planned for milestone ${PLANNED[name]} and is not built yet.`);
    return 2;
  }
  console.error(`Unknown command "${name}". Run forge --help.`);
  return 2;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2))
    .then((code) => exitWhenDone(code))
    .catch((err) => {
      if (err instanceof ForgeError) {
        console.error(`${err.code}: ${err.message}`);
        if (err.hint) console.error(`  -> ${err.hint}`);
      } else {
        console.error(err);
      }
      exitWhenDone(1);
    });
}
