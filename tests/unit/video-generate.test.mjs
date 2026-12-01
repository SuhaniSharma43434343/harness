// The Video Generation module with every provider replaced by a stand-in: no request leaves the
// machine. The storyboard test makes real tiny clips with ffmpeg, and is skipped without it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRequest, generateStoryboard, generateVideo } from '../../src/video/generate.mjs';
import { PROVIDERS, frameSize } from '../../src/video/providers.mjs';

const dir = () => mkdtempSync(join(tmpdir(), 'forge-video-'));
const PROMPT = 'A white plate on a walnut counter under a brass lamp, slow push-in';
const sse = (events) => ({ ok: true, status: 200, text: async () => events.map(([e, d]) => `event: ${e}\ndata: ${d}\n\n`).join('') });

test('requests are checked before anything is sent, and a paid provider needs the operator\'s word', async () => {
  assert.match(checkRequest({ provider: 'nope', prompt: PROMPT, out: 'x.mp4' }).join(), /Unknown video provider "nope"/);
  assert.match(checkRequest({ prompt: 'a plate', out: 'x.mp4' }).join(), /prompt of at least a few words/);
  assert.match(checkRequest({ provider: 'wan-space', prompt: PROMPT, out: 'x.mp4' }).join(), /needs a start image/);
  assert.match(checkRequest({ prompt: PROMPT, out: 'x.mp4', aspectRatio: '5:7' }).join(), /Aspect ratio 5:7/);
  const paid = await generateVideo({ provider: 'gemini', prompt: PROMPT, out: join(dir(), 'a.mp4') });
  assert.equal(paid.status, 'refused');
  assert.match(paid.error, /is paid; it runs only when the operator allows paid video/);
  assert.deepEqual(frameSize('16:9', '480p'), { width: 864, height: 480 });
  assert.deepEqual(frameSize('9:16', '720p', { max: 1280 }), { width: 704, height: 1248 });
});

test('the free LTX Space: the call, the event stream and the download become one MP4 and a status', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push([init.method ?? 'GET', url.replace(/https:\/\/[^/]+/, '')]);
    if (url.endsWith('/gradio_api/call/text_to_video')) {
      const body = JSON.parse(init.body);
      assert.equal(body.data[0], PROMPT);
      assert.deepEqual([body.data[4], body.data[5], body.data[6], body.data[7]], [480, 864, 'text-to-video', 3]);
      return { ok: true, json: async () => ({ event_id: 'e1' }) };
    }
    if (url.includes('/gradio_api/call/text_to_video/e1')) return sse([['complete', JSON.stringify([{ video: { url: 'https://x.hf.space/gradio_api/file=/tmp/out.mp4' } }, 1])]]);
    return { ok: true, arrayBuffer: async () => new TextEncoder().encode('mp4 bytes').buffer };
  };
  const out = join(dir(), 'clip.mp4');
  const r = await generateVideo({ prompt: PROMPT, durationS: 3, out }, { fetchImpl });
  assert.equal(r.status, 'done', r.error);
  assert.equal(readFileSync(out, 'utf8'), 'mp4 bytes');
  assert.deepEqual([r.width, r.height, r.mode, r.provider], [864, 480, 'text-to-video', 'ltx-space']);
  assert.deepEqual(calls.map((c) => c[0]), ['POST', 'GET', 'GET']);

  const busy = await generateVideo({ prompt: PROMPT, out: join(dir(), 'b.mp4') }, { fetchImpl: async (url) => (url.endsWith('text_to_video') ? { ok: true, json: async () => ({ event_id: 'e2' }) } : sse([['error', 'null']])) });
  assert.equal(busy.status, 'failed');
  assert.match(busy.error, /free GPU quota is used up; try later or set HF_TOKEN/);
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
test('a storyboard becomes one clip per scene, each from the last frame of the one before, joined into one MP4', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async () => {
  const seen = [];
  const original = PROVIDERS['ltx-space'].generate;
  PROVIDERS['ltx-space'].generate = async (req) => {
    seen.push({ image: Boolean(req.image), prompt: req.prompt });
    const f = join(dir(), 'scene.mp4');
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=24:duration=${req.durationS}`, '-pix_fmt', 'yuv420p', f]);
    return { bytes: readFileSync(f), width: 320, height: 180 };
  };
  try {
    const d = dir();
    const r = await generateStoryboard([{ id: 'a', prompt: 'The plate is set', durationS: 1 }, { id: 'b', prompt: 'Rice is spooned onto it', durationS: 1 }, { id: 'c', prompt: 'The finished plate is lifted away', durationS: 1 }], { dir: d, id: 'plate', style: 'Warm lamp light' });
    assert.equal(r.status, 'done', r.error);
    assert.deepEqual(seen.map((s) => s.image), [false, true, true], 'each scene after the first starts from the last frame before it');
    assert.match(seen[1].prompt, /Rice is spooned onto it\. Warm lamp light/);
    assert.ok(existsSync(r.file));
    const len = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', r.file], { encoding: 'utf8' }).stdout);
    assert.ok(len > 2 && len < 3.2, `the joined clip is about the scenes together (${len} s)`);
  } finally {
    PROVIDERS['ltx-space'].generate = original;
  }
});

test('storyboard films are generated and placed in the scroll video engine, and a placed film is kept', { skip: hasFfmpeg ? false : 'ffmpeg is not installed' }, async () => {
  const { makeFilms, filmFrames } = await import('../../src/video/films.mjs');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const d = dir();
  mkdirSync(join(d, 'design'), { recursive: true });
  const beat = (n) => ({ action: `Beat ${n}: a slow push-in over a plate on a walnut counter under a warm lamp`, title: `Scene ${n}`, durationS: 1.5 });
  writeFileSync(join(d, 'design', 'storyboard.json'), JSON.stringify({ pages: [{ slug: '/', frames: [
    { section: 'home-film', scene: 'A plate built in one take', focal: 'The plate', media: 'video', mediaBrief: 'x', motionBeat: 'x', transitionToNext: 'x', references: [], film: { beats: [beat(1), beat(2), beat(3)] } },
    { section: 'home-photo', scene: 'A photo', focal: 'x', media: 'photo', mediaBrief: 'x', motionBeat: 'x', transitionToNext: '', references: [] },
  ] }] }));
  assert.deepEqual(filmFrames(d).map((f) => f.section), ['home-film']);
  const fake = async (scenes, o) => {
    const f = join(o.dir, `${o.id}.mp4`);
    mkdirSync(o.dir, { recursive: true });
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=640x360:rate=24:duration=${scenes.reduce((s, x) => s + x.durationS, 0)}`, '-pix_fmt', 'yuv420p', '-g', '6', f]);
    return { status: 'done', file: f, scenes };
  };
  const [r] = await makeFilms(d, { generate: fake });
  assert.equal(r.status, 'done', r.error);
  assert.ok(existsSync(join(d, 'assets', 'public', 'video', 'home-film.mp4')));
  const cfg = JSON.parse(readFileSync(join(d, 'design', 'scroll-video', 'home-film.json'), 'utf8'));
  assert.deepEqual(cfg.scenes.map((s) => s.title), ['Scene 1', 'Scene 2', 'Scene 3']);
  assert.ok(cfg.scenes.at(-1).end > 4, 'the scenes are timed to the clip');
  const [again] = await makeFilms(d, { generate: async () => assert.fail('a placed film is not generated again') });
  assert.equal(again.status, 'kept');
});
