import type { TranslationEntry } from '../types/workspace';
import { isLanguageEntryContext } from './language-names';

export function isLanguageSelectorEntry(entry: TranslationEntry): boolean {
  return (
    entry.context.includes('[CHỌN NGÔN NGỮ]') ||
    isLanguageEntryContext(entry.context, entry.file) ||
    /fallbackDisplayName|Preference\("language"\)|c2array.*language/i.test(entry.context)
  );
}

export function normalizeContextForTM(context: string, file: string): string {
  const cleanCtx = context
    .replace(/@\s*data\[\d+\]\[\d+\]\[\d+\]/gi, '')
    .replace(/@\s*MB\[\d+,\d+,\d+\]/gi, '')
    .replace(/@\s*entries\[\d+\]\.values\[\d+\]\.text/gi, '')
    .replace(/·\s*Dòng\s*\d+/gi, '')
    .replace(/\[\d+(?:,\s*\d+)*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  const cleanFile = file.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  return `${cleanCtx}::${cleanFile}`;
}

function isContextInsensitiveSentence(source: string): boolean {
  const trimmed = source.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  return words.length >= 5 && (/[.!?…:]$/.test(trimmed) || trimmed.length >= 28);
}

export type TranslationPlan = {
  instantMatches: Array<{ id: string; target: string }>;
  primaryQueue: TranslationEntry[];
  sameContextPeersByRepId: Map<string, TranslationEntry[]>;
  crossContextPending: TranslationEntry[];
};

export function buildTranslationPlan(
  untranslated: TranslationEntry[],
  allProjectEntries: TranslationEntry[],
): TranslationPlan {
  const tmExactContext = new Map<string, Map<string, string>>();
  const tmAnyContext = new Map<string, string>();

  for (const item of allProjectEntries) {
    if (item.status !== 'translated' || !item.target.trim()) continue;
    if (isLanguageSelectorEntry(item)) continue;

    const normCtx = normalizeContextForTM(item.context, item.file);
    let ctxMap = tmExactContext.get(item.source);
    if (!ctxMap) {
      ctxMap = new Map<string, string>();
      tmExactContext.set(item.source, ctxMap);
    }
    if (!ctxMap.has(normCtx)) {
      ctxMap.set(normCtx, item.target);
    }
    if (!tmAnyContext.has(item.source)) {
      tmAnyContext.set(item.source, item.target);
    }
  }

  const instantMatches: Array<{ id: string; target: string }> = [];
  const primaryQueue: TranslationEntry[] = [];
  const sameContextPeersByRepId = new Map<string, TranslationEntry[]>();
  const crossContextPending: TranslationEntry[] = [];

  const firstRepBySource = new Map<string, TranslationEntry>();
  const repBySourceAndCtx = new Map<string, TranslationEntry>();

  for (const entry of untranslated) {
    // Mục chọn ngôn ngữ luôn được giữ nguyên để đi qua rule [CHỌN NGÔN NGỮ]
    if (isLanguageSelectorEntry(entry)) {
      primaryQueue.push(entry);
      continue;
    }

    const normCtx = normalizeContextForTM(entry.context, entry.file);
    const existingExact = tmExactContext.get(entry.source)?.get(normCtx);
    if (existingExact) {
      instantMatches.push({ id: entry.id, target: existingExact });
      continue;
    }

    const existingAny = tmAnyContext.get(entry.source);
    if (existingAny) {
      if (isContextInsensitiveSentence(entry.source)) {
        instantMatches.push({ id: entry.id, target: existingAny });
      } else {
        const sourceCtxKey = `${entry.source}\u0000${normCtx}`;
        const sameCtxRep = repBySourceAndCtx.get(sourceCtxKey);
        if (sameCtxRep) {
          const peers = sameContextPeersByRepId.get(sameCtxRep.id) ?? [];
          peers.push(entry);
          sameContextPeersByRepId.set(sameCtxRep.id, peers);
        } else {
          repBySourceAndCtx.set(sourceCtxKey, entry);
          crossContextPending.push(entry);
        }
      }
      continue;
    }

    const sourceCtxKey = `${entry.source}\u0000${normCtx}`;
    const sameCtxRep = repBySourceAndCtx.get(sourceCtxKey);
    if (sameCtxRep) {
      const peers = sameContextPeersByRepId.get(sameCtxRep.id) ?? [];
      peers.push(entry);
      sameContextPeersByRepId.set(sameCtxRep.id, peers);
      continue;
    }

    const firstSourceRep = firstRepBySource.get(entry.source);
    if (firstSourceRep) {
      if (isContextInsensitiveSentence(entry.source)) {
        const peers = sameContextPeersByRepId.get(firstSourceRep.id) ?? [];
        peers.push(entry);
        sameContextPeersByRepId.set(firstSourceRep.id, peers);
      } else {
        // Ngữ cảnh khác cho từ/cụm ngắn -> đưa vào hàng kiểm tra & điều chỉnh theo ngữ cảnh
        repBySourceAndCtx.set(sourceCtxKey, entry);
        crossContextPending.push(entry);
      }
      continue;
    }

    firstRepBySource.set(entry.source, entry);
    repBySourceAndCtx.set(sourceCtxKey, entry);
    primaryQueue.push(entry);
  }

  return {
    instantMatches,
    primaryQueue,
    sameContextPeersByRepId,
    crossContextPending,
  };
}

export function chunkTranslationEntries(
  items: TranslationEntry[],
  maxItems = 20,
  maxChars = 3200,
): TranslationEntry[][] {
  const chunks: TranslationEntry[][] = [];
  let curChunk: TranslationEntry[] = [];
  let curChars = 0;

  for (const item of items) {
    const itemChars = item.source.length;
    if (curChunk.length > 0 && (curChunk.length >= maxItems || curChars + itemChars > maxChars)) {
      chunks.push(curChunk);
      curChunk = [];
      curChars = 0;
    }
    curChunk.push(item);
    curChars += itemChars;
  }

  if (curChunk.length > 0) {
    chunks.push(curChunk);
  }
  return chunks;
}

/**
 * Chọn tối đa ~65 câu mẫu tiêu biểu trải đều across lời thoại/cốt truyện, hướng dẫn và UI/thiết lập
 * để AI nắm được thể loại, mạch truyện, cảm xúc và thuật ngữ đặc thù của game trước khi dịch.
 */
export function buildSampleEntriesForBrief(
  entries: TranslationEntry[],
  limit = 65,
): Array<{ file: string; context: string; source: string }> {
  const narrative: TranslationEntry[] = [];
  const medium: TranslationEntry[] = [];
  const shortUi: TranslationEntry[] = [];
  const seenSources = new Set<string>();

  for (const item of entries) {
    if (item.status === 'skipped') continue;
    const src = item.source.trim();
    if (src.length < 3 || src.length > 360 || seenSources.has(src)) continue;
    seenSources.add(src);

    const words = src.split(/\s+/).filter(Boolean);
    if (src.length >= 42 || /["“”!?…]/.test(src) || words.length >= 8) {
      narrative.push(item);
    } else if (src.length >= 16 || words.length >= 4) {
      medium.push(item);
    } else {
      shortUi.push(item);
    }
  }

  const pickEvenly = (list: TranslationEntry[], quota: number): TranslationEntry[] => {
    if (list.length <= quota) return list;
    const picked: TranslationEntry[] = [];
    const step = list.length / quota;
    for (let i = 0; i < quota; i += 1) {
      const idx = Math.min(list.length - 1, Math.floor(i * step));
      picked.push(list[idx]!);
    }
    return picked;
  };

  const selected = [
    ...pickEvenly(narrative, Math.ceil(limit * 0.55)),
    ...pickEvenly(medium, Math.ceil(limit * 0.25)),
    ...pickEvenly(shortUi, Math.ceil(limit * 0.2)),
  ].slice(0, limit);

  return selected.map((item) => ({
    file: item.file,
    context: item.context,
    source: item.source,
  }));
}

/**
 * Tạo bản đồ ngữ cảnh liền kề (câu trước / câu sau cùng file) để AI giữ mạch cảm xúc & xưng hô.
 */
export function buildNeighborContextMap(
  entries: TranslationEntry[],
): Map<string, { prevSource?: string; nextSource?: string }> {
  const map = new Map<string, { prevSource?: string; nextSource?: string }>();
  for (let i = 0; i < entries.length; i += 1) {
    const cur = entries[i]!;
    const prev = i > 0 ? entries[i - 1] : undefined;
    const next = i + 1 < entries.length ? entries[i + 1] : undefined;

    const prevSource =
      prev && prev.file === cur.file && prev.status !== 'skipped' && prev.source.trim() !== cur.source.trim()
        ? prev.source.trim()
        : undefined;
    const nextSource =
      next && next.file === cur.file && next.status !== 'skipped' && next.source.trim() !== cur.source.trim()
        ? next.source.trim()
        : undefined;

    if (prevSource || nextSource) {
      map.set(cur.id, { prevSource, nextSource });
    }
  }
  return map;
}
