// The paid generation step of the scroll video pipeline, with the video API replaced by a stand-in:
// no request leaves the machine and no key is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { API, findVideo, generateClip, requestBody, videoPrompt } from '../../src/scroll-video/generate.mjs';

const CONFIG = {
  id: 'plate',
  storyboard: { durationS: 8.4, aspectRatio: '16:9' },
  prompts: { master: 'A single continuous shot of a plate being built course by course.', negative: 'cuts, text, logos' },
};
const json = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data), arrayBuffer: async () => new ArrayBuffer(0) });

test('the request holds the storyboard prompt, the negatives as sentences, silence, and the clip settings', () => {
  const body = requestBody(CONFIG);
  assert.equal(body.model, 'gemini-omni-1.2-flash');
  assert.deepEqual(body.response_format, { type: 'video', aspect_ratio: '16:9', resolution: '1080p', duration: '8s', delivery: 'uri' });
  assert.match(body.input, /plate being built[\s\S]*Do not show: cuts, text, logos\.[\s\S]*silent footage/);
  assert.equal(requestBody({ ...CONFIG, storyboard: { durationS: 40 } }).response_format.duration, '15s', 'the model makes at most 15 s');
  assert.equal(requestBody({ ...CONFIG, storyboard: { durationS: 1 } }).response_format.duration, '3s');
  assert.throws(() => videoPrompt({ id: 'x' }), /run forge scroll-video prompts first/);
});

test('a clip returned inline is decoded; one returned as a file is polled until ACTIVE, then downloaded', async () => {
  const inline = await generateClip(CONFIG, { apiKey: 'k', fetchImpl: async () => json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: Buffer.from('mp4!').toString('base64') }] }] }) });
  assert.equal(inline.bytes.toString(), 'mp4!');

  const calls = [];
  let polls = 0;
  const fetchImpl = async (url, init) => {
    calls.push([init.method, url, init.headers['x-goog-api-key']]);
    if (init.method === 'POST') return json({ status: 'completed', steps: [{ content: [{ type: 'video', mime_type: 'video/mp4', uri: `${API}/files/abc123:download?alt=media` }] }] });
    if (url.endsWith('/files/abc123')) return json({ state: ++polls < 2 ? 'PROCESSING' : 'ACTIVE' });
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('file mp4').buffer };
  };
  const byUri = await generateClip(CONFIG, { apiKey: 'k', fetchImpl, pollMs: 1 });
  assert.equal(byUri.bytes.toString(), 'file mp4');
  assert.deepEqual(calls.map((c) => c[0]), ['POST', 'GET', 'GET', 'GET']);
  assert.ok(calls.every((c) => c[2] === 'k'), 'the key goes in a header, never in the URL');
  assert.ok(calls.every((c) => !c[1].includes('key=')));
});

test('no key, a refused call, a failed file and a response with no video are clear errors', async () => {
  await assert.rejects(generateClip(CONFIG, { apiKey: '' }), /put GEMINI_API_KEY=<your key> in the harness \.env/);
  await assert.rejects(generateClip(CONFIG, { apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 403, text: async () => 'PERMISSION_DENIED' }) }), /answered 403: PERMISSION_DENIED/);
  await assert.rejects(generateClip(CONFIG, { apiKey: 'k', fetchImpl: async () => json({ status: 'completed', steps: [] }) }), /returned no video/);
  const failing = async (url, init) => (init.method === 'POST' ? json({ steps: [{ content: [{ type: 'video', uri: `${API}/files/f1:download?alt=media` }] }] }) : json({ state: 'FAILED', error: { message: 'safety' } }));
  await assert.rejects(generateClip(CONFIG, { apiKey: 'k', fetchImpl: failing, pollMs: 1 }), /f1 failed: .*safety/);
  assert.equal(findVideo({ a: [{ b: { type: 'video', uri: 'u' } }] }).uri, 'u');
});
