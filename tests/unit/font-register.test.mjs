import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerChosenFonts } from '../../src/site/font-register.mjs';

const font = (family) => ({ family, category: 'serif', source: 'fontsource', licence: 'OFL-1.1' });

test('the B2 faces are recorded in the licence register when they are not there yet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-fontreg-'));
  mkdirSync(join(dir, 'design'), { recursive: true });
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'design', 'directions.json'), JSON.stringify({ chosen: 'dir-b', directions: [{ id: 'dir-b', typography: { display: font('Big Shoulders Display'), body: font('Newsreader') } }] }));
  writeFileSync(join(dir, 'assets', 'register.json'), JSON.stringify({ assets: [{ file: '_astro/newsreader-*.{woff,woff2}', licence: 'OFL-1.1', source: 'Fontsource', evidence: 'x', status: 'cleared' }] }));
  const added = registerChosenFonts(dir);
  assert.deepEqual(added.map((r) => [r.file, r.licence, r.status]), [['_astro/big-shoulders-display-*.{woff,woff2}', 'OFL-1.1', 'cleared']], 'the face already recorded is left alone');
  const rows = JSON.parse(readFileSync(join(dir, 'assets', 'register.json'), 'utf8')).assets;
  assert.equal(rows.length, 2);
  assert.match(readFileSync(join(dir, 'assets', 'evidence', 'fonts.md'), 'utf8'), /Recorded by the harness for B2 direction dir-b[\s\S]*@fontsource\/big-shoulders-display \(display\): licence OFL-1\.1/);
  assert.deepEqual(registerChosenFonts(dir), [], 'nothing left to record');
});
