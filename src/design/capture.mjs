import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser } from '../tools/load.mjs';
import { VISUAL_FILES } from './visual.mjs';

// Workflow 3: a screenshot of every reference finding, as internal evidence of what the Moodboard
// Specialist saw. The shots stay in the project's design/reference/shots/ and never ship in a site.
// A page that does not load is recorded as such, never retried by guessing.

const MAX = 16;

// captureReferences(dir, { browser?, timeoutMs? }) => { captures: [{ id, url, file?, ok, error? }] }
export async function captureReferences(dir, { browser: given, timeoutMs = 30000, settleMs = 2500 } = {}) {
  const file = join(dir, VISUAL_FILES.findings);
  if (!existsSync(file)) return { captures: [] };
  const { findings = [] } = JSON.parse(readFileSync(file, 'utf8'));
  const shots = join(dir, 'design', 'reference', 'shots');
  mkdirSync(shots, { recursive: true });
  const captures = [];
  let browser = given;
  try {
    browser ??= await launchBrowser();
  } catch (err) {
    const record = { capturedAt: new Date().toISOString(), captures: [], error: `No browser: ${err.message}` };
    writeFileSync(join(dir, VISUAL_FILES.captures), `${JSON.stringify(record, null, 2)}\n`);
    return record;
  }
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    for (const f of findings.slice(0, MAX)) {
      const page = await context.newPage();
      const out = `design/reference/shots/${f.id}.jpg`;
      try {
        await page.goto(f.url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        await page.waitForTimeout(settleMs);
        await page.screenshot({ path: join(dir, out), type: 'jpeg', quality: 70 });
        captures.push({ id: f.id, url: f.url, file: out, ok: true });
      } catch (err) {
        captures.push({ id: f.id, url: f.url, ok: false, error: String(err.message).split('\n')[0] });
      } finally {
        await page.close();
      }
    }
    await context.close();
  } finally {
    if (!given) await browser.close();
  }
  const record = { capturedAt: new Date().toISOString(), note: 'Internal evidence of the reference findings. Third-party pages: never ship these in a site or send them to a client without the owner\'s decision.', captures };
  writeFileSync(join(dir, VISUAL_FILES.captures), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}
