import { createHash } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { inflateSync } from 'node:zlib';

// ============================================================================
// 1. LZ4 Block Decompressor (Pure TypeScript, dùng cho UnityFS AssetBundle)
// ============================================================================
export function decompressLz4Block(src: Buffer, uncompressedSize: number): Buffer {
  const dst = Buffer.alloc(uncompressedSize);
  let sOff = 0;
  let dOff = 0;

  while (sOff < src.length) {
    const token = src[sOff++]!;
    let literalLen = token >> 4;
    if (literalLen === 15) {
      while (sOff < src.length) {
        const extra = src[sOff++]!;
        literalLen += extra;
        if (extra !== 255) break;
      }
    }

    if (literalLen > 0) {
      if (sOff + literalLen > src.length || dOff + literalLen > dst.length) {
        throw new Error('LZ4 literal out of bounds');
      }
      src.copy(dst, dOff, sOff, sOff + literalLen);
      sOff += literalLen;
      dOff += literalLen;
    }

    if (sOff >= src.length) break;
    if (sOff + 2 > src.length) throw new Error('LZ4 match offset truncated');

    const matchOffset = src.readUInt16LE(sOff);
    sOff += 2;
    if (matchOffset === 0 || matchOffset > dOff) {
      throw new Error('LZ4 invalid match offset');
    }

    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      while (sOff < src.length) {
        const extra = src[sOff++]!;
        matchLen += extra;
        if (extra !== 255) break;
      }
    }

    if (dOff + matchLen > dst.length) {
      throw new Error('LZ4 match out of bounds');
    }

    const copySrc = dOff - matchOffset;
    if (matchOffset >= matchLen) {
      dst.copy(dst, dOff, copySrc, copySrc + matchLen);
      dOff += matchLen;
    } else {
      // Copy byte-by-byte khi match chồng lấn (matchOffset < matchLen)
      let srcIdx = copySrc;
      for (let i = 0; i < matchLen; i += 1) {
        dst[dOff++] = dst[srcIdx++]!;
      }
    }
  }

  return dOff === uncompressedSize ? dst : dst.subarray(0, dOff);
}

// ============================================================================
// 2. UnityFS AssetBundle Reader (Uncompressed / LZ4 / LZ4HC)
// ============================================================================
export function extractUnityFsSerializedBlobs(buf: Buffer): Array<{ name: string; data: Buffer }> {
  if (buf.length < 32 || buf.subarray(0, 7).toString('ascii') !== 'UnityFS') {
    return [];
  }

  let off = 0;
  const readCString = (): string => {
    const end = buf.indexOf(0, off);
    if (end < 0) return '';
    const str = buf.subarray(off, end).toString('utf8');
    off = end + 1;
    return str;
  };

  readCString(); // signature "UnityFS"
  const formatVer = buf.readUInt32BE(off);
  off += 4;
  readCString(); // unityVersion
  readCString(); // engineVersion
  const fileSize = Number(buf.readBigInt64BE(off));
  off += 8;
  const compInfoSize = buf.readUInt32BE(off);
  off += 4;
  const uncompInfoSize = buf.readUInt32BE(off);
  off += 4;
  const flags = buf.readUInt32BE(off);
  off += 4;

  if (fileSize <= 0 || compInfoSize <= 0 || uncompInfoSize <= 0 || uncompInfoSize > 64 * 1024 * 1024) {
    return [];
  }

  if (formatVer >= 7) {
    off = (off + 15) & ~15;
  }

  const compType = flags & 0x3f;
  const infoAtEnd = (flags & 0x80) !== 0;
  const blockInfoOff = infoAtEnd ? buf.length - compInfoSize : off;
  if (blockInfoOff < 0 || blockInfoOff + compInfoSize > buf.length) return [];

  const compInfoBuf = buf.subarray(blockInfoOff, blockInfoOff + compInfoSize);
  let blockInfoBuf: Buffer;
  if (compType === 0) {
    blockInfoBuf = compInfoBuf;
  } else if (compType === 2 || compType === 3) {
    blockInfoBuf = decompressLz4Block(compInfoBuf, uncompInfoSize);
  } else {
    // LZMA (1) không giải nén trực tiếp trong pure JS ở bước này
    return [];
  }

  let bOff = 16; // uncompressedDataHash
  if (bOff + 4 > blockInfoBuf.length) return [];
  const blockCount = blockInfoBuf.readInt32BE(bOff);
  bOff += 4;
  if (blockCount < 0 || blockCount > 100_000) return [];

  const blocks: Array<{ uncompSize: number; compSize: number; flags: number }> = [];
  let totalDataUncomp = 0;
  for (let i = 0; i < blockCount; i += 1) {
    if (bOff + 10 > blockInfoBuf.length) return [];
    const uSize = blockInfoBuf.readUInt32BE(bOff);
    const cSize = blockInfoBuf.readUInt32BE(bOff + 4);
    const bFlags = blockInfoBuf.readUInt16BE(bOff + 8);
    bOff += 10;
    blocks.push({ uncompSize: uSize, compSize: cSize, flags: bFlags });
    totalDataUncomp += uSize;
  }

  if (totalDataUncomp > 512 * 1024 * 1024) return [];

  if (bOff + 4 > blockInfoBuf.length) return [];
  const dirCount = blockInfoBuf.readInt32BE(bOff);
  bOff += 4;
  if (dirCount < 0 || dirCount > 50_000) return [];

  const nodes: Array<{ offset: number; size: number; flags: number; path: string }> = [];
  for (let i = 0; i < dirCount; i += 1) {
    if (bOff + 20 > blockInfoBuf.length) break;
    const nodeOffset = Number(blockInfoBuf.readBigInt64BE(bOff));
    const nodeSize = Number(blockInfoBuf.readBigInt64BE(bOff + 8));
    const nodeFlags = blockInfoBuf.readUInt32BE(bOff + 16);
    bOff += 20;
    const end = blockInfoBuf.indexOf(0, bOff);
    if (end < 0) break;
    const path = blockInfoBuf.subarray(bOff, end).toString('utf8');
    bOff = end + 1;
    nodes.push({ offset: nodeOffset, size: nodeSize, flags: nodeFlags, path });
  }

  let dataOff = infoAtEnd ? off : off + compInfoSize;
  if ((flags & 0x200) !== 0) {
    dataOff = (dataOff + 15) & ~15;
  }

  const dataParts: Buffer[] = [];
  for (const blk of blocks) {
    if (dataOff + blk.compSize > buf.length) return [];
    const slice = buf.subarray(dataOff, dataOff + blk.compSize);
    dataOff += blk.compSize;
    const bComp = blk.flags & 0x3f;
    if (bComp === 0) {
      dataParts.push(slice);
    } else if (bComp === 2 || bComp === 3) {
      dataParts.push(decompressLz4Block(slice, blk.uncompSize));
    } else {
      return [];
    }
  }

  const joined = Buffer.concat(dataParts);
  const out: Array<{ name: string; data: Buffer }> = [];
  for (const node of nodes) {
    if (node.size <= 0 || node.offset + node.size > joined.length) continue;
    // Flag bit 2 (4) thường là SerializedFile (.assets / CAB-*)
    out.push({
      name: node.path,
      data: joined.subarray(node.offset, node.offset + node.size),
    });
  }
  return out;
}

/**
 * Đọc có chọn lọc chỉ các khối dữ liệu chứa SerializedFile (flags & 4 !== 0) từ UnityFS trên đĩa,
 * bỏ qua toàn bộ dữ liệu .resS/.resource khổng lồ (texture/audio) để tránh đọc hàng GB không cần thiết.
 */
export async function extractUnityFsSerializedBlobsFromFile(
  bundlePath: string,
  options?: { maxNodeBytes?: number; maxBlockInfoBytes?: number },
): Promise<Array<{ name: string; data: Buffer }>> {
  const maxNodeBytes = options?.maxNodeBytes ?? 128 * 1024 * 1024;
  const maxBlockInfoBytes = options?.maxBlockInfoBytes ?? 64 * 1024 * 1024;

  const handle = await open(bundlePath, 'r');
  try {
    const st = await handle.stat();
    if (st.size < 32) return [];

    const hdrLen = Math.min(512, st.size);
    const hdr = Buffer.alloc(hdrLen);
    await handle.read(hdr, 0, hdrLen, 0);
    if (hdr.subarray(0, 7).toString('ascii') !== 'UnityFS') return [];

    let off = 0;
    const readCString = (): string => {
      const end = hdr.indexOf(0, off);
      if (end < 0) return '';
      const str = hdr.subarray(off, end).toString('utf8');
      off = end + 1;
      return str;
    };

    readCString(); // "UnityFS"
    const formatVer = hdr.readUInt32BE(off);
    off += 4;
    readCString(); // unityVersion
    readCString(); // engineVersion
    if (off + 20 > hdr.length) return [];
    const fileSize = Number(hdr.readBigInt64BE(off));
    off += 8;
    const compInfoSize = hdr.readUInt32BE(off);
    off += 4;
    const uncompInfoSize = hdr.readUInt32BE(off);
    off += 4;
    const flags = hdr.readUInt32BE(off);
    off += 4;

    if (fileSize <= 0 || compInfoSize <= 0 || uncompInfoSize <= 0 || uncompInfoSize > maxBlockInfoBytes) {
      return [];
    }
    if (formatVer >= 7) {
      off = (off + 15) & ~15;
    }

    const compType = flags & 0x3f;
    const infoAtEnd = (flags & 0x80) !== 0;
    const blockInfoOff = infoAtEnd ? st.size - compInfoSize : off;
    if (blockInfoOff < 0 || blockInfoOff + compInfoSize > st.size) return [];

    const compInfoBuf = Buffer.alloc(compInfoSize);
    await handle.read(compInfoBuf, 0, compInfoSize, blockInfoOff);

    let blockInfoBuf: Buffer;
    if (compType === 0) {
      blockInfoBuf = compInfoBuf;
    } else if (compType === 2 || compType === 3) {
      blockInfoBuf = decompressLz4Block(compInfoBuf, uncompInfoSize);
    } else {
      return [];
    }

    let bOff = 16;
    if (bOff + 4 > blockInfoBuf.length) return [];
    const blockCount = blockInfoBuf.readInt32BE(bOff);
    bOff += 4;
    if (blockCount < 0 || blockCount > 100_000) return [];

    const blocks: Array<{ uStart: number; uEnd: number; uncompSize: number; compSize: number; flags: number; diskOff: number }> = [];
    let dataOff = infoAtEnd ? off : off + compInfoSize;
    if ((flags & 0x200) !== 0) {
      dataOff = (dataOff + 15) & ~15;
    }

    let uCursor = 0;
    let diskCursor = dataOff;
    for (let i = 0; i < blockCount; i += 1) {
      if (bOff + 10 > blockInfoBuf.length) return [];
      const uSize = blockInfoBuf.readUInt32BE(bOff);
      const cSize = blockInfoBuf.readUInt32BE(bOff + 4);
      const bFlags = blockInfoBuf.readUInt16BE(bOff + 8);
      bOff += 10;
      if (diskCursor + cSize > st.size) return [];
      blocks.push({
        uStart: uCursor,
        uEnd: uCursor + uSize,
        uncompSize: uSize,
        compSize: cSize,
        flags: bFlags,
        diskOff: diskCursor,
      });
      uCursor += uSize;
      diskCursor += cSize;
    }

    if (bOff + 4 > blockInfoBuf.length) return [];
    const dirCount = blockInfoBuf.readInt32BE(bOff);
    bOff += 4;
    if (dirCount < 0 || dirCount > 50_000) return [];

    const serializedNodes: Array<{ offset: number; size: number; path: string }> = [];
    for (let i = 0; i < dirCount; i += 1) {
      if (bOff + 20 > blockInfoBuf.length) break;
      const nodeOffset = Number(blockInfoBuf.readBigInt64BE(bOff));
      const nodeSize = Number(blockInfoBuf.readBigInt64BE(bOff + 8));
      const nodeFlags = blockInfoBuf.readUInt32BE(bOff + 16);
      bOff += 20;
      const end = blockInfoBuf.indexOf(0, bOff);
      if (end < 0) break;
      const nodePath = blockInfoBuf.subarray(bOff, end).toString('utf8');
      bOff = end + 1;

      const lowerNode = nodePath.toLowerCase();
      const isStreamResource = lowerNode.endsWith('.ress') || lowerNode.endsWith('.resource');
      if (
        nodeSize > 0 &&
        nodeSize <= maxNodeBytes &&
        !isStreamResource &&
        ((nodeFlags & 4) !== 0 || dirCount === 1)
      ) {
        serializedNodes.push({ offset: nodeOffset, size: nodeSize, path: nodePath });
      }
    }

    if (serializedNodes.length === 0) return [];

    // Giải nén theo cache block để không giải nén lại block dùng chung giữa nhiều node
    const blockCache = new Map<number, Buffer>();
    const readBlock = async (idx: number): Promise<Buffer | null> => {
      const cached = blockCache.get(idx);
      if (cached) return cached;
      const blk = blocks[idx]!;
      const bComp = blk.flags & 0x3f;
      if (bComp !== 0 && bComp !== 2 && bComp !== 3) return null;
      const raw = Buffer.alloc(blk.compSize);
      await handle.read(raw, 0, blk.compSize, blk.diskOff);
      const plain = bComp === 0 ? raw : decompressLz4Block(raw, blk.uncompSize);
      blockCache.set(idx, plain);
      return plain;
    };

    const out: Array<{ name: string; data: Buffer }> = [];
    for (const node of serializedNodes) {
      const nStart = node.offset;
      const nEnd = node.offset + node.size;
      const parts: Buffer[] = [];
      let firstStart = -1;
      let aborted = false;

      for (let i = 0; i < blocks.length; i += 1) {
        const blk = blocks[i]!;
        if (blk.uEnd <= nStart || blk.uStart >= nEnd) continue;
        if (firstStart < 0) firstStart = blk.uStart;
        const plain = await readBlock(i);
        if (!plain) {
          aborted = true;
          break;
        }
        parts.push(plain);
      }

      if (aborted || parts.length === 0 || firstStart < 0) continue;
      const joined = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
      const relOff = nStart - firstStart;
      if (relOff >= 0 && relOff + node.size <= joined.length) {
        out.push({
          name: node.path,
          data: joined.subarray(relOff, relOff + node.size),
        });
      }
    }

    return out;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export function patchUnityFsBundle(
  buf: Buffer,
  blobPatches: Map<string, Buffer>,
): { buffer: Buffer; patchedCount: number } {
  if (buf.length < 32 || buf.subarray(0, 7).toString('ascii') !== 'UnityFS' || blobPatches.size === 0) {
    return { buffer: buf, patchedCount: 0 };
  }

  let off = 0;
  const readCString = (): string => {
    const end = buf.indexOf(0, off);
    if (end < 0) return '';
    const str = buf.subarray(off, end).toString('utf8');
    off = end + 1;
    return str;
  };

  readCString(); // "UnityFS"
  const formatVer = buf.readUInt32BE(off);
  off += 4;
  const unityVersion = readCString();
  const engineVersion = readCString();
  const fileSize = Number(buf.readBigInt64BE(off));
  off += 8;
  const compInfoSize = buf.readUInt32BE(off);
  off += 4;
  const uncompInfoSize = buf.readUInt32BE(off);
  off += 4;
  const flags = buf.readUInt32BE(off);
  off += 4;

  if (fileSize <= 0 || compInfoSize <= 0 || uncompInfoSize <= 0 || uncompInfoSize > 64 * 1024 * 1024) {
    return { buffer: buf, patchedCount: 0 };
  }

  if (formatVer >= 7) {
    off = (off + 15) & ~15;
  }

  const compType = flags & 0x3f;
  const infoAtEnd = (flags & 0x80) !== 0;
  const blockInfoOff = infoAtEnd ? buf.length - compInfoSize : off;
  if (blockInfoOff < 0 || blockInfoOff + compInfoSize > buf.length) {
    return { buffer: buf, patchedCount: 0 };
  }

  const compInfoBuf = buf.subarray(blockInfoOff, blockInfoOff + compInfoSize);
  let blockInfoBuf: Buffer;
  try {
    if (compType === 0) {
      blockInfoBuf = compInfoBuf;
    } else if (compType === 2 || compType === 3) {
      blockInfoBuf = decompressLz4Block(compInfoBuf, uncompInfoSize);
    } else {
      return { buffer: buf, patchedCount: 0 };
    }
  } catch {
    return { buffer: buf, patchedCount: 0 };
  }

  let bOff = 16;
  if (bOff + 4 > blockInfoBuf.length) return { buffer: buf, patchedCount: 0 };
  const blockCount = blockInfoBuf.readInt32BE(bOff);
  bOff += 4;
  if (blockCount < 0 || blockCount > 100_000) return { buffer: buf, patchedCount: 0 };

  const blocks: Array<{ uncompSize: number; compSize: number; flags: number }> = [];
  let totalDataUncomp = 0;
  for (let i = 0; i < blockCount; i += 1) {
    if (bOff + 10 > blockInfoBuf.length) return { buffer: buf, patchedCount: 0 };
    blocks.push({
      uncompSize: blockInfoBuf.readUInt32BE(bOff),
      compSize: blockInfoBuf.readUInt32BE(bOff + 4),
      flags: blockInfoBuf.readUInt16BE(bOff + 8),
    });
    totalDataUncomp += blocks[i]!.uncompSize;
    bOff += 10;
  }
  if (totalDataUncomp > 512 * 1024 * 1024 || bOff + 4 > blockInfoBuf.length) {
    return { buffer: buf, patchedCount: 0 };
  }

  const dirCount = blockInfoBuf.readInt32BE(bOff);
  bOff += 4;
  if (dirCount < 0 || dirCount > 50_000) return { buffer: buf, patchedCount: 0 };

  const nodes: Array<{ offset: number; size: number; flags: number; path: string }> = [];
  for (let i = 0; i < dirCount; i += 1) {
    if (bOff + 20 > blockInfoBuf.length) break;
    const nodeOffset = Number(blockInfoBuf.readBigInt64BE(bOff));
    const nodeSize = Number(blockInfoBuf.readBigInt64BE(bOff + 8));
    const nodeFlags = blockInfoBuf.readUInt32BE(bOff + 16);
    bOff += 20;
    const end = blockInfoBuf.indexOf(0, bOff);
    if (end < 0) break;
    const path = blockInfoBuf.subarray(bOff, end).toString('utf8');
    bOff = end + 1;
    nodes.push({ offset: nodeOffset, size: nodeSize, flags: nodeFlags, path });
  }

  let dataOff = infoAtEnd ? off : off + compInfoSize;
  if ((flags & 0x200) !== 0) {
    dataOff = (dataOff + 15) & ~15;
  }

  const dataParts: Buffer[] = [];
  try {
    for (const blk of blocks) {
      if (dataOff + blk.compSize > buf.length) return { buffer: buf, patchedCount: 0 };
      const slice = buf.subarray(dataOff, dataOff + blk.compSize);
      dataOff += blk.compSize;
      const bComp = blk.flags & 0x3f;
      if (bComp === 0) {
        dataParts.push(slice);
      } else if (bComp === 2 || bComp === 3) {
        dataParts.push(decompressLz4Block(slice, blk.uncompSize));
      } else {
        return { buffer: buf, patchedCount: 0 };
      }
    }
  } catch {
    return { buffer: buf, patchedCount: 0 };
  }

  const joinedOrig = Buffer.concat(dataParts);
  const dataChunks: Buffer[] = [];
  let cursor = 0;
  let patchedCount = 0;

  const newNodes: Array<{ offset: number; size: number; flags: number; path: string }> = [];
  for (const node of nodes) {
    const replacement = blobPatches.get(node.path);
    const slice =
      replacement ??
      (node.offset + node.size <= joinedOrig.length
        ? joinedOrig.subarray(node.offset, node.offset + node.size)
        : Buffer.alloc(0));
    if (replacement) patchedCount += 1;
    newNodes.push({
      offset: cursor,
      size: slice.length,
      flags: node.flags,
      path: node.path,
    });
    dataChunks.push(slice);
    cursor += slice.length;
  }

  if (patchedCount === 0) {
    return { buffer: buf, patchedCount: 0 };
  }

  const totalDataSize = cursor;
  const biParts: Buffer[] = [Buffer.alloc(16, 0)];
  const blkCountBuf = Buffer.alloc(4);
  blkCountBuf.writeInt32BE(1, 0);
  biParts.push(blkCountBuf);

  const blkRec = Buffer.alloc(10);
  blkRec.writeUInt32BE(totalDataSize, 0);
  blkRec.writeUInt32BE(totalDataSize, 4);
  blkRec.writeUInt16BE(0, 8);
  biParts.push(blkRec);

  const dirCountOut = Buffer.alloc(4);
  dirCountOut.writeInt32BE(newNodes.length, 0);
  biParts.push(dirCountOut);

  for (const n of newNodes) {
    const rec = Buffer.alloc(20);
    rec.writeBigInt64BE(BigInt(n.offset), 0);
    rec.writeBigInt64BE(BigInt(n.size), 8);
    rec.writeUInt32BE(n.flags, 16);
    biParts.push(rec, Buffer.from(`${n.path}\0`, 'utf8'));
  }

  const outBlockInfo = Buffer.concat(biParts);
  const sigBuf = Buffer.from('UnityFS\0', 'utf8');
  const uVerBuf = Buffer.from(`${unityVersion}\0`, 'utf8');
  const eVerBuf = Buffer.from(`${engineVersion}\0`, 'utf8');

  const hdrPrefixLen = sigBuf.length + 4 + uVerBuf.length + eVerBuf.length + 8 + 4 + 4 + 4;
  const hdrPadLen = formatVer >= 7 ? ((hdrPrefixLen + 15) & ~15) - hdrPrefixLen : 0;
  const biEndPos = hdrPrefixLen + hdrPadLen + outBlockInfo.length;
  const dataPadLen = formatVer >= 7 ? ((biEndPos + 15) & ~15) - biEndPos : 0;
  const totalOutSize = biEndPos + dataPadLen + totalDataSize;

  const outFlags = formatVer >= 7 ? 0x240 : 0x40;
  const hdrBuf = Buffer.alloc(hdrPrefixLen + hdrPadLen, 0);
  let hp = 0;
  sigBuf.copy(hdrBuf, hp);
  hp += sigBuf.length;
  hdrBuf.writeUInt32BE(formatVer, hp);
  hp += 4;
  uVerBuf.copy(hdrBuf, hp);
  hp += uVerBuf.length;
  eVerBuf.copy(hdrBuf, hp);
  hp += eVerBuf.length;
  hdrBuf.writeBigInt64BE(BigInt(totalOutSize), hp);
  hp += 8;
  hdrBuf.writeUInt32BE(outBlockInfo.length, hp);
  hp += 4;
  hdrBuf.writeUInt32BE(outBlockInfo.length, hp);
  hp += 4;
  hdrBuf.writeUInt32BE(outFlags, hp);

  return {
    buffer: Buffer.concat([
      hdrBuf,
      outBlockInfo,
      ...(dataPadLen > 0 ? [Buffer.alloc(dataPadLen, 0)] : []),
      ...dataChunks,
    ]),
    patchedCount,
  };
}

// ============================================================================
// 3. Ren'Py .rpa (RPA-2.0 / RPA-3.0 / RPA-3.2) Archive Reader
// ============================================================================
export type RpaEntry = {
  path: string;
  offset: number;
  length: number;
  prefix: Buffer;
};

function decodeMinimalPickle(buf: Buffer): unknown {
  const stack: unknown[] = [];
  const memo = new Map<number, unknown>();
  const marks: number[] = [];
  let off = 0;

  const readLine = (): string => {
    const nl = buf.indexOf(0x0a, off);
    const end = nl >= 0 ? nl : buf.length;
    const s = buf.subarray(off, end).toString('utf8').replace(/\r$/, '');
    off = nl >= 0 ? nl + 1 : buf.length;
    return s;
  };

  while (off < buf.length) {
    const op = buf[off++]!;
    switch (op) {
      case 0x80: // PROTO
        off += 1;
        break;
      case 0x95: // FRAME
        off += 8;
        break;
      case 0x2e: // STOP
        return stack.pop();
      case 0x28: // MARK
        marks.push(stack.length);
        break;
      case 0x7d: // EMPTY_DICT
        stack.push({});
        break;
      case 0x5d: // EMPTY_LIST
        stack.push([]);
        break;
      case 0x4e: // NONE
        stack.push(null);
        break;
      case 0x88: // NEWTRUE
        stack.push(true);
        break;
      case 0x89: // NEWFALSE
        stack.push(false);
        break;
      case 0x4b: // BININT1
        stack.push(buf[off++]!);
        break;
      case 0x4d: // BININT2
        stack.push(buf.readUInt16LE(off));
        off += 2;
        break;
      case 0x4a: // BININT
        stack.push(buf.readInt32LE(off));
        off += 4;
        break;
      case 0x8a: {
        // LONG1
        const n = buf[off++]!;
        let val = 0n;
        for (let i = 0; i < n; i += 1) {
          val |= BigInt(buf[off + i]!) << BigInt(i * 8);
        }
        if (n > 0 && (buf[off + n - 1]! & 0x80) !== 0) {
          val -= 1n << BigInt(n * 8);
        }
        off += n;
        stack.push(Number(val));
        break;
      }
      case 0x8b: {
        // LONG4
        const n = buf.readInt32LE(off);
        off += 4;
        let val = 0n;
        for (let i = 0; i < n; i += 1) {
          val |= BigInt(buf[off + i]!) << BigInt(i * 8);
        }
        off += n;
        stack.push(Number(val));
        break;
      }
      case 0x58: {
        // BINUNICODE
        const len = buf.readUInt32LE(off);
        off += 4;
        stack.push(buf.subarray(off, off + len).toString('utf8'));
        off += len;
        break;
      }
      case 0x8c: {
        // SHORT_BINUNICODE
        const len = buf[off++]!;
        stack.push(buf.subarray(off, off + len).toString('utf8'));
        off += len;
        break;
      }
      case 0x55: {
        // SHORT_BINSTRING
        const len = buf[off++]!;
        stack.push(buf.subarray(off, off + len).toString('latin1'));
        off += len;
        break;
      }
      case 0x54: {
        // BINSTRING
        const len = buf.readInt32LE(off);
        off += 4;
        stack.push(buf.subarray(off, off + len).toString('latin1'));
        off += len;
        break;
      }
      case 0x42: {
        // BINBYTES
        const len = buf.readUInt32LE(off);
        off += 4;
        stack.push(Buffer.from(buf.subarray(off, off + len)));
        off += len;
        break;
      }
      case 0x43: {
        // SHORT_BINBYTES
        const len = buf[off++]!;
        stack.push(Buffer.from(buf.subarray(off, off + len)));
        off += len;
        break;
      }
      case 0x8e: {
        // BINBYTES8
        const len = Number(buf.readBigUInt64LE(off));
        off += 8;
        stack.push(Buffer.from(buf.subarray(off, off + len)));
        off += len;
        break;
      }
      case 0x8d: {
        // BINUNICODE8
        const len = Number(buf.readBigUInt64LE(off));
        off += 8;
        stack.push(buf.subarray(off, off + len).toString('utf8'));
        off += len;
        break;
      }
      case 0x85: {
        // TUPLE1
        const a = stack.pop();
        stack.push([a]);
        break;
      }
      case 0x86: {
        // TUPLE2
        const b = stack.pop();
        const a = stack.pop();
        stack.push([a, b]);
        break;
      }
      case 0x87: {
        // TUPLE3
        const c = stack.pop();
        const b = stack.pop();
        const a = stack.pop();
        stack.push([a, b, c]);
        break;
      }
      case 0x74: {
        // TUPLE
        const markIdx = marks.pop() ?? 0;
        const items = stack.splice(markIdx);
        stack.push(items);
        break;
      }
      case 0x61: {
        // APPEND
        const item = stack.pop();
        const list = stack[stack.length - 1];
        if (Array.isArray(list)) list.push(item);
        break;
      }
      case 0x65: {
        // APPENDS
        const markIdx = marks.pop() ?? 0;
        const items = stack.splice(markIdx);
        const list = stack[stack.length - 1];
        if (Array.isArray(list)) list.push(...items);
        break;
      }
      case 0x73: {
        // SETITEM
        const val = stack.pop();
        const key = String(stack.pop());
        const dict = stack[stack.length - 1];
        if (dict && typeof dict === 'object' && !Array.isArray(dict)) {
          (dict as Record<string, unknown>)[key] = val;
        }
        break;
      }
      case 0x75: {
        // SETITEMS
        const markIdx = marks.pop() ?? 0;
        const pairs = stack.splice(markIdx);
        const dict = stack[stack.length - 1];
        if (dict && typeof dict === 'object' && !Array.isArray(dict)) {
          for (let i = 0; i + 1 < pairs.length; i += 2) {
            (dict as Record<string, unknown>)[String(pairs[i])] = pairs[i + 1];
          }
        }
        break;
      }
      case 0x94: // MEMOIZE
        memo.set(memo.size, stack[stack.length - 1]);
        break;
      case 0x71: {
        // BINPUT
        const idx = buf[off++]!;
        memo.set(idx, stack[stack.length - 1]);
        break;
      }
      case 0x72: {
        // LONG_BINPUT
        const idx = buf.readUInt32LE(off);
        off += 4;
        memo.set(idx, stack[stack.length - 1]);
        break;
      }
      case 0x68: {
        // BINGET
        const idx = buf[off++]!;
        stack.push(memo.get(idx));
        break;
      }
      case 0x6a: {
        // LONG_BINGET
        const idx = buf.readUInt32LE(off);
        off += 4;
        stack.push(memo.get(idx));
        break;
      }
      case 0x70: {
        // PUT
        const idx = Number.parseInt(readLine(), 10);
        memo.set(idx, stack[stack.length - 1]);
        break;
      }
      case 0x67: {
        // GET
        const idx = Number.parseInt(readLine(), 10);
        stack.push(memo.get(idx));
        break;
      }
      default:
        // Bỏ qua opcode không ảnh hưởng cấu trúc chỉ mục
        break;
    }
  }

  return stack.pop();
}

export async function readRenPyRpaIndex(rpaPath: string): Promise<RpaEntry[]> {
  const handle = await open(rpaPath, 'r');
  try {
    const st = await handle.stat();
    const hdrBuf = Buffer.alloc(Math.min(128, st.size));
    await handle.read(hdrBuf, 0, hdrBuf.length, 0);
    const nl = hdrBuf.indexOf(0x0a);
    if (nl <= 0) return [];
    const headerLine = hdrBuf.subarray(0, nl).toString('ascii').trim();

    let indexOffset = 0;
    let key = 0;
    const parts = headerLine.split(/\s+/);
    if (parts[0] === 'RPA-3.0' || parts[0] === 'RPA-3.2') {
      indexOffset = Number.parseInt(parts[1] ?? '', 16);
      key = Number.parseInt(parts[2] ?? '0', 16) || 0;
    } else if (parts[0] === 'RPA-2.0') {
      indexOffset = Number.parseInt(parts[1] ?? '', 16);
    } else {
      return [];
    }

    if (!Number.isFinite(indexOffset) || indexOffset <= 0 || indexOffset >= st.size) {
      return [];
    }

    const compLen = st.size - indexOffset;
    if (compLen <= 0 || compLen > 64 * 1024 * 1024) return [];
    const compBuf = Buffer.alloc(compLen);
    await handle.read(compBuf, 0, compLen, indexOffset);

    const indexPlain = inflateSync(compBuf);
    const decoded = decodeMinimalPickle(indexPlain);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      return [];
    }

    const entries: RpaEntry[] = [];
    for (const [relPath, rawTuples] of Object.entries(decoded as Record<string, unknown>)) {
      if (!Array.isArray(rawTuples) || rawTuples.length === 0) continue;
      const first = rawTuples[0];
      if (!Array.isArray(first) || first.length < 2) continue;
      const rawOffset = Number(first[0]) || 0;
      const rawLength = Number(first[1]) || 0;
      const rawPrefix = first[2];
      const prefix = Buffer.isBuffer(rawPrefix)
        ? rawPrefix
        : typeof rawPrefix === 'string'
          ? Buffer.from(rawPrefix, 'latin1')
          : Buffer.alloc(0);

      entries.push({
        path: relPath.replace(/\\/g, '/'),
        offset: rawOffset ^ key,
        length: rawLength ^ key,
        prefix,
      });
    }

    return entries;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function extractRenPyRpaEntry(rpaPath: string, entry: RpaEntry): Promise<Buffer> {
  const handle = await open(rpaPath, 'r');
  try {
    const readLen = Math.max(0, entry.length - entry.prefix.length);
    const body = Buffer.alloc(readLen);
    if (readLen > 0) {
      await handle.read(body, 0, readLen, entry.offset);
    }
    return entry.prefix.length > 0 ? Buffer.concat([entry.prefix, body]) : body;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

// ============================================================================
// 4. Godot .pck (GDPC) Archive Reader & .tscn/.tres String Parser
// ============================================================================
export type GodotPckEntry = {
  path: string;
  offset: number;
  size: number;
};

export async function readGodotPckIndex(pckPath: string): Promise<GodotPckEntry[]> {
  const handle = await open(pckPath, 'r');
  try {
    const st = await handle.stat();
    if (st.size < 32) return [];
    const header = Buffer.alloc(Math.min(128, st.size));
    await handle.read(header, 0, header.length, 0);
    if (header.subarray(0, 4).toString('ascii') !== 'GDPC') return [];

    const packVersion = header.readUInt32LE(4);
    let cursor = 20; // magic(4)+packVer(4)+maj(4)+min(4)+patch(4)
    let filesBase = 0;

    if (packVersion >= 2) {
      const flags = header.readUInt32LE(cursor);
      cursor += 4;
      filesBase = Number(header.readBigUInt64LE(cursor));
      cursor += 8;
      if ((flags & 2) !== 0 && packVersion >= 2) {
        // Godot 4 dir_offset
        const dirOffset = Number(header.readBigUInt64LE(cursor));
        if (dirOffset > 0 && dirOffset < st.size) {
          cursor = dirOffset;
        }
      } else {
        cursor += 16 * 4; // reserved[16]
      }
    } else {
      cursor += 16 * 4; // reserved[16]
    }

    const countBuf = Buffer.alloc(4);
    await handle.read(countBuf, 0, 4, cursor);
    cursor += 4;
    const fileCount = countBuf.readUInt32LE(0);
    if (fileCount === 0 || fileCount > 500_000) return [];

    const dirMaxBytes = Math.min(st.size - cursor, 32 * 1024 * 1024);
    const dirBuf = Buffer.alloc(dirMaxBytes);
    await handle.read(dirBuf, 0, dirMaxBytes, cursor);

    const entries: GodotPckEntry[] = [];
    let dOff = 0;
    for (let i = 0; i < fileCount && dOff + 4 <= dirBuf.length; i += 1) {
      const pathLen = dirBuf.readUInt32LE(dOff);
      dOff += 4;
      if (pathLen <= 0 || dOff + pathLen + 32 > dirBuf.length) break;
      const rawPath = dirBuf.subarray(dOff, dOff + pathLen).toString('utf8').replace(/\0+$/, '');
      dOff += pathLen;
      const offset = Number(dirBuf.readBigUInt64LE(dOff));
      const size = Number(dirBuf.readBigUInt64LE(dOff + 8));
      dOff += 16 + 16; // offset(8) + size(8) + md5(16)
      if (packVersion >= 2) dOff += 4; // Godot 4 flags

      const cleanPath = rawPath.replace(/^res:\/\//i, '').replace(/\\/g, '/');
      entries.push({
        path: cleanPath,
        offset: packVersion >= 2 ? filesBase + offset : offset,
        size,
      });
    }
    return entries;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function extractGodotPckEntry(pckPath: string, entry: GodotPckEntry): Promise<Buffer> {
  const handle = await open(pckPath, 'r');
  try {
    const out = Buffer.alloc(entry.size);
    await handle.read(out, 0, entry.size, entry.offset);
    return out;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function patchGodotPckEntries(
  srcPckPath: string,
  destPckPath: string,
  replacements: Map<string, Buffer>,
): Promise<number> {
  if (replacements.size === 0) return 0;
  const normalizedReplacements = new Map<string, Buffer>();
  for (const [k, v] of replacements.entries()) {
    normalizedReplacements.set(k.replace(/^res:\/\//i, '').replace(/\\/g, '/'), v);
  }

  const srcHandle = await open(srcPckPath, 'r');
  let dstHandle: Awaited<ReturnType<typeof open>> | null = null;
  let patchedCount = 0;

  try {
    const st = await srcHandle.stat();
    if (st.size < 32) return 0;
    const header = Buffer.alloc(Math.min(128, st.size));
    await srcHandle.read(header, 0, header.length, 0);
    if (header.subarray(0, 4).toString('ascii') !== 'GDPC') return 0;

    const packVersion = header.readUInt32LE(4);
    const verMajor = header.readUInt32LE(8);
    const verMinor = header.readUInt32LE(12);
    const verPatch = header.readUInt32LE(16);

    let cursor = 20;
    let flags = 0;
    let filesBase = 0;
    if (packVersion >= 2) {
      flags = header.readUInt32LE(cursor);
      cursor += 4;
      if ((flags & 1) !== 0) return 0; // Encrypted directory not supported
      filesBase = Number(header.readBigUInt64LE(cursor));
      cursor += 8;
      if ((flags & 2) !== 0) {
        const dirOffset = Number(header.readBigUInt64LE(cursor));
        if (dirOffset > 0 && dirOffset < st.size) {
          cursor = dirOffset;
        }
      } else {
        cursor += 16 * 4;
      }
    } else {
      cursor += 16 * 4;
    }

    const countBuf = Buffer.alloc(4);
    await srcHandle.read(countBuf, 0, 4, cursor);
    cursor += 4;
    const fileCount = countBuf.readUInt32LE(0);
    if (fileCount === 0 || fileCount > 500_000) return 0;

    const dirMaxBytes = Math.min(st.size - cursor, 32 * 1024 * 1024);
    const dirBuf = Buffer.alloc(dirMaxBytes);
    await srcHandle.read(dirBuf, 0, dirMaxBytes, cursor);

    const origEntries: Array<{
      rawPathBytes: Buffer;
      cleanPath: string;
      offset: number;
      size: number;
      md5: Buffer;
      fileFlags: number;
    }> = [];

    let dOff = 0;
    for (let i = 0; i < fileCount && dOff + 4 <= dirBuf.length; i += 1) {
      const pathLen = dirBuf.readUInt32LE(dOff);
      dOff += 4;
      if (pathLen <= 0 || dOff + pathLen + 32 > dirBuf.length) break;
      const rawPathBytes = Buffer.from(dirBuf.subarray(dOff, dOff + pathLen));
      const cleanPath = rawPathBytes
        .toString('utf8')
        .replace(/\0+$/, '')
        .replace(/^res:\/\//i, '')
        .replace(/\\/g, '/');
      dOff += pathLen;
      const relOrAbsOff = Number(dirBuf.readBigUInt64LE(dOff));
      const size = Number(dirBuf.readBigUInt64LE(dOff + 8));
      const md5 = Buffer.from(dirBuf.subarray(dOff + 16, dOff + 32));
      dOff += 32;
      const fileFlags = packVersion >= 2 ? dirBuf.readUInt32LE(dOff) : 0;
      if (packVersion >= 2) dOff += 4;

      origEntries.push({
        rawPathBytes,
        cleanPath,
        offset: packVersion >= 2 ? filesBase + relOrAbsOff : relOrAbsOff,
        size,
        md5,
        fileFlags,
      });
    }

    if (origEntries.length === 0) return 0;

    await mkdir(dirname(destPckPath), { recursive: true });
    dstHandle = await open(destPckPath, 'w');

    const outHdrLen = packVersion >= 2 ? 20 + 4 + 8 + 64 : 20 + 64;
    const outHeader = Buffer.alloc(outHdrLen, 0);
    outHeader.write('GDPC', 0, 'ascii');
    outHeader.writeUInt32LE(packVersion, 4);
    outHeader.writeUInt32LE(verMajor, 8);
    outHeader.writeUInt32LE(verMinor, 12);
    outHeader.writeUInt32LE(verPatch, 16);
    if (packVersion >= 2) {
      outHeader.writeUInt32LE(0, 20); // Standard header-first layout
    }

    let writePos = outHdrLen;
    const outCountBuf = Buffer.alloc(4);
    outCountBuf.writeUInt32LE(origEntries.length, 0);

    const dirTableParts: Buffer[] = [outCountBuf];
    const dirRecordMetaOffsets: number[] = [];
    let dirCursor = 4;
    for (const item of origEntries) {
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32LE(item.rawPathBytes.length, 0);
      dirTableParts.push(lenBuf, item.rawPathBytes);
      dirCursor += 4 + item.rawPathBytes.length;
      dirRecordMetaOffsets.push(dirCursor);
      const recSize = packVersion >= 2 ? 36 : 32;
      dirTableParts.push(Buffer.alloc(recSize, 0));
      dirCursor += recSize;
    }

    const outDirBuf = Buffer.concat(dirTableParts);
    const dirWriteStart = writePos;
    writePos += outDirBuf.length;

    const alignedFilesBase = (writePos + 15) & ~15;
    const preDataPad = alignedFilesBase - writePos;
    writePos = alignedFilesBase;

    await dstHandle.write(outHeader, 0, outHeader.length, 0);
    await dstHandle.write(outDirBuf, 0, outDirBuf.length, dirWriteStart);
    if (preDataPad > 0) {
      await dstHandle.write(Buffer.alloc(preDataPad, 0), 0, preDataPad, dirWriteStart + outDirBuf.length);
    }

    for (let i = 0; i < origEntries.length; i += 1) {
      const item = origEntries[i]!;
      const repBuf = normalizedReplacements.get(item.cleanPath);
      let payloadBuf: Buffer;
      let md5: Buffer;
      if (repBuf) {
        payloadBuf = repBuf;
        md5 = createHash('md5').update(payloadBuf).digest();
        patchedCount += 1;
      } else {
        payloadBuf = Buffer.alloc(item.size);
        if (item.size > 0) {
          await srcHandle.read(payloadBuf, 0, item.size, item.offset);
        }
        md5 = item.md5;
      }

      const fileStartPos = writePos;
      if (payloadBuf.length > 0) {
        await dstHandle.write(payloadBuf, 0, payloadBuf.length, fileStartPos);
      }
      const nextAligned = (fileStartPos + payloadBuf.length + 15) & ~15;
      const padLen = nextAligned - (fileStartPos + payloadBuf.length);
      if (padLen > 0) {
        await dstHandle.write(Buffer.alloc(padLen, 0), 0, padLen, fileStartPos + payloadBuf.length);
      }
      writePos = nextAligned;

      const metaOff = dirRecordMetaOffsets[i]!;
      const storedOff = packVersion >= 2 ? fileStartPos - alignedFilesBase : fileStartPos;
      outDirBuf.writeBigUInt64LE(BigInt(storedOff), metaOff);
      outDirBuf.writeBigUInt64LE(BigInt(payloadBuf.length), metaOff + 8);
      md5.copy(outDirBuf, metaOff + 16, 0, 16);
      if (packVersion >= 2) {
        outDirBuf.writeUInt32LE(item.fileFlags, metaOff + 32);
      }
    }

    if (packVersion >= 2) {
      outHeader.writeBigUInt64LE(BigInt(alignedFilesBase), 24);
      await dstHandle.write(outHeader, 0, outHeader.length, 0);
    }
    await dstHandle.write(outDirBuf, 0, outDirBuf.length, dirWriteStart);

    return patchedCount;
  } finally {
    await srcHandle.close().catch(() => undefined);
    await dstHandle?.close().catch(() => undefined);
  }
}

export function extractGodotSceneStrings(
  content: string,
): Array<{ context: string; source: string }> {
  const out: Array<{ context: string; source: string }> = [];
  const propRe =
    /^([ \t]*(?:text|dialog_text|placeholder_text|tooltip_text|title|label|message|caption|description)\s*=\s*)"((?:\\.|[^"\\])+)"/gm;
  for (const match of content.matchAll(propRe)) {
    const raw = match[2];
    if (!raw) continue;
    const unescaped = raw.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    out.push({
      context: `Godot Scene @ ${match[0].slice(0, 48).trim()}`,
      source: unescaped,
    });
  }
  return out;
}

export function patchGodotSceneStrings(
  content: string,
  translationsBySource: Map<string, string>,
): { text: string; updated: boolean } {
  let updated = false;
  const propRe =
    /^([ \t]*(?:text|dialog_text|placeholder_text|tooltip_text|title|label|message|caption|description)\s*=\s*)"((?:\\.|[^"\\])+)"/gm;
  const next = content.replace(propRe, (full, prefix: string, raw: string) => {
    const unescaped = raw.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    const translated = translationsBySource.get(unescaped);
    if (translated === undefined || translated === unescaped) return full;
    updated = true;
    const escaped = translated.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
    return `${prefix}"${escaped}"`;
  });
  return { text: next, updated };
}

// ============================================================================
// 5. Subtitle (.srt / .vtt / .ass / .ssa) Parser & Patcher
// ============================================================================
export function extractSubtitleEntries(
  content: string,
  format: 'srt' | 'vtt' | 'ass',
): Array<{ context: string; source: string }> {
  const results: Array<{ context: string; source: string }> = [];

  if (format === 'ass') {
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (!/^Dialogue\s*:/i.test(line)) return;
      const parts = line.split(',');
      if (parts.length < 10) return;
      const text = parts.slice(9).join(',').trim();
      if (text) {
        results.push({ context: `ASS[${idx}]`, source: text });
      }
    });
    return results;
  }

  const blocks = content.replace(/^\uFEFF/, '').split(/\r?\n\r?\n+/);
  blocks.forEach((block, idx) => {
    const lines = block.split(/\r?\n/);
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx < 0) return;
    const textLines = lines.slice(timeIdx + 1).join('\n').trim();
    if (textLines) {
      results.push({ context: `${format.toUpperCase()}[${idx}]`, source: textLines });
    }
  });
  return results;
}

export function patchSubtitleContent(
  content: string,
  format: 'srt' | 'vtt' | 'ass',
  translationsByContext: Map<string, string>,
): { text: string; updated: boolean } {
  let updated = false;
  if (format === 'ass') {
    const lines = content.split(/\r?\n/);
    const nextLines = lines.map((line, idx) => {
      const nextText = translationsByContext.get(`ASS[${idx}]`);
      if (nextText === undefined) return line;
      const parts = line.split(',');
      if (parts.length < 10) return line;
      updated = true;
      return [...parts.slice(0, 9), nextText.replace(/\r?\n/g, '\\N')].join(',');
    });
    return { text: nextLines.join('\r\n'), updated };
  }

  const hasBom = content.startsWith('\uFEFF');
  const blocks = (hasBom ? content.slice(1) : content).split(/\r?\n\r?\n/);
  const tagPrefix = format.toUpperCase();
  const nextBlocks = blocks.map((block, idx) => {
    const nextText = translationsByContext.get(`${tagPrefix}[${idx}]`);
    if (nextText === undefined) return block;
    const lines = block.split(/\r?\n/);
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx < 0) return block;
    updated = true;
    return [...lines.slice(0, timeIdx + 1), nextText].join('\r\n');
  });
  return { text: (hasBom ? '\uFEFF' : '') + nextBlocks.join('\r\n\r\n'), updated };
}
