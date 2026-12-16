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

export function scanUnityMonoBehaviourStrings(
  buf: Buffer,
  parsed: ParsedUnityAssetsFile,
  scriptNamesByPid?: Map<string, string>,
): UnityMonoStringEntry[] {
  const results: UnityMonoStringEntry[] = [];

  for (const obj of parsed.objects) {
    if (obj.classId !== 114 && obj.classId >= 0) continue;
    if (obj.byteSize < 40 || obj.byteSize > 65536) continue;

    const abs = parsed.dataOffset + obj.byteStart;
    if (abs + obj.byteSize > buf.length) continue;

    const scriptPathId = obj.byteSize >= 28 ? buf.readBigInt64LE(abs + 20).toString() : '';
    const scriptName = scriptNamesByPid?.get(scriptPathId) ?? '';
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
