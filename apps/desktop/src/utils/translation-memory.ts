import type { TranslationEntry } from '../types/workspace';

export function isLanguageSelectorEntry(entry: TranslationEntry): boolean {
  return (
    entry.context.includes('[CHỌN NGÔN NGỮ]') ||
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
