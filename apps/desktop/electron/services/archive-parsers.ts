import { createHash } from 'node:crypto';
import { mkdir, open, writeFile } from 'node:fs/promises';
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
// 1b. Pure-TS LZMA1 Block Decompressor (dùng cho UnityFS nén LZMA compType = 1)
// ============================================================================
export function decompressLzmaBlock(src: Buffer, uncompressedSize: number): Buffer {
  if (src.length < 10) throw new Error('LZMA stream too short');
  const prop = src[0]!;
  if (prop >= 225) throw new Error('Invalid LZMA properties');
  const lc = prop % 9;
  const rem = Math.floor(prop / 9);
  const lp = rem % 5;
  const pb = Math.floor(rem / 5);
  let dictSize = src.readUInt32LE(1);
  if (dictSize === 0) dictSize = 1;
  if (dictSize > 128 * 1024 * 1024) dictSize = 128 * 1024 * 1024;

  let sOff = 5;
  let range = 0xffffffff;
  let code = 0;
  for (let i = 0; i < 5; i += 1) {
    code = ((code << 8) | (src[sOff++] ?? 0)) >>> 0;
  }

  const initProbs = (n: number): Uint16Array => new Uint16Array(n).fill(1024);

  const decodeBit = (probs: Uint16Array, idx: number): number => {
    const prob = probs[idx]!;
    const bound = (range >>> 11) * prob;
    if ((code >>> 0) < (bound >>> 0)) {
      range = bound >>> 0;
      probs[idx] = prob + ((2048 - prob) >>> 5);
      if ((range & 0xff000000) === 0) {
        code = ((code << 8) | (src[sOff++] ?? 0)) >>> 0;
        range = (range << 8) >>> 0;
      }
      return 0;
    }
    range = (range - bound) >>> 0;
    code = (code - bound) >>> 0;
    probs[idx] = prob - (prob >>> 5);
    if ((range & 0xff000000) === 0) {
      code = ((code << 8) | (src[sOff++] ?? 0)) >>> 0;
      range = (range << 8) >>> 0;
    }
    return 1;
  };

  const decodeBitTree = (probs: Uint16Array, baseOff: number, numBits: number): number => {
    let m = 1;
    for (let i = 0; i < numBits; i += 1) {
      m = (m << 1) | decodeBit(probs, baseOff + m);
    }
    return m - (1 << numBits);
  };

  const decodeReverseBitTree = (probs: Uint16Array, baseOff: number, numBits: number): number => {
    let m = 1;
    let symbol = 0;
    for (let i = 0; i < numBits; i += 1) {
      const bit = decodeBit(probs, baseOff + m);
      m = (m << 1) | bit;
      symbol |= bit << i;
    }
    return symbol;
  };

  const decodeDirectBits = (numBits: number): number => {
    let res = 0;
    for (let i = numBits; i > 0; i -= 1) {
      range >>>= 1;
      const t = ((code - range) >>> 31) ^ 1;
      if (t) code = (code - range) >>> 0;
      res = (res << 1) | t;
      if ((range & 0xff000000) === 0) {
        code = ((code << 8) | (src[sOff++] ?? 0)) >>> 0;
        range = (range << 8) >>> 0;
      }
    }
    return res;
  };

  const posMask = (1 << pb) - 1;
  const lpMask = (1 << lp) - 1;
  const isMatch = initProbs(12 << 4);
  const isRep = initProbs(12);
  const isRepG0 = initProbs(12);
  const isRepG1 = initProbs(12);
  const isRepG2 = initProbs(12);
  const isRep0Long = initProbs(12 << 4);
  const posSlot = initProbs(4 << 6);
  const posDecoders = initProbs(115);
  const alignProbs = initProbs(16);
  const lenChoice = initProbs(2);
  const lenChoice2 = initProbs(2);
  const lenLow = initProbs(16 << 3);
  const lenMid = initProbs(16 << 3);
  const lenHigh = initProbs(256);
  const repLenChoice = initProbs(2);
  const repLenChoice2 = initProbs(2);
  const repLenLow = initProbs(16 << 3);
  const repLenMid = initProbs(16 << 3);
  const repLenHigh = initProbs(256);
  const litProbs = initProbs((0x300) << (lc + lp));

  const decodeLen = (isRepMode: boolean, posState: number): number => {
    const c1 = isRepMode ? repLenChoice : lenChoice;
    const c2 = isRepMode ? repLenChoice2 : lenChoice2;
    const low = isRepMode ? repLenLow : lenLow;
    const mid = isRepMode ? repLenMid : lenMid;
    const high = isRepMode ? repLenHigh : lenHigh;
    if (decodeBit(c1, 0) === 0) return decodeBitTree(low, posState << 3, 3) + 2;
    if (decodeBit(c2, 0) === 0) return decodeBitTree(mid, posState << 3, 3) + 10;
    return decodeBitTree(high, 0, 8) + 18;
  };

  const dst = Buffer.alloc(uncompressedSize);
  let dOff = 0;
  let state = 0;
  let rep0 = 0;
  let rep1 = 0;
  let rep2 = 0;
  let rep3 = 0;

  while (dOff < uncompressedSize) {
    const posState = dOff & posMask;
    if (decodeBit(isMatch, (state << 4) + posState) === 0) {
      const prevByte = dOff > 0 ? dst[dOff - 1]! : 0;
      const litIdx = ((dOff & lpMask) << lc) + (prevByte >>> (8 - lc));
      const base = litIdx * 0x300;
      let sym = 1;
      if (state >= 7) {
        let matchByte = dOff - rep0 - 1 >= 0 ? dst[dOff - rep0 - 1]! : 0;
        while (sym < 0x100) {
          const matchBit = (matchByte >>> 7) & 1;
          matchByte <<= 1;
          const bit = decodeBit(litProbs, base + ((1 + matchBit) << 8) + sym);
          sym = (sym << 1) | bit;
          if (matchBit !== bit) break;
        }
      }
      while (sym < 0x100) {
        sym = (sym << 1) | decodeBit(litProbs, base + sym);
      }
      dst[dOff++] = sym & 0xff;
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
    } else {
      let len: number;
      if (decodeBit(isRep, state) === 1) {
        if (decodeBit(isRepG0, state) === 0) {
          if (decodeBit(isRep0Long, (state << 4) + posState) === 0) {
            state = state < 7 ? 9 : 11;
            const srcPos = dOff - rep0 - 1;
            if (srcPos < 0) throw new Error('LZMA invalid rep0');
            dst[dOff++] = dst[srcPos]!;
            continue;
          }
        } else {
          let dist: number;
          if (decodeBit(isRepG1, state) === 0) {
            dist = rep1;
          } else {
            if (decodeBit(isRepG2, state) === 0) {
              dist = rep2;
            } else {
              dist = rep3;
              rep3 = rep2;
            }
            rep2 = rep1;
          }
          rep1 = rep0;
          rep0 = dist;
        }
        len = decodeLen(true, posState);
        state = state < 7 ? 8 : 11;
      } else {
        rep3 = rep2;
        rep2 = rep1;
        rep1 = rep0;
        len = decodeLen(false, posState);
        state = state < 7 ? 7 : 10;
        const slot = decodeBitTree(posSlot, (Math.min(len - 2, 3) << 6), 6);
        if (slot < 4) {
          rep0 = slot;
        } else {
          const numDirectBits = (slot >>> 1) - 1;
          rep0 = (2 | (slot & 1)) << numDirectBits;
          if (slot < 14) {
            rep0 += decodeReverseBitTree(posDecoders, rep0 - slot, numDirectBits);
          } else {
            rep0 += decodeDirectBits(numDirectBits - 4) << 4;
            rep0 += decodeReverseBitTree(alignProbs, 0, 4);
            if (rep0 === 0xffffffff) break;
          }
        }
      }
      if (rep0 >= dOff || rep0 >= dictSize) {
        throw new Error('LZMA distance out of bounds');
      }
      const copyCount = Math.min(len, uncompressedSize - dOff);
      let copySrc = dOff - rep0 - 1;
      for (let i = 0; i < copyCount; i += 1) {
        dst[dOff++] = dst[copySrc++]!;
      }
    }
  }

  return dst.subarray(0, dOff);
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
  } else if (compType === 1) {
    blockInfoBuf = decompressLzmaBlock(compInfoBuf, uncompInfoSize);
  } else if (compType === 2 || compType === 3) {
    blockInfoBuf = decompressLz4Block(compInfoBuf, uncompInfoSize);
  } else {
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
    } else if (bComp === 1) {
      dataParts.push(decompressLzmaBlock(slice, blk.uncompSize));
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
    } else if (compType === 1) {
      blockInfoBuf = decompressLzmaBlock(compInfoBuf, uncompInfoSize);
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
      if (bComp !== 0 && bComp !== 1 && bComp !== 2 && bComp !== 3) return null;
      const raw = Buffer.alloc(blk.compSize);
      await handle.read(raw, 0, blk.compSize, blk.diskOff);
      const plain =
        bComp === 0
          ? raw
          : bComp === 1
            ? decompressLzmaBlock(raw, blk.uncompSize)
            : decompressLz4Block(raw, blk.uncompSize);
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
    } else if (compType === 1) {
      blockInfoBuf = decompressLzmaBlock(compInfoBuf, uncompInfoSize);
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
      } else if (bComp === 1) {
        dataParts.push(decompressLzmaBlock(slice, blk.uncompSize));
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

// ============================================================================
// 6. Electron ASAR Archive Reader
// ============================================================================
export type AsarEntry = {
  path: string;
  offset: number;
  size: number;
};

export async function readElectronAsarIndex(asarPath: string): Promise<AsarEntry[]> {
  const handle = await open(asarPath, 'r');
  try {
    const st = await handle.stat();
    if (st.size < 16) return [];

    const hdr = Buffer.alloc(16);
    await handle.read(hdr, 0, 16, 0);
    if (hdr.readUInt32LE(0) !== 4) return [];

    const headerSize = hdr.readUInt32LE(4);
    const jsonLen = hdr.readUInt32LE(12);
    if (jsonLen <= 0 || jsonLen > 64 * 1024 * 1024 || 16 + jsonLen > st.size) {
      return [];
    }

    const jsonBuf = Buffer.alloc(jsonLen);
    await handle.read(jsonBuf, 0, jsonLen, 16);
    const root = JSON.parse(jsonBuf.toString('utf8')) as {
      files?: Record<string, unknown>;
    };
    if (!root || typeof root !== 'object' || !root.files) return [];

    const dataBaseOffset = 8 + headerSize;
    const entries: AsarEntry[] = [];

    const walk = (nodeMap: Record<string, unknown>, prefix: string): void => {
      for (const [name, rawVal] of Object.entries(nodeMap)) {
        if (!rawVal || typeof rawVal !== 'object') continue;
        const val = rawVal as {
          files?: Record<string, unknown>;
          offset?: string | number;
          size?: number;
          unpacked?: boolean;
        };
        const fullRel = prefix ? `${prefix}/${name}` : name;
        if (val.files && typeof val.files === 'object') {
          walk(val.files, fullRel);
        } else if (!val.unpacked && typeof val.size === 'number' && val.offset !== undefined) {
          const relOffset = Number(val.offset);
          if (Number.isFinite(relOffset) && val.size > 0 && dataBaseOffset + relOffset + val.size <= st.size) {
            entries.push({
              path: fullRel,
              offset: dataBaseOffset + relOffset,
              size: val.size,
            });
          }
        }
      }
    };

    walk(root.files, '');
    return entries;
  } catch {
    return [];
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function extractElectronAsarEntry(asarPath: string, entry: AsarEntry): Promise<Buffer> {
  const handle = await open(asarPath, 'r');
  try {
    const out = Buffer.alloc(entry.size);
    await handle.read(out, 0, entry.size, entry.offset);
    return out;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function patchElectronAsarEntries(
  srcAsarPath: string,
  destAsarPath: string,
  replacements: Map<string, Buffer>,
): Promise<number> {
  if (replacements.size === 0) return 0;

  const repLower = new Map<string, Buffer>();
  for (const [k, v] of replacements.entries()) {
    repLower.set(k.replace(/\\/g, '/').toLowerCase(), v);
  }

  const handle = await open(srcAsarPath, 'r');
  try {
    const st = await handle.stat();
    if (st.size < 16) return 0;

    const hdr = Buffer.alloc(16);
    await handle.read(hdr, 0, 16, 0);
    if (hdr.readUInt32LE(0) !== 4) return 0;

    const headerSize = hdr.readUInt32LE(4);
    const jsonLen = hdr.readUInt32LE(12);
    if (jsonLen <= 0 || jsonLen > 64 * 1024 * 1024 || 16 + jsonLen > st.size) {
      return 0;
    }

    const jsonBuf = Buffer.alloc(jsonLen);
    await handle.read(jsonBuf, 0, jsonLen, 16);
    const root = JSON.parse(jsonBuf.toString('utf8')) as {
      files?: Record<string, unknown>;
    };
    if (!root || typeof root !== 'object' || !root.files) return 0;

    const dataBaseOffset = 8 + headerSize;
    const orderedNodes: Array<{
      path: string;
      oldOffset: number;
      oldSize: number;
      node: Record<string, unknown>;
    }> = [];

    const walk = (nodeMap: Record<string, unknown>, prefix: string): void => {
      for (const [name, rawVal] of Object.entries(nodeMap)) {
        if (!rawVal || typeof rawVal !== 'object') continue;
        const val = rawVal as Record<string, unknown> & {
          files?: Record<string, unknown>;
          offset?: string | number;
          size?: number;
          unpacked?: boolean;
        };
        const fullRel = prefix ? `${prefix}/${name}` : name;
        if (val.files && typeof val.files === 'object') {
          walk(val.files, fullRel);
        } else if (!val.unpacked && typeof val.size === 'number' && val.offset !== undefined) {
          const relOffset = Number(val.offset);
          if (Number.isFinite(relOffset) && val.size >= 0 && dataBaseOffset + relOffset + val.size <= st.size) {
            orderedNodes.push({
              path: fullRel,
              oldOffset: relOffset,
              oldSize: val.size,
              node: val,
            });
          }
        }
      }
    };

    walk(root.files, '');

    let patchedCount = 0;
    let cursor = 0;
    const payloadChunks: Buffer[] = [];

    for (const item of orderedNodes) {
      const replacement = repLower.get(item.path.toLowerCase());
      let chunk: Buffer;
      if (replacement) {
        chunk = replacement;
        patchedCount += 1;
        if (item.node.integrity && typeof item.node.integrity === 'object') {
          const hashHex = createHash('sha256').update(chunk).digest('hex');
          item.node.integrity = {
            algorithm: 'SHA256',
            hash: hashHex,
            blockSize: Math.max(4 * 1024 * 1024, chunk.length),
            blocks: [hashHex],
          };
        }
      } else {
        chunk = Buffer.alloc(item.oldSize);
        if (item.oldSize > 0) {
          await handle.read(chunk, 0, item.oldSize, dataBaseOffset + item.oldOffset);
        }
      }
      item.node.offset = String(cursor);
      item.node.size = chunk.length;
      cursor += chunk.length;
      payloadChunks.push(chunk);
    }

    if (patchedCount === 0) return 0;

    const newJsonBuf = Buffer.from(JSON.stringify(root), 'utf8');
    const alignedJsonLen = (newJsonBuf.length + 3) & ~3;
    const newHeaderSize = alignedJsonLen + 8;
    const headerBuf = Buffer.alloc(16 + alignedJsonLen);
    headerBuf.writeUInt32LE(4, 0);
    headerBuf.writeUInt32LE(newHeaderSize, 4);
    headerBuf.writeUInt32LE(newHeaderSize - 4, 8);
    headerBuf.writeUInt32LE(newJsonBuf.length, 12);
    newJsonBuf.copy(headerBuf, 16);

    await mkdir(dirname(destAsarPath), { recursive: true });
    await writeFile(destAsarPath, Buffer.concat([headerBuf, ...payloadChunks]));
    return patchedCount;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

// ============================================================================
// 7. Ren'Py Compiled .rpyc (RENPY RPC2 / zlib Pickle AST) String Extractor
// ============================================================================
function extractPickleUnicodeStrings(pickleBuf: Buffer): string[] {
  const out: string[] = [];
  let off = 0;

  while (off < pickleBuf.length) {
    const op = pickleBuf[off++]!;
    switch (op) {
      case 0x80: // PROTO
        off += 1;
        break;
      case 0x95: // FRAME
        off += 8;
        break;
      case 0x4b: // BININT1
      case 0x68: // BINGET
      case 0x71: // BINPUT
        off += 1;
        break;
      case 0x4d: // BININT2
        off += 2;
        break;
      case 0x4a: // BININT
      case 0x6a: // LONG_BINGET
      case 0x72: // LONG_BINPUT
        off += 4;
        break;
      case 0x47: // BINFLOAT
        off += 8;
        break;
      case 0x8a: { // LONG1
        const n = pickleBuf[off++] ?? 0;
        off += n;
        break;
      }
      case 0x8b: { // LONG4
        if (off + 4 > pickleBuf.length) return out;
        const n = pickleBuf.readInt32LE(off);
        off += 4 + Math.max(0, n);
        break;
      }
      case 0x8c: { // SHORT_BINUNICODE
        const len = pickleBuf[off++] ?? 0;
        if (off + len > pickleBuf.length) return out;
        out.push(pickleBuf.subarray(off, off + len).toString('utf8'));
        off += len;
        break;
      }
      case 0x58: { // BINUNICODE
        if (off + 4 > pickleBuf.length) return out;
        const len = pickleBuf.readUInt32LE(off);
        off += 4;
        if (len > pickleBuf.length - off) return out;
        out.push(pickleBuf.subarray(off, off + len).toString('utf8'));
        off += len;
        break;
      }
      case 0x8d: { // BINUNICODE8
        if (off + 8 > pickleBuf.length) return out;
        const len = Number(pickleBuf.readBigUInt64LE(off));
        off += 8;
        if (len < 0 || len > pickleBuf.length - off) return out;
        out.push(pickleBuf.subarray(off, off + len).toString('utf8'));
        off += len;
        break;
      }
      case 0x55: // SHORT_BINSTRING
      case 0x43: { // SHORT_BINBYTES
        const len = pickleBuf[off++] ?? 0;
        if (off + len > pickleBuf.length) return out;
        if (op === 0x55) {
          out.push(pickleBuf.subarray(off, off + len).toString('utf8'));
        }
        off += len;
        break;
      }
      case 0x54: // BINSTRING
      case 0x42: { // BINBYTES
        if (off + 4 > pickleBuf.length) return out;
        const len = pickleBuf.readUInt32LE(off);
        off += 4;
        if (len > pickleBuf.length - off) return out;
        if (op === 0x54) {
          out.push(pickleBuf.subarray(off, off + len).toString('utf8'));
        }
        off += len;
        break;
      }
      case 0x8e: { // BINBYTES8
        if (off + 8 > pickleBuf.length) return out;
        const len = Number(pickleBuf.readBigUInt64LE(off));
        off += 8 + Math.max(0, len);
        break;
      }
      case 0x63: // GLOBAL (2 newline lines)
      case 0x69: { // INST
        const nl1 = pickleBuf.indexOf(0x0a, off);
        if (nl1 < 0) return out;
        const nl2 = pickleBuf.indexOf(0x0a, nl1 + 1);
        if (nl2 < 0) return out;
        off = nl2 + 1;
        break;
      }
      case 0x49: // INT
      case 0x46: // FLOAT
      case 0x4c: // LONG
      case 0x53: // STRING
      case 0x56: // UNICODE
      case 0x70: // PUT
      case 0x67: { // GET
        const nl = pickleBuf.indexOf(0x0a, off);
        if (nl < 0) return out;
        if (op === 0x53 || op === 0x56) {
          const line = pickleBuf.subarray(off, nl).toString('utf8').replace(/^['"]|['"]$/g, '');
          if (line) out.push(line);
        }
        off = nl + 1;
        break;
      }
      case 0x2e: // STOP
        return out;
      default:
        break;
    }
  }
  return out;
}

export function extractRenPyRpycStrings(rpycBuf: Buffer): string[] {
  if (rpycBuf.length < 16) return [];

  let compressedChunk: Buffer | null = null;
  if (rpycBuf.subarray(0, 10).toString('ascii') === 'RENPY RPC2') {
    let off = 10;
    while (off + 12 <= rpycBuf.length) {
      const slot = rpycBuf.readUInt32LE(off);
      const start = rpycBuf.readUInt32LE(off + 4);
      const length = rpycBuf.readUInt32LE(off + 8);
      off += 12;
      if (slot === 0) break;
      if (slot === 1 && start > 0 && length > 0 && start + length <= rpycBuf.length) {
        compressedChunk = rpycBuf.subarray(start, start + length);
        break;
      }
    }
  } else {
    compressedChunk = rpycBuf;
  }

  if (!compressedChunk) return [];
  let pickleBuf: Buffer;
  try {
    pickleBuf = inflateSync(compressedChunk);
  } catch {
    return [];
  }

  const rawStrings = extractPickleUnicodeStrings(pickleBuf);
  const seen = new Set<string>();
  const results: string[] = [];

  for (const s of rawStrings) {
    const trimmed = s.trim();
    if (trimmed.length < 2 || trimmed.length > 2000) continue;
    if (/^(?:renpy|store|python|__init__|what|who|with|interact|attributes|temporary_attributes|identifier|rollback|filename|linenumber|next|block|items|caption|action|arguments|code|source|bytecode|py|rpy|rpyc|screens|atl|transform|style|init|label|scene|show|play|stop|queue|jump|call|return|python|default|define)$/i.test(trimmed)) {
      continue;
    }
    if (/^(?:game\/|renpy\/|images\/|audio\/|gui\/|fonts\/|tl\/)/.test(trimmed)) continue;
    if (/\.(?:png|jpg|jpeg|webp|ogg|mp3|wav|mp4|webm|ttf|otf|rpy|rpyc|rpym|py)$/i.test(trimmed)) continue;
    if (/^[a-z_][a-z0-9_]*$/i.test(trimmed) && !trimmed.includes(' ')) continue;
    if (/^[a-z0-9_]+\.[a-z0-9_.]+$/i.test(trimmed) && !trimmed.includes(' ')) continue;
    if (!/[A-Za-z\u00C0-\u1EF9\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(trimmed)) continue;
    if (!trimmed.includes(' ') && trimmed.length < 4) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    results.push(trimmed);
  }

  return results;
}

// ============================================================================
// 8. Godot .gd Script & Binary .translation (RSRC) String Extractor
// ============================================================================
export function extractGodotGdScriptStrings(
  content: string,
): Array<{ context: string; source: string }> {
  const out: Array<{ context: string; source: string }> = [];
  const lines = content.split(/\r?\n/);

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) return;

    // 1. Lời gọi tr("...")
    for (const m of trimmed.matchAll(/\btr\s*\(\s*"((?:\\.|[^"\\])+)"\s*\)/g)) {
      const val = (m[1] ?? '').replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      if (val.trim()) {
        out.push({ context: `GDScript tr() [${idx}]`, source: val });
      }
    }

    // 2. Thuộc tính UI / hội thoại phổ biến: text = "...", dialog_text = "..."
    const propMatch = trimmed.match(
      /\b(?:text|dialog_text|placeholder_text|tooltip_text|title|caption|description|message)\s*=\s*"((?:\\.|[^"\\])+)"/,
    );
    if (propMatch?.[1]) {
      const val = propMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      if (val.trim()) {
        out.push({ context: `GDScript [${idx}]`, source: val });
      }
    }
  });

  return out;
}

export function extractGodotBinaryTranslationStrings(buf: Buffer): string[] {
  if (buf.length < 32 || buf.subarray(0, 4).toString('ascii') !== 'RSRC') {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  // Quét chuỗi UTF-8 có độ dài 4-byte LE hợp lệ trong Godot RSRC
  for (let off = 16; off + 8 < buf.length; off += 4) {
    const len = buf.readInt32LE(off);
    if (len < 3 || len > 4096 || off + 4 + len > buf.length) continue;
    const raw = buf.subarray(off + 4, off + 4 + len);
    // Godot string thường kết thúc bằng '\0'
    const strBytes = raw[raw.length - 1] === 0 ? raw.subarray(0, raw.length - 1) : raw;
    if (strBytes.length < 2) continue;
    let hasBadCtrl = false;
    for (let i = 0; i < strBytes.length; i += 1) {
      const b = strBytes[i]!;
      if (b < 32 && b !== 9 && b !== 10 && b !== 13) {
        hasBadCtrl = true;
        break;
      }
    }
    if (hasBadCtrl) continue;
    const text = strBytes.toString('utf8');
    if (text.includes('\uFFFD')) continue;
    const trimmed = text.trim();
    if (!trimmed || !/[A-Za-z\u00C0-\u1EF9]/.test(trimmed)) continue;
    if (/^(?:OptimizedTranslation|PHashTranslation|Translation|Resource|res:\/\/|en|fr|de|es|it|pt|ru|ja|ko|zh)/i.test(trimmed) && !trimmed.includes(' ')) {
      continue;
    }
    if (/^[A-Z0-9_.-]+$/.test(trimmed) && !trimmed.includes(' ')) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}
