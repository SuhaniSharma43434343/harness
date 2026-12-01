import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configPath, newConfig, saveConfig } from '../scroll-video/config.mjs';
import { addVideo } from '../scroll-video/project.mjs';
import { DEFAULT_PROVIDER, generateStoryboard } from './generate.mjs';
import { PROVIDERS } from './providers.mjs';

// Scroll films from the storyboard (workflow 3). A storyboard frame whose media is video carries a "film":
// 3 to 6 beats of one continuous take. Before the asset files are checked, the harness generates each film
// with a video provider (free by default), joins its scenes, and places it in the scroll video engine:
// design/scroll-video/<section>.json and assets/public/video/<section>.mp4. The section's asset in the
// asset plan (video-<section>, source "generated") then exists, and the builder renders the engine.

const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);

// The frames that need a film, with their page.
export function filmFrames(dir) {
  const sb = read(join(dir, 'design', 'storyboard.json'));
  return (sb?.pages ?? []).flatMap((p) => p.frames.filter((f) => f.media === 'video' && f.film).map((f) => ({ ...f, slug: p.slug })));
}

export const filmAsset = (section) => ({ id: `video-${section}`, file: `video/${section}.mp4` });

// makeFilms(dir, { provider?, token?, project?, workspace?, only? }) => [{ section, status, file?, error?, seconds }]
// A film already placed (its config has a video and the file exists) is kept.
export async function makeFilms(dir, { provider = DEFAULT_PROVIDER, token, project, workspace, only, fetchImpl, generate = generateStoryboard } = {}) {
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`Unknown video provider "${provider}"`);
  const direction = read(join(dir, 'design', 'direction.json'));
  const mood = read(join(dir, 'design', 'moodboard.json'));
  const results = [];
  for (const f of filmFrames(dir)) {
    if (only && !only.includes(f.section)) continue;
    const id = f.section;
    const existing = read(configPath(dir, id));
    if (existing?.video && existsSync(join(dir, 'assets', 'public', 'video', `${id}.mp4`))) {
      results.push({ section: id, status: 'kept', file: `assets/public/video/${id}.mp4` });
      continue;
    }
    const beats = f.film.beats.map((b, i) => ({ id: `beat-${i + 1}`, action: b.action, message: b.title, durationS: b.durationS ?? 2 }));
    const total = beats.reduce((s, b) => s + b.durationS, 0);
    const config = existing ?? newConfig({ id, title: f.scene.slice(0, 80), beats: beats.length, durationS: total, layout: 'cinematic' });
    config.storyboard = {
      ...config.storyboard,
      durationS: total,
      aspectRatio: '16:9',
      subject: f.film.subject ?? f.focal,
      setting: f.film.setting ?? f.scene,
      style: { camera: f.film.camera ?? 'One continuous, slow camera move with no cuts', lighting: f.film.light ?? mood?.imagery ?? 'Soft natural light', mood: direction?.concept ?? mood?.concept ?? 'Calm and real' },
      beats,
    };
    config.scenes = beats.map((b, i) => ({ id: b.id, start: 0, end: 0, title: f.film.beats[i].title, ...(f.film.beats[i].line ? { description: f.film.beats[i].line } : {}) }));
    saveConfig(dir, config);
    const style = [`Setting: ${config.storyboard.setting}`, `Camera: ${config.storyboard.style.camera}`, `Light: ${config.storyboard.style.lighting}`, `Mood: ${config.storyboard.style.mood}`].join('. ');
    const t0 = Date.now();
    const r = await generate(beats.map((b) => ({ id: b.id, prompt: b.action, durationS: b.durationS })), {
      dir: join(dir, 'assets', 'generated', 'video'), id, provider, aspectRatio: '16:9', resolution: '720p', style,
      negative: 'cuts, text, captions, logos, watermark, warped hands, extra fingers, distorted faces, morphing, flicker',
    }, { token, project, workspace, projectDir: dir, actor: 'design-manager', fetchImpl });
    if (r.status !== 'done') {
      results.push({ section: id, status: 'failed', error: r.error, seconds: Math.round((Date.now() - t0) / 1000) });
      continue;
    }
    await addVideo(dir, id, { files: [{ path: r.file }], licence: `AI-generated with ${p.model} (${p.name}); ${p.licence}. Not footage of a real event`, tool: p.name, rescale: true });
    results.push({ section: id, status: 'done', file: `assets/public/video/${id}.mp4`, scenes: r.scenes.length, seconds: Math.round((Date.now() - t0) / 1000) });
  }
  return results;
}
