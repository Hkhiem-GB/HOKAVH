import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export type UnityObjectEntry = {
  pathId: string;
  byteStartOff: number;
  byteSizeOff: number;
  byteStart: number;
  byteSize: number;
  typeIndex: number;
  classId: number;
};

export type UnityTextAssetEntry = {
  pathId: string;
  name: string;
  absStart: number;
  nameLen: number;
  scriptLenOff: number;
  scriptLen: number;
  scriptText: string;
  objectInfo: UnityObjectEntry;
};

export type UnityMonoStringEntry = {
  pathId: string;
  relOffset: number;
  oldLen: number;
  scriptName: string;
  text: string;
};

export type UnityStructuredMonoEntry = {
  pathId: string;
  relOffset: number;
  oldLen: number;
  key: string;
  format: 'I2' | 'StringTable';
  localeCode?: string;
  text: string;
};

export type MonoFieldEdit = {
  relOffset: number;
  oldLen: number;
  newText: string;
};

export type ParsedUnityAssetsFile = {
  version: number;
  dataOffset: number;
  fileSizeOffset: number;
  objects: UnityObjectEntry[];
  textAssets: UnityTextAssetEntry[];
};

const pad4 = (n: number): number => (n + 3) & ~3;
const pad8 = (n: number): number => (n + 7) & ~7;

export function parseUnityAssetsFile(buf: Buffer): ParsedUnityAssetsFile | null {
  if (buf.length < 48) return null;

  const version = buf.readUInt32BE(8);
  if (version < 9 || version > 32) return null;

  let dataOffset: number;
  let fileSizeOffset: number;
  let off: number;
  let endianness: number;

  if (version >= 22) {
    if (buf.length < 56) return null;
    dataOffset = Number(buf.readBigUInt64BE(32));
    fileSizeOffset = 24;
    endianness = buf.readUInt8(16);
    off = 48;
  } else {
    dataOffset = buf.readUInt32BE(12);
    fileSizeOffset = 4;
    endianness = buf.readUInt8(16);
    off = 20;
  }

  if (endianness !== 0 || dataOffset <= off || dataOffset > buf.length) {
    return null;
  }

  const verEnd = buf.indexOf(0, off);
  if (verEnd < 0 || verEnd - off > 64) return null;
  off = verEnd + 1;

  if (off + 9 > buf.length) return null;
  off += 4; // targetPlatform
  const enableTypeTree = buf.readUInt8(off);
  off += 1;
  const typeCount = buf.readInt32LE(off);
  off += 4;
  if (typeCount < 0 || typeCount > 20000) return null;

  const classIds: number[] = [];
  for (let i = 0; i < typeCount; i += 1) {
    if (off + 7 > buf.length) return null;
    const classId = buf.readInt32LE(off);
    off += 4 + 1 + 2; // classID + isStrippedType + scriptTypeIndex
    if ((version >= 13 && classId < 0) || classId === 114) {
      off += 16; // scriptID hash
    }
    off += 16; // oldTypeHash
    classIds.push(classId);

    if (enableTypeTree !== 0) {
      if (off + 8 > buf.length) return null;
      const nodeCount = buf.readInt32LE(off);
      const strSize = buf.readInt32LE(off + 4);
      off += 8;
      if (nodeCount < 0 || strSize < 0) return null;
      const nodeBytes = version >= 19 ? 32 : 24;
      off += nodeCount * nodeBytes + strSize;
      if (version >= 21) {
        if (off + 4 > buf.length) return null;
        const depCount = buf.readInt32LE(off);
        off += 4 + Math.max(0, depCount) * 4;
      }
    }
  }

  if (version >= 7 && version < 14) {
    off += 4; // bigIDEnabled
  }

  if (off + 4 > buf.length) return null;
  const objCount = buf.readInt32LE(off);
  off += 4;
  if (objCount < 0 || objCount > 500000) return null;

  const objects: UnityObjectEntry[] = [];
  const textAssets: UnityTextAssetEntry[] = [];

  for (let i = 0; i < objCount; i += 1) {
    if (version >= 14) {
      off = pad4(off);
    }
    const entrySize = version >= 22 ? 24 : 20;
    if (off + entrySize > buf.length) return null;

    const pathId = buf.readBigInt64LE(off).toString();
    off += 8;

    const byteStartOff = off;
    const byteStart = version >= 22 ? Number(buf.readBigUInt64LE(off)) : buf.readUInt32LE(off);
    off += version >= 22 ? 8 : 4;

    const byteSizeOff = off;
    const byteSize = buf.readUInt32LE(off);
    off += 4;

    const typeIndex = buf.readInt32LE(off);
    off += 4;

    const classId = classIds[typeIndex] ?? -1;
    const objectInfo: UnityObjectEntry = {
      pathId,
      byteStartOff,
      byteSizeOff,
      byteStart,
      byteSize,
      typeIndex,
      classId,
    };
    objects.push(objectInfo);

    // ClassID 49 = TextAsset
    if (classId === 49) {
      const absStart = dataOffset + byteStart;
      if (absStart + 8 <= buf.length && absStart + byteSize <= buf.length) {
        const nameLen = buf.readInt32LE(absStart);
        if (nameLen >= 0 && nameLen <= 512) {
          const scriptLenOff = absStart + 4 + pad4(nameLen);
          if (scriptLenOff + 4 <= absStart + byteSize) {
            const scriptLen = buf.readInt32LE(scriptLenOff);
            if (scriptLen >= 0 && scriptLenOff + 4 + scriptLen <= absStart + byteSize) {
              const name = buf.subarray(absStart + 4, absStart + 4 + nameLen).toString('utf8');
              const scriptText = buf
                .subarray(scriptLenOff + 4, scriptLenOff + 4 + scriptLen)
                .toString('utf8');
              textAssets.push({
                pathId,
                name,
                absStart,
                nameLen,
                scriptLenOff,
                scriptLen,
                scriptText,
                objectInfo,
              });
            }
          }
        }
      }
    }
  }

  return {
    version,
    dataOffset,
    fileSizeOffset,
    objects,
    textAssets,
  };
}

export async function loadUnityMonoScriptNames(gamePath: string): Promise<Map<string, string>> {
  const scriptNames = new Map<string, string>();
  try {
    const rootItems = await readdir(gamePath, { withFileTypes: true });
    for (const child of rootItems) {
      if (!child.isDirectory() || !child.name.endsWith('_Data')) continue;
      const ggmPath = join(gamePath, child.name, 'globalgamemanagers.assets');
      try {
        const buf = await readFile(ggmPath);
        const parsed = parseUnityAssetsFile(buf);
        if (!parsed) continue;
        for (const obj of parsed.objects) {
          if (obj.classId !== 115) continue;
          const abs = parsed.dataOffset + obj.byteStart;
          if (abs + 4 > buf.length) continue;
          const nameLen = buf.readInt32LE(abs);
          if (nameLen > 0 && nameLen <= 256 && abs + 4 + nameLen <= abs + obj.byteSize) {
            scriptNames.set(obj.pathId, buf.subarray(abs + 4, abs + 4 + nameLen).toString('utf8'));
          }
        }
      } catch {
        continue;
      }
    }
  } catch {
    return scriptNames;
  }
  return scriptNames;
}

function readUnityStringAt(
  buf: Buffer,
  offset: number,
  endLimit: number,
  maxLen = 262144,
): { value: string; nextOffset: number; byteLen: number } | null {
  if (offset < 0 || offset + 4 > endLimit) return null;
  const len = buf.readInt32LE(offset);
  if (len < 0 || len > maxLen) return null;
  const aligned = pad4(len);
  if (offset + 4 + aligned > endLimit) return null;
  const raw = buf.subarray(offset + 4, offset + 4 + len);
  const value = raw.toString('utf8');
  if (value.includes('\uFFFD')) return null;
  return {
    value,
    nextOffset: offset + 4 + aligned,
    byteLen: len,
  };
}

function tryParseI2LanguageSourceObject(
  buf: Buffer,
  abs: number,
  byteSize: number,
  pathId: string,
): UnityStructuredMonoEntry[] | null {
  if (byteSize < 64 || abs + byteSize > buf.length) return null;
  const endLimit = abs + byteSize;

  const nameRes = readUnityStringAt(buf, abs + 28, endLimit, 512);
  if (!nameRes || !nameRes.value) return null;

  const tryWithLayout = (
    termsStartRel: number,
    hasDescription: boolean,
  ): UnityStructuredMonoEntry[] | null => {
    let off = abs + termsStartRel;
    if (off + 4 > endLimit) return null;
    const termCount = buf.readInt32LE(off);
    if (termCount <= 0 || termCount > 200_000) return null;
    off += 4;

    const parsedTerms: Array<{
      term: string;
      termType: number;
      slots: Array<{ relOffset: number; byteLen: number; text: string }>;
    }> = [];
    let expectedLangCount = -1;

    for (let i = 0; i < termCount; i += 1) {
      const termStr = readUnityStringAt(buf, off, endLimit, 4096);
      if (!termStr || termStr.value.length === 0) return null;
      off = termStr.nextOffset;

      if (off + 4 > endLimit) return null;
      const termType = buf.readInt32LE(off);
      if (termType < 0 || termType > 32) return null;
      off += 4;

      if (hasDescription) {
        const descStr = readUnityStringAt(buf, off, endLimit, 16384);
        if (!descStr) return null;
        off = descStr.nextOffset;
      }

      if (off + 4 > endLimit) return null;
      const langCount = buf.readInt32LE(off);
      if (langCount <= 0 || langCount > 128) return null;
      if (expectedLangCount < 0) expectedLangCount = langCount;
      else if (langCount !== expectedLangCount) return null;
      off += 4;

      const slots: Array<{ relOffset: number; byteLen: number; text: string }> = [];
      for (let j = 0; j < langCount; j += 1) {
        const slotRel = off - abs;
        const val = readUnityStringAt(buf, off, endLimit, 131072);
        if (!val) return null;
        slots.push({ relOffset: slotRel, byteLen: val.byteLen, text: val.value });
        off = val.nextOffset;
      }

      if (off + 4 > endLimit) return null;
      const flagCount = buf.readInt32LE(off);
      if (flagCount < 0 || flagCount > 128) return null;
      off += 4 + pad4(flagCount);
      if (off + 4 > endLimit) return null;

      const touchCount = buf.readInt32LE(off);
      if (touchCount < 0 || touchCount > 128) return null;
      off += 4;
      for (let j = 0; j < touchCount; j += 1) {
        const touchVal = readUnityStringAt(buf, off, endLimit, 131072);
        if (!touchVal) return null;
        off = touchVal.nextOffset;
      }

      parsedTerms.push({ term: termStr.value, termType, slots });
    }

    if (expectedLangCount <= 0) return null;

    // Tìm mảng mLanguages (LanguageData[]) phía sau mTerms (cách nhau vài trường bool/int32)
    let languages: Array<{ name: string; code: string }> | null = null;
    for (let scan = off; scan + 4 <= Math.min(endLimit, off + 64); scan += 4) {
      const mLangCount = buf.readInt32LE(scan);
      if (mLangCount !== expectedLangCount) continue;

      let lOff = scan + 4;
      const candidateLangs: Array<{ name: string; code: string }> = [];
      let valid = true;
      for (let k = 0; k < mLangCount; k += 1) {
        const lName = readUnityStringAt(buf, lOff, endLimit, 128);
        if (!lName || !lName.value.trim()) {
          valid = false;
          break;
        }
        lOff = lName.nextOffset;
        const lCode = readUnityStringAt(buf, lOff, endLimit, 64);
        if (!lCode) {
          valid = false;
          break;
        }
        lOff = lCode.nextOffset;
        if (lOff + 4 > endLimit) {
          valid = false;
          break;
        }
        lOff += 4; // Flags
        candidateLangs.push({ name: lName.value, code: lCode.value });
      }
      if (valid && candidateLangs.length === expectedLangCount) {
        languages = candidateLangs;
        break;
      }
    }

    if (!languages) return null;

    let enIdx = languages.findIndex((l) => /^en(?:$|[-_])/i.test(l.code.trim()));
    if (enIdx < 0) {
      enIdx = languages.findIndex((l) => /^english/i.test(l.name.trim()));
    }
    if (enIdx < 0) {
      // Fallback: chọn cột có nhiều chuỗi không rỗng nhất
      let bestIdx = 0;
      let bestCount = -1;
      for (let c = 0; c < expectedLangCount; c += 1) {
        let nonEmpty = 0;
        for (const t of parsedTerms) {
          if (t.termType === 0 && t.slots[c]?.text.trim()) nonEmpty += 1;
        }
        if (nonEmpty > bestCount) {
          bestCount = nonEmpty;
          bestIdx = c;
        }
      }
      enIdx = bestIdx;
    }

    const localeCode = languages[enIdx]?.code || languages[enIdx]?.name;
    const out: UnityStructuredMonoEntry[] = [];
    for (const item of parsedTerms) {
      if (item.termType !== 0) continue; // Chỉ lấy TermType.Text
      const slot = item.slots[enIdx];
      if (!slot || !slot.text.trim()) continue;
      out.push({
        pathId,
        relOffset: slot.relOffset,
        oldLen: slot.byteLen,
        key: item.term,
        format: 'I2',
        localeCode,
        text: slot.text,
      });
    }
    return out;
  };

  const afterNameRel = nameRes.nextOffset - abs;
  const maxHeaderScan = Math.min(byteSize - 16, afterNameRel + 48);
  for (const hasDesc of [false, true]) {
    for (let rel = afterNameRel; rel <= maxHeaderScan; rel += 4) {
      const candidate = tryWithLayout(rel, hasDesc);
      if (candidate && candidate.length > 0) {
        return candidate;
      }
    }
  }
  return null;
}

function tryParseUnityStringTableObject(
  buf: Buffer,
  abs: number,
  byteSize: number,
  pathId: string,
): { localeCode: string; entries: UnityStructuredMonoEntry[] } | null {
  if (byteSize < 64 || abs + byteSize > buf.length) return null;
  const endLimit = abs + byteSize;

  const nameRes = readUnityStringAt(buf, abs + 28, endLimit, 512);
  if (!nameRes || !nameRes.value) return null;

  const afterNameRel = nameRes.nextOffset - abs;
  // Unity Localization StringTable: m_LocaleId (string m_Code) + m_SharedData (PPtr 12B) + m_TableData (array)
  for (let rel = afterNameRel; rel <= Math.min(byteSize - 24, afterNameRel + 16); rel += 4) {
    let off = abs + rel;
    const localeStr = readUnityStringAt(buf, off, endLimit, 64);
    if (!localeStr || !/^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/i.test(localeStr.value.trim())) {
      continue;
    }
    off = localeStr.nextOffset;
    // Bỏ qua m_SharedData (PPtr: fileID 4B + pathID 8B)
    off += 12;
    if (off + 4 > endLimit) continue;
    const tableCount = buf.readInt32LE(off);
    if (tableCount <= 0 || tableCount > 100_000) continue;
    off += 4;

    const entries: UnityStructuredMonoEntry[] = [];
    let valid = true;
    for (let i = 0; i < tableCount; i += 1) {
      if (off + 12 > endLimit) {
        valid = false;
        break;
      }
      const mId = buf.readBigInt64LE(off).toString();
      off += 8;
      const slotRel = off - abs;
      const locStr = readUnityStringAt(buf, off, endLimit, 131072);
      if (!locStr) {
        valid = false;
        break;
      }
      off = locStr.nextOffset;
      if (off + 4 > endLimit) {
        valid = false;
        break;
      }
      // m_Metadata (SharedTableData/Metadata list m_Items)
      const metaCount = buf.readInt32LE(off);
      if (metaCount < 0 || metaCount > 64) {
        valid = false;
        break;
      }
      off += 4;
      if (metaCount > 0) {
        // Mỗi metadata entry chứa type hash / PPtr; dừng nếu có metadata phức tạp ngoài khả năng bỏ qua
        valid = false;
        break;
      }

      if (locStr.value.trim()) {
        entries.push({
          pathId,
          relOffset: slotRel,
          oldLen: locStr.byteLen,
          key: mId,
          format: 'StringTable',
          localeCode: localeStr.value.trim(),
          text: locStr.value,
        });
      }
    }

    if (valid && entries.length > 0 && off <= endLimit) {
      return { localeCode: localeStr.value.trim(), entries };
    }
  }
  return null;
}

export function extractStructuredUnityLocalizationObjects(
  buf: Buffer,
  parsed: ParsedUnityAssetsFile,
  scriptNamesByPid?: Map<string, string>,
): { entries: UnityStructuredMonoEntry[]; handledPathIds: Set<string> } {
  const entries: UnityStructuredMonoEntry[] = [];
  const handledPathIds = new Set<string>();
  const stringTables: Array<{ pathId: string; localeCode: string; entries: UnityStructuredMonoEntry[] }> = [];

  for (const obj of parsed.objects) {
    if (obj.classId !== 114 && obj.classId >= 0) continue;
    if (obj.byteSize < 64) continue;

    const abs = parsed.dataOffset + obj.byteStart;
    if (abs + obj.byteSize > buf.length) continue;

    const scriptPathId = obj.byteSize >= 28 ? buf.readBigInt64LE(abs + 20).toString() : '';
    const scriptName = scriptNamesByPid?.get(scriptPathId) ?? '';
    const isLikelyI2 = /LanguageSource/i.test(scriptName);
    const isLikelyStringTable = /^StringTable$/i.test(scriptName);

    // Kiểm tra nhanh tên đối tượng ở offset +28 để tránh thử parse mọi MonoBehaviour nhỏ không liên quan
    const headName = readUnityStringAt(buf, abs + 28, abs + obj.byteSize, 256);
    const nameLooksLikeI2 = Boolean(headName && /i2languages|languagesource/i.test(headName.value));

    if (isLikelyI2 || nameLooksLikeI2 || obj.byteSize >= 4096) {
      const i2Entries = tryParseI2LanguageSourceObject(buf, abs, obj.byteSize, obj.pathId);
      if (i2Entries && i2Entries.length > 0) {
        entries.push(...i2Entries);
        handledPathIds.add(obj.pathId);
        continue;
      }
    }

    if (isLikelyStringTable || (headName && /table|string|local/i.test(headName.value))) {
      const stRes = tryParseUnityStringTableObject(buf, abs, obj.byteSize, obj.pathId);
      if (stRes && stRes.entries.length > 0) {
        stringTables.push({ pathId: obj.pathId, ...stRes });
        handledPathIds.add(obj.pathId);
      }
    }
  }

  if (stringTables.length > 0) {
    const hasEnTable = stringTables.some((t) => /^en(?:$|[-_])/i.test(t.localeCode));
    for (const table of stringTables) {
      if (hasEnTable && !/^en(?:$|[-_])/i.test(table.localeCode)) {
        continue;
      }
      entries.push(...table.entries);
    }
  }

  return { entries, handledPathIds };
}

const UNITY_NOISE_SCRIPT_RE =
  /(?:^|\.)(?:InputActionAsset|UniversalRenderPipeline.*|HDRenderPipeline.*|TMP_SpriteAsset|TMP_StyleSheet|TMP_FontAsset|DebugUIHandler.*|VolumeProfile|PostProcess.*|AudioMixer.*|ShaderVariantCollection|NavMeshData|TerrainData)$/i;

export function scanUnityMonoBehaviourStrings(
  buf: Buffer,
  parsed: ParsedUnityAssetsFile,
  scriptNamesByPid?: Map<string, string>,
  skipPathIds?: Set<string>,
): UnityMonoStringEntry[] {
  const results: UnityMonoStringEntry[] = [];

  for (const obj of parsed.objects) {
    if (obj.classId !== 114 && obj.classId >= 0) continue;
    if (skipPathIds?.has(obj.pathId)) continue;
    if (obj.byteSize < 40 || obj.byteSize > 4 * 1024 * 1024) continue;

    const abs = parsed.dataOffset + obj.byteStart;
    if (abs + obj.byteSize > buf.length) continue;

    const scriptPathId = obj.byteSize >= 28 ? buf.readBigInt64LE(abs + 20).toString() : '';
    const scriptName = scriptNamesByPid?.get(scriptPathId) ?? '';
    if (scriptName && UNITY_NOISE_SCRIPT_RE.test(scriptName)) continue;
    const objSlice = buf.subarray(abs, abs + obj.byteSize);

    // Dừng trước khối UnityEvent / AssemblyQualifiedName để tuyệt đối không đụng tên hàm OnClick
    const unityEventPos = objSlice.indexOf('UnityEngine.Events.UnityEvent');
    const unityObjPos = objSlice.indexOf('UnityEngine.Object');
    const cutoff = Math.min(
      unityEventPos >= 0 ? unityEventPos : obj.byteSize,
      unityObjPos >= 0 ? unityObjPos : obj.byteSize,
    );

    for (let rel = 28; rel + 8 <= cutoff; rel += 4) {
      const len = buf.readInt32LE(abs + rel);
      if (len < 2 || len > 512) continue;

      const endRel = rel + 4 + pad4(len);
      if (endRel > cutoff) continue;

      let zeroPadOk = true;
      for (let p = rel + 4 + len; p < endRel; p += 1) {
        if (buf[abs + p] !== 0) {
          zeroPadOk = false;
          break;
        }
      }
      if (!zeroPadOk) continue;

      const rawBytes = buf.subarray(abs + rel + 4, abs + rel + 4 + len);
      let hasControlChar = false;
      for (let i = 0; i < rawBytes.length; i += 1) {
        const b = rawBytes[i];
        if (b < 32 && b !== 9 && b !== 10 && b !== 13) {
          hasControlChar = true;
          break;
        }
      }
      if (hasControlChar) continue;

      const text = rawBytes.toString('utf8');
      if (text.includes('\uFFFD')) continue;

      const trimmed = text.trim();
      if (trimmed.length < 2 || !/[A-Za-z\u00C0-\u1EF9]/.test(trimmed)) continue;
      if (
        /UnityEngine\.|Assembly-CSharp|Version=0\.0\.0\.0|PublicKeyToken=|mscorlib|\.dll|\.shader|\.prefab|\.mat|\.png|\.wav|\.wem|\.bnk|\.ogg|\.mp3|http:\/\/|https:\/\//i.test(
          trimmed,
        )
      ) {
        continue;
      }

      if (/^(?:true|false|null|undefined|nan|sfx|bgm|vo)$/i.test(trimmed)) {
        continue;
      }

      if (
        !trimmed.includes(' ') &&
        (/^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/.test(trimmed) ||
          /^[{(]?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[)}]?$/i.test(trimmed) ||
          /^[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+$/.test(trimmed))
      ) {
        continue;
      }

      // Bỏ qua các định danh hàm/biến viết liền dạng CamelCase hoặc PascalCase
      if (!trimmed.includes(' ') && /^[a-zA-Z]+([A-Z][a-z0-9]+)+$/.test(trimmed)) {
        continue;
      }

      const isUiScript =
        /Text|Label|TMP|Title|Dialog|Caption|Button|Prompt|Hint|Message|Quest|Menu|Tooltip/i.test(
          scriptName,
        );
      if (!isUiScript && !trimmed.includes(' ')) {
        continue;
      }

      results.push({
        pathId: obj.pathId,
        relOffset: rel,
        oldLen: len,
        scriptName,
        text,
      });

      rel = endRel - 4;
    }
  }

  return results;
}

export function patchUnityAssetsBuffer(
  sourceBuf: Buffer,
  replacementsByPathId: Map<string, string>,
  monoFieldEditsByPathId?: Map<string, MonoFieldEdit[]>,
): { buffer: Buffer; patchedCount: number } {
  const parsed = parseUnityAssetsFile(sourceBuf);
  if (!parsed || (replacementsByPathId.size === 0 && !monoFieldEditsByPathId?.size)) {
    return { buffer: sourceBuf, patchedCount: 0 };
  }

  const out = Buffer.from(sourceBuf);
  const overflowObjectBuffers = new Map<string, Buffer>();
  let patchedCount = 0;

  for (const asset of parsed.textAssets) {
    const newText = replacementsByPathId.get(asset.pathId) ?? replacementsByPathId.get(asset.name);
    if (newText === undefined) continue;

    let newBytes = Buffer.from(newText, 'utf8');
    const trimmed = newText.trimStart();
    const isJson = trimmed.startsWith('{') || trimmed.startsWith('[');

    if (isJson && newBytes.length < asset.scriptLen) {
      const padded = Buffer.alloc(asset.scriptLen, 0x20);
      newBytes.copy(padded);
      newBytes = padded;
    }

    const oldAlignedScriptSize = pad4(asset.scriptLen);
    if (newBytes.length <= oldAlignedScriptSize) {
      out.writeUInt32LE(newBytes.length, asset.scriptLenOff);
      out.fill(0, asset.scriptLenOff + 4, asset.scriptLenOff + 4 + oldAlignedScriptSize);
      newBytes.copy(out, asset.scriptLenOff + 4);
      const newByteSize = 4 + pad4(asset.nameLen) + 4 + pad4(newBytes.length);
      out.writeUInt32LE(newByteSize, asset.objectInfo.byteSizeOff);
      patchedCount += 1;
    } else {
      const nameBlockLen = 4 + pad4(asset.nameLen);
      const scriptBlockLen = 4 + pad4(newBytes.length);
      const fullObj = Buffer.alloc(nameBlockLen + scriptBlockLen, 0);
      out.copy(fullObj, 0, asset.absStart, asset.absStart + nameBlockLen);
      fullObj.writeUInt32LE(newBytes.length, nameBlockLen);
      newBytes.copy(fullObj, nameBlockLen + 4);
      overflowObjectBuffers.set(asset.pathId, fullObj);
      patchedCount += 1;
    }
  }

  if (monoFieldEditsByPathId && monoFieldEditsByPathId.size > 0) {
    const objByPathId = new Map(parsed.objects.map((o) => [o.pathId, o]));

    for (const [pathId, edits] of monoFieldEditsByPathId.entries()) {
      const obj = objByPathId.get(pathId);
      if (!obj || edits.length === 0) continue;

      const absStart = parsed.dataOffset + obj.byteStart;
      if (absStart + obj.byteSize > out.length) continue;

      let objBuf: Buffer = Buffer.from(out.subarray(absStart, absStart + obj.byteSize));
      const sortedEdits = [...edits].sort((a, b) => b.relOffset - a.relOffset);
      let appliedAny = false;

      for (const edit of sortedEdits) {
        if (edit.relOffset < 28 || edit.relOffset + 4 > objBuf.length) continue;
        const actualOldLen = objBuf.readInt32LE(edit.relOffset);
        if (actualOldLen !== edit.oldLen) continue;

        const oldSlotLen = 4 + pad4(edit.oldLen);
        if (edit.relOffset + oldSlotLen > objBuf.length) continue;

        const newBytes = Buffer.from(edit.newText, 'utf8');
        const newSlot = Buffer.alloc(4 + pad4(newBytes.length), 0);
        newSlot.writeUInt32LE(newBytes.length, 0);
        newBytes.copy(newSlot, 4);

        objBuf = Buffer.concat([
          objBuf.subarray(0, edit.relOffset),
          newSlot,
          objBuf.subarray(edit.relOffset + oldSlotLen),
        ]);
        appliedAny = true;
      }

      if (!appliedAny) continue;

      if (objBuf.length <= obj.byteSize) {
        out.fill(0, absStart, absStart + obj.byteSize);
        objBuf.copy(out, absStart);
        out.writeUInt32LE(objBuf.length, obj.byteSizeOff);
        patchedCount += 1;
      } else {
        overflowObjectBuffers.set(pathId, objBuf);
        patchedCount += 1;
      }
    }
  }

  if (overflowObjectBuffers.size === 0) {
    return { buffer: out, patchedCount };
  }

  // Dựng lại vùng dữ liệu sau dataOffset khi có đối tượng phình to hơn kích thước gốc
  const sortedObjects = [...parsed.objects].sort((a, b) => a.byteStart - b.byteStart);
  const chunks: Buffer[] = [out.subarray(0, parsed.dataOffset)];
  let currentRelOffset = 0;

  for (const obj of sortedObjects) {
    const alignedRel = pad8(currentRelOffset);
    if (alignedRel > currentRelOffset) {
      chunks.push(Buffer.alloc(alignedRel - currentRelOffset, 0));
      currentRelOffset = alignedRel;
    }

    const customObjBuf = overflowObjectBuffers.get(obj.pathId);
    const objBytes =
      customObjBuf ?? out.subarray(parsed.dataOffset + obj.byteStart, parsed.dataOffset + obj.byteStart + obj.byteSize);

    const headerBuf = chunks[0];
    if (parsed.version >= 22) {
      headerBuf.writeBigUInt64LE(BigInt(currentRelOffset), obj.byteStartOff);
    } else {
      headerBuf.writeUInt32LE(currentRelOffset, obj.byteStartOff);
    }
    headerBuf.writeUInt32LE(objBytes.length, obj.byteSizeOff);

    chunks.push(objBytes);
    currentRelOffset += objBytes.length;
  }

  const rebuilt = Buffer.concat(chunks);
  if (parsed.version >= 22) {
    rebuilt.writeBigUInt64BE(BigInt(rebuilt.length), parsed.fileSizeOffset);
  } else {
    rebuilt.writeUInt32BE(rebuilt.length, parsed.fileSizeOffset);
  }

  return { buffer: rebuilt, patchedCount };
}
