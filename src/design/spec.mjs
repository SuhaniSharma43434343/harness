import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { check } from '../core/schemas.mjs';
import { isClaim } from '../gates/claims.mjs';
import { ROOT } from '../core/workspace.mjs';
import { toMarkdown, pageFile } from '../site/content.mjs';
import { tokensFromDirection } from '../site/tokens.mjs';
import { atmosphereProblems } from '../site/atmosphere.mjs';
import { brandProblems, designSystemStyleProblems, moodboardProblems, storyboardProblems, VISUAL_FILES } from './visual.mjs';
import { errorRuleProblems } from './error-checks.mjs';

// The design specification: the files that must exist, complete and consistent, before anyone
// writes site code. Each stage has one check that returns a list of problems in plain words. The
// schema covers shape; these checks cover what a schema cannot: real content, cross-file
// references, one approach followed as a whole, and generic output.

const read = (dir, file) => {
  const path = join(dir, file);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
};

export const FILES = {
  positioning: 'research/positioning.json',
  crux: 'research/crux.json',
  decision: 'design/approach-decision.json',
  directions: 'design/directions.json',
  direction: 'design/direction.json',
  designSystem: 'design/design-system.json',
  sectionPlan: 'design/section-plan.json',
  motionPlan: 'design/motion-plan.json',
  assetPlan: 'design/asset-plan.json',
  copy: 'content/copy.json',
  review: 'design/review.json',
  brief: 'intake/brief.json',
  sources: 'research/sources.json',
  truthDoc: 'research/truth-doc.md',
  workflow: 'design/reference/workflow.json',
  mediaPrompts: 'design/media-prompts.json',
  mediaReview: 'design/media-review.json',
  approachChoice: 'design/approach-choice.json',
  moodboard: VISUAL_FILES.moodboard,
  findings: VISUAL_FILES.findings,
  brandIdentity: VISUAL_FILES.brandIdentity,
  storyboard: VISUAL_FILES.storyboard,
};

// The workflow version a project was planned under. The planner writes design/reference/workflow.json
// when it plans research, so a project started before a rule existed keeps the rules it was built
// with: readiness() re-runs every check before the build, and a new rule must not fail old work.
// Workflow 3 adds the visual direction before the build: reference findings and a moodboard, the brand
// identity and its visual style, and a storyboard of every section.
export const WORKFLOW_VERSION = 3;
export function workflowVersion(dir) {
  const w = read(dir, FILES.workflow);
  return Number.isInteger(w?.version) ? w.version : 1;
}

export function loadMethodology(id) {
  return JSON.parse(readFileSync(join(ROOT, 'registry', 'methodologies', `${id}.json`), 'utf8'));
}

export const loadMethodologies = () =>
  readdirSync(join(ROOT, 'registry', 'methodologies'))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(ROOT, 'registry', 'methodologies', f), 'utf8')));

// Loads one file for a check: returns [data, problems], where a missing or invalid file is a problem.
function load(dir, key, schema) {
  const file = FILES[key];
  const data = read(dir, file);
  if (data === null) return [null, [`${file} is missing`]];
  if (data === undefined) return [null, [`${file} is not valid JSON`]];
  if (!schema) return [data, []];
  const r = check(schema, data);
  return [r.valid ? data : null, r.errors.map((e) => `${file}: ${e}`)];
}

// The phrases that mark copy as machine filler. Matching whole sentences would miss most of it,
// so this lists the stock openings and buzzwords a human editor would strike.
const GENERIC_COPY = [
  /\bunlock (your|the)\b/i,
  /\belevate your\b/i,
  /\bseamless(ly)?\b/i,
  /\bin today'?s\b/i,
  /\bwe are passionate\b/i,
  /\bwelcome to\b/i,
  /\bone-stop\b/i,
  /\bcutting[- ]edge\b/i,
  /\bworld[- ]class\b/i,
  /\bnext[- ]level\b/i,
  /\btailored solutions?\b/i,
  /\byour trusted partner\b/i,
  /\bgame[- ]chang/i,
  /\bwhy choose us\b/i,
  /\bour services\b$/i,
  /\babout us\b$/i,
  /\bget started today\b/i,
  /\blorem ipsum\b/i,
  /\[(insert|add|your)[^\]]*\]/i,
  /\b(todo|tbd|placeholder|coming soon)\b/i,
];
// Section headlines that only label the section and say nothing.
const LABEL_HEADLINE = /^(services|our services|about|about us|features|our work|projects|gallery|testimonials|reviews|faq|faqs|contact|contact us|hero|why us|why choose us|how it works|get in touch)$/i;

const CARD_PATTERNS = /card|grid|tile/;
// The asset id for a chosen model or video, the same everywhere (see mediaAcceptance in the planner).
const mediaId = (kind, id) => `${kind}-${String(id).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
// Words that say a composition breaks its own grid, and the centred-hero layout that does not.
const BROKEN_GRID = /overlap|bleed|break|oversiz|asymmetr|off-?set|stagger|crop|off-?grid|sticky|pinned|straddl|spill|layer|rotated|diagonal|full-?bleed/i;
const CENTRED_HERO = /^\s*(a\s+)?(centred|centered)\b|\bcentred (headline|text|stack)|\bcentered (headline|text|stack)/i;
const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean).length;

// The operational-fact patterns a section plan may not invent: clock times, am/pm hours, prices
// and durations. Deliberately narrower than the claims gate, so layout numbers (a 3:2 crop,
// 8.5rem, 6% grain, 16:9) never match.
const OPERATIONAL = [
  /\b\d{1,2}:[0-5]\d(?:\s*(?:am|pm))?\b/gi,
  /(?<![:\d])\b\d{1,2}\s*(?:am|pm)\b/gi,
  /(?:₹|\brs\.?\s?)\s?\d(?:[\d,.]*\d)?/gi,
  /\b\d[\d,.]*\s*(?:minutes?|mins?|hours?|days?|weeks?|months?|years?)\b/gi,
];
export function operationalClaims(section) {
  const text = [section.purpose, section.composition, section.hierarchy].join(' ');
  const hits = [];
  for (const re of OPERATIONAL) for (const m of text.matchAll(re)) hits.push(m[0].trim());
  return [...new Set(hits)];
}

// contentRuleProblems(copy, rules) => problems. The brief's content rules on the copy: "never"
// text must not appear on the pages named, "always" text must. A page's text is its own copy plus
// what every page shows (the nav and footer). "*" means every page. Case and spacing are ignored.
const flat = (x) => (typeof x === 'string' ? [x] : Array.isArray(x) ? x.flatMap(flat) : x && typeof x === 'object' ? Object.values(x).flatMap(flat) : []);
const squash = (t) => String(t).toLowerCase().replace(/\s+/g, ' ').trim();
export function contentRuleProblems(copy, rules) {
  const problems = [];
  const shared = squash([...flat(copy.nav ?? []), ...flat(copy.footer ?? {})].join(' \n '));
  const pageText = new Map(copy.pages.map((p) => [p.slug, squash([p.title, p.description, p.cta?.label, ...p.sections.flatMap(copyStrings)].filter(Boolean).join(' \n '))]));
  for (const r of rules) {
    const want = squash(r.text);
    const slugs = r.pages.includes('*') ? [...pageText.keys()] : r.pages;
    for (const slug of slugs) {
      if (!pageText.has(slug)) {
        problems.push(`intake/brief.json: a content rule names ${slug}, which has no copy`);
        continue;
      }
      const here = pageText.get(slug).includes(want) || shared.includes(want);
      if (r.rule === 'never' && here) problems.push(`${slug}: "${r.text}" must never appear on this page (a content rule in the brief), but the copy has it`);
      if (r.rule === 'always' && !here) problems.push(`${slug}: "${r.text}" must appear on this page (a content rule in the brief)`);
    }
  }
  return problems;
}

export function copyStrings(section) {
  const out = [];
  for (const key of ['eyebrow', 'headline', 'subheadline', 'note']) if (section[key]) out.push(section[key]);
  for (const b of section.body ?? []) out.push(b);
  for (const it of section.items ?? []) out.push(...[it.title, it.text, it.meta].filter(Boolean));
  if (section.cta?.label) out.push(section.cta.label);
  return out;
}

const normaliseText = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
const pascal = (id) => id.replace(/(^|-)([a-z0-9])/g, (_, __, c) => c.toUpperCase());
export const sectionUse = (approach, id) => `${approach}/${pascal(id)}`;
export const pagesOf = (plan) => plan?.pages ?? [];
export const sectionsOf = (plan) => pagesOf(plan).flatMap((p) => p.sections.map((s) => ({ ...s, slug: p.slug })));

// The five content buckets. Every fact is traceable, and a bucket with nothing in it says what is
// missing as a question for the client, so a later stage never fills the gap by inventing.
export const CRUX_BUCKETS = { about: 'About', whatWeDo: 'What We Do', ourWork: 'Our Work', resourceHub: 'Resource Hub', reachUs: 'Reach Us' };
function cruxProblems(dir) {
  const [crux, problems] = load(dir, 'crux', 'crux');
  if (!crux) return problems;
  const sources = new Set((read(dir, 'research/sources.json')?.sources ?? []).map((x) => x.id));
  for (const [key, label] of Object.entries(CRUX_BUCKETS)) {
    const b = crux.buckets[key];
    if (!b.items.length && !b.gaps.length) problems.push(`research/crux.json: ${label} is empty; list its facts, or say what is missing as a question for the client`);
    for (const it of b.items) {
      if (it.source !== 'assumption' && !sources.has(it.source)) problems.push(`research/crux.json: ${label} "${it.text.slice(0, 50)}" cites ${it.source}, which is not in research/sources.json`);
    }
  }
  return problems;
}

// The Truth Doc (workflow 2): what only this business can claim, what it is and is not, who it
// serves, and the questions buyers ask before they buy. Everything is sourced or stated as a gap,
// so no later stage can invent a profile, an offer or a claim.
export const BIG_FIVE = { pricing: 'pricing and costs', problems: 'problems and risks', comparisons: 'comparisons', reviews: 'reviews', best: 'best-in-class guides' };
function truthProblems(dir, p) {
  const problems = [];
  const sources = new Set((read(dir, FILES.sources)?.sources ?? []).map((x) => x.id));
  const cite = (where, source) => {
    if (source && source !== 'assumption' && !sources.has(source)) problems.push(`${where} cites ${source}, which is not in research/sources.json`);
  };
  if (!p.onliness) problems.push('research/positioning.json: give the onliness statement (the one thing only this business can claim) with its source, or a gap saying what to ask the client');
  else cite('research/positioning.json: the onliness statement', p.onliness.source);
  if (!p.boundaries?.whatItIs?.length) problems.push('research/positioning.json: say what the product or service is (boundaries.whatItIs), each line with its source');
  if (!p.boundaries?.whatItIsNot?.length) problems.push('research/positioning.json: say what it is not (boundaries.whatItIsNot), so no page promises what the business does not do');
  for (const b of [...(p.boundaries?.whatItIs ?? []), ...(p.boundaries?.whatItIsNot ?? [])]) cite(`research/positioning.json: "${b.text.slice(0, 50)}"`, b.source);
  const brief = read(dir, FILES.brief);
  const personas = new Set((p.personas ?? []).map((x) => x.segment.trim().toLowerCase()));
  for (const a of brief?.audience ?? []) {
    if (!personas.has(a.segment.trim().toLowerCase())) problems.push(`research/positioning.json: no persona for "${a.segment}"; give its wants, needs and desired action`);
  }
  for (const x of p.personas ?? []) cite(`research/positioning.json: the persona "${x.segment}"`, x.source);
  for (const c of p.competitors) if (!c.learn && !c.avoid) problems.push(`research/positioning.json: say what to learn from ${c.name}, or what to avoid`);
  const crux = read(dir, FILES.crux);
  const questions = crux?.buyerQuestions ?? [];
  for (const [key, label] of Object.entries(BIG_FIVE)) {
    if (!questions.some((q) => q.category === key)) problems.push(`research/crux.json: no buyer question about ${label}; add the real questions buyers ask, or one with a gap for the client`);
  }
  for (const q of questions) cite(`research/crux.json: the question "${q.question.slice(0, 50)}"`, q.source);
  return problems;
}

// The visitor journey on a page: awareness, interest, desire, action. A stage may only step back after
// an action (a mid-page call to action starts the next loop), and a page that has a journey ends on an
// action. Sections marked "none" are utility (legal text) and sit outside it.
const FUNNEL = ['awareness', 'interest', 'desire', 'action'];
export function funnelProblems(page) {
  const problems = [];
  const missing = page.sections.filter((s) => !s.funnel).map((s) => s.id);
  if (missing.length) return [`${page.slug}: give every section a funnel stage (awareness, interest, desire, action, or none): ${missing.join(', ')}`];
  const staged = page.sections.filter((s) => s.funnel !== 'none');
  if (!staged.length) return problems;
  let top = -1;
  let prev = null;
  for (const s of staged) {
    const r = FUNNEL.indexOf(s.funnel);
    if (r < top && prev !== 'action') problems.push(`${s.id}: "${s.funnel}" comes after "${FUNNEL[top]}" on ${page.slug}; the journey only steps back after a call to action`);
    top = prev === 'action' ? r : Math.max(top, r);
    prev = s.funnel;
  }
  if (staged.at(-1).funnel !== 'action') problems.push(`${page.slug}: the page ends on "${staged.at(-1).funnel}"; end its journey on an action`);
  if (page.slug === '/' && staged[0].funnel !== 'awareness') problems.push(`/: the home page opens on "${staged[0].funnel}"; open with awareness, the hook`);
  return problems;
}

// Workflow 2, visual style first: the identity locked at B2 and the built components that follow it.
// The cliches below are the ones that make a site look machine-made: a purple gradient, glass and
// soft shadows as the whole language, buttons and a navigation bar no one designed.
const hue = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return null;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (!d) return { h: 0, s: 0 };
  const sat = d / (1 - Math.abs(max + min - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: sat };
};
const purple = (hex) => {
  const c = hue(hex);
  return Boolean(c && c.s > 0.35 && c.h >= 250 && c.h <= 300);
};
const DEFAULT_BUTTON = /^(a\s+)?(standard|default|simple|basic|plain|rounded|square|pill)(\s+(rectangle|rectangular|buttons?|shape))?\.?$/i;
function identityProblems(d) {
  if (!d.identity) return ['design/direction.json: lock the identity before B2 in "identity": how the logo sits, the navigation bar\'s own style, the buttons, and the one signature move'];
  const problems = [];
  for (const [key, label] of [['logo', 'how the logo or mark is integrated'], ['navigation', 'the navigation bar\'s own style'], ['buttons', 'the button style and its states'], ['signature', 'the signature move']]) {
    if (words(d.identity[key]) < 8) problems.push(`design/direction.json: identity.${key} must describe ${label} in a full sentence`);
  }
  return problems;
}
function componentProblems(s) {
  if (!s.components) return ['design/design-system.json: define the navigation bar and the buttons in "components", following the B2 identity'];
  const problems = [];
  const { navigation: nav, buttons } = s.components;
  if (words(nav.style) < 6) problems.push('design/design-system.json: components.navigation.style must say what makes this navigation bar this brand\'s, not a row of links');
  if (DEFAULT_BUTTON.test(buttons.shape.trim()) || words(buttons.shape) < 5) problems.push('design/design-system.json: components.buttons.shape is a default; say what makes the buttons this brand\'s');
  const colours = [s.color.primary, s.color.secondary, s.color.accent].filter(Boolean);
  const language = JSON.stringify([s.visualLanguage, s.surfaces, s.color.usage]).toLowerCase();
  if (colours.some(purple) && /gradient/.test(language)) problems.push('design/design-system.json: a purple-violet gradient is the most common machine-made look; pick colours and a treatment from this business');
  return problems;
}

// Workflow 2, the six-step page hierarchy. A primary page runs all six steps in order; a supporting
// page never steps back; every section names the crux bucket its facts come from and its media.
export const HIERARCHY = { 1: 'what it is and is not', 2: 'wants and needs', 3: 'the risk or cost of not acting', 4: 'advantages', 5: 'why better than others', 6: 'deep decision FAQs' };
const DECORATION = /\b(orbs?|blobs?|floating (shapes|spheres|bubbles|particles|objects)|decorative 3d|random 3d)\b/i;
const MEDIA_KINDS = { photo: ['photo'], video: ['video', 'frames'], 'custom-authored': ['svg', 'illustration', 'css-art', 'shader', 'frames'] };
// assets: the asset plan's assets, or null before the asset plan is written (it is planned after the
// section plan, so the media kinds are checked once it exists: at the review and before the build).
export function hierarchyProblems(plan, { crux, assets = [] } = {}) {
  const problems = [];
  const kinds = new Map((assets ?? []).map((a) => [a.id, a.kind]));
  const empty = new Set(Object.entries(crux?.buckets ?? {}).filter(([, b]) => !b.items.length).map(([k]) => k));
  for (const page of pagesOf(plan)) {
    if (!page.flow) problems.push(`${page.slug}: give the page a flow: primary (runs the six steps), supporting or utility`);
    else if (page.slug === '/' && page.flow !== 'primary') problems.push('/: the home page is a primary page; it runs the six-step hierarchy');
    for (const s of page.sections) {
      const missing = ['contentBucket', 'hierarchyStep', 'media'].filter((k) => s[k] === undefined);
      if (missing.length) problems.push(`${s.id}: name its ${missing.join(', ')}`);
      if (s.contentBucket && empty.has(s.contentBucket) && s.hierarchyStep !== 'none' && !/\bgap\b/i.test(s.purpose)) problems.push(`${s.id}: the ${s.contentBucket} bucket has no facts in research/crux.json; plan around its gap (say so in the purpose) instead of a section that would need invented content`);
      if (DECORATION.test(`${s.composition} ${s.background} ${s.purpose}`)) problems.push(`${s.id}: floating orbs, blobs and random 3D are decoration with no job; give the section a visual that says something about the business`);
      const want = MEDIA_KINDS[s.media];
      if (want && assets !== null && !s.assets.some((id) => want.includes(kinds.get(id)))) problems.push(`${s.id}: its media is ${s.media}, so it needs an asset of kind ${want.join(' or ')} in design/asset-plan.json`);
    }
    const steps = page.sections.map((s) => s.hierarchyStep).filter((x) => Number.isInteger(x));
    if (page.flow === 'primary' || page.flow === 'supporting') {
      const back = steps.findIndex((x, i) => i > 0 && x < steps[i - 1]);
      if (back > 0) problems.push(`${page.slug}: step ${steps[back]} (${HIERARCHY[steps[back]]}) comes after step ${steps[back - 1]} (${HIERARCHY[steps[back - 1]]}); the hierarchy only moves forward`);
    }
    if (page.flow === 'primary') {
      const absent = Object.keys(HIERARCHY).map(Number).filter((n) => !steps.includes(n));
      if (absent.length) problems.push(`${page.slug}: a primary page runs all six steps; it is missing ${absent.map((n) => `${n} (${HIERARCHY[n]})`).join(', ')}`);
    }
  }
  return problems;
}

// Step 6 is a deep FAQ: real decision questions (compatibility, price, edge cases), answered in full,
// ending on the call to action. Three one-line answers are not a decision FAQ.
function deepFaqProblems(c, plan) {
  const problems = [];
  const deep = new Set(sectionsOf(plan).filter((s) => s.hierarchyStep === 6).map((s) => s.id));
  for (const page of c.pages) {
    for (const s of page.sections) {
      if (!deep.has(s.id)) continue;
      const items = s.items ?? [];
      if (items.length < 5) problems.push(`${s.id}: a deep decision FAQ answers at least five real buyer questions; it has ${items.length}`);
      const thin = items.filter((it) => words(it.text) < 25);
      if (thin.length) problems.push(`${s.id}: answer each question in full (25 words or more); too short: ${thin.map((it) => `"${it.title.slice(0, 40)}"`).join(', ')}`);
      if (!s.cta?.label) problems.push(`${s.id}: the deep FAQ leads straight into the call to action; give it one`);
    }
  }
  return problems;
}

// Workflow 2, Track 4B: the photos and videos. Every photo or video asset a section uses gets a
// prompt locked to the B2 direction; every file on hand is looked at, and a video by its poster or an
// extracted frame, never the video file. A rejected file sends the asset plan back.
const IMAGE = /\.(jpe?g|png|webp|avif|gif)$/i;
const VISUAL_KINDS = new Set(['photo', 'video', 'frames']);
function mediaPromptProblems(dir) {
  const [m, problems] = load(dir, 'mediaPrompts', 'mediaPrompts');
  if (!m) return problems;
  const plan = read(dir, FILES.sectionPlan);
  const assets = new Map((read(dir, FILES.assetPlan)?.assets ?? []).map((a) => [a.id, a]));
  if (words(m.styleLock) < 12) problems.push('design/media-prompts.json: the styleLock must state the B2 look every prompt shares: palette, light, lens, grain and mood');
  for (const s of sectionsOf(plan)) {
    if (s.media !== 'photo' && s.media !== 'video') continue;
    // The client's own photos and videos exist already: there is nothing to generate, so no prompt.
    for (const id of s.assets.filter((x) => ['photo', 'video'].includes(assets.get(x)?.kind) && !['client', 'generated'].includes(assets.get(x)?.source))) {
      const p = m.prompts.find((x) => x.asset === id && x.section === s.id);
      if (!p) problems.push(`design/media-prompts.json: ${s.id} needs a prompt for ${id}`);
      else if (p.format !== assets.get(id).kind) problems.push(`design/media-prompts.json: the prompt for ${id} is a ${p.format}, but the asset is a ${assets.get(id).kind}`);
    }
  }
  for (const p of m.prompts) {
    if (words(p.prompt) < 25) problems.push(`design/media-prompts.json: the prompt for ${p.asset} is too thin to make a believable image; describe the subject, place, light and composition (25 words or more)`);
    if (words(p.negative) < 4) problems.push(`design/media-prompts.json: the prompt for ${p.asset} needs a negative prompt: AI artefacts, warped hands or text, plastic skin, off-brand colours`);
    if (DECORATION.test(p.prompt) || /\bpurple|violet\b/i.test(p.prompt)) problems.push(`design/media-prompts.json: the prompt for ${p.asset} asks for decoration or a stock look (orbs, blobs, purple light); describe the real business instead`);
  }
  return problems;
}
function mediaReviewProblems(dir) {
  const [r, problems] = load(dir, 'mediaReview', 'mediaReview');
  if (!r) return problems;
  const assets = (read(dir, FILES.assetPlan)?.assets ?? []).filter((a) => VISUAL_KINDS.has(a.kind) && a.source !== 'authored');
  for (const a of assets) {
    const item = r.items.find((x) => x.asset === a.id);
    if (!item) {
      problems.push(`design/media-review.json: ${a.id} was not looked at`);
      continue;
    }
    if (!IMAGE.test(item.inspected)) problems.push(`design/media-review.json: ${a.id} was judged from ${item.inspected}; open an image (for a video, its poster or an extracted frame), never the video file`);
    else if (!existsSync(join(dir, item.inspected))) problems.push(`design/media-review.json: ${item.inspected}, inspected for ${a.id}, does not exist`);
    if (item.verdict === 'reject' && !item.issues.length) problems.push(`design/media-review.json: say why ${a.id} was rejected`);
  }
  return problems;
}
// The rejected files, as findings against the asset plan.
export function mediaRejections(dir) {
  return (read(dir, FILES.mediaReview)?.items ?? []).filter((x) => x.verdict === 'reject').map((x) => `media rejected: ${x.asset} (${x.inspected}): ${x.issues.join('; ')}. Choose another file, an authored visual, or a new generated one from design/media-prompts.json`);
}

// Workflow 2, the anti-slop gate before development: the copy has a voice, and the Design Manager
// answers the five litmus questions. A failing answer cannot sit with a "ready" verdict.
const VOICELESS = [/^(unlock|elevate|discover|transform|empower|experience|explore)\b/i, /^welcome to\b/i, /\b(seamless(ly)?|next[- ]level|cutting[- ]edge|world[- ]class|state[- ]of[- ]the[- ]art|revolutioni[sz]e|game[- ]chang\w*|unparalleled)\b/i, /\byour (journey|one-stop)\b/i];
function voiceProblems(c) {
  const problems = [];
  const sections = c.pages.flatMap((p) => p.sections);
  for (const s of sections) if (VOICELESS.some((re) => re.test(s.headline ?? ''))) problems.push(`${s.id}: "${s.headline}" has no marketing voice; say something only this business would say`);
  const stacked = sections.filter((s) => s.eyebrow && s.subheadline && (s.body ?? []).length);
  if (sections.length >= 5 && stacked.length / sections.length >= 0.6) problems.push(`content/copy.json: ${stacked.length} of ${sections.length} sections repeat the same eyebrow, headline, subheadline and body stack; vary how sections speak`);
  return problems;
}
const LITMUS_FAILS = { couldBeAnyCompany: 'yes', worksWithoutDecoration: 'no', everySectionHasAReason: 'no', claimsRealAndSourced: 'no', rhythmAndPointOfView: 'no', artDirected: 'no' };
function litmusProblems(r) {
  if (!r.litmus) return ['design/review.json: answer the six litmus questions in "litmus": could this belong to any company, does the structure stand with the effects off, does every section have a reason, are all claims real and sourced, does the page have rhythm and a point of view, is it art-directed from one concept'];
  if (!r.litmus.artDirected) return ['design/review.json: answer the sixth litmus question, "artDirected": do depth, light, imagery and motion all come from one concept?'];
  const failing = Object.entries(LITMUS_FAILS).filter(([k, bad]) => r.litmus[k].answer === bad).map(([k]) => k);
  if (failing.length && r.verdict === 'ready') return [`design/review.json: the litmus fails (${failing.join(', ')}), so the verdict must be "changes", with a blocking finding for each`];
  return [];
}

// Workflow 2, art direction: the pattern and technique library the plan chooses from
// (registry/craft/, copied to design/reference/craft/ for the agents).
let library;
export function craftLibrary() {
  if (!library) {
    const load = (f) => JSON.parse(readFileSync(join(ROOT, 'registry', 'craft', f), 'utf8'));
    library = { patterns: load('patterns.json').patterns, techniques: load('techniques.json').techniques };
  }
  return library;
}
const patternIds = (category) => new Set(craftLibrary().patterns.filter((x) => !category || x.category === category).map((x) => x.id));
const techniqueIds = () => new Set(craftLibrary().techniques.map((x) => x.id));
// The two heroes every generated site already has.
export const BANNED_HEROES = new Set(['split-headline-photo', 'centred-over-photo']);

// The hero archetypes of the other projects in this workspace, newest first.
function recentHeroes(dir, n = 3) {
  const ws = dirname(dir);
  if (!existsSync(ws)) return [];
  return readdirSync(ws, { withFileTypes: true })
    .filter((e) => e.isDirectory() && join(ws, e.name) !== dir)
    .map((e) => join(ws, e.name, FILES.direction))
    .filter((f) => existsSync(f))
    .map((f) => ({ f, at: statSync(f).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .map(({ f }) => { try { return JSON.parse(readFileSync(f, 'utf8')).artDirection?.hero?.archetype; } catch { return undefined; } })
    .filter(Boolean)
    .slice(0, n);
}

function artDirectionProblems(d, dir) {
  const a = d.artDirection;
  const where = 'design/direction.json: artDirection';
  if (!a) return [`${where} is missing: decide the visual concept, storytelling, typography, layout, hero, navigation, footer, transitions, image treatment, gallery, background, shader and 3D, icons and micro-interactions before B2`];
  const problems = [];
  for (const k of ['visualConcept', 'storytelling', 'typography', 'layout', 'transitions', 'imageTreatment', 'gallery', 'icons']) {
    if (words(a[k]) < 8) problems.push(`${where}.${k} must be decided in a full sentence, specific to this brand`);
  }
  for (const [k, cat] of [['hero', 'hero'], ['navigation', 'navigation'], ['footer', 'footer']]) {
    const x = a[k];
    if (x.archetype === 'custom' ? words(x.reason) < 6 : !patternIds(cat).has(x.archetype)) problems.push(`${where}.${k}: "${x.archetype}" is not a ${cat} archetype in design/reference/craft/patterns.json; choose one, or use "custom" with a reason`);
    if (words(x.description) < 10) problems.push(`${where}.${k}.description must say what it looks like: placement, scale, layering`);
  }
  if (BANNED_HEROES.has(a.hero.archetype)) problems.push(`${where}.hero: "${a.hero.archetype}" is the hero every generated site already has; choose a composition for this brand`);
  const recent = recentHeroes(dir);
  if (recent.includes(a.hero.archetype) && words(a.hero.reason) < 6) problems.push(`${where}.hero: "${a.hero.archetype}" was the hero of a recent project in this workspace; choose another, or give a reason it fits this brand`);
  for (const k of ['shader', 'threeD']) {
    const e = a[k];
    if (words(e.why) < 5) problems.push(`${where}.${k}: say why it is or is not used`);
    if (e.use && (!techniqueIds().has(e.technique) || words(e.fallback) < 4 || words(e.where) < 3)) problems.push(`${where}.${k}: when it is used, name a technique from design/reference/craft/techniques.json, where it goes, and its fallback`);
    else if (e.use) {
      const t = craftLibrary().techniques.find((x) => x.id === e.technique);
      const approaches = [d.primaryApproach, ...(d.combination ?? []).map((c) => c.approach)];
      if (t.inStarter === false) problems.push(`${where}.${k}: ${t.name} needs a React integration this starter does not have; ${t.fallback}`);
      else if (!t.approaches.some((x) => approaches.includes(x))) problems.push(`${where}.${k}: ${t.name} belongs to ${t.approaches.join(' or ')}, not ${approaches.join(' + ')}; choose a technique this approach allows, or use: false`);
    }
  }
  if (words(a.background.effect) < 5) problems.push(`${where}.background.effect must say what the background does`);
  return problems;
}

// Workflow 2, how each section looks: every section has a visual composition, neighbours differ, the
// hero and the chrome follow the art direction, and card grids stay rare.
const CARD_ARCHETYPE = /bento|cards?(-|$)|tiles?$|-grid$/;
function visualProblems(plan, direction) {
  const problems = [];
  const art = direction?.artDirection;
  const known = patternIds();
  for (const page of pagesOf(plan)) {
    let prev = null;
    let cards = 0;
    for (const sec of page.sections) {
      if (!sec.visual) {
        if (sec.hierarchyStep !== 'none') problems.push(`${sec.id}: describe how it looks in "visual": archetype, focal point, layers, image treatment, interaction, entrance and phone composition`);
        prev = null;
        continue;
      }
      const v = sec.visual;
      if (v.archetype !== 'custom' && !known.has(v.archetype)) problems.push(`${sec.id}: visual.archetype "${v.archetype}" is not in design/reference/craft/patterns.json; choose one, or use "custom"`);
      if (prev && v.archetype === prev && v.archetype !== 'custom') problems.push(`${sec.id}: the same archetype ("${v.archetype}") as the section before it; neighbouring sections need different compositions`);
      if (CARD_ARCHETYPE.test(v.archetype)) cards++;
      for (const k of ['focalPoint', 'imageTreatment', 'interaction', 'transitionIn', 'mobileComposition']) if (words(v[k]) < 4) problems.push(`${sec.id}: visual.${k} must say what the visitor sees`);
      prev = v.archetype;
    }
    if (cards > 1) problems.push(`${page.slug}: ${cards} sections use a card or grid archetype; at most one per page`);
  }
  const hero = pagesOf(plan).find((p) => p.slug === '/')?.sections?.[0];
  if (art && hero?.visual && hero.visual.archetype !== art.hero.archetype) problems.push(`${hero.id}: the hero's archetype is "${hero.visual.archetype}", but the art direction chose "${art.hero.archetype}"`);
  if (!plan.chrome) problems.push('design/section-plan.json: plan the navigation and footer in "chrome", with their archetype, composition, phone layout and behaviour');
  else if (art) {
    for (const k of ['navigation', 'footer']) if (plan.chrome[k].archetype !== art[k].archetype) problems.push(`design/section-plan.json: chrome.${k} is "${plan.chrome[k].archetype}", but the art direction chose "${art[k].archetype}"`);
  }
  return problems;
}

// Workflow 2, the anti-wireframe rule: every core section of a primary or supporting page has a visual
// anchor, a photo or video, an authored visual (a product mockup, terminal, browser frame, diagram,
// illustration) or a tool the visitor uses. A section of text alone is a wireframe. Only the step 6
// decision FAQ and utility sections may be text. The hero never sits on a flat void.
const FLAT_BACK = /^\s*(none|nothing|flat|plain|solid|the page background|page background|blank|empty)\b/i;
export function anchorProblems(plan) {
  const problems = [];
  for (const page of pagesOf(plan)) {
    if (!['primary', 'supporting'].includes(page.flow)) continue;
    for (const s of page.sections) {
      if (s.media !== 'none' || s.hierarchyStep === 'none' || s.hierarchyStep === 6) continue;
      problems.push(`${s.id}: a core section with media "none" is a wireframe. Give it a visual anchor: a photo or video, an authored visual ("custom-authored": a product mockup, terminal, browser frame, diagram, illustration) or a tool the visitor uses ("x-factor-tool"), and list its asset`);
    }
    const hero = page.flow === 'primary' ? page.sections[0] : null;
    if (hero?.visual && FLAT_BACK.test(hero.visual.layers?.back ?? '')) problems.push(`${hero.id}: the hero's back layer is "${hero.visual.layers.back}"; a first screen never sits on a flat void. Give it light, a gradient, texture or an image from the art direction`);
  }
  return problems;
}

// Workflow 2, the techniques a motion plan names: known, and within the approach's script budget.
function techniqueProblems(m, direction) {
  const problems = [];
  const all = new Map(craftLibrary().techniques.map((t) => [t.id, t]));
  const used = [...new Set(m.motions.map((x) => x.technique).filter(Boolean))];
  for (const id of used) if (!all.has(id)) problems.push(`design/motion-plan.json: technique "${id}" is not in design/reference/craft/techniques.json`);
  if (direction) {
    // Every site is built on APP-01, whose budget is the base; each other approach adds its allowance.
    const approaches = ['APP-01', ...new Set([direction.primaryApproach, ...(direction.combination ?? []).map((c) => c.approach)].filter((x) => x !== 'APP-01'))];
    const budget = approaches.reduce((sum, id) => {
      try {
        const b = JSON.parse(readFileSync(join(ROOT, 'registry', 'approaches', `${id}.json`), 'utf8')).budget ?? {};
        return sum + (b.jsKbGzip ?? 0) + (b.extraJsKbGzip ?? 0);
      } catch { return sum; }
    }, 0);
    const cost = used.reduce((sum, id) => sum + (all.get(id)?.jsKb ?? 0), 0);
    if (cost > budget) problems.push(`design/motion-plan.json: the techniques cost about ${cost} KB of script (${used.join(', ')}), over the ${budget} KB this approach allows; drop one or use a lighter one`);
  }
  return problems;
}

export const CHECKS = {
  research(dir) {
    const [p, problems] = load(dir, 'positioning', 'positioning');
    if (!p) return problems;
    if (p.differentiators.length < 2) problems.push('research/positioning.json: name at least two real differentiators');
    if (!p.researchLimits) {
      if (p.references.length < 3) problems.push('research/positioning.json: list at least three design references with URLs, or say in researchLimits why that was not possible');
      if (p.competitors.length < 2) problems.push('research/positioning.json: list at least two competitors, or say in researchLimits why that was not possible');
    }
    for (const r of p.references) if (!/^https?:\/\//.test(r.url)) problems.push(`research/positioning.json: reference "${r.name}" needs a full URL`);
    if (GENERIC_COPY.some((g) => g.test(p.positioning))) problems.push('research/positioning.json: the positioning uses stock phrases; say what is actually different about this business');
    problems.push(...cruxProblems(dir));
    if (workflowVersion(dir) >= 2) problems.push(...truthProblems(dir, p));
    return problems;
  },

  direction(dir) {
    const [d, problems] = load(dir, 'direction', 'designDirection');
    if (!d) return problems;
    const [decision] = load(dir, 'decision');
    const selected = new Set((decision?.decisions ?? []).filter((x) => x.selected).map((x) => x.approach));
    if (!decision) problems.push('design/approach-decision.json is missing');
    else if (!selected.has(d.primaryApproach)) problems.push(`${d.primaryApproach} is not selected for this brief; choose from ${[...selected].join(', ')}`);
    const method = loadMethodology(d.primaryApproach);
    const rejected = new Set(d.rejected.map((r) => r.approach));
    const combined = new Set(d.combination.map((c) => c.approach));
    for (const m of loadMethodologies()) {
      if (m.id !== d.primaryApproach && !rejected.has(m.id) && !combined.has(m.id)) problems.push(`design/direction.json: say why ${m.id} was rejected, so all 8 approaches are analysed`);
    }
    for (const c of d.combination) {
      if (!method.compatibleWith.some((x) => x.approach === c.approach)) problems.push(`design/direction.json: ${d.primaryApproach} does not combine with ${c.approach} (see registry/methodologies/${d.primaryApproach}.json)`);
      if (decision && !selected.has(c.approach)) problems.push(`design/direction.json: ${c.approach} is not selected for this brief, so it cannot be combined`);
    }
    if (d.interpretation.philosophy.trim() === method.philosophy.trim()) problems.push('design/direction.json: the philosophy repeats the methodology word for word; interpret it for this business');
    if (words(d.concept) < 8) problems.push('design/direction.json: the concept must be a real idea in a full sentence');
    if (workflowVersion(dir) >= 2) problems.push(...identityProblems(d), ...artDirectionProblems(d, dir));
    const chosen = read(dir, FILES.approachChoice)?.approach;
    if (chosen && d.primaryApproach !== chosen) problems.push(`design/direction.json: the operator chose ${chosen} at the approach pause; the primary approach must be ${chosen}, not ${d.primaryApproach}`);
    return problems;
  },

  'design-system'(dir) {
    const [s, problems] = load(dir, 'designSystem', 'designSystem');
    if (!s) return problems;
    const decision = read(dir, FILES.directions);
    const chosen = decision?.status === 'chosen' ? decision.directions.find((x) => x.id === decision.chosen) : null;
    if (!chosen) return [...problems, 'design/directions.json has no chosen direction (B2)'];
    const tokens = tokensFromDirection(chosen);
    const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
    for (const [role, token] of [['primary', 'primary'], ['accent', 'accent'], ['background', 'bg'], ['surface', 'surface'], ['text', 'fg'], ['muted', 'muted']]) {
      if (!same(s.color[role], tokens.color[token])) problems.push(`design/design-system.json: color.${role} must be the B2 token ${tokens.color[token]}, not ${s.color[role]}`);
    }
    // The face is the name the text starts with ("Inter (OFL-1.1, ...) set at 700"), so a text that names
    // another family and only mentions the B2 one ("Barlow Condensed ... replaces Inter") is refused.
    const face = (text) => String(text).split(/[(,;:]| - | set | at /)[0].trim().toLowerCase();
    if (face(s.typography.display) !== tokens.font.display.family.toLowerCase()) problems.push(`design/design-system.json: the display face must be the B2 choice, ${tokens.font.display.family}, named first (it names "${face(s.typography.display)}")`);
    if (face(s.typography.body) !== tokens.font.body.family.toLowerCase()) problems.push(`design/design-system.json: the body face must be the B2 choice, ${tokens.font.body.family}, named first (it names "${face(s.typography.body)}")`);
    if (s.visualLanguage.length < 3) problems.push('design/design-system.json: describe at least three rules of the visual language');
    if (same(s.responsive.desktop, s.responsive.mobile)) problems.push('design/design-system.json: mobile rules must differ from desktop rules');
    if (workflowVersion(dir) >= 2) {
      problems.push(...componentProblems(s));
      problems.push(...atmosphereProblems(s.atmosphere, [...Object.values(tokens.color), s.color.secondary].filter(Boolean)));
    }
    if (workflowVersion(dir) >= 3) problems.push(...designSystemStyleProblems(dir, s), ...errorRuleProblems(dir, 'design-system'));
    // Workflow 3, from the owner's review: no empty bands. The largest step of the spacing scale is at
    // most 128px, so no section can be padded into a blank screen.
    if (workflowVersion(dir) >= 3) {
      const px = (v) => { const m = /^(\d+(?:\.\d+)?)(px|rem)$/.exec(String(v).trim()); return m ? Number(m[1]) * (m[2] === 'rem' ? 16 : 1) : null; };
      const big = (s.spacing?.scale ?? []).map(px).filter((n) => n !== null && n > 128);
      if (big.length) problems.push(`design/design-system.json: spacing steps of ${big.join(', ')}px leave empty bands between sections; keep the scale at 128px or under`);
    }
    return problems;
  },

  'section-plan'(dir) {
    const [plan, problems] = load(dir, 'sectionPlan', 'sectionPlan');
    if (!plan) return problems;
    const [brief] = load(dir, 'brief');
    const [direction] = load(dir, 'direction', 'designDirection');
    const [motion] = load(dir, 'motionPlan');
    const [assets] = load(dir, 'assetPlan');
    // Operational specifics in a plan (clock times, prices, durations) end up on the page, so they
    // are claims and need a registered source like any other. Layout numbers (3:2 crops, rem sizes,
    // percentages) are not matched. This is the write-time firewall for the invented-times class.
    const registered = (read(dir, 'content/claims.json')?.claims ?? []).map((x) => normaliseText(x.text));
    const coveredClaim = (said) => registered.some((r) => said.includes(r) || r.includes(said));
    const method = direction ? loadMethodology(direction.primaryApproach) : null;
    const slugs = new Set(pagesOf(plan).map((p) => p.slug));
    for (const p of brief?.pages ?? []) if (!slugs.has(p.slug)) problems.push(`design/section-plan.json: page ${p.slug} has no sections`);
    // A made-up page would be published. The header and footer belong to the design system.
    for (const slug of slugs) if (brief && !brief.pages.some((p) => p.slug === slug)) problems.push(`design/section-plan.json: ${slug} is not a page in the brief; only plan the brief's pages`);
    const seen = new Set();
    for (const page of pagesOf(plan)) {
      let run = 0;
      let last = null;
      for (const s of page.sections) {
        if (seen.has(s.id)) problems.push(`design/section-plan.json: section id ${s.id} is used twice; ids are unique across the site`);
        seen.add(s.id);
        if (method && !method.layout.patterns.includes(s.pattern) && !(s.patternReason?.length > 20)) problems.push(`${s.id}: pattern "${s.pattern}" is not part of ${method.id} (${method.layout.patterns.join(', ')}); use one of those or give a patternReason`);
        if (words(s.composition) < 12) problems.push(`${s.id}: composition is too vague; give the exact layout (columns, placement, overlap, scale)`);
        if (words(s.hierarchy) < 5) problems.push(`${s.id}: hierarchy is too vague; say what is seen first, second and third`);
        if (s.responsive.mobile.trim() === s.responsive.desktop.trim()) problems.push(`${s.id}: mobile behaviour must differ from desktop`);
        for (const hit of operationalClaims(s)) {
          if (!coveredClaim(normaliseText(hit))) problems.push(`${s.id}: "${hit.slice(0, 60)}" states an operational fact (a time, price or duration) with no matching row in content/claims.json; use only facts from the client notes, with a claim row`);
        }
        if (s.transition && words(s.transition.toNext) < 3) problems.push(`${s.id}: transition.toNext must say how this section hands over to the next`);
        run = s.pattern === last ? run + 1 : 1;
        last = s.pattern;
        if (run === 3) problems.push(`${page.slug}: three sections in a row use "${s.pattern}"; vary the rhythm`);
        for (const a of s.assets) if (assets && !assets.assets?.some((x) => x.id === a)) problems.push(`${s.id}: asset "${a}" is not in design/asset-plan.json`);
        for (const m of s.motion) if (motion && !motion.motions?.some((x) => x.id === m)) problems.push(`${s.id}: motion "${m}" is not in design/motion-plan.json`);
      }
      if (!page.sections.some((s) => s.assets.length)) problems.push(`${page.slug}: no section has a visual asset`);
      problems.push(...funnelProblems(page));
    }
    // The business exists to make one action happen. If the home hero does not carry it, the site
    // is a pretty brochure, so this is checked before anything is built.
    const biz = brief?.business;
    if (biz?.primaryConversion) {
      const home = pagesOf(plan).find((p) => p.slug === '/');
      const heroText = (home?.sections ?? []).slice(0, 2).map((s) => [s.purpose, s.composition, s.hierarchy].join(' ')).join(' ').toLowerCase();
      if (home && !heroText.includes(biz.primaryConversion.label.toLowerCase())) {
        problems.push(`design/section-plan.json: the home hero must carry the primary action "${biz.primaryConversion.label}", the one thing this business exists to make happen; say where the button sits in the first section's composition and hierarchy`);
      }
      for (const s of biz.secondaryConversions ?? []) {
        if (s.hero && home && !heroText.includes(s.label.toLowerCase())) {
          problems.push(`design/section-plan.json: the home hero must also carry "${s.label}" beside the primary action; place it in the first section`);
        }
      }
    }
    const all = sectionsOf(plan);
    const cards = all.filter((s) => CARD_PATTERNS.test(s.pattern)).length;
    if (all.length && cards / all.length > 0.25) problems.push(`design/section-plan.json: ${cards} of ${all.length} sections are card or grid layouts; at most a quarter may be`);
    if (new Set(all.map((s) => s.pattern)).size < Math.min(4, all.length)) problems.push('design/section-plan.json: use at least four different layout patterns across the site');
    // Craft: a site that wins awards breaks its own grid, and a real business site is not a brochure.
    // Utility sections (funnel "none": legal text) are set plainly, so they do not count here.
    const designed = all.filter((s) => s.funnel !== 'none');
    if (designed.length >= 6) {
      const broken = designed.filter((s) => BROKEN_GRID.test(s.composition)).length;
      if (broken < Math.ceil(designed.length / 3)) problems.push(`design/section-plan.json: only ${broken} of ${designed.length} sections break the grid; say in the composition what overlaps, bleeds off the edge, is offset or is cropped, in at least a third of them`);
    }
    const homePlan = pagesOf(plan).find((p) => p.slug === '/');
    const minHome = brief?.tier === 'S' ? 5 : 7;
    if (brief && homePlan && homePlan.sections.length < minHome) problems.push(`design/section-plan.json: the home page has ${homePlan.sections.length} sections; a ${brief.tier ?? 'M'} site needs at least ${minHome}, so it tells the whole story`);
    const minInner = brief?.tier === 'S' ? 3 : 4;
    // A utility page (every section funnel "none", such as privacy or terms) is as long as its text needs.
    const utility = (page) => page.sections.length > 0 && page.sections.every((s) => s.funnel === 'none');
    for (const page of pagesOf(plan)) if (brief && page.slug !== '/' && !utility(page) && page.sections.length < minInner) problems.push(`design/section-plan.json: ${page.slug} has ${page.sections.length} sections; an inner page needs at least ${minInner}`);
    // The media the operator chose must be placed where the media step said, and a 3D object never in the hero.
    const t3 = brief?.media?.threeD;
    const vd = brief?.media?.video;
    const spots = (id) => pagesOf(plan).flatMap((p) => p.sections.map((s, i) => ({ s, i, slug: p.slug }))).filter((x) => x.s.assets.includes(id));
    if (t3?.decision === 'chosen') {
      const id = mediaId('model', t3.id);
      const hits = spots(id);
      if (!hits.length) problems.push(`design/section-plan.json: the operator chose the 3D object "${t3.title}", so one section must list the asset "${id}"`);
      else if (hits.every((h) => h.slug === '/' && h.i === 0)) problems.push(`design/section-plan.json: the 3D object "${id}" is in the home hero; move it below the hero so it never competes with the main action`);
    }
    if (vd?.decision === 'chosen') {
      const id = mediaId('video', vd.id);
      const hits = spots(id);
      if (!hits.length) problems.push(`design/section-plan.json: the operator supplied a video, so one section must list the asset "${id}"`);
      else if (vd.role === 'hero-loop' && !hits.some((h) => h.slug === '/' && h.i === 0)) problems.push(`design/section-plan.json: the video "${id}" is a hero loop and belongs in the first section of the home page`);
      else if (vd.role === 'scroll-scrub' && hits.some((h) => h.slug === '/' && h.i === 0)) problems.push(`design/section-plan.json: the scroll video "${id}" pins the page while it plays, so it never opens the home page; place it after the first section`);
      else if (vd.role === 'story-clip' && hits.every((h) => h.i === 0)) problems.push(`design/section-plan.json: the video "${id}" is a tap-to-play story clip; it must not sit in a page's first section`);
    }
    const heroSection = homePlan?.sections?.[0];
    if (heroSection && CENTRED_HERO.test(heroSection.composition) && !BROKEN_GRID.test(heroSection.composition)) problems.push('design/section-plan.json: the home hero is a centred layout with nothing overlapping or bleeding; give it scale contrast and one element that breaks the grid');
    if (workflowVersion(dir) >= 2) problems.push(...hierarchyProblems(plan, { crux: read(dir, FILES.crux), assets: assets ? assets.assets ?? [] : null }), ...visualProblems(plan, direction), ...anchorProblems(plan));
    if (workflowVersion(dir) >= 3) problems.push(...errorRuleProblems(dir, 'section-plan'));
    return problems;
  },

  'motion-plan'(dir) {
    const [m, problems] = load(dir, 'motionPlan', 'motionPlan');
    if (!m) return problems;
    const [direction] = load(dir, 'direction', 'designDirection');
    const [plan] = load(dir, 'sectionPlan');
    const kinds = new Set(m.motions.map((x) => x.kind));
    if (!kinds.has('hover')) problems.push('design/motion-plan.json: define at least one hover interaction');
    if (direction) {
      const method = loadMethodology(direction.primaryApproach);
      if (method.signals.required.includes('pinned') && !kinds.has('pin')) problems.push(`design/motion-plan.json: ${method.id} needs at least one pinned scene (kind "pin")`);
      if (method.signals.forbidden.includes('pinned') && !direction.combination.length && kinds.has('pin')) problems.push(`design/motion-plan.json: ${method.id} does not pin sections; its scrolling is: ${method.scrolling}`);
    }
    const used = new Set(sectionsOf(plan).flatMap((s) => s.motion));
    if (plan) for (const x of m.motions) if (!used.has(x.id)) problems.push(`design/motion-plan.json: motion ${x.id} is not used by any section`);
    if (m.motions.length < 5) problems.push(`design/motion-plan.json: ${m.motions.length} motions; define at least 5, with a signature moment`);
    if (kinds.size < 3) problems.push('design/motion-plan.json: use at least three kinds of motion (scroll, pin, hover, micro, transition, ambient), not one effect everywhere');
    if (!kinds.has('scroll') && !kinds.has('pin')) problems.push('design/motion-plan.json: define at least one scroll-linked motion (kind "scroll" or "pin")');
    for (const x of m.motions) if (words(x.purpose) < 4) problems.push(`design/motion-plan.json: motion ${x.id} needs a purpose: what does it make clearer?`);
    if (workflowVersion(dir) >= 2) problems.push(...techniqueProblems(m, direction));
    if (workflowVersion(dir) >= 3) problems.push(...errorRuleProblems(dir, 'motion-plan'));
    return problems;
  },

  'asset-plan'(dir) {
    const [a, problems] = load(dir, 'assetPlan', 'assetPlan');
    if (!a) return problems;
    const [plan] = load(dir, 'sectionPlan');
    const [brief] = load(dir, 'brief');
    const t3 = brief?.media?.threeD;
    const vd = brief?.media?.video;
    if (t3?.decision === 'chosen' && !a.assets.some((x) => x.id === mediaId('model', t3.id))) problems.push(`design/asset-plan.json: the chosen 3D object needs the asset "${mediaId('model', t3.id)}" (kind 3d, file ${t3.file})`);
    if (vd?.decision === 'chosen' && !a.assets.some((x) => x.id === mediaId('video', vd.id))) problems.push(`design/asset-plan.json: the supplied video needs the asset "${mediaId('video', vd.id)}" (kind video, file ${vd.mp4})`);
    const used = new Set(sectionsOf(plan).flatMap((s) => s.assets));
    if (plan) for (const x of a.assets) if (!used.has(x.id)) problems.push(`design/asset-plan.json: asset ${x.id} is not used by any section`);
    if (workflowVersion(dir) >= 2) {
      for (const x of a.assets) if (x.kind === 'photo' && words(x.treatment) < 3) problems.push(`design/asset-plan.json: photo ${x.id} needs a "treatment" (duotone, mask, crop, frame, grain): a photo without a visual concept looks like stock`);
      for (const x of a.assets) if (x.kind === '3d' && !(t3?.decision === 'chosen' && x.id === mediaId('model', t3.id))) problems.push(`design/asset-plan.json: ${x.id} is a 3D asset the operator did not choose; 3D appears only when the media step chose it`);
    }
    for (const x of a.assets) {
      if (x.source !== 'authored' && !x.licence) problems.push(`design/asset-plan.json: asset ${x.id} needs a licence`);
      if (x.source !== 'authored' && !x.file) problems.push(`design/asset-plan.json: asset ${x.id} needs a file path under assets/public/`);
      if (words(x.description) < 5) problems.push(`design/asset-plan.json: describe asset ${x.id} so someone could make or find it`);
    }
    if (workflowVersion(dir) >= 3) problems.push(...errorRuleProblems(dir, 'asset-plan'));
    return problems;
  },

  'asset-files'(dir) {
    const [a, problems] = load(dir, 'assetPlan', 'assetPlan');
    if (!a) return problems;
    for (const x of a.assets) {
      if (x.source === 'authored') continue;
      if (!x.file || !existsSync(join(dir, 'assets', 'public', x.file))) problems.push(`asset ${x.id}: assets/public/${x.file ?? '(no file)'} is missing; the operator must supply it, or the plan must change`);
    }
    return problems;
  },

  copy(dir) {
    const [c, problems] = load(dir, 'copy', 'siteCopy');
    if (!c) return problems;
    const [plan] = load(dir, 'sectionPlan');
    const [brief] = load(dir, 'brief');
    const planned = new Map(sectionsOf(plan).map((s) => [s.id, s]));
    const written = new Map(c.pages.flatMap((p) => p.sections.map((s) => [s.id, { ...s, slug: p.slug }])));
    for (const id of planned.keys()) if (!written.has(id)) problems.push(`content/copy.json: section ${id} has no copy`);
    for (const id of written.keys()) if (plan && !planned.has(id)) problems.push(`content/copy.json: section ${id} is not in the section plan`);
    const biz = brief?.business;
    if (biz?.primaryConversion) {
      const hero = c.pages.find((p) => p.slug === '/')?.sections?.[0];
      if (hero && !JSON.stringify(hero).toLowerCase().includes(biz.primaryConversion.label.toLowerCase())) {
        problems.push(`content/copy.json: the home hero (${hero.id}) must offer the primary action "${biz.primaryConversion.label}" as its call to action`);
      }
    }
    const headlines = new Map();
    let total = 0;
    for (const s of written.values()) {
      const text = copyStrings(s);
      total += text.join(' ').split(/\s+/).length;
      if (LABEL_HEADLINE.test(s.headline.trim())) problems.push(`${s.id}: the headline "${s.headline}" only labels the section; write what it means for this client`);
      const key = s.headline.trim().toLowerCase();
      if (headlines.has(key)) problems.push(`${s.id}: the headline repeats ${headlines.get(key)}`);
      headlines.set(key, s.id);
      for (const t of text) {
        const hit = GENERIC_COPY.find((g) => g.test(t));
        if (hit) problems.push(`${s.id}: stock phrase in "${t.slice(0, 70)}"`);
      }
      if (text.length < 2) problems.push(`${s.id}: a headline alone is not enough; add supporting copy`);
    }
    const openings = new Map();
    for (const s of written.values()) {
      const open = s.headline.trim().toLowerCase().split(/\s+/).slice(0, 2).join(' ');
      openings.set(open, (openings.get(open) ?? 0) + 1);
    }
    for (const [open, n] of openings) if (n >= 3 && written.size >= 5) problems.push(`content/copy.json: ${n} headlines start with "${open}"; vary them`);
    const pages = c.pages.length || 1;
    if (total / pages < 80) problems.push(`content/copy.json: about ${Math.round(total / pages)} words a page is too thin`);
    // Every checkable claim is registered with a real source, before anything is built. The claims
    // gate applies the same rule to the built pages.
    const claims = read(dir, 'content/claims.json');
    const sources = new Set((read(dir, 'research/sources.json')?.sources ?? []).map((x) => x.id));
    const registered = (claims?.claims ?? []).map((x) => normaliseText(x.text));
    for (const x of claims?.claims ?? []) if (!sources.has(x.source)) problems.push(`content/claims.json: "${String(x.text).slice(0, 60)}" cites ${x.source}, which is not in research/sources.json`);
    for (const s of written.values()) {
      for (const t of copyStrings(s)) {
        if (!isClaim(t)) continue;
        const said = normaliseText(t);
        if (!registered.some((r) => said.includes(r) || r.includes(said))) problems.push(`${s.id}: "${t.slice(0, 70)}" makes a claim that is not in content/claims.json with a source`);
      }
    }
    const name = brief?.client?.name;
    if (name && !JSON.stringify(c).includes(name)) problems.push(`content/copy.json: never names ${name}`);
    for (const p of brief?.pages ?? []) if (!c.pages.some((x) => x.slug === p.slug)) problems.push(`content/copy.json: page ${p.slug} is missing`);
    problems.push(...contentRuleProblems(c, brief?.contentRules ?? []));
    if (workflowVersion(dir) >= 2 && plan) problems.push(...deepFaqProblems(c, plan), ...voiceProblems(c));
    // Workflow 3, from the owner's review: a small label over every heading is a machine-made tell.
    if (workflowVersion(dir) >= 3) for (const p of c.pages) {
      const n = p.sections.filter((s) => String(s.eyebrow ?? '').trim()).length;
      if (n > 1) problems.push(`content/copy.json: ${p.slug} has ${n} eyebrows; keep at most one on a page (none is fine): let the headlines speak`);
    }
    return problems;
  },

  review(dir) {
    const [r, problems] = load(dir, 'review', 'designReview');
    if (!r) return problems;
    const blocking = r.findings.filter((f) => f.severity === 'blocking');
    if (r.verdict === 'ready' && blocking.length) problems.push('design/review.json: the verdict is ready, but there are blocking findings');
    if (workflowVersion(dir) >= 2) problems.push(...litmusProblems(r));
    return problems;
  },

  // Workflow 2 only: an older project has neither file and is not asked for them.
  'media-prompts'(dir) {
    return workflowVersion(dir) >= 2 ? mediaPromptProblems(dir) : [];
  },

  'media-review'(dir) {
    return workflowVersion(dir) >= 2 ? mediaReviewProblems(dir) : [];
  },

  // Workflow 3 only: a project planned before them is not asked for these files.
  moodboard(dir) {
    return workflowVersion(dir) >= 3 ? moodboardProblems(dir) : [];
  },

  'brand-identity'(dir) {
    return workflowVersion(dir) >= 3 ? brandProblems(dir) : [];
  },

  storyboard(dir) {
    return workflowVersion(dir) >= 3 ? storyboardProblems(dir) : [];
  },
};

// An operator-queued rewrite (forge design retry <stage> --fresh, for a stage the project has not
// reached) is a problem in its own right: a stage whose file passes every check would otherwise never
// be rewritten. The operator's note is the problem text, so the fix carries it. It lasts while the
// stage is still marked stale; the fix that takes the stale mark (a rewrite) clears it.
export function queuedRewrite(dir, stageId) {
  const file = join(dir, 'design', 'reference', 'stale.json');
  if (!existsSync(file)) return [];
  const s = JSON.parse(readFileSync(file, 'utf8'));
  const note = s.queued?.[stageId];
  return note && (s.stages ?? []).includes(stageId) ? [`The operator queued a rewrite of this stage: ${note}`] : [];
}
for (const [id, fn] of Object.entries(CHECKS)) CHECKS[id] = (dir, ...rest) => [...fn(dir, ...rest), ...queuedRewrite(dir, id)];

// Stage order: where each stage's work is done, and the task that does it.
export const STAGES = [
  { id: 'research', phase: 'RESEARCH', task: 'research', agent: 'research-strategy', owns: ['research/**'], label: 'Research and positioning' },
  { id: 'moodboard', phase: 'RESEARCH', task: 'moodboard', agent: 'moodboard-specialist', owns: [VISUAL_FILES.findings, VISUAL_FILES.moodboard], label: 'Reference findings and moodboard' },
  { id: 'brand-identity', phase: 'APPROACH_SELECTION', task: 'brand-identity', agent: 'brand-designer', owns: [VISUAL_FILES.brandIdentity], label: 'Brand identity and visual style' },
  { id: 'direction', phase: 'APPROACH_SELECTION', task: 'direction', agent: 'design-manager', owns: ['design/direction.json', 'design/direction.md'], label: 'Design direction' },
  { id: 'design-system', phase: 'UX_DESIGN_SYSTEM', task: 'design-system', agent: 'creative-director', owns: ['design/design-system.json'], label: 'Design system' },
  { id: 'section-plan', phase: 'UX_DESIGN_SYSTEM', task: 'section-plan', agent: 'creative-director', owns: ['design/section-plan.json'], label: 'Section layouts and responsive behaviour' },
  { id: 'storyboard', phase: 'UX_DESIGN_SYSTEM', task: 'storyboard', agent: 'creative-director', owns: [VISUAL_FILES.storyboard], label: 'Storyboard of every section' },
  { id: 'motion-plan', phase: 'UX_DESIGN_SYSTEM', task: 'motion-plan', agent: 'creative-director', owns: ['design/motion-plan.json'], label: 'Animation and interaction' },
  { id: 'asset-plan', phase: 'UX_DESIGN_SYSTEM', task: 'asset-plan', agent: 'creative-director', owns: ['design/asset-plan.json'], label: 'Visual asset requirements' },
  { id: 'copy', phase: 'CONTENT', task: 'copy', agent: 'content-ux', owns: ['content/copy.json', 'content/claims.json'], label: 'Actual section content' },
  { id: 'media-prompts', phase: 'CONTENT', task: 'media-prompts', agent: 'asset-rights', owns: ['design/media-prompts.json'], label: 'Photo and video prompts' },
  { id: 'asset-files', phase: 'ASSETS_LICENSING', task: null, agent: 'asset-rights', owns: ['assets/register.json'], label: 'Asset files on hand' },
  { id: 'media-review', phase: 'ASSETS_LICENSING', task: 'media-review', agent: 'asset-rights', owns: ['design/media-review.json'], label: 'Photo and video quality check' },
];

export const stageById = (id) => STAGES.find((s) => s.id === id);

// A blocked stage task no longer counts once a later fix task for that stage has finished: the
// fix task did its work, and the stage's own check decides whether the result is good.
export function isSuperseded(task, tasks) {
  if (task.status === 'blocked' && task.blocked_reason?.startsWith('Superseded: ')) return true;
  const m = task.id.match(/^(.*?)(?:-fix-(\d+))?$/);
  const n = Number(m[2] ?? 0);
  return tasks.some((t) => {
    const f = t.id.match(/^(.*)-fix-(\d+)$/);
    return f && f[1] === m[1] && Number(f[2]) > n && t.status === 'done';
  });
}

// readiness(dir, { upTo }) => { ready, stages: [{ id, label, phase, ok, problems }] }
// The Design Manager's completeness check. upTo limits it to stages at or before a phase's work.
export function readiness(dir, { only } = {}) {
  const stages = STAGES.filter((s) => !only || only.includes(s.id)).map((s) => {
    const problems = CHECKS[s.id](dir);
    return { id: s.id, label: s.label, phase: s.phase, ok: problems.length === 0, problems };
  });
  return { ready: stages.every((s) => s.ok), stages };
}

// Turns content/copy.json into the locked page files the site and the content gates read: each
// planned section becomes a frontmatter entry naming its bespoke component, in the plan's order,
// and every string is repeated as a body block so the content-parity gate checks it is on the page.
export function writeLockedPages(dir) {
  const copy = read(dir, FILES.copy);
  const plan = read(dir, FILES.sectionPlan);
  const direction = read(dir, FILES.direction);
  if (!copy || !plan || !direction) return [];
  const files = [];
  // Only planned pages exist: a page dropped from the plan must not stay published.
  const pagesDir = join(dir, 'content', 'pages');
  const planned = new Set(plan.pages.map((p) => pageFile(p.slug)));
  if (existsSync(pagesDir)) for (const f of readdirSync(pagesDir)) if (f.endsWith('.md') && !planned.has(f)) rmSync(join(pagesDir, f));
  plan.pages.forEach((page, order) => {
    const written = copy.pages.find((p) => p.slug === page.slug);
    if (!written) return;
    const sections = page.sections.map((planned) => {
      const text = written.sections.find((s) => s.id === planned.id) ?? { id: planned.id };
      return { use: sectionUse(direction.primaryApproach, planned.id), ...text };
    });
    const body = sections.flatMap((s) => copyStrings(s)).join('\n\n');
    const file = join(dir, 'content', 'pages', pageFile(page.slug));
    mkdirSync(dirname(file), { recursive: true });
    const data = { title: written.title, description: written.description, order, status: 'locked', cta: written.cta, sections };
    writeFileSync(file, toMarkdown({ data, body: `${body}\n` }));
    files.push(file);
  });
  return files;
}
