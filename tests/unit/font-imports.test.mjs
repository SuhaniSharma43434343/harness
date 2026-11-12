import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixFontImports } from '../../src/site/build.mjs';

test('a Fontsource import of ".css" is written without it when the package does not export "./*.css"', () => {
  const site = mkdtempSync(join(tmpdir(), 'forge-fonts-'));
  const pkg = (name, exports) => {
    mkdirSync(join(site, 'node_modules', '@fontsource', name), { recursive: true });
    writeFileSync(join(site, 'node_modules', '@fontsource', name, 'package.json'), JSON.stringify({ name: `@fontsource/${name}`, exports }));
  };
  pkg('big-shoulders-display', { '.': './index.css', './*': './*.css' });
  pkg('newsreader', { '.': './index.css', './*': './*.css', './*.css': './*.css' });
  mkdirSync(join(site, 'src', 'styles'), { recursive: true });
  const css = "@import '@fontsource/big-shoulders-display/latin-700.css';\n@import \"@fontsource/newsreader/latin-400.css\";\n@import '@fontsource/not-installed/400.css';\n";
  writeFileSync(join(site, 'src', 'styles', 'fonts.css'), css);
  assert.deepEqual(fixFontImports(site), ['fonts.css']);
  assert.equal(readFileSync(join(site, 'src', 'styles', 'fonts.css'), 'utf8'), "@import '@fontsource/big-shoulders-display/latin-700';\n@import \"@fontsource/newsreader/latin-400.css\";\n@import '@fontsource/not-installed/400.css';\n");
  assert.deepEqual(fixFontImports(site), [], 'nothing left to change');
});
