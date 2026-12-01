import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { DEFAULT_MODEL as GEMINI_MODEL, generateClip as geminiClip } from '../scroll-video/generate.mjs';

// Video providers. Each turns one request into one MP4, and says honestly what it is: free or paid,
// what it can take (text, image), its limits, and its licence. The module (src/video/generate.mjs) picks
// one, holds it to its limits and records every call. Add a provider by adding an entry here.
//
// Checked 2026-11-14:
// - LTX-Video 13B 0.9.8 distilled on the free Hugging Face Space Lightricks/ltx-video-distilled
//   (ZeroGPU). Text-to-video and image-to-video worked without an account, about 6 to 9 s for 2 s of
//   704x512. Weights: LTX-Video Open Weights License 0.X: any purpose, but companies with $10M or more
//   annual revenue need a paid licence; the licensor claims no rights in outputs.
// - Wan 2.2 TI2V-5B (Apache 2.0) needs an NVIDIA GPU with about 8 to 10 GB; the free Space
//   AlekseyCalvin/FastWan2.2_5B_TI2V answered "error" to anonymous calls. It may work with a free
//   Hugging Face token (ZeroGPU quota is per account); untested.
// - Hugging Face Inference Providers: no free credits for free accounts since October 2026 (paid).
// - Google Gemini (gemini-omni-1.2-flash): paid; the free tier allows 0 video requests a day.

const round32 = (n) => Math.max(256, Math.round(n / 32) * 32);

// A free Gradio Space, called through its HTTP API: upload an image if any, start the call, read the
// result from the event stream, download the file. A Hugging Face token (optional) raises the quota.
async function gradioCall(base, api, data, { token, fetchImpl = fetch, timeoutMs = 10 * 60 * 1000 } = {}) {
  const auth = token ? { Authorization: `Bearer ${token}` } : {};
  const start = await fetchImpl(`${base}/gradio_api/call/${api}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify({ data }) });
  if (!start.ok) throw new Error(`${base} refused the call (${start.status}): ${(await start.text()).slice(0, 200)}`);
  const { event_id: id } = await start.json();
  const until = Date.now() + timeoutMs;
  const res = await fetchImpl(`${base}/gradio_api/call/${api}/${id}`, { headers: auth });
  const text = await res.text();
  if (Date.now() > until) throw new Error(`${base} did not answer within ${Math.round(timeoutMs / 60000)} minutes`);
  const events = [...text.matchAll(/event: (\w+)\ndata: (.*)/g)].map((m) => ({ event: m[1], data: m[2] }));
  const done = events.find((e) => e.event === 'complete');
  if (!done) {
    const err = events.find((e) => e.event === 'error');
    throw new Error(`${base} could not generate the video${err?.data && err.data !== 'null' ? `: ${err.data.slice(0, 200)}` : ' (the Space gave no reason: often its free GPU quota is used up; try later or set HF_TOKEN)'}`);
  }
  return JSON.parse(done.data);
}

async function gradioUpload(base, file, { token, fetchImpl = fetch } = {}) {
  const form = new FormData();
  form.append('files', new Blob([readFileSync(file)], { type: /\.png$/i.test(file) ? 'image/png' : 'image/jpeg' }), basename(file));
  const res = await fetchImpl(`${base}/gradio_api/upload`, { method: 'POST', body: form, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error(`${base} refused the image upload (${res.status})`);
  const [path] = await res.json();
  return { path, meta: { _type: 'gradio.FileData' }, orig_name: basename(file) };
}

async function download(url, { token, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error(`Downloading the video failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

// The size a provider makes for an aspect ratio and a resolution name.
export function frameSize(aspect, resolution, { max = 1280 } = {}) {
  const short = { '360p': 384, '480p': 480, '720p': 704, '1080p': 1088 }[resolution] ?? 480;
  const [w, h] = String(aspect).split(':').map(Number);
  const ratio = w && h ? w / h : 16 / 9;
  let width = ratio >= 1 ? short * ratio : short;
  let height = ratio >= 1 ? short : short / ratio;
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: round32(width * scale), height: round32(height * scale) };
}

export const PROVIDERS = {
  'ltx-space': {
    id: 'ltx-space',
    name: 'LTX-Video 13B distilled (free Hugging Face Space)',
    model: 'Lightricks/LTX-Video 0.9.8 13B distilled',
    paid: false,
    modes: ['text', 'image'],
    maxDurationS: 8.5,
    minDurationS: 0.3,
    maxSide: 1280,
    licence: 'LTX-Video Open Weights License 0.X: any purpose; entities with $10M+ annual revenue need a paid licence; no claim on outputs',
    base: 'https://lightricks-ltx-video-distilled.hf.space',
    async generate(req, ctx) {
      const { width, height } = frameSize(req.aspectRatio, req.resolution, { max: this.maxSide });
      const image = req.image ? await gradioUpload(this.base, req.image, ctx) : null;
      const neg = req.negative || 'worst quality, inconsistent motion, blurry, jittery, distorted, text, watermark, cuts';
      const api = image ? 'image_to_video' : 'text_to_video';
      const data = [req.prompt, neg, image, null, height, width, image ? 'image-to-video' : 'text-to-video', req.durationS, 9, req.seed ?? 42, req.seed === undefined, 1, true];
      const out = await gradioCall(this.base, api, data, ctx);
      const url = out?.[0]?.video?.url ?? out?.[0]?.url;
      if (!url) throw new Error('The Space answered without a video file');
      return { bytes: await download(url, ctx), width, height };
    },
  },
  'wan-space': {
    id: 'wan-space',
    name: 'Wan 2.2 TI2V 5B, FastWan build (free Hugging Face Space)',
    model: 'Wan-AI/Wan2.2-TI2V-5B (FastWan distillation)',
    paid: false,
    modes: ['image'],
    maxDurationS: 5,
    minDurationS: 1,
    maxSide: 832,
    licence: 'Apache 2.0 (Wan 2.2 weights)',
    base: 'https://alekseycalvin-fastwan2-2-5b-ti2v.hf.space',
    async generate(req, ctx) {
      if (!req.image) throw new Error('This Wan 2.2 Space needs a start image (image-to-video)');
      const { width, height } = frameSize(req.aspectRatio, req.resolution, { max: this.maxSide });
      const image = await gradioUpload(this.base, req.image, ctx);
      const out = await gradioCall(this.base, 'generate_video', [image, req.prompt, height, width, req.negative || 'text, watermark, blurry, distorted', req.durationS, 0, 4, req.seed ?? 42, req.seed === undefined], ctx);
      const url = out?.[0]?.url;
      if (!url) throw new Error('The Space answered without a video file');
      return { bytes: await download(url, ctx), width, height };
    },
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini Omni Flash (paid API)',
    model: GEMINI_MODEL,
    paid: true,
    modes: ['text'],
    maxDurationS: 15,
    minDurationS: 3,
    maxSide: 1920,
    licence: 'Google Gemini API terms; generated output',
    async generate(req, ctx) {
      const config = { id: 'clip', storyboard: { durationS: req.durationS, aspectRatio: req.aspectRatio }, prompts: { master: req.prompt, negative: req.negative ?? '' } };
      const res = await geminiClip(config, { apiKey: ctx.keys?.gemini, resolution: req.resolution === '720p' ? '720p' : '1080p', fetchImpl: ctx.fetchImpl });
      return { bytes: res.bytes };
    },
  },
};

