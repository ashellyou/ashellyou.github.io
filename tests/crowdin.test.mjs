import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildStatusReport,
  fetchWebsiteCrowdinProgress,
  formatConsoleReport,
  formatMarkdownReport,
  mapCrowdinLanguageCode,
  parseCrowdinConfig,
  pruneEmptyLocaleFiles
} from '../scripts/crowdin-status.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('parseCrowdinConfig parses repo crowdin.yml and maps language codes accurately', () => {
  const raw = fs.readFileSync(path.join(ROOT_DIR, 'crowdin.yml'), 'utf8');
  const parsed = parseCrowdinConfig(raw);

  assert.equal(parsed.source, '/locales/en.json');
  assert.equal(parsed.dest, '/website/en.json');
  assert.equal(parsed.translation, '/locales/%two_letters_code%.json');
  assert.equal(parsed.twoLettersMapping['pt-BR'], 'pt-BR');
  assert.equal(parsed.twoLettersMapping['pt-PT'], 'pt-PT');
  assert.equal(parsed.twoLettersMapping['zh-CN'], 'zh-CN');
  assert.equal(parsed.twoLettersMapping['zh-TW'], 'zh-TW');

  assert.equal(mapCrowdinLanguageCode('es-ES', 'es', parsed), 'es');
  assert.equal(mapCrowdinLanguageCode('pt-BR', 'pt', parsed), 'pt-BR');
  assert.equal(mapCrowdinLanguageCode('pt-PT', 'pt', parsed), 'pt-PT');
  assert.equal(mapCrowdinLanguageCode('zh-CN', 'zh', parsed), 'zh-CN');
  assert.equal(mapCrowdinLanguageCode('zh-TW', 'zh', parsed), 'zh-TW');
  assert.equal(mapCrowdinLanguageCode('uk', 'uk', parsed), 'uk');
});

test('fetchWebsiteCrowdinProgress scopes progress strictly to /website/en.json', async () => {
  const raw = fs.readFileSync(path.join(ROOT_DIR, 'crowdin.yml'), 'utf8');
  const crowdinConfig = parseCrowdinConfig(raw);
  const requestedUrls = [];

  const mockFetch = async (url, init) => {
    requestedUrls.push({ url, auth: init?.headers?.Authorization });
    let data = [];
    if (url.includes('/files/202/languages/progress')) {
      data = [
        {
          data: {
            languageId: 'uk',
            translationProgress: 100,
            approvalProgress: 100,
            words: { total: 800, translated: 800, approved: 800 },
            phrases: { total: 170, translated: 170, approved: 170 }
          }
        },
        {
          data: {
            languageId: 'es-ES',
            translationProgress: 100,
            approvalProgress: 0,
            words: { total: 800, translated: 800, approved: 0 },
            phrases: { total: 170, translated: 170, approved: 0 }
          }
        }
      ];
    } else if (url.includes('/files')) {
      data = [
        { data: { id: 101, path: '/strings.xml', status: 'active' } },
        { data: { id: 202, path: '/website/en.json', status: 'active' } }
      ];
    } else if (url.includes('/languages/progress')) {
      data = [
        { data: { languageId: 'uk', language: { id: 'uk', name: 'Ukrainian', twoLettersCode: 'uk' } } },
        { data: { languageId: 'es-ES', language: { id: 'es-ES', name: 'Spanish', twoLettersCode: 'es' } } }
      ];
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { data };
      }
    };
  };

  const progress = await fetchWebsiteCrowdinProgress({
    projectId: '782494',
    token: 'secret-token',
    crowdinConfig,
    fetchImpl: mockFetch
  });

  assert.equal(progress.fileId, 202);
  assert.equal(progress.filePath, '/website/en.json');
  assert.equal(progress.languages.length, 2);
  assert.deepEqual(progress.languages.map(l => [l.languageId, l.localeCode, l.approvalProgress]), [
    ['uk', 'uk', 100],
    ['es-ES', 'es', 0]
  ]);
  assert.ok(requestedUrls.some(r => r.url.includes('/files/202/languages/progress')));
  assert.ok(!requestedUrls.some(r => r.url.includes('/files/101/')));
});

test('buildStatusReport classifies published, approved-ready, unapproved, invalid, and unconfigured locales', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ashellyou-crowdin-status-'));
  try {
    const localesDir = path.join(tmp, 'locales');
    fs.mkdirSync(localesDir, { recursive: true });

    const config = {
      defaultLocale: 'en',
      minCoverage: 0.8,
      locales: {
        en: { slug: '', nativeName: 'English' },
        ru: { slug: 'ru', nativeName: 'Русский' },
        uk: { slug: 'uk', nativeName: 'Українська' },
        de: { slug: 'de', nativeName: 'Deutsch' },
        fr: { slug: 'fr', nativeName: 'Français' },
        ja: { slug: 'ja', nativeName: '日本語' }
      }
    };
    const en = {
      hero: 'ADB at your *fingertips.*',
      cmd: 'Run `su` now',
      tile: 'Tile {n}'
    };

    fs.writeFileSync(path.join(localesDir, 'config.json'), JSON.stringify(config, null, 2));
    fs.writeFileSync(path.join(localesDir, 'en.json'), JSON.stringify(en, null, 2));

    const ru = { hero: 'ADB *под рукой.*', cmd: 'Запустите `su`', tile: 'Плитка {n}' };
    const uk = { hero: 'ADB *під рукою.*', cmd: 'Запустіть `su`', tile: 'Плитка {n}' };
    const de = { hero: 'ADB an *Ihren Fingerspitzen.*', cmd: 'Führen Sie `su` aus', tile: 'Kachel {n}' };
    const fr = { hero: 'ADB *manquant', cmd: 'Exécuter su', tile: 'Tuile' };
    const zhTw = { hero: 'ADB 在*指尖。*', cmd: '執行 `su`', tile: '磚塊 {n}' };

    fs.writeFileSync(path.join(localesDir, 'ru.json'), JSON.stringify(ru, null, 2));
    fs.writeFileSync(path.join(localesDir, 'uk.json'), JSON.stringify(uk, null, 2));
    fs.writeFileSync(path.join(localesDir, 'de.json'), JSON.stringify(de, null, 2));
    fs.writeFileSync(path.join(localesDir, 'fr.json'), JSON.stringify(fr, null, 2));
    fs.writeFileSync(path.join(localesDir, 'zh-TW.json'), JSON.stringify(zhTw, null, 2));

    const crowdinProgress = {
      fileId: 202,
      filePath: '/website/en.json',
      languages: [
        { languageId: 'ru', localeCode: 'ru', name: 'Russian', translationProgress: 100, approvalProgress: 100, words: { total: 10, translated: 10, approved: 10 } },
        { languageId: 'uk', localeCode: 'uk', name: 'Ukrainian', translationProgress: 100, approvalProgress: 100, words: { total: 10, translated: 10, approved: 10 } },
        { languageId: 'de', localeCode: 'de', name: 'German', translationProgress: 100, approvalProgress: 0, words: { total: 10, translated: 10, approved: 0 } },
        { languageId: 'fr', localeCode: 'fr', name: 'French', translationProgress: 100, approvalProgress: 0, words: { total: 10, translated: 10, approved: 0 } },
        { languageId: 'ja', localeCode: 'ja', name: 'Japanese', translationProgress: 100, approvalProgress: 0, words: { total: 10, translated: 10, approved: 0 } },
        { languageId: 'zh-TW', localeCode: 'zh-TW', name: 'Chinese Traditional', translationProgress: 100, approvalProgress: 0, words: { total: 10, translated: 10, approved: 0 } }
      ]
    };

    const publishedLocales = new Map([['ru', ru]]);
    const report = buildStatusReport({
      rootDir: tmp,
      crowdinProgress,
      config,
      sourceStrings: en,
      publishedLocales
    });

    const byCode = new Map(report.entries.map(e => [e.code, e]));
    assert.equal(byCode.get('ru').status, 'Published');
    assert.equal(byCode.get('uk').status, 'Ready (approved)');
    assert.equal(byCode.get('de').status, 'Translated (0% approved)');
    assert.equal(byCode.get('fr').status, 'Needs fixes (3 issues)');
    assert.equal(byCode.get('ja').status, 'On Crowdin (100% tr / 0% appr)');
    assert.equal(byCode.get('zh-TW').status, 'Not in config.json');

    const md = formatMarkdownReport(report);
    assert.match(md, /\| `uk` \| Ukrainian \| 100% \| 100% \| 3\/3 \(100%\) \| 3\/3 \| OK \| Ready \(approved\) \|/);
    assert.match(md, /### Validation Issues/);
    assert.match(md, /`fr` `tile`: missing placeholder \{n\}/);

    const cli = formatConsoleReport(report);
    assert.match(cli, /uk\s+crowdin=100%\/100%appr/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pruneEmptyLocaleFiles removes untracked empty files but keeps tracked and non-empty files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ashellyou-crowdin-prune-'));
  try {
    const localesDir = path.join(tmp, 'locales');
    fs.mkdirSync(localesDir, { recursive: true });
    const en = { hello: 'Hello' };
    fs.writeFileSync(path.join(localesDir, 'en.json'), JSON.stringify(en, null, 2));
    fs.writeFileSync(path.join(localesDir, 'ru.json'), JSON.stringify({ hello: 'Привет' }, null, 2));

    execFileSync('git', ['init'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmp, stdio: 'ignore' });

    fs.writeFileSync(path.join(localesDir, 'ar.json'), '{}\n');
    fs.writeFileSync(path.join(localesDir, 'de.json'), JSON.stringify({ hello: '' }, null, 2));
    fs.writeFileSync(path.join(localesDir, 'uk.json'), JSON.stringify({ hello: 'Привіт' }, null, 2));

    const removed = pruneEmptyLocaleFiles(tmp, en, 'en');
    assert.deepEqual(removed.sort(), ['locales/ar.json', 'locales/de.json']);
    assert.equal(fs.existsSync(path.join(localesDir, 'ar.json')), false);
    assert.equal(fs.existsSync(path.join(localesDir, 'de.json')), false);
    assert.equal(fs.existsSync(path.join(localesDir, 'uk.json')), true);
    assert.equal(fs.existsSync(path.join(localesDir, 'ru.json')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
