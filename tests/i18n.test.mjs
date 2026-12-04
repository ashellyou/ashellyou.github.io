import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildSite,
  computeCoverage,
  flattenStrings,
  formatInlineCode,
  mergeWithFallback,
  renderHeroTitle,
  validateTranslation
} from '../scripts/build-i18n.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function makeTranslatedFixture(obj, prefix = 'AR ') {
  if (typeof obj === 'string') {
    return `${prefix}${obj}`;
  }
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = makeTranslatedFixture(v, prefix);
    }
    return out;
  }
  return obj;
}

test('source locale en.json has no empty strings and config lists all 16 app languages', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'locales', 'config.json'), 'utf8'));
  const en = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'locales', 'en.json'), 'utf8'));
  const flat = flattenStrings(en);

  assert.ok(Object.keys(flat).length > 70, 'Expected full set of extracted UI strings');
  for (const [key, val] of Object.entries(flat)) {
    assert.ok(typeof val === 'string' && val.trim().length > 0, `Empty source string for ${key}`);
  }
  assert.equal(Object.keys(config.locales).length, 16);
  assert.equal(config.locales.ar.dir, 'rtl');
  assert.equal(config.locales.fa.dir, 'rtl');
});

test('formatInlineCode escapes HTML and wraps backticked commands in LTR code tags', () => {
  const input = 'Use `su` and `adb` <script>alert(1)</script>';
  const output = formatInlineCode(input);
  assert.equal(
    output,
    'Use <code dir="ltr">su</code> and <code dir="ltr">adb</code> &lt;script&gt;alert(1)&lt;/script&gt;'
  );
});

test('renderHeroTitle splits spaced and CJK headlines with accent spans', () => {
  const en = renderHeroTitle('ADB at your *fingertips.*');
  assert.equal(en.plain, 'ADB at your fingertips.');
  assert.equal(
    en.wordsHtml,
    '<span class="w" aria-hidden="true" style="--i:0">ADB</span> ' +
      '<span class="w" aria-hidden="true" style="--i:1">at</span> ' +
      '<span class="w" aria-hidden="true" style="--i:2">your</span> ' +
      '<span class="w w--accent" aria-hidden="true" style="--i:3">fingertips.</span>'
  );

  const cjk = renderHeroTitle('指尖上的*ADB*');
  assert.equal(cjk.plain, '指尖上的ADB');
  assert.equal(
    cjk.wordsHtml,
    '<span class="w" aria-hidden="true" style="--i:0">指尖上的</span>' +
      '<span class="w w--accent" aria-hidden="true" style="--i:1">ADB</span>'
  );
});

test('Crowdin empty strings count as untranslated and fall back to English', () => {
  const en = { a: 'Hello', b: { c: 'World', d: 'ADB' } };
  const crowdinPartial = { a: 'Hola', b: { c: '', d: '   ' } };

  const cov = computeCoverage(en, crowdinPartial);
  assert.equal(cov.translated, 1);
  assert.equal(cov.total, 3);
  assert.ok(cov.ratio < 0.5);

  const merged = mergeWithFallback(en, crowdinPartial);
  assert.deepEqual(merged, { a: 'Hola', b: { c: 'World', d: 'ADB' } });
});

test('buildSite generates RTL subpaths, hreflang, sitemap, and cleans stale locales', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ashellyou-i18n-'));
  try {
    const tmpRoot = path.join(tmp, 'repo');
    const tmpOut = path.join(tmp, 'out');
    fs.mkdirSync(path.join(tmpRoot, 'locales'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'src'), { recursive: true });

    fs.copyFileSync(path.join(ROOT_DIR, 'locales', 'config.json'), path.join(tmpRoot, 'locales', 'config.json'));
    fs.copyFileSync(path.join(ROOT_DIR, 'locales', 'en.json'), path.join(tmpRoot, 'locales', 'en.json'));
    fs.copyFileSync(path.join(ROOT_DIR, 'src', 'index.template.html'), path.join(tmpRoot, 'src', 'index.template.html'));
    fs.copyFileSync(path.join(ROOT_DIR, 'stats.json'), path.join(tmpRoot, 'stats.json'));

    const enStrings = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'locales', 'en.json'), 'utf8'));
    const arStrings = makeTranslatedFixture(enStrings, 'تجربة ');
    arStrings.hero.title = 'أدوات *ADB* في يدك';
    arStrings.home.cards.localAdb.body = 'استخدم `su` <script>x</script> {{notATag}}';
    fs.writeFileSync(path.join(tmpRoot, 'locales', 'ar.json'), JSON.stringify(arStrings, null, 2));

    // Partial translation below 80% threshold should not be published
    fs.writeFileSync(
      path.join(tmpRoot, 'locales', 'fr.json'),
      JSON.stringify({ meta: { title: 'aShell You FR' } }, null, 2)
    );

    // Pre-create a stale generated locale folder + an unrelated user folder
    fs.mkdirSync(path.join(tmpOut, 'de'), { recursive: true });
    fs.writeFileSync(path.join(tmpOut, 'de', 'index.html'), '<!-- generated-by: build-i18n --><html></html>');
    fs.mkdirSync(path.join(tmpOut, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpOut, 'assets', 'keep.txt'), 'ok');

    const result = buildSite({ rootDir: tmpRoot, outDir: tmpOut });
    assert.deepEqual(
      result.builtLocales.map(l => l.code),
      ['en', 'ar']
    );

    assert.equal(fs.existsSync(path.join(tmpOut, 'de')), false, 'Stale generated dir should be removed');
    assert.equal(fs.existsSync(path.join(tmpOut, 'assets', 'keep.txt')), true, 'Non-generated assets must stay intact');
    assert.equal(fs.existsSync(path.join(tmpOut, 'fr', 'index.html')), false, 'Low-coverage locale must not be built');

    const arHtml = fs.readFileSync(path.join(tmpOut, 'ar', 'index.html'), 'utf8');
    assert.match(arHtml, /<html lang="ar" dir="rtl">/);
    assert.match(arHtml, /<link rel="canonical" href="https:\/\/ashellyou\.com\/ar\/">/);
    assert.match(arHtml, /<link rel="alternate" hreflang="en" href="https:\/\/ashellyou\.com\/">/);
    assert.match(arHtml, /<link rel="alternate" hreflang="ar" href="https:\/\/ashellyou\.com\/ar\/">/);
    assert.match(arHtml, /<link rel="alternate" hreflang="x-default" href="https:\/\/ashellyou\.com\/">/);
    assert.match(arHtml, /<meta property="og:locale" content="ar_AR">/);
    assert.match(arHtml, /<code dir="ltr">su<\/code> &lt;script&gt;x&lt;\/script&gt; \{\{notATag\}\}/);
    assert.match(arHtml, /href="\/styles\.css"/);
    assert.match(arHtml, /src="\/script\.js"/);

    // Ensure embedded JSON script parses cleanly and escapes `<`
    const jsonMatch = arHtml.match(/<script id="i18n-data" type="application\/json">([\s\S]*?)<\/script>/);
    assert.ok(jsonMatch, 'Embedded #i18n-data script must exist');
    const embedded = JSON.parse(jsonMatch[1]);
    assert.equal(embedded.lang, 'ar');
    assert.equal(embedded.locales.length, 2);

    const sitemap = fs.readFileSync(path.join(tmpOut, 'sitemap.xml'), 'utf8');
    assert.match(sitemap, /<loc>https:\/\/ashellyou\.com\/<\/loc>/);
    assert.match(sitemap, /<loc>https:\/\/ashellyou\.com\/ar\/<\/loc>/);
    assert.match(sitemap, /xhtml:link rel="alternate" hreflang="ar"/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('workspace generated pages and sitemap.xml are valid and include published locales', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  assert.doesNotMatch(indexHtml, /\{\{[a-zA-Z0-9_.]+\}\}/);
  assert.match(indexHtml, /<html lang="en" dir="ltr">/);
  assert.match(indexHtml, /id="lang-btn"/);
  assert.match(indexHtml, /id="i18n-data"/);
  assert.match(indexHtml, /hreflang="ru" href="https:\/\/ashellyou\.com\/ru\/"/);

  const ruHtml = fs.readFileSync(path.join(ROOT_DIR, 'ru', 'index.html'), 'utf8');
  assert.doesNotMatch(ruHtml, /\{\{[a-zA-Z0-9_.]+\}\}/);
  assert.match(ruHtml, /<html lang="ru" dir="ltr">/);
  assert.match(ruHtml, /<link rel="canonical" href="https:\/\/ashellyou\.com\/ru\/">/);
  assert.match(ruHtml, /<meta property="og:locale" content="ru_RU">/);

  const sitemap = fs.readFileSync(path.join(ROOT_DIR, 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/ashellyou\.com\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/ashellyou\.com\/ru\/<\/loc>/);
  assert.match(sitemap, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
  assert.match(sitemap, /hreflang="x-default"/);
});

test('committed translation files preserve placeholders and formatting markers', () => {
  const en = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'locales', 'en.json'), 'utf8'));
  const files = fs
    .readdirSync(path.join(ROOT_DIR, 'locales'))
    .filter(f => f.endsWith('.json') && f !== 'config.json' && f !== 'en.json');

  assert.ok(files.includes('ru.json'), 'Expected locales/ru.json to be present');

  for (const file of files) {
    const tr = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'locales', file), 'utf8'));
    const issues = validateTranslation(en, tr);
    assert.deepEqual(
      issues,
      [],
      `${file} validation failed: ${issues.map(i => `${i.key}: ${i.message}`).join('; ')}`
    );
  }
});

test('validateTranslation flags missing placeholders, backticks, and asterisks', () => {
  const en = {
    greeting: 'Tile {n}',
    cmd: 'Run `su` or `adb`',
    hero: 'ADB at your *fingertips.*'
  };
  const bad = {
    greeting: 'Tile',
    cmd: 'Run `su or adb',
    hero: 'ADB *fingertips'
  };

  const issues = validateTranslation(en, bad);
  assert.equal(issues.length, 3);
  assert.deepEqual(
    issues.map(i => i.type),
    ['placeholder', 'backtick', 'asterisk']
  );
});
