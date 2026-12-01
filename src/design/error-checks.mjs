import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Remember My Error, made executable (workflow 3). The memory in memory/errors/<agent>.json is advice
// an agent reads; these are the rules from it that a check can decide, so the stage that breaks one is
// sent back before anything is built instead of relying on the agent remembering. Each rule names the
// memory lines it enforces (a pattern over the rule text), the stage that owns the file, and the check.

const read = (dir, file) => {
  const path = join(dir, file);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

const text = (...parts) => parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p ?? ''))).join(' ');

export const RULES = [
  // Already a check before workflow 3: the atmosphere refuses a navy-black ground lit with neon
  // (src/site/atmosphere.mjs atmosphereProblems), so the memory rule is listed as enforced by it.
  {
    id: 'no-navy-neon',
    stage: 'design-system',
    enforces: /navy|neon|glowing blue|typical AI website/i,
    why: 'a dark navy ground with a neon or electric-blue accent is the look of a typical AI-made site',
    enforcedBy: 'src/site/atmosphere.mjs atmosphereProblems',
    check: () => [],
  },
  {
    id: 'no-linear-fades',
    stage: 'motion-plan',
    enforces: /linear opacity|cross-?fades?/i,
    why: 'slow linear opacity cross-fades read as unfinished',
    check(dir) {
      const m = read(dir, 'design/motion-plan.json');
      return (m?.motions ?? [])
        .filter((x) => /\blinear\b/i.test(text(x.behaviour, x.easing, x.trigger)) && /\b(fade|opacity|cross-?fade|dissolve)/i.test(text(x.behaviour, x.kind)))
        .map((x) => `design/motion-plan.json: motion ${x.id} is a linear opacity fade; use an eased move, a mask or a scale change with a purpose`);
    },
  },
  {
    id: 'no-pill-tag-cards',
    stage: 'section-plan',
    enforces: /pill tags|HUD waveform|floating card boxes/i,
    why: 'floating card boxes with generic pill tags and fake HUD doodles are decoration without content',
    check(dir) {
      const plan = read(dir, 'design/section-plan.json');
      const out = [];
      for (const page of plan?.pages ?? []) {
        for (const s of page.sections) {
          const said = text(s.composition, s.visual?.layers, s.visual?.focalPoint, s.background);
          if (/\bpill (tags?|badges?|chips?)\b.{0,60}\bfloat|\bfloat\w*.{0,60}\bpill (tags?|badges?|chips?)\b/i.test(said) || /\b(fake|decorative)\s+(hud|waveform)/i.test(said) || /\bhud (doodles?|waveforms?)\b/i.test(said)) {
            out.push(`${s.id}: floating pill tags or HUD doodles are decoration without content; show the real thing (a photo, a product view, a number with its source)`);
          }
        }
      }
      return out;
    },
  },
  {
    id: 'no-cartoon-3d',
    stage: 'asset-plan',
    enforces: /low-poly|lathe|geometric shards|cartoon patterns/i,
    why: 'low-poly lathe shapes and falling geometric shards look like cartoons, not the product',
    check(dir) {
      const a = read(dir, 'design/asset-plan.json');
      return (a?.assets ?? [])
        .filter((x) => /\blow-?poly\b|\blathe\b|\bgeometric shards?\b|\bfalling (black )?triang/i.test(text(x.description, x.treatment)))
        .map((x) => `design/asset-plan.json: ${x.id} describes a low-poly, lathe or shard shape; use a real product model, a photo or an authored visual of the actual subject`);
    },
  },
];

// The executable rules for one stage's check.
export function errorRuleProblems(dir, stage) {
  return RULES.filter((r) => r.stage === stage).flatMap((r) => r.check(dir));
}

// Which remembered rules a check now enforces, for the operator: forge errors can show that a rule
// in memory is no longer only advice. memoryDir is the folder of <agent>.json files.
export function enforcedMemoryRules(memoryDir) {
  if (!existsSync(memoryDir)) return [];
  const out = [];
  for (const f of readdirSync(memoryDir).filter((x) => x.endsWith('.json'))) {
    let data;
    try {
      data = JSON.parse(readFileSync(join(memoryDir, f), 'utf8'));
    } catch {
      continue;
    }
    for (const rule of data.rules ?? []) {
      const by = RULES.filter((r) => r.enforces.test(rule.rule ?? ''));
      if (by.length) out.push({ agent: f.replace(/\.json$/, ''), rule: rule.rule, checks: by.map((r) => r.enforcedBy ?? `${r.stage}: ${r.id}`) });
    }
  }
  return out;
}
