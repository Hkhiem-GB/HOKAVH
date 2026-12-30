import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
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

class ZipCryptoState {
  private key0 = 0x12345678;
  private key1 = 0x23456789;
  private key2 = 0x34567890;

  constructor(passwordBytes: Buffer) {
    for (let i = 0; i < passwordBytes.length; i += 1) {
      this.updateKeys(passwordBytes[i]!);
    }
  }

  private updateKeys(byteVal: number): void {
    this.key0 = (CRC32_TABLE[(this.key0 ^ byteVal) & 0xff]! ^ (this.key0 >>> 8)) >>> 0;
    this.key1 = (Math.imul((this.key1 + (this.key0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    this.key2 = (CRC32_TABLE[(this.key2 ^ (this.key1 >>> 24)) & 0xff]! ^ (this.key2 >>> 8)) >>> 0;
  }

  private streamByte(): number {
    const temp = (this.key2 | 2) & 0xffff;
    return (Math.imul(temp, temp ^ 1) >>> 8) & 0xff;
  }

  encryptBuffer(plainCompressed: Buffer, crc32: number): Buffer {
    const header = randomBytes(12);
    header[11] = (crc32 >>> 24) & 0xff;

    const totalLen = 12 + plainCompressed.length;
    const out = Buffer.allocUnsafe(totalLen);
    for (let i = 0; i < 12; i += 1) {
      const p = header[i]!;
      out[i] = p ^ this.streamByte();
      this.updateKeys(p);
    }
    for (let i = 0; i < plainCompressed.length; i += 1) {
      const p = plainCompressed[i]!;
      out[12 + i] = p ^ this.streamByte();
      this.updateKeys(p);
    }
    return out;
  }

  decryptBuffer(encrypted: Buffer, crc32: number): Buffer | null {
    if (encrypted.length < 12) return null;
    let lastHeaderByte = 0;
    for (let i = 0; i < 12; i += 1) {
      const plain = encrypted[i]! ^ this.streamByte();
      this.updateKeys(plain);
      lastHeaderByte = plain;
    }
    const expectedCheck = (crc32 >>> 24) & 0xff;
    if (lastHeaderByte !== expectedCheck) {
      return null;
    }

    const out = Buffer.allocUnsafe(encrypted.length - 12);
    for (let i = 12; i < encrypted.length; i += 1) {
      const plain = encrypted[i]! ^ this.streamByte();
      this.updateKeys(plain);
      out[i - 12] = plain;
    }
    return out;
  }
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

async function collectDirectoryFiles(rootDir: string): Promise<Array<{ fullPath: string; relPath: string }>> {
  const out: Array<{ fullPath: string; relPath: string }> = [];
  const walk = async (dir: string): Promise<void> => {
    const items = await readdir(dir, { withFileTypes: true });
    for (const item of items) {
      const fullPath = join(dir, item.name);
      if (item.isDirectory()) {
        await walk(fullPath);
      } else if (item.isFile()) {
        out.push({
          fullPath,
          relPath: relative(rootDir, fullPath).replace(/\\/g, '/'),
        });
      }
    }
  };
  await walk(rootDir);
  return out;
}

export async function createZipFromDirectory(params: {
  sourceDir: string;
  targetZipPath: string;
  password?: string;
}): Promise<void> {
  const files = await collectDirectoryFiles(params.sourceDir);
  const password = params.password ?? '';
  const passwordBytes = password ? Buffer.from(password, 'utf8') : null;

  await mkdir(dirname(params.targetZipPath), { recursive: true });
  const dstHandle = await open(params.targetZipPath, 'w');

  try {
    let writeOffset = 0;
    const centralRecords: Array<{
      nameBuf: Buffer;
      flags: number;
      method: number;
      dosTime: number;
      dosDate: number;
      crc: number;
      compressedSize: number;
      uncompressedSize: number;
      localOffset: number;
    }> = [];

    for (const file of files) {
      const fileStat = await stat(file.fullPath);
      const rawBuf = await readFile(file.fullPath);
      const crc = computeCrc32(rawBuf);
      const { dosTime, dosDate } = toDosDateTime(fileStat.mtime);

      const deflated = rawBuf.length > 0 ? deflateRawSync(rawBuf) : Buffer.alloc(0);
      const useDeflate = rawBuf.length > 0 && deflated.length < rawBuf.length;
      const method = useDeflate ? 8 : 0;
      const compressedPayload = useDeflate ? deflated : rawBuf;

      let flags = 0x0800; // UTF-8 file name
      let payloadBuf: Buffer = compressedPayload;
      if (passwordBytes) {
        flags |= 0x0001; // Traditional PKZIP ZipCrypto encryption
        const cryptoState = new ZipCryptoState(passwordBytes);
        payloadBuf = cryptoState.encryptBuffer(compressedPayload, crc);
      }

      const nameBuf = Buffer.from(file.relPath, 'utf8');
      const lfh = Buffer.alloc(30 + nameBuf.length);
      lfh.writeUInt32LE(0x04034b50, 0);
      lfh.writeUInt16LE(20, 4);
      lfh.writeUInt16LE(flags, 6);
      lfh.writeUInt16LE(method, 8);
      lfh.writeUInt16LE(dosTime, 10);
      lfh.writeUInt16LE(dosDate, 12);
      lfh.writeUInt32LE(crc, 14);
      lfh.writeUInt32LE(payloadBuf.length, 18);
      lfh.writeUInt32LE(rawBuf.length, 22);
      lfh.writeUInt16LE(nameBuf.length, 26);
      lfh.writeUInt16LE(0, 28);
      nameBuf.copy(lfh, 30);

      const localOffset = writeOffset;
      await dstHandle.write(lfh, 0, lfh.length, writeOffset);
      writeOffset += lfh.length;

      if (payloadBuf.length > 0) {
        await dstHandle.write(payloadBuf, 0, payloadBuf.length, writeOffset);
        writeOffset += payloadBuf.length;
      }

      centralRecords.push({
        nameBuf,
        flags,
        method,
        dosTime,
        dosDate,
        crc,
        compressedSize: payloadBuf.length,
        uncompressedSize: rawBuf.length,
        localOffset,
      });
    }

    const cdStart = writeOffset;
    const cdChunks: Buffer[] = [];
    for (const rec of centralRecords) {
      const cd = Buffer.alloc(46 + rec.nameBuf.length);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(rec.flags, 8);
      cd.writeUInt16LE(rec.method, 10);
      cd.writeUInt16LE(rec.dosTime, 12);
      cd.writeUInt16LE(rec.dosDate, 14);
      cd.writeUInt32LE(rec.crc, 16);
      cd.writeUInt32LE(rec.compressedSize, 20);
      cd.writeUInt32LE(rec.uncompressedSize, 24);
      cd.writeUInt16LE(rec.nameBuf.length, 28);
      cd.writeUInt16LE(0, 30);
      cd.writeUInt16LE(0, 32);
      cd.writeUInt16LE(0, 34);
      cd.writeUInt16LE(0, 36);
      cd.writeUInt32LE(0, 38);
      cd.writeUInt32LE(rec.localOffset, 42);
      rec.nameBuf.copy(cd, 46);
      cdChunks.push(cd);
    }

    const cdCombined = Buffer.concat(cdChunks);
    if (cdCombined.length > 0) {
      await dstHandle.write(cdCombined, 0, cdCombined.length, cdStart);
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(centralRecords.length, 8);
    eocd.writeUInt16LE(centralRecords.length, 10);
    eocd.writeUInt32LE(cdCombined.length, 12);
    eocd.writeUInt32LE(cdStart, 16);
    eocd.writeUInt16LE(0, 20);
    await dstHandle.write(eocd, 0, eocd.length, cdStart + cdCombined.length);
  } finally {
    await dstHandle.close().catch(() => undefined);
  }
}

export async function inspectZipEncryption(zipPath: string): Promise<{
  isZip: boolean;
  isEncrypted: boolean;
  usesAes: boolean;
}> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const fileStat = await stat(zipPath);
    if (!fileStat.isFile()) return { isZip: false, isEncrypted: false, usesAes: false };
    handle = await open(zipPath, 'r');
    const entries = await readCentralDirectory(handle, fileStat.size);
    if (entries.length === 0) return { isZip: false, isEncrypted: false, usesAes: false };
    const encryptedEntries = entries.filter((e) => (e.flags & 0x0001) !== 0);
    const usesAes = encryptedEntries.some((e) => e.compressionMethod === 99);
    return {
      isZip: true,
      isEncrypted: encryptedEntries.length > 0,
      usesAes,
    };
  } catch {
    return { isZip: false, isEncrypted: false, usesAes: false };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function extractZipWithPassword(params: {
  zipPath: string;
  destDir: string;
  password?: string;
}): Promise<{ needsPassword?: boolean; wrongPassword?: boolean; usesAes?: boolean }> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const fileStat = await stat(params.zipPath);
    if (!fileStat.isFile()) {
      throw new Error('Tệp .zip không tồn tại.');
    }
    handle = await open(params.zipPath, 'r');
    const entries = await readCentralDirectory(handle, fileStat.size);
    if (entries.length === 0) {
      throw new Error('Tệp không đúng định dạng ZIP hợp lệ.');
    }

    const encryptedEntries = entries.filter((e) => (e.flags & 0x0001) !== 0);
    if (encryptedEntries.some((e) => e.compressionMethod === 99)) {
      return { needsPassword: true, usesAes: true };
    }
    if (encryptedEntries.length > 0 && !params.password) {
      return { needsPassword: true };
    }

    const passwordBytes = params.password ? Buffer.from(params.password, 'utf8') : null;
    await mkdir(params.destDir, { recursive: true });

    for (const entry of entries) {
      const normalizedName = entry.fileName.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!normalizedName || normalizedName.split('/').includes('..')) {
        continue;
      }
      if (normalizedName.endsWith('/')) {
        await mkdir(join(params.destDir, normalizedName), { recursive: true });
        continue;
      }

      const lfh = Buffer.alloc(30);
      await handle.read(lfh, 0, 30, entry.localHeaderOffset);
      if (lfh.readUInt32LE(0) !== 0x04034b50) continue;
      const fnLen = lfh.readUInt16LE(26);
      const exLen = lfh.readUInt16LE(28);
      const dataStart = entry.localHeaderOffset + 30 + fnLen + exLen;

      let rawBuf: Buffer = Buffer.alloc(entry.compressedSize);
      if (entry.compressedSize > 0) {
        await handle.read(rawBuf, 0, entry.compressedSize, dataStart);
      }

      if ((entry.flags & 0x0001) !== 0) {
        if (!passwordBytes) return { needsPassword: true };
        const cryptoState = new ZipCryptoState(passwordBytes);
        const decrypted = cryptoState.decryptBuffer(rawBuf, entry.crc32);
        if (!decrypted) {
          return { wrongPassword: true };
        }
        rawBuf = decrypted;
      }

      let finalBuf: Buffer;
      try {
        finalBuf = entry.compressionMethod === 0 ? rawBuf : inflateRawSync(rawBuf);
      } catch {
        if ((entry.flags & 0x0001) !== 0) {
          return { wrongPassword: true };
        }
        throw new Error(`Không thể giải nén tệp "${entry.fileName}" trong file .zip.`);
      }

      if ((entry.flags & 0x0001) !== 0 && computeCrc32(finalBuf) !== entry.crc32) {
        return { wrongPassword: true };
      }

      const outPath = join(params.destDir, normalizedName);
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, finalBuf);
    }

    return {};
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
