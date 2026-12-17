import type { TranslationEntry } from '../types/workspace';

export type ValidationIssue = {
  entryId: string;
  file: string;
  kind: 'placeholder' | 'markup' | 'escape' | 'encoding' | 'bracket';
  detail: string;
};

export type ValidationSummary = {
  totalChecked: number;
  placeholderIssues: ValidationIssue[];
  markupIssues: ValidationIssue[];
  escapeIssues: ValidationIssue[];
  encodingIssues: ValidationIssue[];
  bracketIssues: ValidationIssue[];
  allIssues: ValidationIssue[];
};

const PLACEHOLDER_RE =
  /\{[A-Za-z0-9_.:-]+\}|%\d*\$?[-+0 #]*\d*(?:\.\d+)?[sdifuoxXgGeEcpaA]|\\[cvnNiIgG](?:\[\d+\]|<[^>]+>)?|\$[A-Za-z0-9_]+/g;
const MARKUP_RE = /<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:=[^>]*)?>|\[\/?[a-zA-Z][a-zA-Z0-9_-]*(?:=[^\]]*)?\]/g;
const ESCAPE_RE = /\\n|\\r|\\t/g;

function extractTokens(text: string, regex: RegExp): string[] {
  const matches = text.match(regex) ?? [];
  return matches.map((m) => m.trim());
}

function countOccurrences(list: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of list) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return counts;
}

function findMissingFromCounts(sourceTokens: string[], targetTokens: string[]): string[] {
  const srcCounts = countOccurrences(sourceTokens);
  const dstCounts = countOccurrences(targetTokens);
  const missing: string[] = [];
  for (const [token, count] of srcCounts.entries()) {
    if ((dstCounts.get(token) ?? 0) < count) {
      missing.push(token);
    }
  }
  return missing;
}

function hasUnbalancedBrackets(text: string): string | null {
  const pairs: Array<[string, string]> = [
    ['{', '}'],
    ['[', ']'],
  ];
  for (const [open, close] of pairs) {
    let depth = 0;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth < 0) return `Thừa dấu "${close}"`;
      }
    }
    if (depth > 0) return `Thiếu dấu đóng "${close}"`;
  }
  return null;
}

export function validateTranslationEntry(entry: TranslationEntry): ValidationIssue[] {
  if (entry.status === 'skipped' || !entry.target.trim()) {
    return [];
  }

  const issues: ValidationIssue[] = [];

  if (entry.target.includes('\uFFFD') || entry.target.includes('\0')) {
    issues.push({
      entryId: entry.id,
      file: entry.file,
      kind: 'encoding',
      detail: 'Chứa ký tự lỗi encoding ( hoặc null byte).',
    });
  }

  const srcPlaceholders = extractTokens(entry.source, PLACEHOLDER_RE);
  const dstPlaceholders = extractTokens(entry.target, PLACEHOLDER_RE);
  const missingPlaceholders = findMissingFromCounts(srcPlaceholders, dstPlaceholders);
  if (missingPlaceholders.length > 0) {
    issues.push({
      entryId: entry.id,
      file: entry.file,
      kind: 'placeholder',
      detail: `Thiếu biến/mã giữ chỗ: ${missingPlaceholders.join(', ')}`,
    });
  }

  const srcMarkup = extractTokens(entry.source, MARKUP_RE);
  const dstMarkup = extractTokens(entry.target, MARKUP_RE);
  const missingMarkup = findMissingFromCounts(srcMarkup, dstMarkup);
  if (missingMarkup.length > 0) {
    issues.push({
      entryId: entry.id,
      file: entry.file,
      kind: 'markup',
      detail: `Thiếu thẻ định dạng/markup: ${missingMarkup.join(', ')}`,
    });
  }

  const srcEscapes = extractTokens(entry.source, ESCAPE_RE);
  const dstEscapes = extractTokens(entry.target, ESCAPE_RE);
  if (srcEscapes.length > 0 && findMissingFromCounts(srcEscapes, dstEscapes).length > 0) {
    issues.push({
      entryId: entry.id,
      file: entry.file,
      kind: 'escape',
      detail: 'Thiếu ký tự xuống dòng/tab (\\n, \\t) so với câu gốc.',
    });
  }

  const srcBracketErr = hasUnbalancedBrackets(entry.source);
  const dstBracketErr = hasUnbalancedBrackets(entry.target);
  if (!srcBracketErr && dstBracketErr) {
    issues.push({
      entryId: entry.id,
      file: entry.file,
      kind: 'bracket',
      detail: `Dấu ngoặc không cân bằng (${dstBracketErr}).`,
    });
  }

  return issues;
}

export function validateProjectEntries(entries: TranslationEntry[]): ValidationSummary {
  const placeholderIssues: ValidationIssue[] = [];
  const markupIssues: ValidationIssue[] = [];
  const escapeIssues: ValidationIssue[] = [];
  const encodingIssues: ValidationIssue[] = [];
  const bracketIssues: ValidationIssue[] = [];

  let totalChecked = 0;
  for (const entry of entries) {
    if (entry.status === 'skipped' || !entry.target.trim()) continue;
    totalChecked += 1;
    for (const issue of validateTranslationEntry(entry)) {
      if (issue.kind === 'placeholder') placeholderIssues.push(issue);
      else if (issue.kind === 'markup') markupIssues.push(issue);
      else if (issue.kind === 'escape') escapeIssues.push(issue);
      else if (issue.kind === 'encoding') encodingIssues.push(issue);
      else if (issue.kind === 'bracket') bracketIssues.push(issue);
    }
  }

  return {
    totalChecked,
    placeholderIssues,
    markupIssues,
    escapeIssues,
    encodingIssues,
    bracketIssues,
    allIssues: [
      ...encodingIssues,
      ...placeholderIssues,
      ...markupIssues,
      ...escapeIssues,
      ...bracketIssues,
    ],
  };
}
