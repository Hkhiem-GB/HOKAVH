import { open, stat } from 'node:fs/promises';

export type PeStringResource = {
  id: number;
  text: string;
};

export type PeInspectionResult = {
  isPe: boolean;
  runtimeHint: string | null;
  hasEmbeddedGodotPck: boolean;
  stringResources: PeStringResource[];
};

type PeSection = {
  name: string;
  virtualSize: number;
  virtualAddress: number;
  rawSize: number;
  rawPtr: number;
};

const RT_STRING = 6;
const MAX_RSRC_BYTES = 8 * 1024 * 1024;
const MAX_RUNTIME_SCAN_BYTES = 6 * 1024 * 1024;

function parsePeSections(headerBuf: Buffer): {
  sections: PeSection[];
  fileSizeValid: boolean;
} {
  if (headerBuf.length < 256 || headerBuf.toString('ascii', 0, 2) !== 'MZ') {
    return { sections: [], fileSizeValid: false };
  }
  const peOffset = headerBuf.readUInt32LE(0x3c);
  if (
    peOffset + 24 >= headerBuf.length ||
    headerBuf.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0'
  ) {
    return { sections: [], fileSizeValid: false };
  }

  const numberOfSections = headerBuf.readUInt16LE(peOffset + 6);
  const sizeOfOptionalHeader = headerBuf.readUInt16LE(peOffset + 20);
  const sectionTableStart = peOffset + 24 + sizeOfOptionalHeader;
  const sections: PeSection[] = [];

  for (let i = 0; i < numberOfSections; i += 1) {
    const off = sectionTableStart + i * 40;
    if (off + 40 > headerBuf.length) break;
    const name = headerBuf.toString('ascii', off, off + 8).replace(/\0.*$/, '');
    sections.push({
      name,
      virtualSize: headerBuf.readUInt32LE(off + 8),
      virtualAddress: headerBuf.readUInt32LE(off + 12),
      rawSize: headerBuf.readUInt32LE(off + 16),
      rawPtr: headerBuf.readUInt32LE(off + 20),
    });
  }

  return { sections, fileSizeValid: true };
}

function parseRsrcDirectoryEntries(
  rsrcBuf: Buffer,
  dirOffset: number,
): Array<{ id: number; isName: boolean; isDir: boolean; childOffset: number }> {
  if (dirOffset < 0 || dirOffset + 16 > rsrcBuf.length) return [];
  const namedCount = rsrcBuf.readUInt16LE(dirOffset + 12);
  const idCount = rsrcBuf.readUInt16LE(dirOffset + 14);
  const total = namedCount + idCount;
  if (total > 4096) return [];

  const entries: Array<{ id: number; isName: boolean; isDir: boolean; childOffset: number }> = [];
  let cursor = dirOffset + 16;
  for (let i = 0; i < total && cursor + 8 <= rsrcBuf.length; i += 1) {
    const nameOrId = rsrcBuf.readUInt32LE(cursor);
    const offsetToData = rsrcBuf.readUInt32LE(cursor + 4);
    cursor += 8;
    entries.push({
      id: nameOrId & 0x7fffffff,
      isName: (nameOrId & 0x80000000) !== 0,
      isDir: (offsetToData & 0x80000000) !== 0,
      childOffset: offsetToData & 0x7fffffff,
    });
  }
  return entries;
}

/**
 * Trích xuất các chuỗi trong bảng tài nguyên RT_STRING (Type ID = 6) từ section .rsrc của tệp PE.
 */
export function extractPeRtStringsFromRsrc(
  rsrcBuf: Buffer,
  rsrcVirtualAddress: number,
): PeStringResource[] {
  const results: PeStringResource[] = [];
  const rootEntries = parseRsrcDirectoryEntries(rsrcBuf, 0);
  const rtStringDir = rootEntries.find((e) => !e.isName && e.isDir && e.id === RT_STRING);
  if (!rtStringDir) return results;

  const blockEntries = parseRsrcDirectoryEntries(rsrcBuf, rtStringDir.childOffset);
  for (const blockEntry of blockEntries) {
    if (!blockEntry.isDir || blockEntry.isName) continue;
    const blockId = blockEntry.id;
    const langEntries = parseRsrcDirectoryEntries(rsrcBuf, blockEntry.childOffset);
    // Ưu tiên English (0x0409 / 0x0809 / 0x0009) nếu có nhiều ngôn ngữ
    const chosenLang =
      langEntries.find((l) => !l.isDir && (l.id & 0x03ff) === 0x09) ??
      langEntries.find((l) => !l.isDir);
    if (!chosenLang) continue;

    const dataEntryOff = chosenLang.childOffset;
    if (dataEntryOff + 16 > rsrcBuf.length) continue;

    const dataRva = rsrcBuf.readUInt32LE(dataEntryOff);
    const dataSize = rsrcBuf.readUInt32LE(dataEntryOff + 4);
    const dataOff = dataRva - rsrcVirtualAddress;
    if (dataOff < 0 || dataSize === 0 || dataOff + dataSize > rsrcBuf.length) continue;

    const blockSlice = rsrcBuf.subarray(dataOff, dataOff + dataSize);
    let pos = 0;
    for (let idx = 0; idx < 16 && pos + 2 <= blockSlice.length; idx += 1) {
      const charLen = blockSlice.readUInt16LE(pos);
      pos += 2;
      if (charLen === 0) continue;
      const byteLen = charLen * 2;
      if (pos + byteLen > blockSlice.length) break;
      const text = blockSlice.subarray(pos, pos + byteLen).toString('utf16le');
      pos += byteLen;
      if (text.trim()) {
        results.push({
          id: (blockId - 1) * 16 + idx,
          text,
        });
      }
    }
  }

  return results;
}

function detectRuntimeHintFromSample(sample: Buffer): string | null {
  const hasRust = sample.includes('rustc') || sample.includes('called `Result::unwrap()`');
  if (hasRust) {
    if (sample.includes('wgpu')) return 'Rust / wgpu native binary';
    if (sample.includes('bevy_')) return 'Rust / Bevy native binary';
    return 'Rust native binary';
  }
  if (sample.includes('Godot Engine')) return 'Godot native binary';
  if (sample.includes('UnrealEngine')) return 'Unreal Engine native binary';
  if (sample.includes('UnityPlayer')) return 'Unity native binary';
  if (sample.includes('runtime.main') && sample.includes('Go build')) return 'Go native binary';
  return 'Native compiled PE binary';
}

export async function inspectPeBinary(filePath: string): Promise<PeInspectionResult> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const st = await stat(filePath);
    if (!st.isFile() || st.size < 256) {
      return {
        isPe: false,
        runtimeHint: null,
        hasEmbeddedGodotPck: false,
        stringResources: [],
      };
    }

    handle = await open(filePath, 'r');
    const headerBuf = Buffer.alloc(Math.min(4096, st.size));
    const { bytesRead } = await handle.read(headerBuf, 0, headerBuf.length, 0);
    const { sections, fileSizeValid } = parsePeSections(headerBuf.subarray(0, bytesRead));
    if (!fileSizeValid) {
      return {
        isPe: false,
        runtimeHint: null,
        hasEmbeddedGodotPck: false,
        stringResources: [],
      };
    }

    // Kiểm tra Godot embedded PCK ở cuối file EXE ("GDPC")
    let hasEmbeddedGodotPck = false;
    if (st.size >= 16) {
      const tailBuf = Buffer.alloc(16);
      const tailRead = await handle.read(tailBuf, 0, 16, st.size - 16);
      if (tailRead.bytesRead >= 4 && tailBuf.subarray(0, tailRead.bytesRead).includes('GDPC')) {
        hasEmbeddedGodotPck = true;
      }
    }

    // Đọc .rsrc để lấy RT_STRING nếu có
    let stringResources: PeStringResource[] = [];
    const rsrcSection = sections.find((s) => s.name === '.rsrc');
    if (rsrcSection && rsrcSection.rawPtr > 0 && rsrcSection.rawSize > 0) {
      const readLen = Math.min(rsrcSection.rawSize, MAX_RSRC_BYTES);
      const rsrcBuf = Buffer.alloc(readLen);
      const rsrcRes = await handle.read(rsrcBuf, 0, readLen, rsrcSection.rawPtr);
      stringResources = extractPeRtStringsFromRsrc(
        rsrcBuf.subarray(0, rsrcRes.bytesRead),
        rsrcSection.virtualAddress,
      );
    }

    // Quét tối đa 6 MB đầu của .rdata (hoặc đầu file nếu không có .rdata) để nhận diện runtime
    const rdataSection = sections.find((s) => s.name === '.rdata') ?? sections[0];
    let runtimeHint: string | null = hasEmbeddedGodotPck ? 'Godot embedded PCK' : null;
    if (!runtimeHint && rdataSection && rdataSection.rawPtr > 0 && rdataSection.rawSize > 0) {
      const scanLen = Math.min(rdataSection.rawSize, MAX_RUNTIME_SCAN_BYTES);
      const sample = Buffer.alloc(scanLen);
      const sampleRes = await handle.read(sample, 0, scanLen, rdataSection.rawPtr);
      runtimeHint = detectRuntimeHintFromSample(sample.subarray(0, sampleRes.bytesRead));
    }

    return {
      isPe: true,
      runtimeHint,
      hasEmbeddedGodotPck,
      stringResources,
    };
  } catch {
    return {
      isPe: false,
      runtimeHint: null,
      hasEmbeddedGodotPck: false,
      stringResources: [],
    };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
