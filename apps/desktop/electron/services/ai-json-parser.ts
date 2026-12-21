export type ParsedTranslatedItem = {
  id: string;
  target: string;
};

function escapeControlCharsInJsonStrings(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (!inString) {
      out += ch;
      if (ch === '"') inString = true;
      continue;
    }

    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }

    if (ch === '"') {
      out += ch;
      inString = false;
      continue;
    }

    const code = ch.charCodeAt(0);
    if (ch === '\n') {
      out += '\\n';
    } else if (ch === '\r') {
      out += '\\r';
    } else if (ch === '\t') {
      out += '\\t';
    } else if (code < 0x20) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      out += ch;
    }
  }

  return out;
}

function tryParseJsonCandidate(
  text: string,
): Array<{ id?: string | number; target?: string }> | null {
  for (const candidate of [text, escapeControlCharsInJsonStrings(text)]) {
    try {
      const parsed = JSON.parse(candidate) as
        | { translations?: Array<{ id?: string | number; target?: string }> }
        | Array<{ id?: string | number; target?: string }>;
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.translations)) return parsed.translations;
    } catch {
      // Thử phương án tiếp theo
    }
  }
  return null;
}

function salvagePartialTranslationsJson(
  text: string,
): Array<{ id?: string | number; target?: string }> {
  const arrStartMatch = text.match(/"translations"\s*:\s*\[/);
  let arrayOpenIdx = arrStartMatch
    ? (arrStartMatch.index ?? 0) + arrStartMatch[0].length - 1
    : -1;
  if (arrayOpenIdx < 0 && text.trimStart().startsWith('[')) {
    arrayOpenIdx = text.indexOf('[');
  }
  if (arrayOpenIdx < 0) return [];

  const recovered: Array<{ id?: string | number; target?: string }> = [];
  let inString = false;
  let escaped = false;
  let objDepth = 0;
  let objStart = -1;

  for (let i = arrayOpenIdx + 1; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (objDepth === 0) objStart = i;
      objDepth += 1;
      continue;
    }

    if (ch === '}' && objDepth > 0) {
      objDepth -= 1;
      if (objDepth === 0 && objStart >= 0) {
        const objSlice = text.slice(objStart, i + 1);
        for (const variant of [objSlice, escapeControlCharsInJsonStrings(objSlice)]) {
          try {
            const parsedObj = JSON.parse(variant) as {
              id?: string | number;
              target?: string;
            };
            if (
              (typeof parsedObj.id === 'string' || typeof parsedObj.id === 'number') &&
              typeof parsedObj.target === 'string'
            ) {
              recovered.push(parsedObj);
              break;
            }
          } catch {
            // Bỏ qua object lỗi
          }
        }
        objStart = -1;
      }
      continue;
    }

    if (ch === ']' && objDepth === 0) {
      break;
    }
  }

  return recovered;
}

/**
 * Phân tích JSON phản hồi từ AI, tự sửa lỗi control-char và cứu các bản dịch đã hoàn chỉnh
 * khi luồng phản hồi bị cắt ngang (ví dụ MAX_TOKENS / Unterminated string in JSON).
 */
export function parseTranslationsJson(
  rawText: string,
  indexToRealId: Map<string, string>,
): ParsedTranslatedItem[] {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  let items = tryParseJsonCandidate(cleaned);
  if (!items) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      items = tryParseJsonCandidate(cleaned.slice(firstBrace, lastBrace + 1));
    }
  }

  if (!items) {
    const salvaged = salvagePartialTranslationsJson(cleaned);
    if (salvaged.length > 0) {
      items = salvaged;
    }
  }

  if (!items) {
    try {
      JSON.parse(cleaned);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Phản hồi JSON từ AI bị cắt hoặc sai định dạng (${msg}).`, {
        cause: err,
      });
    }
    throw new Error('Phản hồi từ AI không đúng định dạng JSON mong đợi.');
  }

  const map = new Map<string, string>();
  for (const item of items) {
    if (
      (typeof item.id === 'string' || typeof item.id === 'number') &&
      typeof item.target === 'string'
    ) {
      const realId = indexToRealId.get(String(item.id).trim());
      if (realId) {
        map.set(realId, item.target);
      }
    }
  }

  const results: ParsedTranslatedItem[] = [];
  for (const realId of indexToRealId.values()) {
    if (map.has(realId)) {
      results.push({
        id: realId,
        target: map.get(realId) ?? '',
      });
    }
  }
  return results;
}
