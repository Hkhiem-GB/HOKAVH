import { app } from 'electron';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, inflateSync } from 'node:zlib';

const LOCRES_MAGIC = Buffer.from([
  0x0e, 0x14, 0x74, 0x75, 0x67, 0x4a, 0x03, 0xfc, 0x4a, 0x15, 0x90, 0x9d, 0xc3, 0x37, 0x7f, 0x1b,
]);

const PAK_MAGIC = 0x5a6f12e1;

export type LocresEntry = {
  namespace: string;
  key: string;
  sourceHash: number;
  text: string;
};

export type ParsedLocres = {
  version: number;
  entries: LocresEntry[];
};

export type PakArchiveEntry = {
  path: string;
  offset: number;
  size: number;
  uncompressedSize: number;
  compressionMethod: string;
  encrypted: boolean;
  compressionBlockSize: number;
  blocks: Array<{ start: number; end: number }>;
  inlineHeaderSize: number;
  blocksAreRelative: boolean;
};

export type PakScanResult = {
  pakPath: string;
  version: number;
  mountPoint: string;
  encryptedIndex: boolean;
  compressionMethods: string[];
  entries: PakArchiveEntry[];
  error?: string;
};

class BufReader {
  offset = 0;
  readonly buf: Buffer;
  constructor(buf: Buffer) {
    this.buf = buf;
  }

  remaining(): number {
    return this.buf.length - this.offset;
  }

  readU8(): number {
    const v = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return v;
  }

  readI32(): number {
    const v = this.buf.readInt32LE(this.offset);
    this.offset += 4;
    return v;
  }

  readU32(): number {
    const v = this.buf.readUInt32LE(this.offset);
    this.offset += 4;
    return v;
  }

  readI64(): number {
    const v = Number(this.buf.readBigInt64LE(this.offset));
    this.offset += 8;
    return v;
  }

  readU64(): number {
    const v = Number(this.buf.readBigUInt64LE(this.offset));
    this.offset += 8;
    return v;
  }

  readBytes(len: number): Buffer {
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  readFString(): string {
    if (this.remaining() < 4) return '';
    const len = this.readI32();
    if (len === 0) return '';
    if (len > 0) {
      if (len > this.remaining() || len > 16 * 1024 * 1024) {
        throw new Error('FString length out of bounds');
      }
      const raw = this.readBytes(len);
      const end = raw[len - 1] === 0 ? len - 1 : len;
      return raw.subarray(0, end).toString('utf8');
    }
    const charCount = -len;
    const byteCount = charCount * 2;
    if (byteCount > this.remaining() || byteCount > 16 * 1024 * 1024) {
      throw new Error('UTF-16 FString length out of bounds');
    }
    const raw = this.readBytes(byteCount);
    const end =
      byteCount >= 2 && raw[byteCount - 2] === 0 && raw[byteCount - 1] === 0
        ? byteCount - 2
        : byteCount;
    return raw.subarray(0, end).toString('utf16le');
  }
}

function writeFString(text: string): Buffer {
  if (!text) {
    const b = Buffer.alloc(4);
    b.writeInt32LE(0, 0);
    return b;
  }
  const isAscii = /^[\x20-\x7e\r\n\t]*$/.test(text);
  if (isAscii) {
    const strBuf = Buffer.from(`${text}\0`, 'utf8');
    const out = Buffer.alloc(4 + strBuf.length);
    out.writeInt32LE(strBuf.length, 0);
    strBuf.copy(out, 4);
    return out;
  }
  const strBuf = Buffer.from(`${text}\0`, 'utf16le');
  const charCount = strBuf.length / 2;
  const out = Buffer.alloc(4 + strBuf.length);
  out.writeInt32LE(-charCount, 0);
  strBuf.copy(out, 4);
  return out;
}

function writeUtf8FString(text: string): Buffer {
  if (!text) {
    const b = Buffer.alloc(4);
    b.writeInt32LE(0, 0);
    return b;
  }
  const strBuf = Buffer.from(`${text}\0`, 'utf8');
  const out = Buffer.alloc(4 + strBuf.length);
  out.writeInt32LE(strBuf.length, 0);
  strBuf.copy(out, 4);
  return out;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Tính FCrc::StrCrc32 chuẩn của Unreal Engine (case-sensitive, 4 byte cho mỗi code point / TCHAR).
 */
export function unrealStrCrc32(text: string): number {
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ (ch & 0xff)) & 0xff]!;
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ ((ch >>> 8) & 0xff)) & 0xff]!;
    crc = (crc >>> 8) ^ CRC32_TABLE[crc & 0xff]!;
    crc = (crc >>> 8) ^ CRC32_TABLE[crc & 0xff]!;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildLocresV2Buffer(
  entries: Array<{ namespace: string; key: string; source: string; target: string }>,
): Buffer {
  const nsMap = new Map<string, Array<{ key: string; sourceHash: number; strIdx: number }>>();
  const uniqueStrings: string[] = [];
  const refCounts: number[] = [];
  const strToIdx = new Map<string, number>();

  const intern = (text: string): number => {
    const existing = strToIdx.get(text);
    if (existing !== undefined) {
      refCounts[existing] = (refCounts[existing] ?? 0) + 1;
      return existing;
    }
    const idx = uniqueStrings.length;
    uniqueStrings.push(text);
    refCounts.push(1);
    strToIdx.set(text, idx);
    return idx;
  };

  let totalEntries = 0;
  for (const item of entries) {
    if (!item.key) continue;
    const strIdx = intern(item.target);
    const list = nsMap.get(item.namespace) ?? [];
    list.push({
      key: item.key,
      sourceHash: unrealStrCrc32(item.source),
      strIdx,
    });
    nsMap.set(item.namespace, list);
    totalEntries += 1;
  }

  const keyBlockParts: Buffer[] = [];
  const entriesCountBuf = Buffer.alloc(4);
  entriesCountBuf.writeUInt32LE(totalEntries, 0);
  keyBlockParts.push(entriesCountBuf);

  const nsCountBuf = Buffer.alloc(4);
  nsCountBuf.writeUInt32LE(nsMap.size, 0);
  keyBlockParts.push(nsCountBuf);

  for (const [ns, list] of nsMap.entries()) {
    const nsHashBuf = Buffer.alloc(4);
    nsHashBuf.writeUInt32LE(unrealStrCrc32(ns), 0);
    keyBlockParts.push(nsHashBuf, writeFString(ns));

    const keyCountBuf = Buffer.alloc(4);
    keyCountBuf.writeUInt32LE(list.length, 0);
    keyBlockParts.push(keyCountBuf);

    for (const item of list) {
      const keyHashBuf = Buffer.alloc(4);
      keyHashBuf.writeUInt32LE(unrealStrCrc32(item.key), 0);
      const srcHashBuf = Buffer.alloc(4);
      srcHashBuf.writeUInt32LE(item.sourceHash >>> 0, 0);
      const idxBuf = Buffer.alloc(4);
      idxBuf.writeInt32LE(item.strIdx, 0);
      keyBlockParts.push(keyHashBuf, writeFString(item.key), srcHashBuf, idxBuf);
    }
  }

  const keyBlock = Buffer.concat(keyBlockParts);
  const strArrayOffset = 25 + keyBlock.length;

  const headerBuf = Buffer.alloc(25, 0);
  LOCRES_MAGIC.copy(headerBuf, 0);
  headerBuf.writeUInt8(2, 16);
  headerBuf.writeBigInt64LE(BigInt(strArrayOffset), 17);

  const strArrayParts: Buffer[] = [];
  const strCountBuf = Buffer.alloc(4);
  strCountBuf.writeUInt32LE(uniqueStrings.length, 0);
  strArrayParts.push(strCountBuf);

  for (let i = 0; i < uniqueStrings.length; i += 1) {
    const refBuf = Buffer.alloc(4);
    refBuf.writeInt32LE(refCounts[i] ?? 1, 0);
    strArrayParts.push(writeFString(uniqueStrings[i]!), refBuf);
  }

  return Buffer.concat([headerBuf, keyBlock, ...strArrayParts]);
}

function tryReadFStringAt(
  buf: Buffer,
  offset: number,
  maxBytes = 32768,
): { value: string; nextOffset: number } | null {
  if (offset < 0 || offset + 4 > buf.length) return null;
  const len = buf.readInt32LE(offset);
  if (len === 0) {
    return { value: '', nextOffset: offset + 4 };
  }
  if (len > 0) {
    if (len > maxBytes || offset + 4 + len > buf.length) return null;
    const raw = buf.subarray(offset + 4, offset + 4 + len);
    if (raw[len - 1] !== 0) return null;
    const strBytes = raw.subarray(0, len - 1);
    if (strBytes.includes(0)) return null;
    return { value: strBytes.toString('utf8'), nextOffset: offset + 4 + len };
  }
  const charCount = -len;
  const byteCount = charCount * 2;
  if (byteCount > maxBytes || offset + 4 + byteCount > buf.length) return null;
  const raw = buf.subarray(offset + 4, offset + 4 + byteCount);
  if (byteCount < 2 || raw[byteCount - 2] !== 0 || raw[byteCount - 1] !== 0) return null;
  return { value: raw.subarray(0, byteCount - 2).toString('utf16le'), nextOffset: offset + 4 + byteCount };
}

/**
 * Quét trực tiếp các bản ghi FText (ETextHistoryType::Base = 0) bên trong tệp nhị phân .uexp / .uasset.
 * Cấu trúc nhị phân: [uint32 Flags <= 63][int8 HistoryType=0][FString Namespace][FString 32-hex GUID Key][FString SourceString]
 */
export function extractUnrealFTextEntries(
  buf: Buffer,
): Array<{ namespace: string; key: string; text: string }> {
  const results: Array<{ namespace: string; key: string; text: string }> = [];
  if (buf.length < 48) return results;

  const seenKeys = new Set<string>();
  const guidRe = /^[0-9A-F]{32}$/i;

  for (let i = 4; i + 44 <= buf.length; i += 1) {
    // Khớp HistoryType = 0 và Namespace rỗng/ngắn + Key là GUID 32 hex
    if (buf[i] !== 0) continue;
    const flags = buf.readUInt32LE(i - 4);
    if ((flags & ~0x3f) !== 0) continue;

    const nsRes = tryReadFStringAt(buf, i + 1, 128);
    if (!nsRes) continue;
    if (nsRes.value && !/^[\x20-\x7e]+$/.test(nsRes.value)) continue;

    const keyRes = tryReadFStringAt(buf, nsRes.nextOffset, 96);
    if (!keyRes || !guidRe.test(keyRes.value)) continue;

    const srcRes = tryReadFStringAt(buf, keyRes.nextOffset, 32768);
    if (!srcRes || !srcRes.value.trim()) continue;

    // Loại bỏ chuỗi chứa ký tự điều khiển nhị phân
    let hasBadCtrl = false;
    for (let c = 0; c < srcRes.value.length; c += 1) {
      const code = srcRes.value.charCodeAt(c);
      if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
        hasBadCtrl = true;
        break;
      }
    }
    if (hasBadCtrl) continue;

    const uniq = `${nsRes.value}::${keyRes.value}`;
    if (!seenKeys.has(uniq)) {
      seenKeys.add(uniq);
      results.push({
        namespace: nsRes.value,
        key: keyRes.value,
        text: srcRes.value,
      });
    }
    i = srcRes.nextOffset - 1;
  }

  return results;
}

export function parseLocresBuffer(buf: Buffer): ParsedLocres | null {
  if (buf.length < 4) return null;

  try {
    const hasMagic = buf.length >= 17 && buf.subarray(0, 16).equals(LOCRES_MAGIC);
    if (!hasMagic) {
      // Legacy v0
      const reader = new BufReader(buf);
      const nsCount = reader.readU32();
      if (nsCount > 500_000) return null;
      const entries: LocresEntry[] = [];
      for (let i = 0; i < nsCount; i += 1) {
        const namespace = reader.readFString();
        const keyCount = reader.readU32();
        if (keyCount > 500_000) return null;
        for (let k = 0; k < keyCount; k += 1) {
          const key = reader.readFString();
          const sourceHash = reader.readU32();
          const text = reader.readFString();
          entries.push({ namespace, key, sourceHash, text });
        }
      }
      return { version: 0, entries };
    }

    const reader = new BufReader(buf);
    reader.offset = 16;
    const version = reader.readU8();
    if (version > 5) return null;

    const localizedStringArrayOffset = reader.readI64();
    if (localizedStringArrayOffset < 25 || localizedStringArrayOffset > buf.length) {
      return null;
    }

    // Đọc bảng LocalizedStringArray
    const strReader = new BufReader(buf);
    strReader.offset = localizedStringArrayOffset;
    const stringCount = strReader.readU32();
    if (stringCount > 2_000_000) return null;

    const localizedStrings: string[] = [];
    for (let i = 0; i < stringCount; i += 1) {
      const s = strReader.readFString();
      if (version >= 2) {
        strReader.readI32(); // RefCount
      }
      localizedStrings.push(s);
    }

    if (version >= 2) {
      reader.readU32(); // EntriesCount
    }

    const nsCount = reader.readU32();
    if (nsCount > 500_000) return null;

    const entries: LocresEntry[] = [];
    for (let i = 0; i < nsCount; i += 1) {
      if (version >= 2) reader.readU32(); // Namespace hash
      const namespace = reader.readFString();
      const keyCount = reader.readU32();
      if (keyCount > 500_000) return null;

      for (let k = 0; k < keyCount; k += 1) {
        if (version >= 2) reader.readU32(); // Key hash
        const key = reader.readFString();
        const sourceHash = reader.readU32();
        const strIndex = reader.readI32();
        const text =
          strIndex >= 0 && strIndex < localizedStrings.length ? localizedStrings[strIndex]! : '';
        entries.push({ namespace, key, sourceHash, text });
      }
    }

    return { version, entries };
  } catch {
    return null;
  }
}

export function patchLocresBuffer(
  sourceBuf: Buffer,
  translationsByNsKey: Map<string, string>,
): { buffer: Buffer; patchedCount: number } {
  if (sourceBuf.length < 4 || translationsByNsKey.size === 0) {
    return { buffer: sourceBuf, patchedCount: 0 };
  }

  const hasMagic = sourceBuf.length >= 17 && sourceBuf.subarray(0, 16).equals(LOCRES_MAGIC);
  if (!hasMagic) {
    // Legacy v0 rebuild
    const parsed = parseLocresBuffer(sourceBuf);
    if (!parsed) return { buffer: sourceBuf, patchedCount: 0 };

    const nsMap = new Map<string, LocresEntry[]>();
    let patchedCount = 0;
    for (const entry of parsed.entries) {
      const lookupKey = `${entry.namespace}::${entry.key}`;
      const nextText = translationsByNsKey.get(lookupKey);
      const updated = nextText !== undefined ? { ...entry, text: nextText } : entry;
      if (nextText !== undefined && nextText !== entry.text) patchedCount += 1;
      const list = nsMap.get(entry.namespace) ?? [];
      list.push(updated);
      nsMap.set(entry.namespace, list);
    }
    if (patchedCount === 0) return { buffer: sourceBuf, patchedCount: 0 };

    const parts: Buffer[] = [];
    const nsCountBuf = Buffer.alloc(4);
    nsCountBuf.writeUInt32LE(nsMap.size, 0);
    parts.push(nsCountBuf);

    for (const [ns, list] of nsMap.entries()) {
      parts.push(writeFString(ns));
      const keyCountBuf = Buffer.alloc(4);
      keyCountBuf.writeUInt32LE(list.length, 0);
      parts.push(keyCountBuf);
      for (const item of list) {
        parts.push(writeFString(item.key));
        const hashBuf = Buffer.alloc(4);
        hashBuf.writeUInt32LE(item.sourceHash >>> 0, 0);
        parts.push(hashBuf);
        parts.push(writeFString(item.text));
      }
    }

    return { buffer: Buffer.concat(parts), patchedCount };
  }

  // v1 / v2 / v3: giữ nguyên toàn bộ bảng hash Namespace/Key/SourceHash gốc, chỉ cập nhật StringIndex + LocalizedStringArray
  const reader = new BufReader(sourceBuf);
  reader.offset = 16;
  const version = reader.readU8();
  const localizedStringArrayOffset = reader.readI64();
  if (localizedStringArrayOffset < 25 || localizedStringArrayOffset > sourceBuf.length) {
    return { buffer: sourceBuf, patchedCount: 0 };
  }

  const strReader = new BufReader(sourceBuf);
  strReader.offset = localizedStringArrayOffset;
  const stringCount = strReader.readU32();
  const oldStrings: string[] = [];
  for (let i = 0; i < stringCount; i += 1) {
    oldStrings.push(strReader.readFString());
    if (version >= 2) strReader.readI32();
  }

  const keyIndexBlock = Buffer.from(sourceBuf.subarray(25, localizedStringArrayOffset));
  const blockReader = new BufReader(keyIndexBlock);
  if (version >= 2) {
    blockReader.readU32(); // EntriesCount
  }
  const nsCount = blockReader.readU32();

  const newStrings: string[] = [];
  const newRefCounts: number[] = [];
  const stringToIdx = new Map<string, number>();
  let patchedCount = 0;

  const internString = (text: string): number => {
    const existing = stringToIdx.get(text);
    if (existing !== undefined) {
      newRefCounts[existing] = (newRefCounts[existing] ?? 0) + 1;
      return existing;
    }
    const idx = newStrings.length;
    newStrings.push(text);
    newRefCounts.push(1);
    stringToIdx.set(text, idx);
    return idx;
  };

  for (let i = 0; i < nsCount; i += 1) {
    if (version >= 2) blockReader.readU32();
    const namespace = blockReader.readFString();
    const keyCount = blockReader.readU32();

    for (let k = 0; k < keyCount; k += 1) {
      if (version >= 2) blockReader.readU32();
      const key = blockReader.readFString();
      blockReader.readU32(); // sourceHash
      const strIndexOffset = blockReader.offset;
      const oldStrIndex = blockReader.readI32();
      const oldText =
        oldStrIndex >= 0 && oldStrIndex < oldStrings.length ? oldStrings[oldStrIndex]! : '';
      const candidate = translationsByNsKey.get(`${namespace}::${key}`);
      const finalText = candidate !== undefined ? candidate : oldText;
      if (candidate !== undefined && candidate !== oldText) {
        patchedCount += 1;
      }
      const nextIndex = internString(finalText);
      keyIndexBlock.writeInt32LE(nextIndex, strIndexOffset);
    }
  }

  if (patchedCount === 0) {
    return { buffer: sourceBuf, patchedCount: 0 };
  }

  const strArrayParts: Buffer[] = [];
  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32LE(newStrings.length, 0);
  strArrayParts.push(countBuf);

  for (let i = 0; i < newStrings.length; i += 1) {
    strArrayParts.push(writeFString(newStrings[i]!));
    if (version >= 2) {
      const refBuf = Buffer.alloc(4);
      refBuf.writeInt32LE(newRefCounts[i] ?? 1, 0);
      strArrayParts.push(refBuf);
    }
  }

  const headerBuf = Buffer.from(sourceBuf.subarray(0, 25));
  const newStrArrayOffset = 25 + keyIndexBlock.length;
  headerBuf.writeBigInt64LE(BigInt(newStrArrayOffset), 17);

  return {
    buffer: Buffer.concat([headerBuf, keyIndexBlock, ...strArrayParts]),
    patchedCount,
  };
}

const LOCMETA_MAGIC = Buffer.from([
  0x4f, 0xee, 0x4c, 0xa1, 0x68, 0x48, 0x55, 0x83, 0x6c, 0x4c, 0x46, 0xbd, 0x70, 0xda, 0x50, 0x7c,
]);

export type ParsedLocmeta = {
  version: number;
  nativeCulture: string;
  nativeLocRes: string;
  compiledCultures: string[];
};

export function parseLocmetaCultures(sourceBuf: Buffer): ParsedLocmeta | null {
  if (sourceBuf.length < 21 || !sourceBuf.subarray(0, 16).equals(LOCMETA_MAGIC)) {
    return null;
  }

  try {
    const r = new BufReader(sourceBuf);
    r.offset = 16;
    const version = r.readU8();
    const nativeCulture = r.readFString();
    const nativeLocRes = r.readFString();

    const compiledCultures: string[] = [];
    if (version >= 1 && r.remaining() >= 4) {
      const count = r.readI32();
      if (count >= 0 && count <= 500) {
        for (let i = 0; i < count && r.remaining() > 0; i += 1) {
          compiledCultures.push(r.readFString());
        }
      }
    }

    return {
      version,
      nativeCulture,
      nativeLocRes,
      compiledCultures,
    };
  } catch {
    return null;
  }
}

/**
 * Chèn một hoặc nhiều mã ngôn ngữ (vd ['vi'] hoặc [lastCulture, 'vi']) lên đầu CompiledCultures của .locmeta (UE4/UE5),
 * giữ nguyên toàn bộ các ngôn ngữ còn lại (kể cả 'en').
 */
export function patchLocmetaBuffer(
  sourceBuf: Buffer,
  priorityCultures: string | string[] = 'vi',
): { buffer: Buffer; updated: boolean } {
  if (sourceBuf.length < 21 || !sourceBuf.subarray(0, 16).equals(LOCMETA_MAGIC)) {
    return { buffer: sourceBuf, updated: false };
  }

  try {
    const r = new BufReader(sourceBuf);
    r.offset = 16;
    const version = r.readU8();
    const nativeCulture = r.readFString();
    const nativeLocRes = r.readFString();

    const compiledCultures: string[] = [];
    if (version >= 1 && r.remaining() >= 4) {
      const count = r.readI32();
      if (count >= 0 && count <= 500) {
        for (let i = 0; i < count && r.remaining() > 0; i += 1) {
          compiledCultures.push(r.readFString());
        }
      }
    }
    const trailingBytes = r.remaining() > 0 ? sourceBuf.subarray(r.offset) : Buffer.alloc(0);

    const priorityList = (Array.isArray(priorityCultures) ? priorityCultures : [priorityCultures])
      .map((c) => c.trim())
      .filter(Boolean);
    const dedupedPriority: string[] = [];
    const priorityLower = new Set<string>();
    for (const c of priorityList) {
      const low = c.toLowerCase();
      if (!priorityLower.has(low)) {
        priorityLower.add(low);
        dedupedPriority.push(c);
      }
    }

    const nextCultures = [
      ...dedupedPriority,
      ...compiledCultures.filter((c) => !priorityLower.has(c.toLowerCase())),
    ];

    const parts: Buffer[] = [Buffer.from(sourceBuf.subarray(0, 17))];
    parts.push(writeFString(nativeCulture));
    parts.push(writeFString(nativeLocRes));
    if (version >= 1) {
      const countBuf = Buffer.alloc(4);
      countBuf.writeInt32LE(nextCultures.length, 0);
      parts.push(countBuf);
      for (const c of nextCultures) {
        parts.push(writeFString(c));
      }
    }
    if (trailingBytes.length > 0) {
      parts.push(trailingBytes);
    }

    return { buffer: Buffer.concat(parts), updated: true };
  } catch {
    return { buffer: sourceBuf, updated: false };
  }
}

function readLegacyPakEntry(
  reader: BufReader,
  version: number,
  compressionMethods: string[],
): {
  offset: number;
  size: number;
  uncompressedSize: number;
  compressionMethod: string;
  encrypted: boolean;
  compressionBlockSize: number;
  blocks: Array<{ start: number; end: number }>;
  inlineHeaderSize: number;
} {
  const startOff = reader.offset;
  const offset = reader.readI64();
  const size = reader.readI64();
  const uncompressedSize = reader.readI64();
  const compIdx = reader.readU32();
  reader.readBytes(20); // SHA1

  const compressionMethod =
    version >= 8
      ? (compressionMethods[compIdx] ?? (compIdx === 0 ? 'None' : `Unknown(${compIdx})`))
      : compIdx === 0
        ? 'None'
        : compIdx === 1
          ? 'Zlib'
          : compIdx === 2
            ? 'Gzip'
            : `Legacy(${compIdx})`;

  const blocks: Array<{ start: number; end: number }> = [];
  if (version >= 3 && compIdx !== 0) {
    const blockCount = reader.readU32();
    for (let b = 0; b < blockCount; b += 1) {
      blocks.push({ start: reader.readI64(), end: reader.readI64() });
    }
  }

  let encrypted = false;
  let compressionBlockSize = 0;
  if (version >= 3) {
    const flags = reader.readU8();
    encrypted = (flags & 1) !== 0;
    compressionBlockSize = reader.readU32();
  }

  const inlineHeaderSize = reader.offset - startOff;
  return {
    offset,
    size,
    uncompressedSize,
    compressionMethod,
    encrypted,
    compressionBlockSize,
    blocks,
    inlineHeaderSize,
  };
}

function decodeEncodedPakEntry(
  encodedBuf: Buffer,
  entryOffsetInBlob: number,
  compressionMethods: string[],
  version: number,
): PakArchiveEntry {
  const r = new BufReader(encodedBuf);
  r.offset = entryOffsetInBlob;
  const bitfield = r.readU32();

  const blockSizeFactor = bitfield & 0x3f;
  const compressionBlockSize = blockSizeFactor === 0x3f ? r.readU32() : blockSizeFactor << 11;
  const blocksCount = (bitfield >> 6) & 0xffff;
  const encrypted = (bitfield & (1 << 22)) !== 0;
  const compIdx = (bitfield >> 23) & 0x3f;
  const isOffset32 = (bitfield & (1 << 31)) !== 0;
  const isUncomp32 = (bitfield & (1 << 30)) !== 0;
  const isSize32 = (bitfield & (1 << 29)) !== 0;

  const offset = isOffset32 ? r.readU32() : r.readI64();
  const uncompressedSize = isUncomp32 ? r.readU32() : r.readI64();
  const size = compIdx !== 0 ? (isSize32 ? r.readU32() : r.readI64()) : uncompressedSize;

  const compressionMethod =
    compIdx === 0 ? 'None' : (compressionMethods[compIdx] ?? `Unknown(${compIdx})`);

  // Kích thước header nội tuyến nằm ngay trước payload tại offset
  const baseHeaderSize = 8 + 8 + 8 + 4 + 20 + 1 + 4; // 53 bytes trong v8+
  const inlineHeaderSize =
    compIdx !== 0 ? baseHeaderSize + 4 + blocksCount * 16 : baseHeaderSize;

  const blocks: Array<{ start: number; end: number }> = [];
  if (compIdx !== 0) {
    if (blocksCount === 1 && !encrypted) {
      const payloadRelStart = version >= 8 ? inlineHeaderSize : 0;
      blocks.push({ start: payloadRelStart, end: payloadRelStart + size });
    } else if (blocksCount > 0) {
      let cur = version >= 8 ? inlineHeaderSize : 0;
      for (let b = 0; b < blocksCount; b += 1) {
        const blockSize = r.readU32();
        blocks.push({ start: cur, end: cur + blockSize });
        cur += blockSize;
      }
    }
  }

  return {
    path: '',
    offset,
    size,
    uncompressedSize,
    compressionMethod,
    encrypted,
    compressionBlockSize,
    blocks,
    inlineHeaderSize,
    blocksAreRelative: version >= 8,
  };
}

function joinPakPath(...parts: string[]): string {
  return parts
    .map((p) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/')
    .replace(/^(?:\.\.\/)+/, '')
    .replace(/\/+/g, '/');
}

export async function readUnrealPakIndex(pakPath: string): Promise<PakScanResult> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const fileStat = await stat(pakPath);
    if (!fileStat.isFile() || fileStat.size < 64) {
      return {
        pakPath,
        version: 0,
        mountPoint: '',
        encryptedIndex: false,
        compressionMethods: [],
        entries: [],
        error: 'Tệp .pak không hợp lệ hoặc quá nhỏ.',
      };
    }

    handle = await open(pakPath, 'r');
    const tailLen = Math.min(512, fileStat.size);
    const tailOffset = fileStat.size - tailLen;
    const tailBuf = Buffer.alloc(tailLen);
    await handle.read(tailBuf, 0, tailLen, tailOffset);

    let magicLocalPos = -1;
    for (let i = tailLen - 44; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === PAK_MAGIC) {
        magicLocalPos = i;
        break;
      }
    }

    if (magicLocalPos === -1) {
      return {
        pakPath,
        version: 0,
        mountPoint: '',
        encryptedIndex: false,
        compressionMethods: [],
        entries: [],
        error: 'Không tìm thấy chữ ký FPakInfo trong .pak.',
      };
    }

    const version = tailBuf.readInt32LE(magicLocalPos + 4);
    const indexOffset = Number(tailBuf.readBigInt64LE(magicLocalPos + 8));
    const indexSize = Number(tailBuf.readBigInt64LE(magicLocalPos + 16));
    const encryptedIndex = version >= 4 && magicLocalPos >= 1 && tailBuf.readUInt8(magicLocalPos - 1) !== 0;

    const compressionMethods: string[] = ['None'];
    if (version >= 8) {
      const afterHashPos = magicLocalPos + 44;
      const tailRemaining = tailLen - afterHashPos;
      // v8A có thêm 1 byte bFrozen trước mảng compression slots (4*32=128 hoặc 5*32=160)
      const slotsStart = tailRemaining % 32 === 1 ? afterHashPos + 1 : afterHashPos;
      for (let pos = slotsStart; pos + 32 <= tailLen; pos += 32) {
        const rawSlot = tailBuf.subarray(pos, pos + 32);
        const zeroIdx = rawSlot.indexOf(0);
        const name = rawSlot
          .subarray(0, zeroIdx >= 0 ? zeroIdx : 32)
          .toString('ascii')
          .trim();
        if (name) {
          compressionMethods.push(name);
        }
      }
    }

    if (encryptedIndex) {
      return {
        pakPath,
        version,
        mountPoint: '',
        encryptedIndex: true,
        compressionMethods,
        entries: [],
        error: 'Tệp .pak đang bật mã hóa chỉ mục AES (Encrypted Index).',
      };
    }

    if (indexOffset <= 0 || indexSize <= 0 || indexOffset + indexSize > fileStat.size || indexSize > 256 * 1024 * 1024) {
      return {
        pakPath,
        version,
        mountPoint: '',
        encryptedIndex: false,
        compressionMethods,
        entries: [],
        error: 'Chỉ mục tệp .pak nằm ngoài phạm vi hợp lệ.',
      };
    }

    const indexBuf = Buffer.alloc(indexSize);
    await handle.read(indexBuf, 0, indexSize, indexOffset);
    const r = new BufReader(indexBuf);

    const mountPoint = r.readFString();
    const numEntries = r.readI32();
    if (numEntries < 0 || numEntries > 2_000_000) {
      return {
        pakPath,
        version,
        mountPoint,
        encryptedIndex: false,
        compressionMethods,
        entries: [],
      };
    }

    const entries: PakArchiveEntry[] = [];

    if (version >= 10) {
      r.readU64(); // PathHashSeed
      const hasPathHashIndex = r.readI32();
      if (hasPathHashIndex !== 0) {
        r.readI64(); // offset
        r.readI64(); // size
        r.readBytes(20); // hash
      }

      const hasFullDirIndex = r.readI32();
      let fullDirOffset = 0;
      let fullDirSize = 0;
      if (hasFullDirIndex !== 0) {
        fullDirOffset = r.readI64();
        fullDirSize = r.readI64();
        r.readBytes(20);
      }

      const encodedSize = r.readI32();
      const encodedBuf = encodedSize > 0 && encodedSize <= r.remaining() ? r.readBytes(encodedSize) : Buffer.alloc(0);

      if (hasFullDirIndex !== 0 && fullDirOffset > 0 && fullDirSize > 0 && fullDirOffset + fullDirSize <= fileStat.size) {
        const dirBuf = Buffer.alloc(fullDirSize);
        await handle.read(dirBuf, 0, fullDirSize, fullDirOffset);
        const dr = new BufReader(dirBuf);
        const dirCount = dr.readI32();

        for (let d = 0; d < dirCount; d += 1) {
          const dirName = dr.readFString();
          const fileCount = dr.readI32();
          for (let f = 0; f < fileCount; f += 1) {
            const fileName = dr.readFString();
            const encodedOffset = dr.readI32();
            const joinedPath = joinPakPath(mountPoint, dirName, fileName);

            if (encodedOffset >= 0 && encodedOffset < encodedBuf.length) {
              const decoded = decodeEncodedPakEntry(encodedBuf, encodedOffset, compressionMethods, version);
              decoded.path = joinedPath;
              entries.push(decoded);
            }
          }
        }
      } else if (hasFullDirIndex === 0 && numEntries > 0) {
        return {
          pakPath,
          version,
          mountPoint,
          encryptedIndex: false,
          compressionMethods,
          entries: [],
          error: `Tệp .pak v${version} (${numEntries} mục) đã cắt bỏ FullDirectoryIndex (chỉ còn PathHashIndex).`,
        };
      }
    } else {
      for (let i = 0; i < numEntries && r.remaining() > 0; i += 1) {
        const relName = r.readFString();
        const meta = readLegacyPakEntry(r, version, compressionMethods);
        const joinedPath = joinPakPath(mountPoint, relName);
        entries.push({
          path: joinedPath,
          ...meta,
          blocksAreRelative: version >= 8,
        });
      }
    }

    return {
      pakPath,
      version,
      mountPoint,
      encryptedIndex: false,
      compressionMethods,
      entries,
    };
  } catch (err) {
    return {
      pakPath,
      version: 0,
      mountPoint: '',
      encryptedIndex: false,
      compressionMethods: [],
      entries: [],
      error: err instanceof Error ? err.message : 'Không đọc được tệp .pak.',
    };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function resolveOodleCliPath(): string | null {
  let appPath: string;
  try {
    appPath = app.getAppPath();
  } catch {
    appPath = '';
  }
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(process.resourcesPath ?? '', 'overlay', 'hokavh_oodle.exe'),
    ...(appPath
      ? [
          join(appPath, '..', '..', 'resources', 'overlay', 'hokavh_oodle.exe'),
          join(appPath, 'resources', 'overlay', 'hokavh_oodle.exe'),
        ]
      : []),
    join(process.cwd(), '..', '..', 'resources', 'overlay', 'hokavh_oodle.exe'),
    join(process.cwd(), 'resources', 'overlay', 'hokavh_oodle.exe'),
    join(moduleDir, '..', '..', '..', '..', 'resources', 'overlay', 'hokavh_oodle.exe'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function decompressOodleBlocks(
  blocks: Array<{ comp: Buffer; uncompLen: number }>,
): Promise<Buffer> {
  const exePath = resolveOodleCliPath();
  if (!exePath) {
    throw new Error(
      'Chưa tìm thấy bộ giải nén Oodle tích hợp (hokavh_oodle.exe). Hãy cập nhật hoặc cài lại bản HOKAVH mới nhất.',
    );
  }

  const reqParts: Buffer[] = [];
  for (const block of blocks) {
    const hdr = Buffer.alloc(8);
    hdr.writeUInt32LE(block.comp.length, 0);
    hdr.writeUInt32LE(block.uncompLen, 4);
    reqParts.push(hdr, block.comp);
  }
  const inputBuf = Buffer.concat(reqParts);

  const outBuf = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn(exePath, [], { windowsHide: true });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code !== 0) {
        const errMsg = Buffer.concat(stderrChunks).toString('utf8').trim();
        reject(new Error(errMsg || `hokavh_oodle thoát với mã ${code ?? 'unknown'}.`));
        return;
      }
      resolve(Buffer.concat(stdoutChunks));
    });

    child.stdin.end(inputBuf);
  });

  const plainParts: Buffer[] = [];
  let off = 0;
  while (off + 4 <= outBuf.length) {
    const len = outBuf.readUInt32LE(off);
    off += 4;
    if (off + len > outBuf.length) {
      throw new Error('Dữ liệu đầu ra từ bộ giải nén Oodle không hợp lệ.');
    }
    plainParts.push(outBuf.subarray(off, off + len));
    off += len;
  }
  return Buffer.concat(plainParts);
}

export async function extractUnrealPakEntryData(
  pakPath: string,
  entry: PakArchiveEntry,
): Promise<Buffer> {
  if (entry.encrypted) {
    throw new Error('Mục dữ liệu trong .pak được mã hóa AES.');
  }

  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(pakPath, 'r');

    if (entry.compressionMethod === 'None') {
      const out = Buffer.alloc(entry.uncompressedSize);
      await handle.read(out, 0, entry.uncompressedSize, entry.offset + entry.inlineHeaderSize);
      return out;
    }

    const isOodle = /oodle/i.test(entry.compressionMethod);
    const isZlib = entry.compressionMethod === 'Zlib' || entry.compressionMethod === 'Gzip';
    if (!isOodle && !isZlib) {
      throw new Error(`Thuật toán nén "${entry.compressionMethod}" chưa được hỗ trợ trực tiếp.`);
    }

    const blocksToRead =
      entry.blocks.length > 0
        ? entry.blocks
        : [{ start: entry.inlineHeaderSize, end: entry.inlineHeaderSize + entry.size }];

    if (isOodle) {
      const blockSize = entry.compressionBlockSize || 65536;
      let remaining = entry.uncompressedSize;
      const oodleBlocks: Array<{ comp: Buffer; uncompLen: number }> = [];

      for (const block of blocksToRead) {
        const compLen = block.end - block.start;
        if (compLen <= 0) continue;
        const compBuf = Buffer.alloc(compLen);
        const absBlockStart = entry.blocksAreRelative ? entry.offset + block.start : block.start;
        await handle.read(compBuf, 0, compLen, absBlockStart);
        const uncompLen = Math.min(blockSize, Math.max(0, remaining));
        remaining -= uncompLen;
        oodleBlocks.push({ comp: compBuf, uncompLen: uncompLen || entry.uncompressedSize });
      }

      const joined = await decompressOodleBlocks(oodleBlocks);
      return joined.length > entry.uncompressedSize
        ? joined.subarray(0, entry.uncompressedSize)
        : joined;
    }

    const decompressedChunks: Buffer[] = [];
    for (const block of blocksToRead) {
      const compLen = block.end - block.start;
      if (compLen <= 0) continue;
      const compBuf = Buffer.alloc(compLen);
      const absBlockStart = entry.blocksAreRelative ? entry.offset + block.start : block.start;
      await handle.read(compBuf, 0, compLen, absBlockStart);
      const plain =
        entry.compressionMethod === 'Gzip' ? gunzipSync(compBuf) : inflateSync(compBuf);
      decompressedChunks.push(plain);
    }

    const joined = Buffer.concat(decompressedChunks);
    return joined.length > entry.uncompressedSize
      ? joined.subarray(0, entry.uncompressedSize)
      : joined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function buildUncompressedPakEntryHeader(
  offset: number,
  size: number,
  sha1Hash: Buffer,
): Buffer {
  // FPakEntry v8 uncompressed: Offset(8) + Size(8) + UncompressedSize(8) + CompIdx(4) + Hash(20) + Flags(1) + BlockSize(4) = 53 bytes
  const buf = Buffer.alloc(53, 0);
  buf.writeBigInt64LE(BigInt(offset), 0);
  buf.writeBigInt64LE(BigInt(size), 8);
  buf.writeBigInt64LE(BigInt(size), 16);
  buf.writeUInt32LE(0, 24);
  sha1Hash.copy(buf, 28, 0, 20);
  buf.writeUInt8(0, 48);
  buf.writeUInt32LE(0, 49);
  return buf;
}

function hashPakPathV11(lowerRelPath: string, pathHashSeed: bigint): bigint {
  let hash = (0xcbf29ce484222325n + pathHashSeed) & 0xffffffffffffffffn;
  const prime = 0x100000001b3n;
  const utf16 = Buffer.from(lowerRelPath, 'utf16le');
  for (let i = 0; i < utf16.length; i += 1) {
    hash = ((hash ^ BigInt(utf16[i]!)) * prime) & 0xffffffffffffffffn;
  }
  return hash;
}

function buildEncodedUncompressedPakEntry(offset: number, size: number): Buffer {
  const fitOffset32 = offset >= 0 && offset <= 0xffffffff;
  const fitSize32 = size >= 0 && size <= 0xffffffff;
  let bitfield = 1 << 29; // size32 flag bit (cùng layout UE5 cho uncompressed)
  if (fitOffset32) bitfield |= 1 << 31;
  if (fitSize32) bitfield |= 1 << 30;

  const parts: Buffer[] = [];
  const bfBuf = Buffer.alloc(4);
  bfBuf.writeUInt32LE(bitfield >>> 0, 0);
  parts.push(bfBuf);

  if (fitOffset32) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(offset >>> 0, 0);
    parts.push(b);
  } else {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt(offset), 0);
    parts.push(b);
  }

  if (fitSize32) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(size >>> 0, 0);
    parts.push(b);
  } else {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt(size), 0);
    parts.push(b);
  }

  return Buffer.concat(parts);
}

function writeUtf8StringNoNull(text: string): Buffer {
  const bytes = Buffer.from(text, 'utf8');
  const buf = Buffer.alloc(4 + bytes.length);
  buf.writeInt32LE(bytes.length, 0);
  bytes.copy(buf, 4);
  return buf;
}

function serializePakDirectoryIndex(
  dirGroups: Map<string, Array<{ fileName: string; encodedOffset: number }>>,
  includeFileNull = false,
): Buffer {
  const parts: Buffer[] = [];
  const dirCountBuf = Buffer.alloc(4);
  dirCountBuf.writeInt32LE(dirGroups.size, 0);
  parts.push(dirCountBuf);

  for (const [dirName, items] of dirGroups.entries()) {
    // DirName luôn kết thúc bằng '\0'; FileName kết thúc bằng '\0' ở Pak <= v11 và không có '\0' ở Pak v12+
    parts.push(writeUtf8FString(dirName));
    const fcBuf = Buffer.alloc(4);
    fcBuf.writeInt32LE(items.length, 0);
    parts.push(fcBuf);
    for (const item of items) {
      parts.push(includeFileNull ? writeUtf8FString(item.fileName) : writeUtf8StringNoNull(item.fileName));
      const eoBuf = Buffer.alloc(4);
      eoBuf.writeInt32LE(item.encodedOffset, 0);
      parts.push(eoBuf);
    }
  }
  return Buffer.concat(parts);
}

export function buildUncompressedUnrealPakBuffer(
  files: Array<{ relPath: string; data: Buffer }>,
  options?: { pakVersion?: number },
): Buffer {
  const requestedVer = options?.pakVersion ?? 11;
  const useV11 = requestedVer >= 10;
  const resolvedV11Version = requestedVer >= 12 ? 12 : 11;
  const payloadParts: Buffer[] = [];
  const indexMeta: Array<{ relPath: string; offset: number; size: number; sha1: Buffer }> = [];
  let cursor = 0;

  for (const file of files) {
    const cleanRel = file.relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const sha1 = createHash('sha1').update(file.data).digest();
    const inlineHeader = buildUncompressedPakEntryHeader(0, file.data.length, sha1);

    indexMeta.push({
      relPath: cleanRel,
      offset: cursor,
      size: file.data.length,
      sha1,
    });

    payloadParts.push(inlineHeader, file.data);
    cursor += inlineHeader.length + file.data.length;
  }

  if (!useV11) {
    const legacyVer = requestedVer > 0 && requestedVer <= 7 ? 7 : 8;
    const indexParts: Buffer[] = [];
    indexParts.push(writeUtf8FString('../../../'));
    const numEntriesBuf = Buffer.alloc(4);
    numEntriesBuf.writeInt32LE(indexMeta.length, 0);
    indexParts.push(numEntriesBuf);

    for (const item of indexMeta) {
      indexParts.push(writeUtf8FString(item.relPath));
      indexParts.push(buildUncompressedPakEntryHeader(item.offset, item.size, item.sha1));
    }

    const indexBuf = Buffer.concat(indexParts);
    const indexOffset = cursor;
    const indexSize = indexBuf.length;
    const indexHash = createHash('sha1').update(indexBuf).digest();

    if (legacyVer <= 7) {
      // FPakInfo v4..v7: bEncryptedIndex(1) + Magic(4) + Version(4) + IndexOffset(8) + IndexSize(8) + IndexHash(20) = 45 bytes
      const footer = Buffer.alloc(45, 0);
      footer.writeUInt8(0, 0);
      footer.writeUInt32LE(PAK_MAGIC, 1);
      footer.writeInt32LE(legacyVer, 5);
      footer.writeBigInt64LE(BigInt(indexOffset), 9);
      footer.writeBigInt64LE(BigInt(indexSize), 17);
      indexHash.copy(footer, 25, 0, 20);
      return Buffer.concat([...payloadParts, indexBuf, footer]);
    }

    // FPakInfo v8 chuẩn: Guid(16) + bEncryptedIndex(1) + Magic(4) + Version(4) + IndexOffset(8) + IndexSize(8) + IndexHash(20) + CompressionMethods(128) = 189 bytes
    const footer = Buffer.alloc(189, 0);
    footer.writeUInt8(0, 16);
    footer.writeUInt32LE(PAK_MAGIC, 17);
    footer.writeInt32LE(8, 21);
    footer.writeBigInt64LE(BigInt(indexOffset), 25);
    footer.writeBigInt64LE(BigInt(indexSize), 33);
    indexHash.copy(footer, 41, 0, 20);

    return Buffer.concat([...payloadParts, indexBuf, footer]);
  }

  // UE4.26+ & UE5 (Pak v11/v12): EncodedPakEntries + NonEncodedFiles(0) + PathHashIndex + FullDirectoryIndex + 221-byte FPakInfo
  const pathHashSeed = 0x302b758dn;
  const encodedParts: Buffer[] = [];
  let encodedCursor = 0;
  const dirGroups = new Map<string, Array<{ fileName: string; encodedOffset: number }>>();
  dirGroups.set('/', []);
  const pathHashes: Array<{ hash: bigint; encodedOffset: number }> = [];

  for (const item of indexMeta) {
    const encEntry = buildEncodedUncompressedPakEntry(item.offset, item.size);
    const encOffset = encodedCursor;
    encodedParts.push(encEntry);
    encodedCursor += encEntry.length;

    const lastSlash = item.relPath.lastIndexOf('/');
    const dirName = lastSlash >= 0 ? item.relPath.slice(0, lastSlash + 1) : '/';
    const fileName = lastSlash >= 0 ? item.relPath.slice(lastSlash + 1) : item.relPath;

    // Bổ sung các thư mục cha rỗng (giống UnrealPak) để IterateDirectory / FindPrunedDirectory duyệt chuẩn
    if (lastSlash >= 0) {
      const segments = item.relPath.slice(0, lastSlash).split('/').filter(Boolean);
      let prefix = '';
      for (const seg of segments) {
        prefix += `${seg}/`;
        if (!dirGroups.has(prefix)) {
          dirGroups.set(prefix, []);
        }
      }
    }

    const list = dirGroups.get(dirName) ?? [];
    list.push({ fileName, encodedOffset: encOffset });
    dirGroups.set(dirName, list);

    pathHashes.push({
      hash: hashPakPathV11(item.relPath.toLowerCase(), pathHashSeed),
      encodedOffset: encOffset,
    });
  }

  const encodedBuf = Buffer.concat(encodedParts);
  const fullDirBuf = serializePakDirectoryIndex(dirGroups, resolvedV11Version < 12);

  const phiMapParts: Buffer[] = [];
  const phiCountBuf = Buffer.alloc(4);
  phiCountBuf.writeInt32LE(pathHashes.length, 0);
  phiMapParts.push(phiCountBuf);
  for (const ph of pathHashes) {
    const rec = Buffer.alloc(12);
    rec.writeBigUInt64LE(ph.hash, 0);
    rec.writeInt32LE(ph.encodedOffset, 8);
    phiMapParts.push(rec);
  }
  const pathHashIndexBuf = Buffer.concat([...phiMapParts, fullDirBuf]);
  const phiSize = pathHashIndexBuf.length;
  const phiHash = createHash('sha1').update(pathHashIndexBuf).digest();

  const fdiSize = fullDirBuf.length;
  const fdiHash = createHash('sha1').update(fullDirBuf).digest();

  // Sắp xếp v11/v12 theo đúng thứ tự chuẩn của UnrealPak:
  // [Payloads] [IndexHeader] [PathHashIndex] [FullDirectoryIndex] [Footer]
  const mountPointBuf = writeUtf8FString('../../../');
  // mountPoint + entryCount(4) + seed(8) + flag1(4) + phiMeta(16) + phiHash(20) + flag1(4) + fdiMeta(16) + fdiHash(20) + encSize(4) + encodedBuf + nonEncodedCount(4)
  const indexOffset = cursor;
  const indexSize = mountPointBuf.length + 96 + encodedBuf.length + 4;
  const phiOffset = indexOffset + indexSize;
  const fdiOffset = phiOffset + phiSize;

  const idxParts: Buffer[] = [];
  idxParts.push(mountPointBuf);
  const entryCountBuf = Buffer.alloc(4);
  entryCountBuf.writeInt32LE(indexMeta.length, 0);
  const seedBuf = Buffer.alloc(8);
  seedBuf.writeBigUInt64LE(pathHashSeed, 0);
  const flag1Buf = Buffer.alloc(4);
  flag1Buf.writeInt32LE(1, 0);

  const phiMetaBuf = Buffer.alloc(16);
  phiMetaBuf.writeBigInt64LE(BigInt(phiOffset), 0);
  phiMetaBuf.writeBigInt64LE(BigInt(phiSize), 8);

  const fdiMetaBuf = Buffer.alloc(16);
  fdiMetaBuf.writeBigInt64LE(BigInt(fdiOffset), 0);
  fdiMetaBuf.writeBigInt64LE(BigInt(fdiSize), 8);

  const encSizeBuf = Buffer.alloc(4);
  encSizeBuf.writeInt32LE(encodedBuf.length, 0);

  // 4 byte cuối IndexHeader là Files.Num() = 0 (non-encoded entries); thiếu 4 byte này UE5 sẽ hit EOF khi LoadIndex
  const nonEncodedCountBuf = Buffer.alloc(4, 0);

  idxParts.push(
    entryCountBuf,
    seedBuf,
    flag1Buf,
    phiMetaBuf,
    phiHash,
    flag1Buf,
    fdiMetaBuf,
    fdiHash,
    encSizeBuf,
    encodedBuf,
    nonEncodedCountBuf,
  );

  const indexBuf = Buffer.concat(idxParts);
  const indexHash = createHash('sha1').update(indexBuf).digest();

  // FPakInfo v11/v12 chuẩn: Guid(16) + bEncryptedIndex(1) + Magic(4) + Version(4) + IndexOffset(8) + IndexSize(8) + IndexHash(20) + CompressionMethods(160) = 221 bytes
  const footer = Buffer.alloc(221, 0);
  footer.writeUInt8(0, 16);
  footer.writeUInt32LE(PAK_MAGIC, 17);
  footer.writeInt32LE(resolvedV11Version, 21);
  footer.writeBigInt64LE(BigInt(indexOffset), 25);
  footer.writeBigInt64LE(BigInt(indexSize), 33);
  indexHash.copy(footer, 41, 0, 20);

  return Buffer.concat([...payloadParts, indexBuf, pathHashIndexBuf, fullDirBuf, footer]);
}

const UTOC_MAGIC = Buffer.from('-==--==--==--==-', 'ascii');
const UTOC_HEADER_SIZE = 144;

export type UnrealIoStoreInfo = {
  hasIoStore: boolean;
  tocVersion: number;
  compressionBlockSize: number;
  utocFiles: string[];
};

export function buildEmptyUnrealUtocBuffer(options?: {
  tocVersion?: number;
  compressionBlockSize?: number;
  containerSeed?: string | bigint;
}): { utoc: Buffer; ucas: Buffer; containerId: bigint } {
  // UE 4.26..5.x chấp nhận Version trong khoảng 2..8; mặc định 8 cho UE5 hiện đại
  const rawVersion = options?.tocVersion ?? 8;
  const tocVersion = Math.min(8, Math.max(2, Math.trunc(rawVersion)));
  const compressionBlockSize =
    options?.compressionBlockSize && options.compressionBlockSize > 0
      ? Math.trunc(options.compressionBlockSize)
      : 0x10000;

  let containerId: bigint;
  if (typeof options?.containerSeed === 'bigint') {
    containerId = options.containerSeed;
  } else {
    const digest = createHash('sha256')
      .update(options?.containerSeed ?? 'HOKAVH_Vi_999_P')
      .digest();
    containerId = digest.readBigUInt64LE(0);
  }
  if (containerId === 0n || containerId === 0xffffffffffffffffn) {
    containerId = 0x484f4b4156483031n;
  }

  // FIoStoreTocHeader (144 bytes, 0 entry, PartitionCount=1 để mở .ucas 0-byte hợp lệ)
  const utoc = Buffer.alloc(UTOC_HEADER_SIZE, 0);
  UTOC_MAGIC.copy(utoc, 0);
  utoc.writeUInt8(tocVersion, 16);
  utoc.writeUInt32LE(UTOC_HEADER_SIZE, 20);
  utoc.writeUInt32LE(0, 24); // TocEntryCount
  utoc.writeUInt32LE(0, 28); // TocCompressedBlockEntryCount
  utoc.writeUInt32LE(12, 32); // TocCompressedBlockEntrySize
  utoc.writeUInt32LE(0, 36); // CompressionMethodNameCount
  utoc.writeUInt32LE(32, 40); // CompressionMethodNameLength
  utoc.writeUInt32LE(compressionBlockSize, 44);
  utoc.writeUInt32LE(0, 48); // DirectoryIndexSize
  utoc.writeUInt32LE(1, 52); // PartitionCount = 1 (đi kèm file .ucas rỗng 0 byte)
  utoc.writeBigUInt64LE(containerId, 56);
  // PartitionSize = MAX_uint64 (unpartitioned single .ucas, khớp chuẩn UE5 TocVersion 2..8)
  utoc.writeBigUInt64LE(0xffffffffffffffffn, 88);

  return {
    utoc,
    ucas: Buffer.alloc(0),
    containerId,
  };
}

export function mergeUnrealIniConfig(
  baseIniText: string | null | undefined,
  updates: Array<{ section: string; key: string; value: string }>,
): string {
  const eol = '\r\n';
  const lines = baseIniText
    ? baseIniText.replace(/^\uFEFF/, '').split(/\r?\n/)
    : [];

  for (const upd of updates) {
    const targetSectionHeader = `[${upd.section}]`;
    const targetSectionLower = targetSectionHeader.toLowerCase();
    const keyLower = upd.key.toLowerCase();

    let secStart = -1;
    let secEnd = lines.length;
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i]!.trim();
      if (/^\[.+\]$/.test(trimmed)) {
        if (secStart === -1 && trimmed.toLowerCase() === targetSectionLower) {
          secStart = i;
        } else if (secStart !== -1) {
          secEnd = i;
          break;
        }
      }
    }

    const newLine = `${upd.key}=${upd.value}`;
    if (secStart === -1) {
      if (lines.length > 0 && lines[lines.length - 1]!.trim() !== '') {
        lines.push('');
      }
      lines.push(targetSectionHeader, newLine);
      continue;
    }

    let replaced = false;
    let lastNonEmptyInSec = secStart;
    for (let i = secStart + 1; i < secEnd; i += 1) {
      const trimmed = lines[i]!.trim();
      if (trimmed !== '') {
        lastNonEmptyInSec = i;
      }
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0 && !trimmed.startsWith(';') && !trimmed.startsWith('#')) {
        const lineKey = trimmed.slice(0, eqIdx).trim().toLowerCase();
        if (lineKey === keyLower) {
          lines[i] = newLine;
          replaced = true;
          break;
        }
      }
    }

    if (!replaced) {
      lines.splice(lastNonEmptyInSec + 1, 0, newLine);
    }
  }

  return `${lines.join(eol).replace(/(\r\n)+$/, '')}${eol}`;
}

export async function findUnrealContentBaseDir(gamePath: string): Promise<string> {
  if (existsSync(join(gamePath, 'Content', 'Paks'))) {
    return gamePath;
  }
  try {
    const entries = await readdir(gamePath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sub = join(gamePath, entry.name);
      if (existsSync(join(sub, 'Content', 'Paks'))) {
        return sub;
      }
    }
    // Hỗ trợ thư mục game crack lồng thêm 1 cấp wrapper launcher bên ngoài
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sub = join(gamePath, entry.name);
      const nestedEntries = await readdir(sub, { withFileTypes: true }).catch(() => []);
      for (const nested of nestedEntries) {
        if (!nested.isDirectory()) continue;
        const nestedSub = join(sub, nested.name);
        if (existsSync(join(nestedSub, 'Content', 'Paks'))) {
          return nestedSub;
        }
      }
    }
    if (existsSync(join(gamePath, 'Content'))) {
      return gamePath;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sub = join(gamePath, entry.name);
      if (existsSync(join(sub, 'Content'))) {
        return sub;
      }
    }
  } catch {
    // Bỏ qua lỗi đọc thư mục
  }
  return gamePath;
}

export async function collectUnrealPakFiles(gamePath: string): Promise<{
  contentBaseDir: string;
  pakFiles: string[];
  hasIoStore: boolean;
  utocFiles: string[];
}> {
  const contentBaseDir = await findUnrealContentBaseDir(gamePath);
  const candidatePaksDirs = new Set<string>([
    join(contentBaseDir, 'Content', 'Paks'),
    join(gamePath, 'Content', 'Paks'),
  ]);

  try {
    const rootItems = await readdir(gamePath, { withFileTypes: true });
    for (const item of rootItems) {
      if (!item.isDirectory()) continue;
      const sub = join(gamePath, item.name);
      candidatePaksDirs.add(join(sub, 'Content', 'Paks'));
      const nestedItems = await readdir(sub, { withFileTypes: true }).catch(() => []);
      for (const nested of nestedItems) {
        if (nested.isDirectory()) {
          candidatePaksDirs.add(join(sub, nested.name, 'Content', 'Paks'));
        }
      }
    }
  } catch {
    // Bỏ qua
  }

  const pakFiles: string[] = [];
  const seenPaks = new Set<string>();
  const utocFiles: string[] = [];
  const seenUtocs = new Set<string>();
  let hasIoStore = false;

  const scanPaksDir = async (dir: string, depth: number) => {
    if (depth > 2 || !existsSync(dir)) return;
    try {
      const items = await readdir(dir, { withFileTypes: true });
      for (const item of items) {
        const full = join(dir, item.name);
        if (item.isDirectory()) {
          if (item.name === '~mods') continue;
          await scanPaksDir(full, depth + 1);
        } else if (item.isFile()) {
          const lower = item.name.toLowerCase();
          if (lower.endsWith('.pak') && !/^hokavh_/i.test(lower)) {
            if (!seenPaks.has(full.toLowerCase())) {
              seenPaks.add(full.toLowerCase());
              pakFiles.push(full);
            }
          } else if ((lower.endsWith('.utoc') || lower.endsWith('.ucas')) && !/^hokavh_/i.test(lower)) {
            hasIoStore = true;
            if (lower.endsWith('.utoc') && !seenUtocs.has(full.toLowerCase())) {
              seenUtocs.add(full.toLowerCase());
              utocFiles.push(full);
            }
          }
        }
      }
    } catch {
      // Bỏ qua lỗi đọc thư mục Paks
    }
  };

  for (const paksDir of candidatePaksDirs) {
    await scanPaksDir(paksDir, 0);
  }

  return { contentBaseDir, pakFiles, hasIoStore, utocFiles };
}

export async function detectUnrealIoStoreInfo(gamePath: string): Promise<UnrealIoStoreInfo> {
  const { hasIoStore, utocFiles } = await collectUnrealPakFiles(gamePath);
  if (!hasIoStore && utocFiles.length === 0) {
    return {
      hasIoStore: false,
      tocVersion: 8,
      compressionBlockSize: 0x10000,
      utocFiles: [],
    };
  }

  // Ưu tiên đọc header của gói chính trước (thay vì global.utoc) để lấy Version & CompressionBlockSize khớp engine game
  const sortedUtocs = [...utocFiles].sort((a, b) => {
    const aGlobal = /(?:^|[\\/])global\.utoc$/i.test(a) ? 1 : 0;
    const bGlobal = /(?:^|[\\/])global\.utoc$/i.test(b) ? 1 : 0;
    return aGlobal - bGlobal;
  });

  let tocVersion = 8;
  let compressionBlockSize = 0x10000;

  for (const utocPath of sortedUtocs) {
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(utocPath, 'r');
      const header = Buffer.alloc(64);
      const { bytesRead } = await handle.read(header, 0, 64, 0);
      if (bytesRead >= 48 && header.subarray(0, 16).equals(UTOC_MAGIC)) {
        const ver = header.readUInt8(16);
        if (ver >= 2 && ver <= 8) {
          tocVersion = ver;
        }
        const blk = header.readUInt32LE(44);
        if (blk >= 4096 && blk <= 1024 * 1024) {
          compressionBlockSize = blk;
        }
        break;
      }
    } catch {
      // Thử .utoc tiếp theo
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  return {
    hasIoStore: true,
    tocVersion,
    compressionBlockSize,
    utocFiles,
  };
}

export async function findLooseUnrealFilesByExt(
  rootDir: string,
  extensions: string[],
  maxDepth = 6,
): Promise<string[]> {
  const found: string[] = [];
  const extSet = new Set(extensions.map((e) => e.toLowerCase()));
  const walk = async (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    try {
      const items = await readdir(dir, { withFileTypes: true });
      for (const item of items) {
        const full = join(dir, item.name);
        if (item.isDirectory()) {
          await walk(full, depth + 1);
        } else if (item.isFile()) {
          const lower = item.name.toLowerCase();
          for (const ext of extSet) {
            if (lower.endsWith(ext)) {
              found.push(full);
              break;
            }
          }
        }
      }
    } catch {
      // Bỏ qua
    }
  };
  await walk(rootDir, 0);
  return found;
}

export async function findLooseLocresFiles(gamePath: string): Promise<string[]> {
  return findLooseUnrealFilesByExt(gamePath, ['.locres'], 6);
}

export async function readLooseFileBuffer(filePath: string): Promise<Buffer> {
  return readFile(filePath);
}

export function isPreferredEnglishLocresPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  if (!norm.endsWith('.locres')) return false;
  return (
    norm.includes('/en/') ||
    norm.includes('/en-') ||
    norm.includes('/en_us/') ||
    norm.includes('/english/') ||
    !/\/(?:fr|de|es|it|ru|ja|ko|zh|pt|pl|tr|ar|th|vi|uk|cs|hu|nl|sv|da|fi|no)[-_/](?:|$)/i.test(norm)
  );
}

export function getPakFileLabel(pakPath: string, innerPath: string, gamePath: string): string {
  const relPak = pakPath.startsWith(gamePath)
    ? pakPath.slice(gamePath.length).replace(/^[\\/]+/, '').replace(/\\/g, '/')
    : basename(pakPath);
  return `${relPak}::${innerPath}`;
}
