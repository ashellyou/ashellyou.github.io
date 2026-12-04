import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeCoverage,
  flattenStrings,
  resolveLocaleMeta,
  validateTranslation
} from './build-i18n.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..');
const CROWDIN_API_BASE = 'https://api.crowdin.com/api/v2';
const PAGE_LIMIT = 500;

function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1])) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function unquoteYamlValue(value) {
  const trimmed = String(value).trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeCrowdinPath(rawPath) {
  const cleaned = String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/');
  if (!cleaned) return '';
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

/**
 * Parses the first file mapping entry and language mapping from crowdin.yml.
 */
export function parseCrowdinConfig(rawYaml) {
  let source = '';
  let dest = '';
  let translation = '';
  const twoLettersMapping = {};

  let inFiles = false;
  let inLanguagesMapping = false;
  let inTwoLettersCode = false;
  let languagesMappingIndent = -1;
  let twoLettersIndent = -1;

  for (const rawLine of String(rawYaml).split(/\r?\n/)) {
    const clean = stripYamlComment(rawLine).replace(/\s+$/, '');
    if (!clean.trim()) continue;

    const indent = clean.length - clean.trimStart().length;
    const trimmed = clean.trim();

    if (indent === 0) {
      inFiles = trimmed.startsWith('files:');
      inLanguagesMapping = false;
      inTwoLettersCode = false;
      continue;
    }

    if (!inFiles) continue;

    if (inTwoLettersCode && indent <= twoLettersIndent) {
      inTwoLettersCode = false;
    }
    if (inLanguagesMapping && indent <= languagesMappingIndent) {
      inLanguagesMapping = false;
      inTwoLettersCode = false;
    }

    const kvMatch = trimmed.match(/^(?:-\s+)?([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kvMatch) continue;
    const [, key, rawVal] = kvMatch;

    if (inTwoLettersCode) {
      if (rawVal) {
        twoLettersMapping[key] = unquoteYamlValue(rawVal);
      }
      continue;
    }

    if (key === 'languages_mapping') {
      inLanguagesMapping = true;
      languagesMappingIndent = indent;
      continue;
    }

    if (inLanguagesMapping && key === 'two_letters_code') {
      inTwoLettersCode = true;
      twoLettersIndent = indent;
      continue;
    }

    if (key === 'source' && !source) {
      source = normalizeCrowdinPath(unquoteYamlValue(rawVal));
    } else if (key === 'dest' && !dest) {
      dest = normalizeCrowdinPath(unquoteYamlValue(rawVal));
    } else if (key === 'translation' && !translation) {
      translation = normalizeCrowdinPath(unquoteYamlValue(rawVal));
    }
  }

  return {
    source: source || '/locales/en.json',
    dest: dest || source || '/website/en.json',
    translation: translation || '/locales/%two_letters_code%.json',
    twoLettersMapping
  };
}

/**
 * Resolves a Crowdin language entry to the repository locale file code.
 */
export function mapCrowdinLanguageCode(languageId, twoLettersCode, crowdinConfig) {
  const id = String(languageId || '').trim();
  const mapping = crowdinConfig?.twoLettersMapping || {};
  if (id && mapping[id]) {
    return mapping[id];
  }
  const two = String(twoLettersCode || '').trim();
  if (two) {
    return two;
  }
  return id;
}

async function fetchCrowdinPaginated(apiPath, token, fetchImpl = fetch) {
  const items = [];
  let offset = 0;

  while (true) {
    const sep = apiPath.includes('?') ? '&' : '?';
    const url = `${CROWDIN_API_BASE}${apiPath}${sep}limit=${PAGE_LIMIT}&offset=${offset}`;
    const res = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      }
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Crowdin API ${res.status} for ${apiPath}: ${body.slice(0, 300)}`);
    }
    const payload = await res.json();
    const batch = Array.isArray(payload?.data) ? payload.data : [];
    if (batch.length === 0) break;
    items.push(...batch);
    if (batch.length < PAGE_LIMIT) break;
    offset += PAGE_LIMIT;
  }

  return items;
}

/**
 * Fetches live translation and approval progress scoped to the website source file on Crowdin.
 */
export async function fetchWebsiteCrowdinProgress({
  projectId,
  token,
  crowdinConfig,
  fetchImpl = fetch
}) {
  if (!projectId || !token) {
    throw new Error('CROWDIN_PROJECT_ID and CROWDIN_PERSONAL_TOKEN are required');
  }

  const targetDest = normalizeCrowdinPath(crowdinConfig?.dest || '/website/en.json');
  const files = await fetchCrowdinPaginated(`/projects/${projectId}/files`, token, fetchImpl);
  const fileEntries = files.map(item => item.data || item);
  const websiteFile = fileEntries.find(
    f => normalizeCrowdinPath(f.path || f.name) === targetDest && (f.status == null || f.status === 'active')
  );

  if (!websiteFile) {
    const knownPaths = fileEntries.map(f => normalizeCrowdinPath(f.path || f.name));
    throw new Error(`Website file ${targetDest} not found in Crowdin project. Found: ${knownPaths.join(', ')}`);
  }

  const [projectLangItems, fileProgressItems] = await Promise.all([
    fetchCrowdinPaginated(`/projects/${projectId}/languages/progress`, token, fetchImpl),
    fetchCrowdinPaginated(`/projects/${projectId}/files/${websiteFile.id}/languages/progress`, token, fetchImpl)
  ]);

  const langMetaById = new Map();
  for (const item of projectLangItems) {
    const data = item.data || item;
    const meta = data.language || {};
    const id = String(data.languageId || meta.id || '');
    if (id) {
      langMetaById.set(id, meta);
    }
  }

  const languages = [];
  for (const item of fileProgressItems) {
    const data = item.data || item;
    const languageId = String(data.languageId || '');
    if (!languageId) continue;

    const meta = langMetaById.get(languageId) || data.language || {};
    const localeCode = mapCrowdinLanguageCode(languageId, meta.twoLettersCode, crowdinConfig);
    const words = data.words || {};
    const phrases = data.phrases || {};

    languages.push({
      languageId,
      localeCode,
      name: String(meta.name || languageId),
      translationProgress: Number(data.translationProgress ?? 0),
      approvalProgress: Number(data.approvalProgress ?? 0),
      words: {
        total: Number(words.total ?? 0),
        translated: Number(words.translated ?? 0),
        approved: Number(words.approved ?? 0)
      },
      phrases: {
        total: Number(phrases.total ?? 0),
        translated: Number(phrases.translated ?? 0),
        approved: Number(phrases.approved ?? 0)
      }
    });
  }

  return {
    fileId: websiteFile.id,
    filePath: normalizeCrowdinPath(websiteFile.path || websiteFile.name),
    languages
  };
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function readLocaleFilesFromDir(localesDir, defaultLocale = 'en') {
  const result = new Map();
  if (!fs.existsSync(localesDir)) return result;

  const files = fs
    .readdirSync(localesDir)
    .filter(f => f.endsWith('.json') && f !== 'config.json' && f !== `${defaultLocale}.json`)
    .sort();

  for (const file of files) {
    const code = file.slice(0, -'.json'.length);
    result.set(code, readJsonFile(path.join(localesDir, file)));
  }
  return result;
}

export function readLocaleFilesFromGitRef(rootDir, ref, defaultLocale = 'en') {
  const result = new Map();
  const listOut = execFileSync('git', ['ls-tree', '-r', '--name-only', ref, 'locales'], {
    cwd: rootDir,
    encoding: 'utf8'
  });

  const files = listOut
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(f => f.startsWith('locales/') && f.endsWith('.json'))
    .filter(f => f !== 'locales/config.json' && f !== `locales/${defaultLocale}.json`)
    .sort();

  for (const file of files) {
    const code = path.posix.basename(file, '.json');
    const content = execFileSync('git', ['show', `${ref}:${file}`], {
      cwd: rootDir,
      encoding: 'utf8'
    });
    result.set(code, JSON.parse(content));
  }
  return result;
}

function isGitRepo(rootDir) {
  return fs.existsSync(path.join(rootDir, '.git'));
}

function readHeadLocaleFiles(rootDir, defaultLocale) {
  if (!isGitRepo(rootDir)) return null;
  try {
    return readLocaleFilesFromGitRef(rootDir, 'HEAD', defaultLocale);
  } catch {
    return null;
  }
}

function isGitTrackedInHead(rootDir, relPath) {
  try {
    execFileSync('git', ['cat-file', '-e', `HEAD:${relPath}`], {
      cwd: rootDir,
      stdio: 'ignore'
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes newly downloaded untracked locale files that have zero translated keys.
 */
export function pruneEmptyLocaleFiles(rootDir, sourceStrings, defaultLocale = 'en') {
  const localesDir = path.join(rootDir, 'locales');
  const localeMap = readLocaleFilesFromDir(localesDir, defaultLocale);
  const removed = [];

  for (const [code, data] of localeMap.entries()) {
    const coverage = computeCoverage(sourceStrings, data);
    if (coverage.translated > 0) continue;
    const relPath = `locales/${code}.json`;
    if (isGitTrackedInHead(rootDir, relPath)) continue;
    fs.unlinkSync(path.join(rootDir, relPath));
    removed.push(relPath);
  }

  return removed;
}

function countDistinctFromEnglish(sourceFlat, translationFlat) {
  let distinct = 0;
  for (const [key, enVal] of Object.entries(sourceFlat)) {
    const trVal = translationFlat[key];
    if (typeof trVal === 'string' && trVal.trim() !== '' && trVal !== enVal) {
      distinct++;
    }
  }
  return distinct;
}

function hasTranslationDiff(sourceFlat, leftFlat, rightFlat) {
  if (!leftFlat || !rightFlat) return false;
  for (const key of Object.keys(sourceFlat)) {
    if ((leftFlat[key] || '') !== (rightFlat[key] || '')) {
      return true;
    }
  }
  return false;
}

function classifyLocaleStatus({
  inConfig,
  publishedOnMain,
  changedFromMain,
  meetsCoverage,
  hasFile,
  issues,
  crowdinEntry
}) {
  if (issues.length > 0) {
    return `Needs fixes (${issues.length} issue${issues.length === 1 ? '' : 's'})`;
  }
  if (publishedOnMain) {
    return changedFromMain ? 'Published (update pending)' : 'Published';
  }
  if (!inConfig) {
    return 'Not in config.json';
  }
  if (hasFile && meetsCoverage) {
    if (crowdinEntry) {
      return crowdinEntry.approvalProgress === 100
        ? 'Ready (approved)'
        : `Translated (${crowdinEntry.approvalProgress}% approved)`;
    }
    return 'Ready (>=80% valid)';
  }
  if (crowdinEntry) {
    if (crowdinEntry.approvalProgress === 100 && crowdinEntry.translationProgress === 100) {
      return 'Ready on Crowdin (approved)';
    }
    if (crowdinEntry.translationProgress > 0) {
      return `On Crowdin (${crowdinEntry.translationProgress}% tr / ${crowdinEntry.approvalProgress}% appr)`;
    }
    return 'Not started';
  }
  if (hasFile) {
    return 'Incomplete (<80%)';
  }
  return 'Missing locally';
}

/**
 * Builds a unified status report combining config.json, local/git locale files, and Crowdin API progress.
 */
export function buildStatusReport({
  rootDir = DEFAULT_ROOT,
  ref = null,
  crowdinProgress = null,
  config,
  sourceStrings,
  publishedLocales = null
}) {
  const localesDir = path.join(rootDir, 'locales');
  const resolvedConfig = config || readJsonFile(path.join(localesDir, 'config.json'));
  const defaultLocale = resolvedConfig.defaultLocale || 'en';
  const threshold = resolvedConfig.minCoverage ?? 0.8;
  const resolvedSource = sourceStrings || readJsonFile(path.join(localesDir, `${defaultLocale}.json`));
  const sourceFlat = flattenStrings(resolvedSource);

  const workspaceLocales = readLocaleFilesFromDir(localesDir, defaultLocale);
  const headLocales = publishedLocales || readHeadLocaleFiles(rootDir, defaultLocale) || workspaceLocales;
  const inspectedLocales = ref
    ? readLocaleFilesFromGitRef(rootDir, ref, defaultLocale)
    : workspaceLocales;

  const crowdinByCode = new Map();
  for (const lang of crowdinProgress?.languages || []) {
    crowdinByCode.set(lang.localeCode, lang);
  }

  const configuredCodes = Object.keys(resolvedConfig.locales || {}).filter(c => c !== defaultLocale);
  const extraCodes = new Set([
    ...inspectedLocales.keys(),
    ...headLocales.keys(),
    ...crowdinByCode.keys()
  ]);
  for (const code of configuredCodes) {
    extraCodes.delete(code);
  }
  const orderedCodes = [...configuredCodes, ...[...extraCodes].sort()];

  const entries = orderedCodes.map(code => {
    const inConfig = Boolean(resolvedConfig.locales?.[code]);
    const meta = resolveLocaleMeta(code, resolvedConfig);
    const crowdinEntry = crowdinByCode.get(code) || null;
    const inspectedData = inspectedLocales.get(code) || null;
    const headData = headLocales.get(code) || null;

    const headCoverage = headData ? computeCoverage(resolvedSource, headData) : null;
    const publishedOnMain = Boolean(headCoverage && headCoverage.ratio >= threshold && inConfig);

    const fileCoverage = inspectedData ? computeCoverage(resolvedSource, inspectedData) : null;
    const inspectedFlat = inspectedData ? flattenStrings(inspectedData) : null;
    const headFlat = headData ? flattenStrings(headData) : null;
    const distinctFromEnglish = inspectedFlat
      ? countDistinctFromEnglish(sourceFlat, inspectedFlat)
      : null;
    const changedFromMain = Boolean(
      publishedOnMain && inspectedFlat && headFlat && hasTranslationDiff(sourceFlat, headFlat, inspectedFlat)
    );
    const issues = inspectedData ? validateTranslation(resolvedSource, inspectedData) : [];
    const meetsCoverage = Boolean(fileCoverage && fileCoverage.ratio >= threshold);

    const status = classifyLocaleStatus({
      inConfig,
      publishedOnMain,
      changedFromMain,
      meetsCoverage,
      hasFile: Boolean(inspectedData),
      issues,
      crowdinEntry
    });

    return {
      code,
      crowdinLanguageId: crowdinEntry?.languageId || null,
      name: crowdinEntry?.name || meta.nativeName,
      inConfig,
      publishedOnMain,
      crowdinTranslatedPct: crowdinEntry ? crowdinEntry.translationProgress : null,
      crowdinApprovedPct: crowdinEntry ? crowdinEntry.approvalProgress : null,
      wordsRemaining: crowdinEntry
        ? Math.max(0, crowdinEntry.words.total - crowdinEntry.words.translated)
        : null,
      fileCoverage,
      distinctFromEnglish,
      issues,
      status
    };
  });

  return {
    sourceKeyCount: Object.keys(sourceFlat).length,
    minCoverage: threshold,
    inspectedSource: ref ? `git:${ref}` : 'workspace',
    crowdinFilePath: crowdinProgress?.filePath || null,
    summary: {
      totalConfigured: configuredCodes.length,
      publishedCount: entries.filter(e => e.publishedOnMain).length,
      approvedOnCrowdinCount: entries.filter(e => e.crowdinApprovedPct === 100).length,
      validReadyCount: entries.filter(
        e => e.inConfig && e.issues.length === 0 && e.fileCoverage && e.fileCoverage.ratio >= threshold
      ).length,
      needsFixesCount: entries.filter(e => e.issues.length > 0).length
    },
    entries
  };
}

export function formatMarkdownReport(report, { apiError = null } = {}) {
  const hasCrowdin = report.entries.some(e => e.crowdinTranslatedPct !== null);
  const lines = [
    '## Website Localization Status',
    '',
    `- **Source strings**: ${report.sourceKeyCount} keys (\`locales/en.json\`)`,
    `- **Publish threshold**: ${Math.round(report.minCoverage * 100)}% coverage`,
    `- **Inspected files**: \`${report.inspectedSource}\``,
    `- **Published on \`main\`**: ${report.summary.publishedCount} / ${report.summary.totalConfigured} configured locales`
  ];

  if (report.crowdinFilePath) {
    lines.push(`- **Crowdin file**: \`${report.crowdinFilePath}\` (${report.summary.approvedOnCrowdinCount} language(s) 100% approved)`);
  } else if (apiError) {
    lines.push(`- **Crowdin API**: unavailable (${apiError})`);
  } else {
    lines.push('- **Crowdin API**: skipped (set `CROWDIN_PROJECT_ID` and `CROWDIN_PERSONAL_TOKEN` for live Crowdin progress)');
  }

  lines.push('');

  if (hasCrowdin) {
    lines.push('| Locale | Language | Crowdin Translated | Crowdin Approved | Local Coverage | Distinct from EN | Validation | Status |');
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const e of report.entries) {
      const codeCol = e.crowdinLanguageId && e.crowdinLanguageId !== e.code
        ? `\`${e.code}\` (\`${e.crowdinLanguageId}\`)`
        : `\`${e.code}\``;
      const trCol = e.crowdinTranslatedPct !== null ? `${e.crowdinTranslatedPct}%` : '—';
      const apCol = e.crowdinApprovedPct !== null ? `${e.crowdinApprovedPct}%` : '—';
      const covCol = e.fileCoverage
        ? `${e.fileCoverage.translated}/${e.fileCoverage.total} (${Math.round(e.fileCoverage.ratio * 100)}%)`
        : '—';
      const distCol = e.distinctFromEnglish !== null ? `${e.distinctFromEnglish}/${report.sourceKeyCount}` : '—';
      const valCol = e.fileCoverage ? (e.issues.length === 0 ? 'OK' : `${e.issues.length} issue(s)`) : '—';
      lines.push(`| ${codeCol} | ${e.name} | ${trCol} | ${apCol} | ${covCol} | ${distCol} | ${valCol} | ${e.status} |`);
    }
  } else {
    lines.push('| Locale | Language | File Coverage | Distinct from EN | Validation | Status |');
    lines.push('|---|---|---|---|---|---|');
    for (const e of report.entries) {
      const covCol = e.fileCoverage
        ? `${e.fileCoverage.translated}/${e.fileCoverage.total} (${Math.round(e.fileCoverage.ratio * 100)}%)`
        : '—';
      const distCol = e.distinctFromEnglish !== null ? `${e.distinctFromEnglish}/${report.sourceKeyCount}` : '—';
      const valCol = e.fileCoverage ? (e.issues.length === 0 ? 'OK' : `${e.issues.length} issue(s)`) : '—';
      lines.push(`| \`${e.code}\` | ${e.name} | ${covCol} | ${distCol} | ${valCol} | ${e.status} |`);
    }
  }

  const withIssues = report.entries.filter(e => e.issues.length > 0);
  if (withIssues.length > 0) {
    lines.push('', '### Validation Issues (must fix before publishing)');
    for (const e of withIssues) {
      for (const iss of e.issues) {
        lines.push(`- \`${e.code}\` \`${iss.key}\`: ${iss.message}`);
      }
    }
  }

  return lines.join('\n') + '\n';
}

export function formatConsoleReport(report, { apiError = null } = {}) {
  const lines = [
    `Website localization status (${report.inspectedSource}, ${report.sourceKeyCount} keys, minCoverage=${Math.round(report.minCoverage * 100)}%)`
  ];
  if (report.crowdinFilePath) {
    lines.push(`Crowdin file: ${report.crowdinFilePath}`);
  } else if (apiError) {
    lines.push(`Crowdin API unavailable: ${apiError}`);
  }

  for (const e of report.entries) {
    const crowdinPart = e.crowdinTranslatedPct !== null
      ? `crowdin=${String(e.crowdinTranslatedPct).padStart(3)}%/${String(e.crowdinApprovedPct).padStart(3)}%appr`
      : 'crowdin=n/a';
    const filePart = e.fileCoverage
      ? `file=${e.fileCoverage.translated}/${e.fileCoverage.total} (distinct=${e.distinctFromEnglish})`
      : 'file=missing';
    const valPart = e.fileCoverage
      ? (e.issues.length === 0 ? 'valid=OK' : `valid=${e.issues.length} issue(s)`)
      : 'valid=n/a';
    lines.push(`${e.code.padEnd(7)} ${crowdinPart.padEnd(23)} ${filePart.padEnd(28)} ${valPart.padEnd(18)} ${e.status}`);
  }

  const withIssues = report.entries.filter(e => e.issues.length > 0);
  if (withIssues.length > 0) {
    lines.push('', 'Validation issues:');
    for (const e of withIssues) {
      for (const iss of e.issues) {
        lines.push(`  - ${e.code} ${iss.key}: ${iss.message}`);
      }
    }
  }
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const opts = {
    rootDir: DEFAULT_ROOT,
    ref: null,
    summaryFile: null,
    prBodyFile: null,
    json: false,
    noApi: false,
    requireApi: false,
    pruneEmpty: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root-dir' && argv[i + 1]) opts.rootDir = path.resolve(argv[++i]);
    else if (arg === '--ref' && argv[i + 1]) opts.ref = argv[++i];
    else if (arg === '--summary-file' && argv[i + 1]) opts.summaryFile = path.resolve(argv[++i]);
    else if (arg === '--pr-body-file' && argv[i + 1]) opts.prBodyFile = path.resolve(argv[++i]);
    else if (arg === '--json') opts.json = true;
    else if (arg === '--no-api') opts.noApi = true;
    else if (arg === '--require-api') opts.requireApi = true;
    else if (arg === '--prune-empty') opts.pruneEmpty = true;
  }
  return opts;
}

async function main(argv) {
  const opts = parseCliArgs(argv);
  const configPath = path.join(opts.rootDir, 'locales', 'config.json');
  const config = readJsonFile(configPath);
  const defaultLocale = config.defaultLocale || 'en';
  const sourceStrings = readJsonFile(path.join(opts.rootDir, 'locales', `${defaultLocale}.json`));

  if (opts.pruneEmpty && !opts.ref) {
    const removed = pruneEmptyLocaleFiles(opts.rootDir, sourceStrings, defaultLocale);
    if (removed.length > 0) {
      console.log(`Pruned ${removed.length} empty locale file(s): ${removed.join(', ')}`);
    }
  }

  const crowdinYamlPath = path.join(opts.rootDir, 'crowdin.yml');
  const crowdinConfig = fs.existsSync(crowdinYamlPath)
    ? parseCrowdinConfig(fs.readFileSync(crowdinYamlPath, 'utf8'))
    : parseCrowdinConfig('');

  const projectId = process.env.CROWDIN_PROJECT_ID || '';
  const token = process.env.CROWDIN_PERSONAL_TOKEN || '';

  let crowdinProgress = null;
  let apiError = null;

  if (!opts.noApi && projectId && token) {
    try {
      crowdinProgress = await fetchWebsiteCrowdinProgress({
        projectId,
        token,
        crowdinConfig
      });
    } catch (err) {
      apiError = err instanceof Error ? err.message : String(err);
      if (opts.requireApi) {
        throw err;
      }
    }
  }

  const report = buildStatusReport({
    rootDir: opts.rootDir,
    ref: opts.ref,
    crowdinProgress,
    config,
    sourceStrings
  });

  const markdown = formatMarkdownReport(report, { apiError });
  if (opts.summaryFile) {
    fs.mkdirSync(path.dirname(opts.summaryFile), { recursive: true });
    fs.appendFileSync(opts.summaryFile, `${markdown}\n`, 'utf8');
  }
  if (opts.prBodyFile) {
    fs.mkdirSync(path.dirname(opts.prBodyFile), { recursive: true });
    const prBody = [
      'Automated pull request with updated website translations from Crowdin.',
      '',
      markdown,
      '> Preview builds and validation run automatically in `Build localized pages`. Only languages with >= 80% coverage and zero validation errors should be published to `main`.'
    ].join('\n');
    fs.writeFileSync(opts.prBodyFile, prBody, 'utf8');
  }

  if (opts.json) {
    console.log(JSON.stringify({ ...report, apiError }, null, 2));
  } else {
    console.log(formatConsoleReport(report, { apiError }));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main(process.argv.slice(2)).catch(err => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
