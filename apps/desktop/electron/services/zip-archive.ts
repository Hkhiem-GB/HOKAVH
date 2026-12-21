import { mkdir, open, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

export type ZipCentralEntry = {
  fileName: string;
  flags: number;
  compressionMethod: number;
  dosTime: number;
  dosDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  externalAttributes: number;
  localHeaderOffset: number;
};

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function readCentralDirectory(
  handle: Awaited<ReturnType<typeof open>>,
  fileSize: number,
): Promise<ZipCentralEntry[]> {
  if (fileSize < 22) return [];

  const tailLen = Math.min(fileSize, 65557);
  const tailBuf = Buffer.alloc(tailLen);
  await handle.read(tailBuf, 0, tailLen, fileSize - tailLen);

  let eocdPos = -1;
  for (let i = tailLen - 22; i >= 0; i -= 1) {
    if (tailBuf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) return [];

  const cdSize = tailBuf.readUInt32LE(eocdPos + 12);
  const cdOffset = tailBuf.readUInt32LE(eocdPos + 16);
  if (cdSize === 0 || cdSize > 32 * 1024 * 1024 || cdOffset + cdSize > fileSize) {
    return [];
  }

  const cdBuf = Buffer.alloc(cdSize);
  await handle.read(cdBuf, 0, cdSize, cdOffset);

  const entries: ZipCentralEntry[] = [];
  let cursor = 0;

  while (cursor + 46 <= cdBuf.length) {
    if (cdBuf.readUInt32LE(cursor) !== 0x02014b50) break;

    const flags = cdBuf.readUInt16LE(cursor + 8);
    const compressionMethod = cdBuf.readUInt16LE(cursor + 10);
    const dosTime = cdBuf.readUInt16LE(cursor + 12);
    const dosDate = cdBuf.readUInt16LE(cursor + 14);
    const crc32 = cdBuf.readUInt32LE(cursor + 16);
    const compressedSize = cdBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = cdBuf.readUInt32LE(cursor + 24);
    const fileNameLen = cdBuf.readUInt16LE(cursor + 28);
    const extraLen = cdBuf.readUInt16LE(cursor + 30);
    const commentLen = cdBuf.readUInt16LE(cursor + 32);
    const externalAttributes = cdBuf.readUInt32LE(cursor + 38);
    const localHeaderOffset = cdBuf.readUInt32LE(cursor + 42);

    const fileName = cdBuf
      .toString('utf8', cursor + 46, cursor + 46 + fileNameLen)
      .replace(/\\/g, '/');

    entries.push({
      fileName,
      flags,
      compressionMethod,
      dosTime,
      dosDate,
      crc32,
      compressedSize,
      uncompressedSize,
      externalAttributes,
      localHeaderOffset,
    });

    cursor += 46 + fileNameLen + extraLen + commentLen;
  }

  return entries;
}

export async function listZipEntryNames(
  zipPath: string,
): Promise<Array<{ fileName: string; uncompressedSize: number }>> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const fileStat = await stat(zipPath);
    if (!fileStat.isFile()) return [];
    handle = await open(zipPath, 'r');
    const entries = await readCentralDirectory(handle, fileStat.size);
    return entries.map((e) => ({ fileName: e.fileName, uncompressedSize: e.uncompressedSize }));
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function readZipMatchedEntries(
  zipPath: string,
  predicate: (fileName: string, uncompressedSize: number) => boolean,
  maxEntryBytes = 4 * 1024 * 1024,
): Promise<Map<string, Buffer>> {
  const result = new Map<string, Buffer>();
  let handle: Awaited<ReturnType<typeof open>> | null = null;

  try {
    const fileStat = await stat(zipPath);
    if (!fileStat.isFile()) return result;

    handle = await open(zipPath, 'r');
    const entries = await readCentralDirectory(handle, fileStat.size);

    for (const entry of entries) {
      if (
        (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) ||
        entry.uncompressedSize <= 0 ||
        entry.uncompressedSize > maxEntryBytes ||
        !predicate(entry.fileName, entry.uncompressedSize)
      ) {
        continue;
      }

      const lfh = Buffer.alloc(30);
      await handle.read(lfh, 0, 30, entry.localHeaderOffset);
      if (lfh.readUInt32LE(0) !== 0x04034b50) continue;

      const fnLen = lfh.readUInt16LE(26);
      const exLen = lfh.readUInt16LE(28);
      const dataStart = entry.localHeaderOffset + 30 + fnLen + exLen;

      const rawBuf = Buffer.alloc(entry.compressedSize);
      await handle.read(rawBuf, 0, entry.compressedSize, dataStart);

      try {
        const inflated = entry.compressionMethod === 0 ? rawBuf : inflateRawSync(rawBuf);
        result.set(entry.fileName, inflated);
      } catch {
        continue;
      }
    }
  } catch {
    return result;
  } finally {
    await handle?.close().catch(() => undefined);
  }

  return result;
}

export async function patchZipEntries(
  sourceZipPath: string,
  destZipPath: string,
  replacements: Map<string, Buffer>,
): Promise<number> {
  const normalizedReplacements = new Map<string, Buffer>();
  for (const [k, v] of replacements.entries()) {
    normalizedReplacements.set(k.replace(/\\/g, '/'), v);
  }

  let srcHandle: Awaited<ReturnType<typeof open>> | null = null;
  let dstHandle: Awaited<ReturnType<typeof open>> | null = null;
  let patchedCount = 0;

  try {
    const fileStat = await stat(sourceZipPath);
    if (!fileStat.isFile()) {
      throw new Error(`Không tìm thấy tệp nén nguồn: ${sourceZipPath}`);
    }

    srcHandle = await open(sourceZipPath, 'r');
    const entries = await readCentralDirectory(srcHandle, fileStat.size);
    if (entries.length === 0) {
      throw new Error(`Tệp ${sourceZipPath} không đúng định dạng ZIP chuẩn.`);
    }

    await mkdir(dirname(destZipPath), { recursive: true });
    dstHandle = await open(destZipPath, 'w');

    let writeOffset = 0;
    const writtenCentralRecords: Array<{
      meta: ZipCentralEntry;
      nameBuf: Buffer;
      newOffset: number;
    }> = [];

    const lfhHeaderRead = Buffer.alloc(30);
    const seenNames = new Set<string>();

    const appendRecord = async (record: {
      fileName: string;
      flags: number;
      method: number;
      dosTime: number;
      dosDate: number;
      crc: number;
      compressedSize: number;
      uncompressedSize: number;
      externalAttributes: number;
      payloadBuf: Buffer;
    }) => {
      const nameBuf = Buffer.from(record.fileName, 'utf8');
      const lfhOut = Buffer.alloc(30 + nameBuf.length);
      lfhOut.writeUInt32LE(0x04034b50, 0);
      lfhOut.writeUInt16LE(20, 4);
      lfhOut.writeUInt16LE(record.flags, 6);
      lfhOut.writeUInt16LE(record.method, 8);
      lfhOut.writeUInt16LE(record.dosTime, 10);
      lfhOut.writeUInt16LE(record.dosDate, 12);
      lfhOut.writeUInt32LE(record.crc, 14);
      lfhOut.writeUInt32LE(record.compressedSize, 18);
      lfhOut.writeUInt32LE(record.uncompressedSize, 22);
      lfhOut.writeUInt16LE(nameBuf.length, 26);
      lfhOut.writeUInt16LE(0, 28);
      nameBuf.copy(lfhOut, 30);

      const entryOffset = writeOffset;
      await dstHandle!.write(lfhOut, 0, lfhOut.length, writeOffset);
      writeOffset += lfhOut.length;

      if (record.payloadBuf.length > 0) {
        await dstHandle!.write(record.payloadBuf, 0, record.payloadBuf.length, writeOffset);
        writeOffset += record.payloadBuf.length;
      }

      writtenCentralRecords.push({
        meta: {
          fileName: record.fileName,
          compressionMethod: record.method,
          crc32: record.crc,
          compressedSize: record.compressedSize,
          uncompressedSize: record.uncompressedSize,
          localHeaderOffset: entryOffset,
          flags: record.flags,
          dosTime: record.dosTime,
          dosDate: record.dosDate,
          externalAttributes: record.externalAttributes,
        },
        nameBuf,
        newOffset: entryOffset,
      });
    };

    for (const entry of entries) {
      seenNames.add(entry.fileName);
      const replacement = normalizedReplacements.get(entry.fileName);

      let flags = (entry.flags & ~0x08) | 0x0800; // Bỏ data-descriptor bit, bật UTF-8
      let method = entry.compressionMethod;
      let crc = entry.crc32;
      let compressedSize = entry.compressedSize;
      let uncompressedSize = entry.uncompressedSize;
      let payloadBuf: Buffer;

      if (replacement) {
        method = 8;
        flags = 0x0800;
        crc = computeCrc32(replacement);
        uncompressedSize = replacement.length;
        payloadBuf = deflateRawSync(replacement);
        compressedSize = payloadBuf.length;
        patchedCount += 1;
      } else {
        await srcHandle.read(lfhHeaderRead, 0, 30, entry.localHeaderOffset);
        if (lfhHeaderRead.readUInt32LE(0) !== 0x04034b50) {
          continue;
        }
        const fnLen = lfhHeaderRead.readUInt16LE(26);
        const exLen = lfhHeaderRead.readUInt16LE(28);
        const dataStart = entry.localHeaderOffset + 30 + fnLen + exLen;
        payloadBuf = Buffer.alloc(entry.compressedSize);
        if (entry.compressedSize > 0) {
          await srcHandle.read(payloadBuf, 0, entry.compressedSize, dataStart);
        }
        // Giữ nguyên cờ gốc nhưng xóa bit 3 (data descriptor) vì ta ghi kích thước vào Local Header
        flags = entry.flags & ~0x08;
      }

      await appendRecord({
        fileName: entry.fileName,
        flags,
        method,
        dosTime: entry.dosTime,
        dosDate: entry.dosDate,
        crc,
        compressedSize,
        uncompressedSize,
        externalAttributes: entry.externalAttributes,
        payloadBuf,
      });
    }

    // Thêm các tệp mới vào gói nén (ví dụ ảnh SpriteFont mở rộng tiếng Việt)
    for (const [newName, newBuf] of normalizedReplacements.entries()) {
      if (seenNames.has(newName)) continue;
      const payloadBuf = deflateRawSync(newBuf);
      await appendRecord({
        fileName: newName,
        flags: 0x0800,
        method: 8,
        dosTime: 0,
        dosDate: 0x5421,
        crc: computeCrc32(newBuf),
        compressedSize: payloadBuf.length,
        uncompressedSize: newBuf.length,
        externalAttributes: 0,
        payloadBuf,
      });
      patchedCount += 1;
    }

    const cdStartOffset = writeOffset;
    const cdChunks: Buffer[] = [];
    for (const rec of writtenCentralRecords) {
      const cdOut = Buffer.alloc(46 + rec.nameBuf.length);
      cdOut.writeUInt32LE(0x02014b50, 0);
      cdOut.writeUInt16LE(20, 4);
      cdOut.writeUInt16LE(20, 6);
      cdOut.writeUInt16LE(rec.meta.flags, 8);
      cdOut.writeUInt16LE(rec.meta.compressionMethod, 10);
      cdOut.writeUInt16LE(rec.meta.dosTime, 12);
      cdOut.writeUInt16LE(rec.meta.dosDate, 14);
      cdOut.writeUInt32LE(rec.meta.crc32, 16);
      cdOut.writeUInt32LE(rec.meta.compressedSize, 20);
      cdOut.writeUInt32LE(rec.meta.uncompressedSize, 24);
      cdOut.writeUInt16LE(rec.nameBuf.length, 28);
      cdOut.writeUInt16LE(0, 30);
      cdOut.writeUInt16LE(0, 32);
      cdOut.writeUInt16LE(0, 34);
      cdOut.writeUInt16LE(0, 36);
      cdOut.writeUInt32LE(rec.meta.externalAttributes, 38);
      cdOut.writeUInt32LE(rec.newOffset, 42);
      rec.nameBuf.copy(cdOut, 46);
      cdChunks.push(cdOut);
    }

    const cdCombined = Buffer.concat(cdChunks);
    await dstHandle.write(cdCombined, 0, cdCombined.length, cdStartOffset);
    const eocdOffset = cdStartOffset + cdCombined.length;

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(writtenCentralRecords.length, 8);
    eocd.writeUInt16LE(writtenCentralRecords.length, 10);
    eocd.writeUInt32LE(cdCombined.length, 12);
    eocd.writeUInt32LE(cdStartOffset, 16);
    eocd.writeUInt16LE(0, 20);

    await dstHandle.write(eocd, 0, eocd.length, eocdOffset);
  } finally {
    await srcHandle?.close().catch(() => undefined);
    await dstHandle?.close().catch(() => undefined);
  }

  return patchedCount;
}
