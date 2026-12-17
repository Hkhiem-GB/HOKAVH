import { readFile } from 'node:fs/promises';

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
