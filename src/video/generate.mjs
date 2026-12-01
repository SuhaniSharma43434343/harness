import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import * as ledger from '../core/ledger.mjs';
import { PROVIDERS } from './providers.mjs';

// The Video Generation module: any stage or agent's tool can ask for a clip, from text or from an image,
// and gets back a status, the MP4's path and any error, never an exception it has to catch. A storyboard
// becomes separate scenes, each generated from the last frame of the one before (so they join without a
// jump), then one continuous MP4. Paid providers run only when the operator allowed them.
//
// generateVideo(request, ctx) => { status: 'done' | 'failed' | 'refused', file?, provider, model, mode,
//   durationS, width?, height?, seconds, error?, licence }
//   request: { prompt, negative?, image? (path), durationS = 4, aspectRatio = '16:9', resolution = '480p',
//     provider = 'ltx-space', out (path of the MP4 to write), seed? }
//   ctx: { allowPaid?, token? (HF_TOKEN), keys? { gemini }, fetchImpl?, project?, workspace? (for the ledger) }

export const DEFAULT_PROVIDER = 'ltx-space';
export const ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
export const RESOLUTIONS = ['360p', '480p', '720p', '1080p'];

function record(ctx, data) {
  if (!ctx.project) return;
  try {
    ledger.append(ctx.project, { actor: ctx.actor ?? 'cli', type: 'note', data: { event: 'video_generation', ...data } }, { workspace: ctx.workspace });
  } catch {
    // The ledger is a record, never a reason to lose a generated clip.
  }
}

export function checkRequest(req) {
  const p = PROVIDERS[req.provider ?? DEFAULT_PROVIDER];
  const problems = [];
  if (!p) return [`Unknown video provider "${req.provider}"; providers: ${Object.keys(PROVIDERS).join(', ')}`];
  if (!req.prompt || String(req.prompt).trim().split(/\s+/).length < 4) problems.push('Give a prompt of at least a few words: subject, action, camera, light');
  if (!req.out) problems.push('Say where to write the MP4 ("out")');
  if (req.image && !existsSync(req.image)) problems.push(`The start image ${req.image} does not exist`);
  if (!req.image && !p.modes.includes('text')) problems.push(`${p.name} needs a start image (image-to-video only)`);
  if (req.image && !p.modes.includes('image')) problems.push(`${p.name} does not take a start image`);
  if (req.aspectRatio && !ASPECTS.includes(req.aspectRatio)) problems.push(`Aspect ratio ${req.aspectRatio} is not one of ${ASPECTS.join(', ')}`);
  if (req.resolution && !RESOLUTIONS.includes(req.resolution)) problems.push(`Resolution ${req.resolution} is not one of ${RESOLUTIONS.join(', ')}`);
  return problems;
}

export async function generateVideo(request, ctx = {}) {
  const req = { durationS: 4, aspectRatio: '16:9', resolution: '480p', provider: DEFAULT_PROVIDER, ...request };
  const p = PROVIDERS[req.provider];
  const base = { provider: req.provider, model: p?.model, mode: req.image ? 'image-to-video' : 'text-to-video', licence: p?.licence };
  const problems = checkRequest(req);
  if (problems.length) return { status: 'refused', ...base, error: problems.join('; '), seconds: 0 };
  if (p.paid && !ctx.allowPaid) return { status: 'refused', ...base, error: `${p.name} is paid; it runs only when the operator allows paid video (--allow-paid)`, seconds: 0 };
  const durationS = Math.min(p.maxDurationS, Math.max(p.minDurationS, Number(req.durationS)));
  const t0 = Date.now();
  try {
    const out = await p.generate({ ...req, durationS }, ctx);
    mkdirSync(dirname(req.out), { recursive: true });
    writeFileSync(req.out, out.bytes);
    const result = { status: 'done', ...base, file: req.out, durationS, width: out.width, height: out.height, bytes: out.bytes.length, seconds: Math.round((Date.now() - t0) / 1000) };
    record(ctx, { ...result, file: ctx.projectDir ? relative(ctx.projectDir, req.out).split('\\').join('/') : req.out, prompt: req.prompt.slice(0, 160) });
    return result;
  } catch (err) {
    const result = { status: 'failed', ...base, durationS, error: String(err.message ?? err).slice(0, 400), seconds: Math.round((Date.now() - t0) / 1000) };
    record(ctx, { ...result, prompt: req.prompt.slice(0, 160) });
    return result;
  }
}

const ff = (args) => spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { encoding: 'utf8', windowsHide: true });

// The last frame of a clip, as the start image of the next scene.
export function lastFrame(clip, out) {
  const r = ff(['-sseof', '-0.1', '-i', clip, '-frames:v', '1', '-q:v', '2', out]);
  return r.status === 0 && existsSync(out) ? out : null;
}

// Joins scene clips into one MP4 at the first clip's size: no sound, a keyframe every 6 frames for
// scrubbing. Each scene after the first starts from the previous scene's last frame, so the joins are
// cuts only in name; a short crossfade hides what is left.
export function joinScenes(clips, out, { fps = 24, fade = 0.25 } = {}) {
  if (clips.length === 1) {
    const r = ff(['-i', clips[0], '-an', '-r', String(fps), '-c:v', 'libx264', '-crf', '20', '-g', '6', '-keyint_min', '6', '-sc_threshold', '0', '-bf', '0', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
    return r.status === 0 ? out : null;
  }
  const probe = (f) => Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout.trim());
  const inputs = clips.flatMap((c) => ['-i', c]);
  const first = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', clips[0]], { encoding: 'utf8' }).stdout.trim().split(',').map(Number);
  const norm = clips.map((_, i) => `[${i}:v]scale=${first[0]}:${first[1]}:force_original_aspect_ratio=increase,crop=${first[0]}:${first[1]},fps=${fps},format=yuv420p,setsar=1[v${i}]`);
  let last = 'v0';
  let offset = probe(clips[0]) - fade;
  const joins = [];
  for (let i = 1; i < clips.length; i++) {
    joins.push(`[${last}][v${i}]xfade=transition=fade:duration=${fade}:offset=${offset.toFixed(3)}[x${i}]`);
    last = `x${i}`;
    offset += probe(clips[i]) - fade;
  }
  const r = ff([...inputs, '-filter_complex', [...norm, ...joins].join(';'), '-map', `[${last}]`, '-an', '-c:v', 'libx264', '-crf', '20', '-g', '6', '-keyint_min', '6', '-sc_threshold', '0', '-bf', '0', '-movflags', '+faststart', out]);
  return r.status === 0 ? out : null;
}

// generateStoryboard(scenes, { dir, id, provider, aspectRatio, resolution, style }, ctx) =>
//   { status, scenes: [result...], file?, error? }
// scenes: [{ id, prompt, durationS, image? }]. The first scene may start from an image; each later one
// starts from the last frame of the scene before it when the provider takes images.
export async function generateStoryboard(scenes, { dir, id, provider = DEFAULT_PROVIDER, aspectRatio = '16:9', resolution = '480p', style = '', negative } = {}, ctx = {}) {
  const p = PROVIDERS[provider];
  const out = [];
  let previous = null;
  for (const [i, s] of scenes.entries()) {
    const image = s.image ?? (previous && p?.modes.includes('image') ? lastFrame(previous, join(dir, `${id}-scene-${i}-start.jpg`)) : null);
    const prompt = [s.prompt, style].filter(Boolean).join('. ');
    const r = await generateVideo({ prompt, negative, image: image ?? undefined, durationS: s.durationS ?? 3, aspectRatio, resolution, provider, out: join(dir, `${id}-scene-${i + 1}.mp4`) }, ctx);
    out.push({ scene: s.id ?? `scene-${i + 1}`, ...r });
    if (r.status !== 'done') return { status: 'failed', scenes: out, error: `Scene ${i + 1} (${s.id ?? i + 1}): ${r.error}` };
    previous = r.file;
  }
  const file = joinScenes(out.map((r) => r.file), join(dir, `${id}.mp4`));
  if (!file) return { status: 'failed', scenes: out, error: 'The scenes were generated, but joining them failed (is ffmpeg installed?)' };
  record(ctx, { action: 'storyboard', id, provider, scenes: out.length, file: ctx.projectDir ? relative(ctx.projectDir, file).split('\\').join('/') : file });
  return { status: 'done', scenes: out, file };
}
