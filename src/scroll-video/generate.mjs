import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Step 5 of the scroll video pipeline, made automatic: the storyboard's master prompt goes to Google's
// video model through the Gemini API, and the clip comes back as a file the rest of the pipeline
// (forge scroll-video add-video) already knows how to check and place. The operator still decides:
// generation is paid, so it runs only when they ask (forge scroll-video generate), with the key they put
// in .env, and every call is recorded.
//
// API (checked 2026-11-14 on aistudio.google.com/docs/omni): POST /v1beta/interactions with the model
// gemini-omni-1.2-flash, the prompt as "input" and response_format { type: "video", aspect_ratio
// "16:9" | "9:16", resolution "360p" | "720p" | "1080p" | "4k", duration "3s".."15s", delivery "uri" }.
// The video is in the response's steps, as base64 "data" or a Files API "uri" to poll until ACTIVE. URI delivery needs store: true (the API refuses store: false with it).
// The older Veo 3.1 preview ids were shut down on 2026-10-22. Negative prompts are not a field: the
// negatives go into the prompt as "Do not ..." sentences.

export const API = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULT_MODEL = 'gemini-omni-1.2-flash';
export const KEY_NAMES = ['GEMINI_API_KEY', 'GOOGLE_API_KEY'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The prompt sent: the master prompt, the negatives as plain sentences, and silence (the page scrubs
// the clip, so sound is never played and only adds bytes).
export function videoPrompt(config) {
  const p = config.prompts;
  if (!p?.master) throw new Error(`Scroll video ${config.id} has no prompts yet: run forge scroll-video prompts first.`);
  const negatives = String(p.negative ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return [p.master.trim(), negatives.length ? `Do not show: ${negatives.join(', ')}.` : '', 'No dialogue, no music: silent footage.'].filter(Boolean).join('\n\n');
}

// The request body for a clip: duration clamped to what the model accepts (3 to 15 s).
export function requestBody(config, { model = DEFAULT_MODEL, resolution = '1080p' } = {}) {
  const s = config.storyboard ?? {};
  const seconds = Math.min(15, Math.max(3, Math.round(Number(s.durationS) || 8)));
  const aspect = s.aspectRatio === '9:16' ? '9:16' : '16:9';
  return { model, input: videoPrompt(config), response_format: { type: 'video', aspect_ratio: aspect, resolution, duration: `${seconds}s`, delivery: 'uri' }, background: false, store: true, stream: false };
}

// The first video item anywhere in the response: { data } (base64) or { uri }.
export function findVideo(node) {
  if (!node || typeof node !== 'object') return null;
  const mime = node.mime_type ?? node.mimeType;
  if ((node.type === 'video' || String(mime ?? '').startsWith('video/')) && (node.data || node.uri)) return { data: node.data, uri: node.uri, mime: mime ?? 'video/mp4' };
  for (const v of Array.isArray(node) ? node : Object.values(node)) {
    const hit = findVideo(v);
    if (hit) return hit;
  }
  return null;
}

async function call(fetchImpl, url, { apiKey, method = 'GET', body } = {}) {
  const res = await fetchImpl(url, { method, headers: { 'x-goog-api-key': apiKey, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Video API ${method} ${url.replace(/\?.*$/, '')} answered ${res.status}: ${text.slice(0, 300)}`);
  }
  return res;
}

// generateClip(config, { apiKey, fetchImpl?, model?, resolution?, pollMs?, timeoutMs? }) => { bytes: Buffer, model, request }
export async function generateClip(config, { apiKey, fetchImpl = fetch, model = DEFAULT_MODEL, resolution = '1080p', pollMs = 5000, timeoutMs = 15 * 60 * 1000 } = {}) {
  if (!apiKey) throw new Error(`No API key: put ${KEY_NAMES[0]}=<your key> in the harness .env (it is never printed or committed).`);
  const body = requestBody(config, { model, resolution });
  const created = await (await call(fetchImpl, `${API}/interactions`, { apiKey, method: 'POST', body })).json();
  const video = findVideo(created);
  if (!video) throw new Error(`The video API returned no video (status ${created.status ?? 'unknown'}). ${JSON.stringify(created).slice(0, 300)}`);
  if (video.data) return { bytes: Buffer.from(video.data, 'base64'), model, request: { ...body, input: `${body.input.slice(0, 80)}...` } };
  // A Files API uri: wait until the file is ACTIVE, then download it.
  const fileId = /\/files\/([^/:?]+)/.exec(video.uri)?.[1];
  if (!fileId) throw new Error(`Cannot read a file id from ${video.uri}`);
  const until = Date.now() + timeoutMs;
  for (;;) {
    const f = await (await call(fetchImpl, `${API}/files/${fileId}`, { apiKey })).json();
    if (f.state === 'ACTIVE') break;
    if (f.state === 'FAILED') throw new Error(`The video file ${fileId} failed: ${JSON.stringify(f.error ?? f).slice(0, 300)}`);
    if (Date.now() > until) throw new Error(`The video file ${fileId} was not ready within ${Math.round(timeoutMs / 60000)} minutes`);
    await sleep(pollMs);
  }
  const res = await call(fetchImpl, `${API}/files/${fileId}:download?alt=media`, { apiKey });
  return { bytes: Buffer.from(await res.arrayBuffer()), model, request: { ...body, input: `${body.input.slice(0, 80)}...` } };
}

// Re-encodes a generated clip for scrubbing: no sound, a keyframe every 6 frames, fast start, plus a
// VP9 WebM; returns the two file paths. Without ffmpeg the original MP4 is used as it is.
export function prepareForScrub(raw, outDir, id) {
  mkdirSync(outDir, { recursive: true });
  const mp4 = join(outDir, `${id}-generated.mp4`);
  const webm = join(outDir, `${id}-generated.webm`);
  const ff = (args) => spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { encoding: 'utf8', windowsHide: true });
  const a = ff(['-i', raw, '-an', '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-g', '6', '-keyint_min', '6', '-sc_threshold', '0', '-bf', '0', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4]);
  if (a.status !== 0) return { files: [raw], note: `ffmpeg was not available or failed (${(a.stderr || a.error?.message || '').slice(0, 120)}); using the clip as generated` };
  const b = ff(['-i', mp4, '-an', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '34', '-g', '6', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', webm]);
  return { files: b.status === 0 && existsSync(webm) ? [webm, mp4] : [mp4] };
}

export function saveRaw(bytes, file) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return file;
}
