import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');

const APP_LANGUAGES = [
  'en', 'ar', 'de', 'es', 'fa', 'fr', 'hi', 'it',
  'ja', 'pt-BR', 'pt-PT', 'ru', 'tr', 'uk', 'vi', 'zh-CN'
];

const RTL_LANGS = new Set(['ar', 'arc', 'dv', 'fa', 'ha', 'he', 'khw', 'ks', 'ku', 'ps', 'ur', 'yi']);

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatInlineCode(str) {
  const parts = String(str).split(/`([^`]+)`/);
  return parts
    .map((part, idx) =>
      idx % 2 === 1
        ? `<code dir="ltr">${escapeHtml(part)}</code>`
        : escapeHtml(part)
    )
    .join('');
}

export function renderHeroTitle(rawTitle) {
  const plain = String(rawTitle).replace(/\*/g, '');
  const segments = String(rawTitle).split('*');
  let wordIndex = 0;
  let html = '';

  segments.forEach((segment, segIdx) => {
    if (!segment) return;
    const isAccent = segIdx % 2 === 1;
    const tokens = segment.split(/(\s+)/);
    for (const token of tokens) {
      if (!token) continue;
      if (/^\s+$/.test(token)) {
        html += ' ';
      } else {
        const cls = isAccent ? 'w w--accent' : 'w';
        html += `<span class="${cls}" aria-hidden="true" style="--i:${wordIndex}">${escapeHtml(token)}</span>`;
        wordIndex++;
      }
    }
  });

  return { plain, wordsHtml: html.trim() };
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

export function flattenStrings(obj, prefix = '') {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      out[fullKey] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      Object.assign(out, flattenStrings(value, fullKey));
    }
  }
  return out;
}

export function mergeWithFallback(source, translation) {
  if (typeof source === 'string') {
    return isNonEmptyString(translation) ? translation : source;
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return source;
  }
  const result = {};
  const trObj = translation && typeof translation === 'object' ? translation : {};
  for (const [key, val] of Object.entries(source)) {
    result[key] = mergeWithFallback(val, trObj[key]);
  }
  return result;
}

export function computeCoverage(source, translation) {
  const sourceFlat = flattenStrings(source);
  const trFlat = flattenStrings(translation);
  const keys = Object.keys(sourceFlat);
  if (keys.length === 0) return { translated: 0, total: 0, ratio: 1 };
  let translated = 0;
  for (const key of keys) {
    if (isNonEmptyString(trFlat[key])) {
      translated++;
    }
  }
  return {
    translated,
    total: keys.length,
    ratio: translated / keys.length
  };
}

/**
 * Validates placeholders, inline code backticks, and accent asterisks against source strings.
 */
export function validateTranslation(source, translation) {
  const sourceFlat = flattenStrings(source);
  const trFlat = flattenStrings(translation);
  const issues = [];

  for (const [key, enVal] of Object.entries(sourceFlat)) {
    const val = trFlat[key];
    if (!isNonEmptyString(val)) continue;

    for (const ph of enVal.match(/\{[a-zA-Z0-9_]+\}/g) || []) {
      if (!val.includes(ph)) {
        issues.push({
          key,
          type: 'placeholder',
          message: `missing placeholder ${ph}`
        });
      }
    }

    const enTicks = (enVal.match(/`/g) || []).length;
    const trTicks = (val.match(/`/g) || []).length;
    if (trTicks !== enTicks) {
      issues.push({
        key,
        type: 'backtick',
        message: `backtick count mismatch (expected ${enTicks}, got ${trTicks})`
      });
    }

    const enStars = (enVal.match(/\*/g) || []).length;
    const trStars = (val.match(/\*/g) || []).length;
    if (trStars !== enStars) {
      issues.push({
        key,
        type: 'asterisk',
        message: `asterisk count mismatch (expected ${enStars}, got ${trStars})`
      });
    }
  }

  return issues;
}

export function resolveLocaleMeta(code, config) {
  const configured = config.locales?.[code] || {};
  const isDefault = code === config.defaultLocale;
  const baseLang = code.split('-')[0].toLowerCase();
  const slug = isDefault ? '' : (configured.slug ?? code.toLowerCase());
  const dir = configured.dir || (RTL_LANGS.has(baseLang) ? 'rtl' : 'ltr');

  let nativeName = configured.nativeName;
  if (!nativeName) {
    try {
      const dn = new Intl.DisplayNames([code], { type: 'language' });
      nativeName = dn.of(code) || code;
    } catch {
      nativeName = code;
    }
  }

  const shortLabel = configured.shortLabel || code.toUpperCase();
  let ogLocale = configured.ogLocale;
  if (!ogLocale) {
    const parts = code.split('-');
    ogLocale = parts.length === 2
      ? `${parts[0].toLowerCase()}_${parts[1].toUpperCase()}`
      : `${baseLang}_${baseLang.toUpperCase()}`;
  }

  const urlPath = slug ? `/${slug}/` : '/';
  return { code, slug, urlPath, nativeName, shortLabel, dir, ogLocale, isDefault };
}

function buildJsonLd(strings, meta, canonicalUrl, plainVersion) {
  return JSON.stringify(
    {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebSite',
          '@id': 'https://ashellyou.com/#website',
          url: canonicalUrl,
          name: 'aShell You',
          inLanguage: meta.code,
          publisher: { '@id': 'https://ashellyou.com/#author' }
        },
        {
          '@type': 'Person',
          '@id': 'https://ashellyou.com/#author',
          name: 'DP Hridayan',
          url: 'https://github.com/DP-Hridayan',
          email: 'mailto:hridayan@ashellyou.com'
        },
        {
          '@type': 'SoftwareApplication',
          '@id': 'https://ashellyou.com/#app',
          name: 'aShell You',
          alternateName: 'aShellYou',
          description: strings.meta.description,
          url: 'https://ashellyou.com/',
          image: 'https://ashellyou.com/assets/og.png',
          screenshot: [
            'https://ashellyou.com/assets/screens/home.webp',
            'https://ashellyou.com/assets/screens/shell.webp',
            'https://ashellyou.com/assets/screens/mirror.webp',
            'https://ashellyou.com/assets/screens/logcat.webp',
            'https://ashellyou.com/assets/screens/fastboot.webp'
          ],
          applicationCategory: 'DeveloperApplication',
          applicationSubCategory: strings.meta.appSubCategory,
          operatingSystem: strings.meta.operatingSystem,
          softwareVersion: plainVersion,
          downloadUrl: 'https://github.com/DP-Hridayan/aShellYou/releases/latest',
          installUrl: 'https://f-droid.org/packages/in.hridayan.ashell',
          license: 'https://www.gnu.org/licenses/gpl-3.0.html',
          isAccessibleForFree: true,
          inLanguage: APP_LANGUAGES,
          offers: {
            '@type': 'Offer',
            price: '0',
            priceCurrency: 'USD'
          },
          author: { '@id': 'https://ashellyou.com/#author' },
          featureList: Object.values(strings.schema.features),
          sameAs: [
            'https://github.com/DP-Hridayan/aShellYou',
            'https://f-droid.org/packages/in.hridayan.ashell',
            'https://apt.izzysoft.de/fdroid/index/apk/in.hridayan.ashell',
            'https://t.me/aShellYou',
            'https://crowdin.com/project/ashellyou'
          ]
        }
      ]
    },
    null,
    2
  );
}

function buildFooterCredit(creditTemplate) {
  const authorLink = '<a href="https://github.com/DP-Hridayan" target="_blank" rel="noopener">DP Hridayan</a>';
  const emailLink = '<a href="mailto:hridayan@ashellyou.com">hridayan@ashellyou.com</a>';
  return escapeHtml(creditTemplate)
    .replace(/\{author\}/g, authorLink)
    .replace(/\{email\}/g, emailLink);
}

function getNested(obj, dotPath) {
  let cur = obj;
  for (const part of dotPath.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function renderTemplate(template, context) {
  return template.replace(
    /\{\{\{([a-zA-Z0-9_.]+)\}\}\}|\{\{([a-zA-Z0-9_.]+)\}\}/g,
    (_, rawKey, escapedKey) => {
      const key = rawKey || escapedKey;
      const val = getNested(context, key);
      if (val === undefined) {
        throw new Error(`Missing ${rawKey ? 'raw' : 'escaped'} template key: ${key}`);
      }
      return rawKey ? String(val) : escapeHtml(val);
    }
  );
}

export function buildSitemap(builtLocales, baseUrl, lastmod) {
  const defaultMeta = builtLocales.find(l => l.isDefault) || builtLocales[0];
  const alternateTags = [
    ...builtLocales.map(
      l => `    <xhtml:link rel="alternate" hreflang="${escapeHtml(l.code)}" href="${escapeHtml(baseUrl + l.urlPath)}"/>`
    ),
    `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeHtml(baseUrl + defaultMeta.urlPath)}"/>`
  ].join('\n');

  const images = [
    'https://ashellyou.com/assets/og.png',
    'https://ashellyou.com/assets/screens/home.webp',
    'https://ashellyou.com/assets/screens/shell.webp',
    'https://ashellyou.com/assets/screens/mirror.webp',
    'https://ashellyou.com/assets/screens/logcat.webp',
    'https://ashellyou.com/assets/screens/fastboot.webp'
  ]
    .map(img => `    <image:image><image:loc>${img}</image:loc></image:image>`)
    .join('\n');

  const urls = builtLocales
    .map(l => {
      const priority = l.isDefault ? '1.0' : '0.9';
      const imageBlock = l.isDefault ? `\n${images}` : '';
      return `  <url>
    <loc>${escapeHtml(baseUrl + l.urlPath)}</loc>
    <lastmod>${escapeHtml(lastmod)}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>${priority}</priority>
${alternateTags}${imageBlock}
  </url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls}
</urlset>
`;
}

export function buildSite({
  rootDir = DEFAULT_ROOT,
  outDir = DEFAULT_ROOT,
  minCoverage
} = {}) {
  const localesDir = path.join(rootDir, 'locales');
  const configPath = path.join(localesDir, 'config.json');
  const templatePath = path.join(rootDir, 'src', 'index.template.html');
  const statsPath = path.join(rootDir, 'stats.json');
  const existingSitemapPath = path.join(rootDir, 'sitemap.xml');

  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const threshold = minCoverage ?? config.minCoverage ?? 0.8;
  const template = fs.readFileSync(templatePath, 'utf8');
  const stats = fs.existsSync(statsPath)
    ? JSON.parse(fs.readFileSync(statsPath, 'utf8'))
    : { version: 'v8.0.0' };
  const versionTag = stats.version || 'v8.0.0';
  const plainVersion = versionTag.replace(/^[vV]/, '');

  const sourcePath = path.join(localesDir, `${config.defaultLocale}.json`);
  const sourceStrings = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));

  const localeFiles = fs
    .readdirSync(localesDir)
    .filter(f => f.endsWith('.json') && f !== 'config.json')
    .sort();

  const candidates = [];
  for (const file of localeFiles) {
    const code = file.slice(0, -'.json'.length);
    const raw = JSON.parse(fs.readFileSync(path.join(localesDir, file), 'utf8'));
    const coverage = code === config.defaultLocale
      ? { translated: 1, total: 1, ratio: 1 }
      : computeCoverage(sourceStrings, raw);

    if (code !== config.defaultLocale && coverage.ratio < threshold) {
      continue;
    }

    const meta = resolveLocaleMeta(code, config);
    const merged = code === config.defaultLocale ? sourceStrings : mergeWithFallback(sourceStrings, raw);
    candidates.push({ meta, strings: merged, coverage });
  }

  candidates.sort((a, b) => {
    if (a.meta.isDefault) return -1;
    if (b.meta.isDefault) return 1;
    return a.meta.code.localeCompare(b.meta.code);
  });

  const builtLocales = candidates.map(c => c.meta);
  const baseUrl = (config.baseUrl || 'https://ashellyou.com').replace(/\/+$/, '');
  const defaultMeta = builtLocales.find(l => l.isDefault) || builtLocales[0];

  // Clean stale generated locale directories in outDir if they were previously built by build-i18n
  const activeSlugs = new Set(builtLocales.map(l => l.slug).filter(Boolean));
  if (fs.existsSync(outDir)) {
    for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (activeSlugs.has(entry.name)) continue;
      const candidateIndex = path.join(outDir, entry.name, 'index.html');
      if (!fs.existsSync(candidateIndex)) continue;
      const content = fs.readFileSync(candidateIndex, 'utf8');
      if (content.includes('<!-- generated-by: build-i18n -->')) {
        fs.rmSync(path.join(outDir, entry.name), { recursive: true, force: true });
      }
    }
  }

  const hreflangLinks = [
    ...builtLocales.map(
      l => `    <link rel="alternate" hreflang="${escapeHtml(l.code)}" href="${escapeHtml(baseUrl + l.urlPath)}">`
    ),
    `    <link rel="alternate" hreflang="x-default" href="${escapeHtml(baseUrl + defaultMeta.urlPath)}">`
  ].join('\n');

  const clientLocales = builtLocales.map(l => ({
    code: l.code,
    nativeName: l.nativeName,
    url: l.urlPath
  }));

  fs.mkdirSync(outDir, { recursive: true });
  const writtenFiles = [];

  for (const { meta, strings } of candidates) {
    const canonicalUrl = `${baseUrl}${meta.urlPath}`;
    const ogAlternateLocales = builtLocales
      .filter(l => l.code !== meta.code)
      .map(l => `    <meta property="og:locale:alternate" content="${escapeHtml(l.ogLocale)}">`)
      .join('\n');

    const menuItemsHtml = builtLocales
      .map(l => {
        const active = l.code === meta.code;
        const currentAttr = active ? ' aria-current="page" class="is-active"' : '';
        const checkIcon = active
          ? '<span class="ms lang-menu__check" aria-hidden="true">check</span>'
          : '';
        return `                        <li><a href="${escapeHtml(l.urlPath)}" hreflang="${escapeHtml(l.code)}" lang="${escapeHtml(l.code)}" dir="${escapeHtml(l.dir)}"${currentAttr}><span>${escapeHtml(l.nativeName)}</span>${checkIcon}</a></li>`;
      })
      .join('\n');

    const footerLinksHtml = builtLocales.length > 1
      ? `        <nav class="foot__langs" aria-label="${escapeHtml(strings.langSwitcher.menuAria)}">\n` +
        builtLocales
          .map(l => {
            const currentAttr = l.code === meta.code ? ' aria-current="page"' : '';
            return `            <a href="${escapeHtml(l.urlPath)}" hreflang="${escapeHtml(l.code)}" lang="${escapeHtml(l.code)}" dir="${escapeHtml(l.dir)}"${currentAttr}>${escapeHtml(l.nativeName)}</a>`;
          })
          .join('\n') +
        `\n        </nav>`
      : '';

    const heroRendered = renderHeroTitle(strings.hero.title);
    const jsonLd = buildJsonLd(strings, meta, canonicalUrl, plainVersion);

    const i18nClientPayload = {
      lang: meta.code,
      defaultLocale: config.defaultLocale,
      locales: clientLocales,
      strings: {
        langSwitcher: {
          promptText: strings.langSwitcher.promptText,
          promptSwitch: strings.langSwitcher.promptSwitch,
          promptDismiss: strings.langSwitcher.promptDismiss
        },
        numbers: {
          compactThousand: strings.numbers.compactThousand,
          compactMillion: strings.numbers.compactMillion
        },
        qsDemo: strings.qsDemo,
        yours: {
          seedAria: strings.yours.seedAria
        }
      }
    };
    const i18nScriptJson = JSON.stringify(i18nClientPayload).replace(/</g, '\\u003c');

    const context = {
      ...strings,
      head: {
        lang: meta.code,
        dir: meta.dir,
        canonicalUrl,
        hreflangLinks,
        ogLocale: meta.ogLocale,
        ogAlternateLocales,
        jsonLd
      },
      hero: {
        ...strings.hero,
        titlePlain: heroRendered.plain,
        titleWords: heroRendered.wordsHtml
      },
      home: {
        ...strings.home,
        cards: {
          ...strings.home.cards,
          localAdb: {
            ...strings.home.cards.localAdb,
            body: formatInlineCode(strings.home.cards.localAdb.body)
          },
          wirelessAdb: {
            ...strings.home.cards.wirelessAdb,
            body: formatInlineCode(strings.home.cards.wirelessAdb.body)
          }
        }
      },
      tour: {
        ...strings.tour,
        shell: {
          ...strings.tour.shell,
          body: formatInlineCode(strings.tour.shell.body)
        }
      },
      langSwitcher: {
        ...strings.langSwitcher,
        shortLabel: meta.shortLabel,
        nativeName: meta.nativeName,
        crowdinUrl: config.crowdinUrl || 'https://crowdin.com/project/ashellyou',
        menuItemsHtml,
        footerLinksHtml
      },
      footer: {
        ...strings.footer,
        creditHtml: buildFooterCredit(strings.footer.credit)
      },
      stats: {
        versionTag
      },
      i18nScriptJson
    };

    const html = renderTemplate(template, context);
    const targetPath = meta.slug
      ? path.join(outDir, meta.slug, 'index.html')
      : path.join(outDir, 'index.html');
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, html, 'utf8');
    writtenFiles.push(targetPath);
  }

  const statsDate = stats.updated ? String(stats.updated).slice(0, 10) : '';
  let existingLastmod = '';
  if (fs.existsSync(existingSitemapPath)) {
    const m = fs.readFileSync(existingSitemapPath, 'utf8').match(/<lastmod>([^<]+)<\/lastmod>/);
    if (m) existingLastmod = m[1];
  }
  const lastmod = [statsDate, existingLastmod].filter(Boolean).sort().pop()
    || new Date().toISOString().slice(0, 10);

  const sitemapXml = buildSitemap(builtLocales, baseUrl, lastmod);
  const sitemapOutPath = path.join(outDir, 'sitemap.xml');
  fs.writeFileSync(sitemapOutPath, sitemapXml, 'utf8');
  writtenFiles.push(sitemapOutPath);

  return { builtLocales, writtenFiles };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--root-dir' && argv[i + 1]) {
      opts.rootDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--min-coverage' && argv[i + 1]) {
      opts.minCoverage = Number(argv[++i]);
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const result = buildSite(parseCliArgs(process.argv.slice(2)));
  console.log(
    `Built ${result.builtLocales.length} locale(s): ${result.builtLocales.map(l => l.code).join(', ')}`
  );
}
