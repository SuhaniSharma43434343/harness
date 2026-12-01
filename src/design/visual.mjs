import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { check } from '../core/schemas.mjs';
import { ROOT } from '../core/workspace.mjs';

// Workflow 3, visual direction before the build: reference intelligence (the libraries a brief needs,
// studied by the Moodboard Specialist), the brand identity and its visual style (one of 20, chosen by
// the Brand Designer), and the storyboard (the Creative Director's frame for every planned section).
// Each stage has a check that returns problems in plain words, like every other stage in spec.mjs.

export const VISUAL_FILES = {
  librarySelection: 'design/reference/library-selection.json',
  styleRanking: 'design/reference/style-ranking.json',
  findings: 'design/reference/findings.json',
  captures: 'design/reference/captures.json',
  moodboard: 'design/moodboard.json',
  brandIdentity: 'design/brand-identity.json',
  storyboard: 'design/storyboard.json',
};

const readRegistry = (...p) => JSON.parse(readFileSync(join(ROOT, 'registry', ...p), 'utf8'));
let libs;
let styles;
export const loadLibraries = () => (libs ??= readRegistry('references', 'libraries.json').libraries);
export const loadStyles = () => (styles ??= readRegistry('design', 'styles.json').styles);

const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean).length;
const read = (dir, file) => {
  const path = join(dir, file);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
};
function load(dir, file, schema) {
  const data = read(dir, file);
  if (data === null) return [null, [`${file} is missing`]];
  if (data === undefined) return [null, [`${file} is not valid JSON`]];
  const r = check(schema, data);
  return [r.valid ? data : null, r.errors.map((e) => `${file}: ${e}`)];
}

// The words a brief gives about the brand: industry, project type, tone, and what to avoid.
export function briefKeywords(brief) {
  const split = (s) => String(s ?? '').toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length > 2);
  return {
    want: new Set([...split(brief?.client?.industry), ...split(brief?.projectType), ...(brief?.brand?.tone ?? []).flatMap(split), ...(brief?.goals ?? []).flatMap((g) => split(typeof g === 'string' ? g : g?.text)).slice(0, 40)]),
    avoid: new Set((brief?.brand?.avoid ?? []).flatMap(split)),
  };
}

// The approaches a project may use: the operator's choice, else the approach decision's selection.
export function projectApproaches(dir) {
  const direction = read(dir, 'design/direction.json');
  if (direction?.primaryApproach) return [direction.primaryApproach, ...(direction.combination ?? []).map((c) => c.approach)];
  const choice = read(dir, 'design/approach-choice.json');
  if (choice?.approach) return [choice.approach];
  return (read(dir, 'design/approach-decision.json')?.decisions ?? []).filter((d) => d.selected).map((d) => d.approach);
}

// What the brief needs researched: always layout, navigation, footer and typography; motion from
// motion intensity 2; 3D when the operator chose a 3D object or a 3D approach is in play; shaders with APP-05.
export function neededCategories(brief, approaches = []) {
  const need = ['layout', 'navigation', 'footer', 'typography', 'colour'];
  const motion = brief?.brand?.motionIntensity ?? 1;
  if (motion >= 1) need.push('motion');
  if (brief?.media?.threeD?.decision === 'chosen' || approaches.some((a) => ['APP-03', 'APP-04', 'APP-07', 'APP-08'].includes(a))) need.push('3d');
  if (approaches.some((a) => ['APP-05', 'APP-07'].includes(a))) need.push('shader');
  if (['business', 'launch'].includes(brief?.projectType) || brief?.features?.length) need.push('component');
  return need;
}

// selectLibraries(brief, approaches) => { categories, libraries: [{ id, name, url, covers, reason, score }] }
// Picked by the brief, never at random: a library is kept when it covers a needed category, fits the
// approaches in play and the motion intensity, and scores by how many of the brief's words it matches.
export function selectLibraries(brief, approaches = []) {
  const categories = neededCategories(brief, approaches);
  const { want } = briefKeywords(brief);
  const motion = brief?.brand?.motionIntensity ?? 1;
  const picked = [];
  for (const lib of loadLibraries()) {
    const covers = lib.covers.filter((c) => categories.includes(c));
    if (!covers.length) continue;
    if (lib.minMotion && motion < lib.minMotion && !lib.always) continue;
    if (lib.needs && !categories.includes(lib.needs)) continue;
    const fits = !approaches.length || lib.approaches.some((a) => approaches.includes(a));
    if (!fits && !lib.always) continue;
    const tagHits = lib.tags.filter((t) => want.has(t));
    // A specialist library (3D, shaders) the brief needs comes first for that need.
    const score = covers.length * 2 + tagHits.length * 3 + (lib.always ? 2 : 0) + (fits && approaches.length ? 1 : 0) + (lib.needs ? 6 : 0);
    const reason = [
      `covers ${covers.join(', ')}`,
      tagHits.length ? `matches the brief's ${tagHits.join(', ')}` : null,
      lib.always ? 'a benchmark every project checks' : null,
      approaches.length && fits ? `fits ${lib.approaches.filter((a) => approaches.includes(a)).join(', ')}` : null,
    ].filter(Boolean).join('; ');
    picked.push({ id: lib.id, name: lib.name, url: lib.url, covers, reason, score, ...(lib.stack ? { stack: lib.stack } : {}), ...(lib.access ? { access: lib.access } : {}), ...(lib.caution ? { caution: lib.caution } : {}) });
  }
  picked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  // Every needed category keeps at least one library; past that, the best eight.
  const chosen = picked.slice(0, 8);
  for (const c of categories) if (!chosen.some((l) => l.covers.includes(c))) {
    const extra = picked.find((l) => l.covers.includes(c));
    if (extra) chosen.push(extra);
  }
  return { categories, libraries: chosen };
}

// rankStyles(brief) => [{ id, name, score, matched, clashes }]: the 20 styles ordered by brand match.
// A style whose "avoid" list meets the brief's industry or tone, or a style the brief's own avoid words
// name, sinks to the bottom.
export function rankStyles(brief, approaches = []) {
  const { want, avoid } = briefKeywords(brief);
  return loadStyles().map((s) => {
    const matched = s.suits.filter((t) => want.has(t));
    const clashes = [...s.avoid.filter((t) => want.has(t)), ...[...avoid].filter((a) => s.id.includes(a) || s.name.toLowerCase().includes(a))];
    const approachFit = !approaches.length || s.approaches.some((a) => approaches.includes(a));
    const score = matched.length * 3 - clashes.length * 5 + (approachFit ? 1 : -2);
    return { id: s.id, name: s.name, score, matched, clashes };
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

// Written when research is planned, and again when the approach is known, so the agents read the
// pick for this brief and the style ranking (the full libraries stay in the registry).
export function writeVisualReference(dir, brief) {
  const approaches = projectApproaches(dir);
  const out = (file, data) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), `${JSON.stringify(data, null, 2)}\n`);
  };
  // The pick is made once, when research is planned: the findings are held to it, so changing it later
  // (the approach becomes known) would fail findings that were right when they were made.
  if (!existsSync(join(dir, VISUAL_FILES.librarySelection))) out(VISUAL_FILES.librarySelection, { note: 'The reference libraries picked for this brief by src/design/visual.mjs selectLibraries. Study these; add a competitor or reference from research/positioning.json as library "positioning".', approaches, ...selectLibraries(brief, approaches) });
  out(VISUAL_FILES.styleRanking, { note: 'The 20 styles ranked for this brief (registry/design/styles.json). Choose from the top six, or give a reason specific to this brand.', styles: loadStyles(), ranking: rankStyles(brief, approaches) });
}

// --- Stage checks --------------------------------------------------------------------------------

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};

export function moodboardProblems(dir) {
  const problems = [];
  const [f, fp] = load(dir, VISUAL_FILES.findings, 'referenceFindings');
  const [m, mp] = load(dir, VISUAL_FILES.moodboard, 'moodboard');
  problems.push(...fp, ...mp);
  const selection = read(dir, VISUAL_FILES.librarySelection);
  const brief = read(dir, 'intake/brief.json');
  if (f) {
    const ids = new Set();
    const selected = new Map((selection?.libraries ?? []).map((l) => [l.id, l]));
    const positioning = read(dir, 'research/positioning.json');
    const known = new Set([...(positioning?.references ?? []), ...(positioning?.competitors ?? [])].map((r) => hostOf(r.url)).filter(Boolean));
    for (const x of f.findings) {
      if (ids.has(x.id)) problems.push(`${VISUAL_FILES.findings}: finding id ${x.id} is used twice`);
      ids.add(x.id);
      if (x.library === 'positioning') {
        if (!known.has(hostOf(x.url))) problems.push(`${VISUAL_FILES.findings}: ${x.id} is marked "positioning", but ${x.url} is not a reference or competitor in research/positioning.json`);
      } else if (!selected.has(x.library)) problems.push(`${VISUAL_FILES.findings}: ${x.id} comes from "${x.library}", which is not one of the libraries picked for this brief (${[...selected.keys()].join(', ')})`);
      else {
        const libHost = hostOf(selected.get(x.library).url);
        const host = hostOf(x.url);
        // A finding is either the library's own page or a site it showcases; a site it showcases
        // must say so in "via".
        if (host !== libHost && !x.via) problems.push(`${VISUAL_FILES.findings}: ${x.id} is on ${host}, not ${libHost}; when a library led you to a site, name the library page in "via"`);
      }
      if (words(x.observed) < 8) problems.push(`${VISUAL_FILES.findings}: ${x.id}.observed must say what was actually seen on the page, in a sentence`);
      if (words(x.howToBuild) < 8) problems.push(`${VISUAL_FILES.findings}: ${x.id}.howToBuild must say how to build it in this site's stack`);
    }
    if (f.findings.length < 8) problems.push(`${VISUAL_FILES.findings}: ${f.findings.length} findings; study the picked libraries until there are at least 8`);
    const studied = new Set(f.findings.map((x) => x.library));
    const skipped = new Set((f.limits ?? []).map((l) => l.library));
    for (const id of selected.keys()) if (!studied.has(id) && !skipped.has(id)) problems.push(`${VISUAL_FILES.findings}: nothing from ${id}, which was picked for this brief; study it or say in "limits" why it could not be`);
    const covered = new Set(f.findings.map((x) => x.category));
    for (const c of selection?.categories ?? neededCategories(brief)) if (!covered.has(c) && !(f.limits ?? []).some((l) => l.category === c)) problems.push(`${VISUAL_FILES.findings}: no finding for "${c}", which this brief needs; add one or say in "limits" why there is none`);
    if (m) {
      for (const r of m.references) if (!ids.has(r.finding)) problems.push(`${VISUAL_FILES.moodboard}: reference "${r.finding}" is not a finding in ${VISUAL_FILES.findings}`);
    }
  }
  if (m) {
    if (m.references.length < 5) problems.push(`${VISUAL_FILES.moodboard}: tie the board to at least 5 findings in "references"`);
    for (const k of ['concept', 'palette', 'typography', 'imagery', 'motion', 'layoutRhythm']) if (words(m[k]) < 8) problems.push(`${VISUAL_FILES.moodboard}: "${k}" must be decided in a full sentence, specific to this brand`);
    if (m.antiReferences.length < 2) problems.push(`${VISUAL_FILES.moodboard}: name at least 2 anti-references: what this site must not look like, and why`);
    if (m.storyArc.length < 3) problems.push(`${VISUAL_FILES.moodboard}: the story arc needs at least 3 beats, from arrival to action`);
  }
  return problems;
}

export function brandProblems(dir) {
  const [b, problems] = load(dir, VISUAL_FILES.brandIdentity, 'brandIdentity');
  if (!b) return problems;
  const brief = read(dir, 'intake/brief.json');
  const all = new Map(loadStyles().map((s) => [s.id, s]));
  const primary = all.get(b.style.primary);
  if (!primary) problems.push(`${VISUAL_FILES.brandIdentity}: style "${b.style.primary}" is not one of the 20 styles in registry/design/styles.json`);
  if (b.style.secondary && !all.has(b.style.secondary)) problems.push(`${VISUAL_FILES.brandIdentity}: secondary style "${b.style.secondary}" is not one of the 20 styles`);
  if (b.style.secondary === b.style.primary) problems.push(`${VISUAL_FILES.brandIdentity}: the secondary style repeats the primary; drop it or choose another`);
  if (primary && brief) {
    const ranking = rankStyles(brief, projectApproaches(dir));
    const place = ranking.findIndex((r) => r.id === primary.id);
    const row = ranking[place];
    if (row.clashes.length) problems.push(`${VISUAL_FILES.brandIdentity}: ${primary.name} clashes with this brief (${row.clashes.join(', ')}); choose a style that suits the brand`);
    else if (place >= 6 && words(b.style.why) < 15) problems.push(`${VISUAL_FILES.brandIdentity}: ${primary.name} ranks ${place + 1} of 20 for this brief; choose from the top six in ${VISUAL_FILES.styleRanking}, or say in style.why, in at least 15 words, what about this brand makes it right`);
  }
  if (words(b.style.why) < 8) problems.push(`${VISUAL_FILES.brandIdentity}: style.why must say why this style fits this brand`);
  if (b.personality.length < 3) problems.push(`${VISUAL_FILES.brandIdentity}: name at least 3 personality traits`);
  if (b.voice.neverSay.length < 3) problems.push(`${VISUAL_FILES.brandIdentity}: voice.neverSay needs at least 3 phrases the copy must not use`);
  for (const k of ['emotionalHook', 'colourStrategy', 'typePersonality']) if (words(b[k]) < 8) problems.push(`${VISUAL_FILES.brandIdentity}: "${k}" must be a full sentence specific to this brand`);
  return problems;
}

// The storyboard: one frame per planned section, in plan order, saying what the visitor sees.
const FRAME_MEDIA = {
  photo: ['photo'],
  video: ['video'],
  'custom-authored': ['svg', 'illustration', 'shader', '3d', 'spline', 'type'],
  'x-factor-tool': ['tool'],
  none: ['type'],
};
export function storyboardProblems(dir) {
  const [sb, problems] = load(dir, VISUAL_FILES.storyboard, 'storyboard');
  if (!sb) return problems;
  const plan = read(dir, 'design/section-plan.json');
  const brief = read(dir, 'intake/brief.json');
  const findings = new Set((read(dir, VISUAL_FILES.findings)?.findings ?? []).map((x) => x.id));
  const approaches = projectApproaches(dir);
  const threeD = brief?.media?.threeD?.decision === 'chosen' || approaches.some((a) => ['APP-03', 'APP-04', 'APP-07', 'APP-08'].includes(a));
  const shader = approaches.some((a) => ['APP-05', 'APP-07'].includes(a));
  const clientVideos = new Set((read(dir, 'design/asset-plan.json')?.assets ?? []).filter((a) => a.kind === 'video' && a.source === 'client').map((a) => a.id));
  let cited = 0;
  let frames = 0;
  for (const page of plan?.pages ?? []) {
    const board = sb.pages.find((p) => p.slug === page.slug);
    if (!board) {
      problems.push(`${VISUAL_FILES.storyboard}: page ${page.slug} has no frames`);
      continue;
    }
    const want = page.sections.map((s) => s.id);
    const got = board.frames.map((f) => f.section);
    if (want.join('|') !== got.join('|')) problems.push(`${VISUAL_FILES.storyboard}: ${page.slug} must have one frame per planned section, in plan order (${want.join(', ')}); it has ${got.join(', ') || 'none'}`);
    let prev = null;
    board.frames.forEach((f, i) => {
      frames++;
      const sec = page.sections.find((s) => s.id === f.section);
      if (sec?.media && !FRAME_MEDIA[sec.media]?.includes(f.media)) problems.push(`${f.section}: the frame shows "${f.media}", but the section plan's media is "${sec.media}"`);
      if (['3d', 'spline'].includes(f.media) && !threeD) problems.push(`${f.section}: a ${f.media} frame needs a 3D approach or a 3D object the operator chose; show it with a photo, video or authored visual instead`);
      if (f.media === 'shader' && !shader) problems.push(`${f.section}: a shader frame needs APP-05 or APP-07; use an authored SVG or CSS treatment instead`);
      for (const k of ['scene', 'focal', 'mediaBrief']) if (words(f[k]) < 6) problems.push(`${f.section}: "${k}" must say what the visitor sees, in a sentence`);
      if (i < board.frames.length - 1 && words(f.transitionToNext) < 3) problems.push(`${f.section}: transitionToNext must say how this frame hands over to the next`);
      if (prev && prev.trim().toLowerCase() === f.scene.trim().toLowerCase()) problems.push(`${f.section}: the same scene as the frame before it`);
      if (f.media === 'video') {
        const own = (sec?.assets ?? []).some((id) => clientVideos.has(id));
        if (!f.film && !own) problems.push(`${f.section}: a video frame needs a "film": 3 to 6 beats of one continuous take (what happens, the camera, the light) for the harness to generate, or a client video in its section's assets`);
        if (f.film) {
          const total = f.film.beats.reduce((s, b) => s + (b.durationS ?? 2), 0);
          if (total < 4 || total > 15) problems.push(`${f.section}: the film runs ${total} s; keep it between 4 and 15 s`);
          for (const [i, b] of f.film.beats.entries()) if (words(b.action) < 8) problems.push(`${f.section}: film beat ${i + 1} must say what visibly happens, with the camera and the light, in a sentence`);
          if (/\b(logo|brand name|our team|our chef|founder|client)\b/i.test(f.film.beats.map((b) => b.action).join(' '))) problems.push(`${f.section}: a generated film never shows real people, logos or the client's own work; describe the food, the setting and the hands, not who they belong to`);
        }
      }
      for (const r of f.references) if (!findings.has(r)) problems.push(`${f.section}: reference "${r}" is not a finding in ${VISUAL_FILES.findings}`);
      if (f.references.length) cited++;
      prev = f.scene;
    });
  }
  for (const p of sb.pages) if (plan && !plan.pages.some((x) => x.slug === p.slug)) problems.push(`${VISUAL_FILES.storyboard}: ${p.slug} is not a page in the section plan`);
  if (frames && cited < Math.ceil(frames / 2)) problems.push(`${VISUAL_FILES.storyboard}: only ${cited} of ${frames} frames cite a reference finding; at least half must say which finding they learn from`);
  return problems;
}

// --- The style, held to the atmosphere ------------------------------------------------------------

const px = (len) => {
  const m = /^(-?[\d.]+)(px|rem|em)?$/.exec(String(len ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * (m[2] === 'rem' || m[2] === 'em' ? 16 : 1);
};
// Splits a box-shadow list at the commas that are not inside a colour function.
const shadows = (s) => String(s ?? '').split(/,(?![^(]*\))/).map((x) => x.trim()).filter(Boolean);
export function elevationKind(shadow) {
  const list = shadows(shadow);
  if (!list.length || list.every((x) => /^none$/i.test(x))) return 'none';
  if (list.some((x) => /\binset\b/i.test(x))) return 'inset-dual';
  const offsets = list.map((x) => x.replace(/(rgba?|hsla?|oklch|color)\([^)]*\)|#[0-9a-f]{3,8}\b/gi, '').trim().split(/\s+/).map(px).filter((n) => n !== null));
  if (list.length >= 2 && offsets.some((o) => o[0] < 0 || o[1] < 0) && offsets.some((o) => o[0] > 0 || o[1] > 0)) return 'inset-dual';
  if (offsets.every((o) => o.length >= 3 && o[2] === 0 && (o[0] !== 0 || o[1] !== 0))) return 'hard-offset';
  return 'soft';
}

// styleProblems(atmosphere, styleId) => what the atmosphere is missing for the chosen style.
export function styleProblems(atmosphere, styleId) {
  const style = loadStyles().find((s) => s.id === styleId);
  if (!style || !atmosphere) return [];
  const r = style.requires;
  const where = `design/design-system.json: atmosphere does not build the ${style.name} style`;
  const problems = [];
  const md = px(atmosphere.radius?.md);
  if (r.radiusMin !== undefined && md !== null && md < r.radiusMin) problems.push(`${where}: radius.md is ${atmosphere.radius.md}; ${style.name} needs at least ${r.radiusMin}px`);
  if (r.radiusMax !== undefined && md !== null && md > r.radiusMax) problems.push(`${where}: radius.md is ${atmosphere.radius.md}; ${style.name} needs at most ${r.radiusMax}px`);
  if (r.elevation) {
    const kind = elevationKind(atmosphere.elevation?.mid);
    if (!r.elevation.includes(kind)) problems.push(`${where}: elevation.mid is a ${kind} shadow; ${style.name} needs ${r.elevation.join(' or ')} (${style.signature})`);
  }
  if (r.glassBlurMin !== undefined && (px(atmosphere.surfaces?.glass?.blur) ?? 0) < r.glassBlurMin) problems.push(`${where}: glass blur is ${atmosphere.surfaces?.glass?.blur}; ${style.name} needs at least ${r.glassBlurMin}px`);
  if (r.texture && !r.texture.includes(atmosphere.texture?.kind)) problems.push(`${where}: texture is "${atmosphere.texture?.kind}"; ${style.name} needs ${r.texture.join(' or ')}`);
  if (r.gradients && !(atmosphere.gradients ?? []).some((g) => r.gradients.includes(g.kind))) problems.push(`${where}: it needs a ${r.gradients.join(' or ')} gradient`);
  return problems;
}

// The design system names the brand identity's style, and its atmosphere builds it.
export function designSystemStyleProblems(dir, system) {
  const brand = read(dir, VISUAL_FILES.brandIdentity);
  if (!brand?.style?.primary) return [];
  const problems = [];
  if (system.style?.primary !== brand.style.primary) problems.push(`design/design-system.json: "style.primary" must be the brand identity's style, ${brand.style.primary} (it is ${system.style?.primary ?? 'missing'})`);
  problems.push(...styleProblems(system.atmosphere, brand.style.primary));
  return problems;
}
