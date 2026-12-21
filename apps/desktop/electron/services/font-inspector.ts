import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { collectUnrealPakFiles, readUnrealPakIndex } from './unreal-assets';
import { listZipEntryNames, readZipMatchedEntries } from './zip-archive';

export const VIETNAMESE_REQUIRED_CHARS = Array.from(
  new Set(
    'ÁÀẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬĐđÉÈẺẼẸÊẾỀỂỄỆÍÌỈĨỊÓÒỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÚÙỦŨỤƯỨỪỬỮỰÝỲỶỸỴ' +
      'áàảãạăắằẳẵặâấầẩẫậéèẻẽẹêếềểễệíìỉĩịóòỏõọôốồổỗộơớờởỡợúùủũụưứừửữựýỳỷỹỵ',
  ),
);

export type FontInspectionResult = {
  valid: boolean;
  format: 'ttf' | 'otf' | 'unknown';
  vietnameseSupported: number;
  vietnameseTotal: number;
  coveragePercent: number;
  missingChars: string[];
  error?: string;
};

function parseCmapFormat4(buf: Buffer, subtableOff: number): Set<number> {
  const codepoints = new Set<number>();
  if (subtableOff + 14 > buf.length) return codepoints;
  const segCountX2 = buf.readUInt16BE(subtableOff + 6);
  const segCount = Math.floor(segCountX2 / 2);
  const endCodeOff = subtableOff + 14;
  const startCodeOff = endCodeOff + segCountX2 + 2;
  const idDeltaOff = startCodeOff + segCountX2;
  const idRangeOff = idDeltaOff + segCountX2;

  if (idRangeOff + segCountX2 > buf.length) return codepoints;

  for (let i = 0; i < segCount; i += 1) {
    const endCode = buf.readUInt16BE(endCodeOff + i * 2);
    const startCode = buf.readUInt16BE(startCodeOff + i * 2);
    if (startCode === 0xffff && endCode === 0xffff) break;
    const idDelta = buf.readInt16BE(idDeltaOff + i * 2);
    const rangeOffset = buf.readUInt16BE(idRangeOff + i * 2);

    for (let cp = startCode; cp <= endCode; cp += 1) {
      let glyphId = 0;
      if (rangeOffset === 0) {
        glyphId = (cp + idDelta) & 0xffff;
      } else {
        const glyphIdxPos = idRangeOff + i * 2 + rangeOffset + (cp - startCode) * 2;
        if (glyphIdxPos + 2 <= buf.length) {
          const val = buf.readUInt16BE(glyphIdxPos);
          if (val !== 0) glyphId = (val + idDelta) & 0xffff;
        }
      }
      if (glyphId !== 0) {
        codepoints.add(cp);
      }
    }
  }
  return codepoints;
}

function parseCmapFormat12(buf: Buffer, subtableOff: number): Set<number> {
  const codepoints = new Set<number>();
  if (subtableOff + 16 > buf.length) return codepoints;
  const numGroups = buf.readUInt32BE(subtableOff + 12);
  for (let i = 0; i < numGroups; i += 1) {
    const pos = subtableOff + 16 + i * 12;
    if (pos + 12 > buf.length) break;
    const startCharCode = buf.readUInt32BE(pos);
    const endCharCode = buf.readUInt32BE(pos + 4);
    const startGlyphId = buf.readUInt32BE(pos + 8);
    if (endCharCode - startCharCode > 200_000) continue;
    for (let cp = startCharCode; cp <= endCharCode; cp += 1) {
      if (startGlyphId + (cp - startCharCode) !== 0) {
        codepoints.add(cp);
      }
    }
  }
  return codepoints;
}

export function inspectFontBuffer(buf: Buffer): FontInspectionResult {
  const total = VIETNAMESE_REQUIRED_CHARS.length;
  if (buf.length < 12) {
    return {
      valid: false,
      format: 'unknown',
      vietnameseSupported: 0,
      vietnameseTotal: total,
      coveragePercent: 0,
      missingChars: VIETNAMESE_REQUIRED_CHARS,
      error: 'Tệp phông chữ quá nhỏ hoặc không hợp lệ.',
    };
  }

  const sfntTag = buf.subarray(0, 4).toString('ascii');
  const isTtf = buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00;
  const isOtf = sfntTag === 'OTTO';
  if (!isTtf && !isOtf) {
    return {
      valid: false,
      format: 'unknown',
      vietnameseSupported: 0,
      vietnameseTotal: total,
      coveragePercent: 0,
      missingChars: VIETNAMESE_REQUIRED_CHARS,
      error: 'Tệp không phải định dạng TrueType (.ttf) hoặc OpenType (.otf) chuẩn.',
    };
  }

  const numTables = buf.readUInt16BE(4);
  let cmapOffset = 0;
  for (let i = 0; i < numTables; i += 1) {
    const recOff = 12 + i * 16;
    if (recOff + 16 > buf.length) break;
    const tag = buf.subarray(recOff, recOff + 4).toString('ascii');
    if (tag === 'cmap') {
      cmapOffset = buf.readUInt32BE(recOff + 8);
      break;
    }
  }

  if (!cmapOffset || cmapOffset + 4 > buf.length) {
    return {
      valid: false,
      format: isOtf ? 'otf' : 'ttf',
      vietnameseSupported: 0,
      vietnameseTotal: total,
      coveragePercent: 0,
      missingChars: VIETNAMESE_REQUIRED_CHARS,
      error: 'Không tìm thấy bảng ký tự cmap trong tệp font.',
    };
  }

  const subtableCount = buf.readUInt16BE(cmapOffset + 2);
  const supportedSet = new Set<number>();

  for (let i = 0; i < subtableCount; i += 1) {
    const entryOff = cmapOffset + 4 + i * 8;
    if (entryOff + 8 > buf.length) break;
    const platformId = buf.readUInt16BE(entryOff);
    const encodingId = buf.readUInt16BE(entryOff + 2);
    const relOff = buf.readUInt32BE(entryOff + 4);
    const subOff = cmapOffset + relOff;
    if (subOff + 2 > buf.length) continue;

    // Ưu tiên bảng Unicode (platform 3 enc 1/10 hoặc platform 0)
    if (platformId !== 0 && !(platformId === 3 && (encodingId === 1 || encodingId === 10))) {
      continue;
    }

    const fmt = buf.readUInt16BE(subOff);
    const found =
      fmt === 4
        ? parseCmapFormat4(buf, subOff)
        : fmt === 12
          ? parseCmapFormat12(buf, subOff)
          : new Set<number>();
    for (const cp of found) {
      supportedSet.add(cp);
    }
  }

  const missingChars = VIETNAMESE_REQUIRED_CHARS.filter((ch) => !supportedSet.has(ch.charCodeAt(0)));
  const vietnameseSupported = total - missingChars.length;
  const coveragePercent = Math.round((vietnameseSupported / total) * 100);

  return {
    valid: true,
    format: isOtf ? 'otf' : 'ttf',
    vietnameseSupported,
    vietnameseTotal: total,
    coveragePercent,
    missingChars,
  };
}

export async function inspectFontFile(fontPath: string): Promise<FontInspectionResult> {
  try {
    const buf = await readFile(fontPath);
    return inspectFontBuffer(buf);
  } catch (err) {
    return {
      valid: false,
      format: 'unknown',
      vietnameseSupported: 0,
      vietnameseTotal: VIETNAMESE_REQUIRED_CHARS.length,
      coveragePercent: 0,
      missingChars: VIETNAMESE_REQUIRED_CHARS,
      error: err instanceof Error ? err.message : 'Không đọc được tệp font.',
    };
  }
}

export type FontStyleHint = 'pixel' | 'mono' | 'serif' | 'sans';

export type ResolvedVietnameseFont = {
  filePath: string;
  fileName: string;
  displayName: string;
  source: 'user' | 'auto-system';
  inspection: FontInspectionResult;
};

type WindowsFontCatalogItem = {
  fileName: string;
  displayName: string;
  styles: FontStyleHint[];
};

const WINDOWS_FONT_CATALOG: WindowsFontCatalogItem[] = [
  { fileName: 'tahoma.ttf', displayName: 'Tahoma', styles: ['pixel', 'sans'] },
  { fileName: 'segoeui.ttf', displayName: 'Segoe UI', styles: ['sans'] },
  { fileName: 'arial.ttf', displayName: 'Arial', styles: ['sans'] },
  { fileName: 'consola.ttf', displayName: 'Consolas', styles: ['mono', 'pixel'] },
  { fileName: 'lucon.ttf', displayName: 'Lucida Console', styles: ['mono'] },
  { fileName: 'georgia.ttf', displayName: 'Georgia', styles: ['serif'] },
  { fileName: 'times.ttf', displayName: 'Times New Roman', styles: ['serif'] },
  { fileName: 'verdana.ttf', displayName: 'Verdana', styles: ['sans'] },
  { fileName: 'calibri.ttf', displayName: 'Calibri', styles: ['sans'] },
];

export function inferFontStyleHint(fontNames: string[]): FontStyleHint {
  const joined = fontNames.join(' ').toLowerCase();
  if (/(04b|pixel|8bit|bitmap|retro|arcade|vcr|minecraft|press.?start)/i.test(joined)) {
    return 'pixel';
  }
  if (/(mono|consol|courier|code|fixed|terminal|mplus-1m)/i.test(joined)) {
    return 'mono';
  }
  if (/(serif|georgia|times|garamond|cambria|palatino|mincho|song|baskerville)/i.test(joined)) {
    return 'serif';
  }
  return 'sans';
}

export async function resolveBestVietnameseFontFile(options?: {
  preferredPath?: string;
  preferredName?: string;
  styleHint?: FontStyleHint;
  fontsDirs?: string[];
}): Promise<ResolvedVietnameseFont | null> {
  const userPath = options?.preferredPath?.trim();
  if (userPath && existsSync(userPath) && /\.(ttf|otf)$/i.test(userPath)) {
    const inspection = await inspectFontFile(userPath);
    if (inspection.valid && inspection.coveragePercent === 100) {
      return {
        filePath: userPath,
        fileName: basename(userPath),
        displayName: options?.preferredName?.trim() || basename(userPath),
        source: 'user',
        inspection,
      };
    }
  }

  const dirs = options?.fontsDirs?.length
    ? options.fontsDirs
    : ['C:\\Windows\\Fonts'];
  const hint = options?.styleHint ?? 'sans';
  const prefNameLower = (options?.preferredName ?? '').trim().toLowerCase();

  // Sắp xếp ưu tiên: đúng tên người dùng muốn -> đúng style game gốc -> Tahoma/Segoe UI mặc định
  const ordered = [...WINDOWS_FONT_CATALOG].sort((a, b) => {
    const aExact = prefNameLower && a.displayName.toLowerCase() === prefNameLower ? 2 : 0;
    const bExact = prefNameLower && b.displayName.toLowerCase() === prefNameLower ? 2 : 0;
    if (aExact !== bExact) return bExact - aExact;
    const aStyle = a.styles[0] === hint ? 2 : a.styles.includes(hint) ? 1 : 0;
    const bStyle = b.styles[0] === hint ? 2 : b.styles.includes(hint) ? 1 : 0;
    return bStyle - aStyle;
  });

  let bestPartial: ResolvedVietnameseFont | null = null;
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const item of ordered) {
      const candidatePath = join(dir, item.fileName);
      if (!existsSync(candidatePath)) continue;
      const inspection = await inspectFontFile(candidatePath);
      if (!inspection.valid) continue;
      const entry: ResolvedVietnameseFont = {
        filePath: candidatePath,
        fileName: item.fileName,
        displayName: item.displayName,
        source: 'auto-system',
        inspection,
      };
      if (inspection.coveragePercent === 100) {
        return entry;
      }
      if (!bestPartial || inspection.coveragePercent > bestPartial.inspection.coveragePercent) {
        bestPartial = entry;
      }
    }
  }

  return bestPartial;
}

export type GameDiscoveredFont = {
  name: string;
  location: string;
  kind: 'ttf' | 'otf' | 'woff' | 'spritefont' | 'unreal-font';
  coveragePercent: number | null;
  vietnameseSupported?: number;
  vietnameseTotal: number;
  note: string;
};

export type GameFontAuditResult = {
  engine: string;
  styleHint: FontStyleHint;
  discoveredFonts: GameDiscoveredFont[];
  needsFontPatch: boolean;
  hasSpriteFonts: boolean;
  recommendedFontName: string;
  recommendedFontPath: string | null;
  recommendedCoverage: number;
  summary: string;
};

function computeCharsetCoverage(charSet: string): {
  supported: number;
  total: number;
  percent: number;
} {
  const set = new Set(Array.from(charSet));
  let supported = 0;
  for (const ch of VIETNAMESE_REQUIRED_CHARS) {
    if (set.has(ch)) supported += 1;
  }
  const total = VIETNAMESE_REQUIRED_CHARS.length;
  return {
    supported,
    total,
    percent: Math.round((supported / total) * 100),
  };
}

export async function auditGameFonts(
  gamePath: string,
  engine: string,
): Promise<GameFontAuditResult> {
  const total = VIETNAMESE_REQUIRED_CHARS.length;
  const discoveredFonts: GameDiscoveredFont[] = [];
  let hasSpriteFonts = false;

  if (existsSync(gamePath)) {
    const looseWalk = async (dir: string, depth: number) => {
      if (depth > 4 || discoveredFonts.length >= 30) return;
      try {
        const items = await readdir(dir, { withFileTypes: true });
        for (const item of items) {
          const full = join(dir, item.name);
          if (item.isDirectory()) {
            if (/^(node_modules|\.git|locales|swiftshader|backups)$/i.test(item.name)) continue;
            await looseWalk(full, depth + 1);
            continue;
          }
          const lower = item.name.toLowerCase();
          if (lower.endsWith('.ttf') || lower.endsWith('.otf')) {
            const insp = await inspectFontFile(full);
            discoveredFonts.push({
              name: item.name,
              location: full.slice(gamePath.length + 1),
              kind: lower.endsWith('.otf') ? 'otf' : 'ttf',
              coveragePercent: insp.valid ? insp.coveragePercent : null,
              vietnameseSupported: insp.valid ? insp.vietnameseSupported : undefined,
              vietnameseTotal: total,
              note: insp.valid
                ? `${insp.vietnameseSupported}/${total} ký tự tiếng Việt (${insp.coveragePercent}%)`
                : insp.error || 'Không đọc được cmap font',
            });
          } else if (lower.endsWith('.woff') || lower.endsWith('.woff2')) {
            discoveredFonts.push({
              name: item.name,
              location: full.slice(gamePath.length + 1),
              kind: 'woff',
              coveragePercent: null,
              vietnameseTotal: total,
              note: 'WebFont (.woff/.woff2) cần theo dõi hoặc vá fallback CSS nếu thiếu dấu.',
            });
          } else if (lower === 'package.nw' || lower.endsWith('.nw')) {
            const zipList = await listZipEntryNames(full);
            const zipFontPaths = zipList
              .filter((e) => /\.(ttf|otf|woff2?)$/i.test(e.fileName))
              .map((e) => e.fileName);
            const hasDataJson = zipList.some((e) => e.fileName.toLowerCase() === 'data.json');
            const matched = await readZipMatchedEntries(
              full,
              (name) =>
                zipFontPaths.includes(name) || name.toLowerCase() === 'data.json',
              64 * 1024 * 1024,
            );

            for (const fPath of zipFontPaths) {
              const buf = matched.get(fPath);
              const lowerF = fPath.toLowerCase();
              if (buf && (lowerF.endsWith('.ttf') || lowerF.endsWith('.otf'))) {
                const insp = inspectFontBuffer(buf);
                discoveredFonts.push({
                  name: basename(fPath),
                  location: `${item.name}::${fPath}`,
                  kind: lowerF.endsWith('.otf') ? 'otf' : 'ttf',
                  coveragePercent: insp.valid ? insp.coveragePercent : null,
                  vietnameseSupported: insp.valid ? insp.vietnameseSupported : undefined,
                  vietnameseTotal: total,
                  note: insp.valid
                    ? `${insp.vietnameseSupported}/${total} ký tự tiếng Việt (${insp.coveragePercent}%)`
                    : 'Không đọc được cmap',
                });
              } else {
                discoveredFonts.push({
                  name: basename(fPath),
                  location: `${item.name}::${fPath}`,
                  kind: 'woff',
                  coveragePercent: null,
                  vietnameseTotal: total,
                  note: 'WebFont đóng gói trong package.nw',
                });
              }
            }

            if (hasDataJson) {
              const dataBuf = matched.get('data.json') ?? matched.get('Data.json');
              if (dataBuf) {
                try {
                  const dataObj = JSON.parse(dataBuf.toString('utf8')) as { project?: unknown[] };
                  const objs = Array.isArray(dataObj.project?.[3]) ? dataObj.project![3]! : [];
                  const sfSet = new Set<number>();
                  const sfNames = new Map<number, string>();
                  objs.forEach((o, i) => {
                    if (Array.isArray(o) && o[1] === 31 && typeof o[0] === 'string') {
                      sfSet.add(i);
                      sfNames.set(i, o[0]);
                    }
                  });
                  const seenSf = new Set<number>();
                  const walkSf = (node: unknown) => {
                    if (!Array.isArray(node)) return;
                    if (
                      node.length >= 6 &&
                      typeof node[1] === 'number' &&
                      sfSet.has(node[1]) &&
                      !seenSf.has(node[1]) &&
                      Array.isArray(node[5]) &&
                      typeof node[5][4] === 'string'
                    ) {
                      seenSf.add(node[1]);
                      hasSpriteFonts = true;
                      const cov = computeCharsetCoverage(node[5][4]);
                      discoveredFonts.push({
                        name: sfNames.get(node[1]) ?? `SpriteFont #${node[1]}`,
                        location: `${item.name}::data.json`,
                        kind: 'spritefont',
                        coveragePercent: cov.percent,
                        vietnameseSupported: cov.supported,
                        vietnameseTotal: total,
                        note: `SpriteFont PNG (${cov.supported}/${total} dấu tiếng Việt · ${cov.percent}%)`,
                      });
                      return;
                    }
                    for (const child of node) walkSf(child);
                  };
                  if (sfSet.size > 0) walkSf(dataObj.project);
                } catch {
                  // Bỏ qua nếu data.json không hợp lệ
                }
              }
            }
          }
        }
      } catch {
        // Bỏ qua lỗi duyệt thư mục
      }
    };

    await looseWalk(gamePath, 0);

    if (engine === 'Unreal Engine' && discoveredFonts.length === 0) {
      const { pakFiles } = await collectUnrealPakFiles(gamePath);
      for (const pakPath of pakFiles.slice(0, 3)) {
        const scan = await readUnrealPakIndex(pakPath);
        if (scan.error) continue;
        const ueFonts = scan.entries
          .filter((e) => /\.(ttf|otf|ufont)$/i.test(e.path) && !/^engine\//i.test(e.path))
          .slice(0, 12);
        for (const f of ueFonts) {
          discoveredFonts.push({
            name: basename(f.path),
            location: `${basename(pakPath)}::${f.path}`,
            kind: 'unreal-font',
            coveragePercent: null,
            vietnameseTotal: total,
            note: 'Phông chữ nội bộ Unreal Engine',
          });
        }
      }
    }
  }

  const styleHint = inferFontStyleHint(discoveredFonts.map((f) => f.name));
  const bestFont = await resolveBestVietnameseFontFile({ styleHint });
  const incompleteFonts = discoveredFonts.filter(
    (f) => f.coveragePercent !== null && f.coveragePercent < 100,
  );
  const needsFontPatch =
    incompleteFonts.length > 0 || hasSpriteFonts || engine === 'Ren’Py' || engine === 'RPG Maker';

  let summary = 'Phông chữ gốc đủ hoặc dùng fallback Unicode hệ thống.';
  if (hasSpriteFonts && incompleteFonts.length > 0) {
    summary = `Phát hiện ${discoveredFonts.filter((f) => f.kind === 'spritefont').length} SpriteFont ảnh thiếu dấu tiếng Việt. HOKAVH sẽ tự động vẽ bổ sung đầy đủ glyph tiếng Việt bằng ${bestFont?.displayName ?? 'Tahoma'} và vá cả tệp font trong gói.`;
  } else if (incompleteFonts.length > 0) {
    summary = `Có ${incompleteFonts.length} phông trong game thiếu dấu tiếng Việt (thấp nhất ${Math.min(...incompleteFonts.map((f) => f.coveragePercent ?? 0))}%). Hệ thống khuyến nghị dùng ${bestFont?.displayName ?? 'Segoe UI / Tahoma'} (100%).`;
  } else if (bestFont && (engine === 'Ren’Py' || engine === 'RPG Maker')) {
    summary = `Tự động đính kèm phông ${bestFont.displayName} (${bestFont.inspection.coveragePercent}% dấu tiếng Việt) khi đóng gói cho ${engine}.`;
  }

  return {
    engine,
    styleHint,
    discoveredFonts,
    needsFontPatch,
    hasSpriteFonts,
    recommendedFontName: bestFont?.displayName ?? 'Tahoma',
    recommendedFontPath: bestFont?.filePath ?? null,
    recommendedCoverage: bestFont?.inspection.coveragePercent ?? 100,
    summary,
  };
}
