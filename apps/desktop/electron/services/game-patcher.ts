import { app } from 'electron';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { scanAntiCheat } from './anti-cheat';
import {
  extractElectronAsarEntry,
  extractGodotPckEntry,
  extractUnityFsSerializedBlobs,
  patchElectronAsarEntries,
  patchGodotPckEntries,
  patchGodotSceneStrings,
  patchSubtitleContent,
  patchUnityFsBundle,
  readElectronAsarIndex,
  readGodotPckIndex,
} from './archive-parsers';
import { backupExactFiles, createGameBackup } from './game-backup';
import { parseDelimitedRows } from './game-extraction';
import {
  inferFontStyleHint,
  inspectFontBuffer,
  resolveBestVietnameseFontFile,
} from './font-inspector';
import { renderTranslatedTextOnImage } from './image-ocr';
import { extendConstruct3SpriteFonts } from './spritefont-patcher';
import { parseUnityAssetsFile, patchUnityAssetsBuffer } from './unity-assets';
import type { MonoFieldEdit } from './unity-assets';
import {
  applyTranslationToUnityEntryValues,
  detectUnrealLanguageUiPlan,
  findUnrealSavedUserSettingsPaths,
  patchUnityLanguagesDatabase,
  selectConstructC2ArrayTargetLang,
} from './language-ui';
import {
  buildEmptyUnrealUtocBuffer,
  buildLocresV2Buffer,
  buildUncompressedUnrealPakBuffer,
  detectUnrealIoStoreInfo,
  extractUnrealPakEntryData,
  findUnrealContentBaseDir,
  mergeUnrealIniConfig,
  parseLocmetaCultures,
  patchLocmetaBuffer,
  patchLocresBuffer,
  readUnrealPakIndex,
} from './unreal-assets';
import { patchZipEntries, readZipMatchedEntries } from './zip-archive';

export type PackEntryInput = {
  id: string;
  file: string;
  context: string;
  source: string;
  target: string;
};

export type BuildPackageInput = {
  projectId: string;
  projectName: string;
  gameName: string;
  gamePath: string;
  engine: string;
  platform: string;
  version: string;
  releaseNotes: string;
  preferSafeMod: boolean;
  addAndSelectVietnamese?: boolean;
  showCreditsBanner?: boolean;
  appendTitleCredit?: boolean;
  creditsText?: string;
  useDirectXOverlay?: boolean;
  overlayProxyName?: 'version.dll' | 'dxgi.dll';
  overlaySplashSeconds?: number;
  projectsDir: string;
  fontName: string;
  fontFilePath?: string;
  entries: PackEntryInput[];
};

export type OverlayDllStatus = {
  available: boolean;
  dllPath: string | null;
  expectedPath: string;
};

export type BuiltPackageResult = {
  packageId: string;
  packageName: string;
  packageDir: string;
  filesWritten: string[];
  translatedCount: number;
  builtAt: string;
  containsProxyDll?: boolean;
};

export type InstallPackageResult = {
  installedFiles: string[];
  backupFolderPath?: string;
  message: string;
};

export type PackageManifest = {
  packageId: string;
  packageName: string;
  projectId: string;
  projectName: string;
  gameName: string;
  engine: string;
  platform: string;
  version: string;
  preferSafeMod: boolean;
  fontFileName: string | null;
  translatedCount: number;
  builtAt: string;
  releaseNotes: string;
  files: Array<{ packageRelative: string; gameRelative: string; mode: 'add' | 'replace' }>;
  unrealPostInstall?: {
    projectNames: string[];
    targetCulture: string;
  };
};

type InstallReceipt = {
  installedAt: string;
  packageId: string;
  packageName: string;
  backupFolderPath?: string;
  installedFiles: Array<{ gameRelative: string; mode: 'add' | 'replace' }>;
  savedIniBackups?: Array<{ path: string; originalContent: string }>;
};

export function resolveProjectsRoot(projectsDir: string): string {
  const trimmed = projectsDir.trim();
  if (trimmed && isAbsolute(trimmed)) {
    return trimmed;
  }
  if (
    trimmed.toLowerCase().startsWith('documents\\') ||
    trimmed.toLowerCase().startsWith('documents/')
  ) {
    const rest = trimmed.slice('documents/'.length);
    return join(app.getPath('documents'), rest);
  }
  return join(app.getPath('documents'), 'HOKAVH', 'Projects');
}

export function getOverlayDllStatus(): OverlayDllStatus {
  const appPath = app.getAppPath();
  const candidates = [
    join(appPath, '..', '..', 'resources', 'overlay', 'hokavh_overlay.dll'),
    join(appPath, 'resources', 'overlay', 'hokavh_overlay.dll'),
    join(process.cwd(), '..', '..', 'resources', 'overlay', 'hokavh_overlay.dll'),
    join(process.cwd(), 'resources', 'overlay', 'hokavh_overlay.dll'),
    ...(process.resourcesPath
      ? [join(process.resourcesPath, 'overlay', 'hokavh_overlay.dll')]
      : []),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return {
        available: true,
        dllPath: candidate,
        expectedPath: candidates[0],
      };
    }
  }

  return {
    available: false,
    dllPath: null,
    expectedPath: candidates[0],
  };
}

function isSafeMainTitleCreditTarget(entry: PackEntryInput): boolean {
  const ctx = entry.context.toLowerCase();
  const src = entry.source.trim();
  if (
    /\b(setting|settings|option|options|audio|sound|music|video|graphic|graphics|display|control|controls|keybind|language|locale|volume|hud|popup|dialog|dialogue|subtitle|tooltip|button|btn|tab|label|panel|chapter|quest|item|skill)\b/i.test(
      ctx,
    )
  ) {
    return false;
  }
  return (
    /(?:^|\b)(?:gametitle|main_?title|press_?any_?key|menu chính)(?:$|\b)/i.test(ctx) ||
    /^(?:press any key|click to start|tap to start|press start)\b/i.test(src)
  );
}

function appendCreditIfTitleEntry(
  entry: PackEntryInput,
  creditText: string,
): string {
  if (!isSafeMainTitleCreditTarget(entry)) return entry.target;
  if (entry.target.includes(creditText)) return entry.target;
  return `${entry.target} · ${creditText}`;
}

function escapeRenPyString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
}

function escapePoString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
}

function patchRpgEventCommands(
  list: Array<{ code?: number; parameters?: unknown[] }> | undefined,
  transBySource: Map<string, string>,
): void {
  for (const cmd of list ?? []) {
    if ((cmd.code === 401 || cmd.code === 405) && typeof cmd.parameters?.[0] === 'string') {
      const tr = transBySource.get(cmd.parameters[0]);
      if (tr) cmd.parameters[0] = tr;
    } else if (cmd.code === 102 && Array.isArray(cmd.parameters?.[0])) {
      cmd.parameters[0] = cmd.parameters[0].map((choice) =>
        typeof choice === 'string' && transBySource.has(choice)
          ? (transBySource.get(choice) ?? choice)
          : choice,
      );
    }
  }
}

function serializeDelimitedRows(rows: string[][], delimiter = ','): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          if (
            (delimiter === ',' && /[",\r\n]/.test(cell)) ||
            (delimiter === '\t' && /[\t"\r\n]/.test(cell)) ||
            ((delimiter === ';' || delimiter === '|') && (cell.includes(delimiter) || /[",\r\n]/.test(cell)))
          ) {
            return `"${cell.replace(/"/g, '""')}"`;
          }
          return cell;
        })
        .join(delimiter),
    )
    .join('\r\n');
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlAttr(value: string): string {
  return escapeXmlText(value).replace(/"/g, '&quot;');
}

function escapeQuotedValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

function patchPlainParagraphs(
  rawText: string,
  entries: PackEntryInput[],
): { text: string; updated: boolean } {
  const byLineIdx = new Map<number, string>();
  const byParaIdx = new Map<number, string>();
  for (const item of entries) {
    const lineMatch = item.context.match(/^(?:LINE|Custom)\[(\d+)\]$/);
    if (lineMatch?.[1]) {
      byLineIdx.set(Number.parseInt(lineMatch[1], 10), item.target);
    }
    const paraMatch = item.context.match(/^TXT\[(\d+)\]$/);
    if (paraMatch?.[1]) {
      byParaIdx.set(Number.parseInt(paraMatch[1], 10), item.target);
    }
  }

  if (byLineIdx.size > 0) {
    const lines = rawText.split(/\r?\n/);
    let updated = false;
    const nextLines = lines.map((line, idx) => {
      const rep = byLineIdx.get(idx);
      if (rep !== undefined && rep.trim()) {
        updated = true;
        return rep;
      }
      return line;
    });
    return { text: nextLines.join('\r\n'), updated };
  }

  if (byParaIdx.size === 0) return { text: rawText, updated: false };

  const parts = rawText.split(/(\r?\n\r?\n+)/);
  let updated = false;
  let paraIdx = 0;
  const outParts = parts.map((segment, i) => {
    if (i % 2 === 1) return segment; // giữ nguyên dòng trống phân cách
    const replacement = byParaIdx.get(paraIdx);
    paraIdx += 1;
    if (replacement !== undefined && replacement.trim()) {
      updated = true;
      return replacement;
    }
    return segment;
  });
  return { text: outParts.join(''), updated };
}

function patchXmlTextContent(rawXml: string, entries: PackEntryInput[]): { text: string; updated: boolean } {
  const byIdx = new Map<number, string>();
  const byCdataIdx = new Map<number, string>();
  const byAttrIdx = new Map<number, string>();
  const byXliffIdx = new Map<number, string>();
  const byResxKey = new Map<string, string>();

  for (const item of entries) {
    const mXml = item.context.match(/^XML\[(\d+)\]$/);
    if (mXml?.[1]) byIdx.set(Number.parseInt(mXml[1], 10), item.target);
    const mCdata = item.context.match(/^XML_CDATA\[(\d+)\]$/);
    if (mCdata?.[1]) byCdataIdx.set(Number.parseInt(mCdata[1], 10), item.target);
    const mAttr = item.context.match(/^XML_ATTR\[(\d+)\]$/);
    if (mAttr?.[1]) byAttrIdx.set(Number.parseInt(mAttr[1], 10), item.target);
    const mXliff = item.context.match(/^XLIFF\[(\d+)\]$/);
    if (mXliff?.[1]) byXliffIdx.set(Number.parseInt(mXliff[1], 10), item.target);
    const mResx = item.context.match(/^RESX\[(.*)\]$/);
    if (mResx?.[1]) byResxKey.set(mResx[1], item.target);
  }

  let out = rawXml;
  let updated = false;

  if (byXliffIdx.size > 0) {
    let idx = 0;
    out = out.replace(/(<source\b[^>]*>)([\s\S]*?)(<\/source>)/gi, (full, openTag: string, _body: string, closeTag: string) => {
      const tr = byXliffIdx.get(idx);
      idx += 1;
      if (tr !== undefined && tr.trim()) {
        updated = true;
        return `${openTag}${escapeXmlText(tr)}${closeTag}`;
      }
      return full;
    });
  }

  if (byResxKey.size > 0) {
    out = out.replace(
      /(<data\s+[^>]*name="([^"]+)"[^>]*>[\s\S]*?<value>)([\s\S]*?)(<\/value>[\s\S]*?<\/data>)/gi,
      (full, prefix: string, key: string, _val: string, suffix: string) => {
        const tr = byResxKey.get(key);
        if (tr !== undefined && tr.trim()) {
          updated = true;
          return `${prefix}${escapeXmlText(tr)}${suffix}`;
        }
        return full;
      },
    );
  }

  if (byCdataIdx.size > 0) {
    let idx = 0;
    out = out.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (full) => {
      const tr = byCdataIdx.get(idx);
      idx += 1;
      if (tr !== undefined && tr.trim()) {
        updated = true;
        return `<![CDATA[${tr}]]>`;
      }
      return full;
    });
  }

  if (byIdx.size > 0) {
    let idx = 0;
    out = out.replace(/>([^<>]+)</g, (full, inner: string) => {
      const raw = inner.trim();
      if (!raw || raw.startsWith('![')) {
        idx += 1;
        return full;
      }
      const tr = byIdx.get(idx);
      idx += 1;
      if (tr !== undefined && tr.trim()) {
        updated = true;
        return `>${escapeXmlText(tr)}<`;
      }
      return full;
    });
  }

  if (byAttrIdx.size > 0) {
    let idx = 0;
    out = out.replace(
      /\b(text|title|label|description|caption|message|hint|tooltip|dialogue|value)="([^"\r\n]{2,1000})"/gi,
      (full, attrName: string) => {
        const tr = byAttrIdx.get(idx);
        idx += 1;
        if (tr !== undefined && tr.trim()) {
          updated = true;
          return `${attrName}="${escapeXmlAttr(tr)}"`;
        }
        return full;
      },
    );
  }

  return { text: out, updated };
}

function patchYamlTextContent(rawYaml: string, entries: PackEntryInput[]): { text: string; updated: boolean } {
  const byLine = new Map<number, string>();
  const byListLine = new Map<number, string>();
  for (const item of entries) {
    const m = item.context.match(/^YAML\[(\d+)\]$/);
    if (m?.[1]) byLine.set(Number.parseInt(m[1], 10), item.target);
    const ml = item.context.match(/^YAML_LIST\[(\d+)\]$/);
    if (ml?.[1]) byListLine.set(Number.parseInt(ml[1], 10), item.target);
  }
  if (byLine.size === 0 && byListLine.size === 0) return { text: rawYaml, updated: false };

  const lines = rawYaml.split(/\r?\n/);
  let updated = false;
  const nextLines = lines.map((line, idx) => {
    const trKv = byLine.get(idx);
    if (trKv !== undefined && trKv.trim()) {
      const m = line.match(/^(\s*(?:[A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*:\s*)(.*)$/);
      if (m) {
        updated = true;
        return `${m[1]}"${escapeQuotedValue(trKv)}"`;
      }
    }
    const trList = byListLine.get(idx);
    if (trList !== undefined && trList.trim()) {
      const m = line.match(/^(\s*-\s+)(.+)$/);
      if (m) {
        updated = true;
        return `${m[1]}"${escapeQuotedValue(trList)}"`;
      }
    }
    return line;
  });
  return { text: nextLines.join('\r\n'), updated };
}

function patchKeyValueOrStringsContent(
  rawText: string,
  entries: PackEntryInput[],
): { text: string; updated: boolean } {
  const kvByLine = new Map<number, string>();
  const stringsByLine = new Map<number, string>();
  const vdfByLine = new Map<number, string>();
  for (const item of entries) {
    const mkv = item.context.match(/^KV\[(\d+)\]$/);
    if (mkv?.[1]) kvByLine.set(Number.parseInt(mkv[1], 10), item.target);
    const mstr = item.context.match(/^STRINGS\[(\d+)\]$/);
    if (mstr?.[1]) stringsByLine.set(Number.parseInt(mstr[1], 10), item.target);
    const mvdf = item.context.match(/^VDF\[(\d+)\]$/);
    if (mvdf?.[1]) vdfByLine.set(Number.parseInt(mvdf[1], 10), item.target);
  }
  if (kvByLine.size === 0 && stringsByLine.size === 0 && vdfByLine.size === 0) {
    return { text: rawText, updated: false };
  }

  const lines = rawText.split(/\r?\n/);
  let updated = false;
  for (const [idx, tr] of kvByLine.entries()) {
    const line = lines[idx];
    if (!line || !tr.trim()) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const prefix = line.slice(0, eqIdx + 1);
    const rhs = line.slice(eqIdx + 1).trim();
    const isQuoted = (rhs.startsWith('"') && rhs.endsWith('"')) || (rhs.startsWith("'") && rhs.endsWith("'"));
    lines[idx] = `${prefix} ${isQuoted ? `"${escapeQuotedValue(tr)}"` : tr}`;
    updated = true;
  }
  for (const [idx, tr] of stringsByLine.entries()) {
    const line = lines[idx];
    if (!line || !tr.trim()) continue;
    const m = line.match(/^(\s*"(?:\\.|[^"\\])+"\s*=\s*)"((?:\\.|[^"\\])*)"(\s*;?.*)$/);
    if (m) {
      lines[idx] = `${m[1]}"${escapeQuotedValue(tr)}"${m[3]}`;
      updated = true;
    }
  }
  for (const [idx, tr] of vdfByLine.entries()) {
    const line = lines[idx];
    if (!line || !tr.trim()) continue;
    const m = line.match(/^(\s*"(?:\\.|[^"\\])+"\s+)"((?:\\.|[^"\\])+)"(.*)$/);
    if (m) {
      lines[idx] = `${m[1]}"${escapeQuotedValue(tr)}"${m[3]}`;
      updated = true;
    }
  }
  return { text: lines.join('\r\n'), updated };
}

function patchPoContent(content: string, transBySource: Map<string, string>): { text: string; updated: boolean } {
  const unescapePo = (v: string) => v.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  let updated = false;
  const blocks = content.split(/(\r?\n\r?\n+)/);

  const patchedBlocks = blocks.map((block) => {
    if (!block.trim() || /^\r?\n/.test(block)) return block;
    const lines = block.split(/\r?\n/);
    let mode: 'id' | 'str' | null = null;
    let idBuf = '';
    let msgstrLineIdx = -1;
    let msgstrEndIdx = -1;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (line.startsWith('msgid ')) {
        mode = 'id';
        const m = line.match(/^msgid\s+"((?:\\.|[^"\\])*)"$/);
        if (m?.[1] !== undefined) idBuf += unescapePo(m[1]);
      } else if (line.startsWith('msgstr ')) {
        mode = 'str';
        msgstrLineIdx = i;
        msgstrEndIdx = i;
      } else if (line.startsWith('"') && mode) {
        const m = line.match(/^"((?:\\.|[^"\\])*)"$/);
        if (mode === 'id' && m?.[1] !== undefined) {
          idBuf += unescapePo(m[1]);
        } else if (mode === 'str') {
          msgstrEndIdx = i;
        }
      }
    }

    const translated = transBySource.get(idBuf);
    if (translated && msgstrLineIdx >= 0) {
      updated = true;
      const before = lines.slice(0, msgstrLineIdx);
      const after = lines.slice(msgstrEndIdx + 1);
      return [...before, `msgstr "${escapePoString(translated)}"`, ...after].join('\n');
    }
    return block;
  });

  return { text: patchedBlocks.join(''), updated };
}

function patchLuaTextContent(rawText: string, entries: PackEntryInput[]): { text: string; updated: boolean } {
  const byKvLine = new Map<number, string>();
  const byArrLine = new Map<number, string>();
  for (const item of entries) {
    const mk = item.context.match(/^LUA\[(\d+)\]$/);
    if (mk?.[1]) byKvLine.set(Number.parseInt(mk[1], 10), item.target);
    const ma = item.context.match(/^LUA_ARR\[(\d+)\]$/);
    if (ma?.[1]) byArrLine.set(Number.parseInt(ma[1], 10), item.target);
  }
  if (byKvLine.size === 0 && byArrLine.size === 0) return { text: rawText, updated: false };

  const lines = rawText.split(/\r?\n/);
  let updated = false;
  const nextLines = lines.map((line, idx) => {
    const trKv = byKvLine.get(idx);
    if (trKv !== undefined && trKv.trim()) {
      const dq = line.match(/^(\s*(?:\[\s*["'][^"']+["']\s*\]|[A-Za-z0-9_.-]+)\s*=\s*)"((?:\\.|[^"\\])+)"(.*)$/);
      if (dq) {
        updated = true;
        return `${dq[1]}"${escapeQuotedValue(trKv)}"${dq[3]}`;
      }
      const sq = line.match(/^(\s*(?:\[\s*["'][^"']+["']\s*\]|[A-Za-z0-9_.-]+)\s*=\s*)'((?:\\.|[^'\\])+)'(.*)$/);
      if (sq) {
        updated = true;
        return `${sq[1]}"${escapeQuotedValue(trKv)}"${sq[3]}`;
      }
      const lq = line.match(/^(\s*(?:\[\s*["'][^"']+["']\s*\]|[A-Za-z0-9_.-]+)\s*=\s*)\[\[([\s\S]+?)\]\](.*)$/);
      if (lq) {
        updated = true;
        return `${lq[1]}[[${trKv}]]${lq[3]}`;
      }
    }
    const trArr = byArrLine.get(idx);
    if (trArr !== undefined && trArr.trim()) {
      const am = line.match(/^(\s*)"((?:\\.|[^"\\]){3,1000})"(\s*,?.*)$/);
      if (am) {
        updated = true;
        return `${am[1]}"${escapeQuotedValue(trArr)}"${am[3]}`;
      }
    }
    return line;
  });
  return { text: nextLines.join('\r\n'), updated };
}

function patchJsLocaleContent(rawText: string, entries: PackEntryInput[]): { text: string; updated: boolean } {
  const byLine = new Map<number, string>();
  for (const item of entries) {
    const m = item.context.match(/^JS\[(\d+)\]$/);
    if (m?.[1]) byLine.set(Number.parseInt(m[1], 10), item.target);
  }
  if (byLine.size === 0) return { text: rawText, updated: false };

  const lines = rawText.split(/\r?\n/);
  let updated = false;
  const nextLines = lines.map((line, idx) => {
    const tr = byLine.get(idx);
    if (tr === undefined || !tr.trim()) return line;
    const dq = line.match(/^(\s*(?:["'][^"']+["']|[A-Za-z0-9_$-]+)\s*:\s*)"((?:\\.|[^"\\])+)"(\s*,?.*)$/);
    if (dq) {
      updated = true;
      return `${dq[1]}"${escapeQuotedValue(tr)}"${dq[3]}`;
    }
    const sq = line.match(/^(\s*(?:["'][^"']+["']|[A-Za-z0-9_$-]+)\s*:\s*)'((?:\\.|[^'\\])+)'(\s*,?.*)$/);
    if (sq) {
      updated = true;
      return `${sq[1]}"${escapeQuotedValue(tr)}"${sq[3]}`;
    }
    return line;
  });
  return { text: nextLines.join('\r\n'), updated };
}

function patchHtmlTwineContent(rawText: string, entries: PackEntryInput[]): { text: string; updated: boolean } {
  const byTwineIdx = new Map<number, string>();
  for (const item of entries) {
    const m = item.context.match(/^TWINE\[(\d+)\]$/);
    if (m?.[1]) byTwineIdx.set(Number.parseInt(m[1], 10), item.target);
  }
  if (byTwineIdx.size > 0) {
    let twIdx = 0;
    let updated = false;
    const nextHtml = rawText.replace(
      /(<tw-passagedata\b[^>]*>)([\s\S]*?)(<\/tw-passagedata>)/gi,
      (full, openTag: string, body: string, closeTag: string) => {
        const lines = body.split(/\r?\n/);
        let changedHere = false;
        const outLines = lines.map((line) => {
          const clean = line.trim();
          if (!clean || (clean.startsWith('<<') && clean.endsWith('>>'))) return line;
          const rep = byTwineIdx.get(twIdx);
          twIdx += 1;
          if (rep !== undefined && rep.trim()) {
            changedHere = true;
            updated = true;
            return escapeXmlText(rep);
          }
          return line;
        });
        return changedHere ? `${openTag}${outLines.join('\n')}${closeTag}` : full;
      },
    );
    if (updated) return { text: nextHtml, updated: true };
  }
  return patchXmlTextContent(rawText, entries);
}

function patchMarkdownContent(rawText: string, entries: PackEntryInput[]): { text: string; updated: boolean } {
  const byMdIdx = new Map<number, string>();
  for (const item of entries) {
    const m = item.context.match(/^MD\[(\d+)\]$/);
    if (m?.[1]) byMdIdx.set(Number.parseInt(m[1], 10), item.target);
  }
  if (byMdIdx.size === 0) return { text: rawText, updated: false };

  const parts = rawText.split(/(\r?\n\r?\n+)/);
  let updated = false;
  let mdIdx = 0;
  const outParts = parts.map((seg, i) => {
    if (i % 2 === 1) return seg;
    const rep = byMdIdx.get(mdIdx);
    mdIdx += 1;
    if (rep !== undefined && rep.trim()) {
      const headingPrefix = seg.match(/^(#+\s+)/)?.[1] ?? '';
      updated = true;
      return `${headingPrefix}${rep}`;
    }
    return seg;
  });
  return { text: outParts.join(''), updated };
}

function patchStructuredOrScriptText(
  rawText: string,
  fileEntries: PackEntryInput[],
  lowerPath: string,
  options: { addAndSelectVietnamese: boolean; spriteFontCharset?: string; prettyJson?: boolean },
): { text: string; updated: boolean } | null {
  if (lowerPath.endsWith('.json') || lowerPath.endsWith('.arb')) {
    const parsed = JSON.parse(rawText) as unknown;
    if (
      patchJsonWithLanguagePolicy(parsed, fileEntries, {
        addAndSelectVietnamese: options.addAndSelectVietnamese,
        spriteFontCharset: options.spriteFontCharset,
        fileLower: lowerPath,
      })
    ) {
      return {
        text: options.prettyJson ? JSON.stringify(parsed, null, 2) : JSON.stringify(parsed),
        updated: true,
      };
    }
    return { text: rawText, updated: false };
  }
  if (lowerPath.endsWith('.po') || lowerPath.endsWith('.pot')) {
    return patchPoContent(rawText, new Map(fileEntries.map((e) => [e.source, e.target])));
  }
  if (lowerPath.endsWith('.csv')) {
    const prefix: 'CSV' | 'SSV' | 'PSV' = fileEntries.some((e) => /^SSV\[/.test(e.context))
      ? 'SSV'
      : fileEntries.some((e) => /^PSV\[/.test(e.context))
        ? 'PSV'
        : 'CSV';
    const delimiter: ',' | ';' | '|' = prefix === 'SSV' ? ';' : prefix === 'PSV' ? '|' : ',';
    return patchDelimitedTableText(rawText, fileEntries, delimiter, prefix);
  }
  if (lowerPath.endsWith('.tsv')) {
    return patchDelimitedTableText(rawText, fileEntries, '\t', 'TSV');
  }
  if (
    lowerPath.endsWith('.ini') ||
    lowerPath.endsWith('.cfg') ||
    lowerPath.endsWith('.properties') ||
    lowerPath.endsWith('.toml') ||
    lowerPath.endsWith('.strings') ||
    lowerPath.endsWith('.vdf')
  ) {
    return patchKeyValueOrStringsContent(rawText, fileEntries);
  }
  if (lowerPath.endsWith('.yaml') || lowerPath.endsWith('.yml')) {
    return patchYamlTextContent(rawText, fileEntries);
  }
  if (
    lowerPath.endsWith('.xml') ||
    lowerPath.endsWith('.xliff') ||
    lowerPath.endsWith('.xlf') ||
    lowerPath.endsWith('.resx')
  ) {
    return patchXmlTextContent(rawText, fileEntries);
  }
  if (lowerPath.endsWith('.lua')) {
    return patchLuaTextContent(rawText, fileEntries);
  }
  if (lowerPath.endsWith('.js') || lowerPath.endsWith('.mjs') || lowerPath.endsWith('.cjs')) {
    return patchJsLocaleContent(rawText, fileEntries);
  }
  if (lowerPath.endsWith('.html') || lowerPath.endsWith('.htm')) {
    return patchHtmlTwineContent(rawText, fileEntries);
  }
  if (lowerPath.endsWith('.md') || lowerPath.endsWith('.markdown')) {
    return patchMarkdownContent(rawText, fileEntries);
  }
  if (lowerPath.endsWith('.tscn') || lowerPath.endsWith('.tres')) {
    return patchGodotSceneStrings(rawText, new Map(fileEntries.map((e) => [e.source, e.target])));
  }
  if (lowerPath.endsWith('.srt') || lowerPath.endsWith('.vtt') || lowerPath.endsWith('.ass')) {
    const subFmt = lowerPath.endsWith('.ass') ? 'ass' : lowerPath.endsWith('.vtt') ? 'vtt' : 'srt';
    return patchSubtitleContent(rawText, subFmt, new Map(fileEntries.map((e) => [e.context, e.target])));
  }
  if (
    lowerPath.endsWith('.txt') ||
    lowerPath.endsWith('.lang') ||
    lowerPath.endsWith('.lng') ||
    lowerPath.endsWith('.loc') ||
    lowerPath.endsWith('.str') ||
    lowerPath.endsWith('.msg')
  ) {
    if (fileEntries.some((e) => /^(?:KV|STRINGS|VDF)\[/.test(e.context))) {
      return patchKeyValueOrStringsContent(rawText, fileEntries);
    }
    if (fileEntries.some((e) => /^YAML(?:_LIST)?\[/.test(e.context))) {
      return patchYamlTextContent(rawText, fileEntries);
    }
    if (fileEntries.some((e) => /^PSV\[/.test(e.context))) {
      return patchDelimitedTableText(rawText, fileEntries, '|', 'PSV');
    }
    if (fileEntries.some((e) => /^SSV\[/.test(e.context))) {
      return patchDelimitedTableText(rawText, fileEntries, ';', 'SSV');
    }
    if (fileEntries.some((e) => /^TSV\[/.test(e.context))) {
      return patchDelimitedTableText(rawText, fileEntries, '\t', 'TSV');
    }
    if (fileEntries.some((e) => /^CSV\[/.test(e.context))) {
      return patchDelimitedTableText(rawText, fileEntries, ',', 'CSV');
    }
    if (fileEntries.some((e) => /^XML/.test(e.context))) {
      return patchXmlTextContent(rawText, fileEntries);
    }
    return patchPlainParagraphs(rawText, fileEntries);
  }
  return null;
}

function fitTextToSpriteCharset(text: string, charset: string): string {
  const allowed = new Set(Array.from(charset));
  if (Array.from(text).every((ch) => allowed.has(ch))) {
    return text;
  }
  // Nếu bảng ký tự SpriteFont thiếu dấu thanh tiếng Việt (ví dụ ế, ệ), bỏ dấu toàn bộ để chữ đều đặn
  return text
    .replace(/[đĐ]/g, (m) => (m === 'đ' ? 'd' : 'D'))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

async function resolveVietnameseTtfBuffer(
  preferredFontPath?: string,
  preferredFontName?: string,
  styleHint?: 'pixel' | 'mono' | 'serif' | 'sans',
): Promise<{ path: string; buffer: Buffer } | null> {
  const resolved = await resolveBestVietnameseFontFile({
    preferredPath: preferredFontPath,
    preferredName: preferredFontName,
    styleHint,
  });
  if (resolved) {
    try {
      const buf = await readFile(resolved.filePath);
      if (buf.length > 0 && buf.length <= 16 * 1024 * 1024) {
        return { path: resolved.filePath, buffer: buf };
      }
    } catch {
      // Thử danh sách dự phòng bên dưới
    }
  }

  const candidates = [
    preferredFontPath?.trim() ?? '',
    'C:\\Windows\\Fonts\\tahoma.ttf',
    'C:\\Windows\\Fonts\\segoeui.ttf',
    'C:\\Windows\\Fonts\\arial.ttf',
  ].filter(Boolean);

  for (const fontPath of candidates) {
    try {
      if (!existsSync(fontPath)) continue;
      const st = await stat(fontPath);
      if (!st.isFile() || st.size === 0 || st.size > 16 * 1024 * 1024) continue;
      if (!fontPath.toLowerCase().endsWith('.ttf') && !fontPath.toLowerCase().endsWith('.otf')) {
        continue;
      }
      return { path: fontPath, buffer: await readFile(fontPath) };
    } catch {
      continue;
    }
  }
  return null;
}

function setNestedJsonValue(root: unknown, rawKeyPath: string, value: string): boolean {
  const keyPath = rawKeyPath.includes(' @ ')
    ? (rawKeyPath.split(' @ ').pop() ?? rawKeyPath).trim()
    : rawKeyPath;
  const segments: Array<string | number> = [];
  const regex = /([^.[\]]+)|\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(keyPath)) !== null) {
    if (match[1] !== undefined) segments.push(match[1]);
    else if (match[2] !== undefined) segments.push(Number.parseInt(match[2], 10));
  }
  if (segments.length === 0) return false;

  let cursor: unknown = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (cursor && typeof cursor === 'object') {
      cursor = (cursor as Record<string | number, unknown>)[seg as string | number];
    } else {
      return false;
    }
  }

  const lastSeg = segments[segments.length - 1];
  if (cursor && typeof cursor === 'object' && lastSeg !== undefined) {
    (cursor as Record<string | number, unknown>)[lastSeg as string | number] = value;
    return true;
  }
  return false;
}

/**
 * Áp dụng bản dịch JSON theo chính sách UI ngôn ngữ:
 * - Construct c2array (>= 2 ngôn ngữ): GIỮ NGUYÊN cột Tiếng Anh, thay thế cột ngôn ngữ cuối cùng.
 * - Unity / JSON `languages[]` mở rộng: GIỮ NGUYÊN Tiếng Anh, chèn thêm `{ code: 'vi', fallbackDisplayName: 'Tiếng Việt' }`.
 * - Unity `entries[].values[]`: GIỮ NGUYÊN `en`, thêm nhánh `'vi'` vào mảng values.
 */
function patchJsonWithLanguagePolicy(
  parsed: unknown,
  items: PackEntryInput[],
  options: { addAndSelectVietnamese: boolean; spriteFontCharset?: string; fileLower?: string },
): boolean {
  if (!parsed || typeof parsed !== 'object') return false;

  if (
    !Array.isArray(parsed) &&
    (parsed as { c2array?: unknown }).c2array === true &&
    Array.isArray((parsed as { data?: unknown[] }).data)
  ) {
    const c2Data = (parsed as { data: unknown[][][] }).data;
    const { mode, targetLangX } = selectConstructC2ArrayTargetLang(c2Data);
    let updatedC2 = false;

    for (const item of items) {
      let targetValue = item.target;
      const isLangCell =
        options.addAndSelectVietnamese && item.context.includes('[CHỌN NGÔN NGỮ');

      if (mode === 'replace-last') {
        if (isLangCell) {
          targetValue = 'Tiếng Việt';
        }
        if (isLangCell && options.spriteFontCharset) {
          targetValue = fitTextToSpriteCharset(targetValue, options.spriteFontCharset);
        }
        const rewrittenCtx = item.context.replace(
          /data\[\d+\]\[(\d+)\]\[(\d+)\]/,
          `data[${targetLangX}][$1][$2]`,
        );
        if (setNestedJsonValue(parsed, rewrittenCtx, targetValue)) {
          updatedC2 = true;
        }
      } else {
        if (isLangCell) {
          targetValue = 'Tiếng Việt';
        }
        if (isLangCell && options.spriteFontCharset) {
          targetValue = fitTextToSpriteCharset(targetValue, options.spriteFontCharset);
        }
        if (setNestedJsonValue(parsed, item.context, targetValue)) {
          updatedC2 = true;
        }
      }
    }

    return updatedC2;
  }

  let updatedAny = false;
  const hasLanguagesDb =
    !Array.isArray(parsed) && Array.isArray((parsed as { languages?: unknown[] }).languages);
  const hasEntriesTable =
    !Array.isArray(parsed) && Array.isArray((parsed as { entries?: unknown[] }).entries);

  for (const item of items) {
    if (
      hasLanguagesDb &&
      (item.context.includes('[CHỌN NGÔN NGỮ') || /languages\[\d+\]\.fallbackDisplayName/i.test(item.context))
    ) {
      // Giữ nguyên tên ngôn ngữ Tiếng Anh gốc trong database; mục Tiếng Việt sẽ được thêm riêng bên dưới
      continue;
    }

    if (hasEntriesTable) {
      const m = item.context.match(/entries\[(\d+)\]\.values\[\d+\]\.text$/);
      if (m?.[1]) {
        const rowIdx = Number.parseInt(m[1], 10);
        const rows = (parsed as { entries: Array<{ values?: Array<Record<string, unknown> & { localeCode?: string; text?: string }> }> }).entries;
        const row = rows[rowIdx];
        if (row && Array.isArray(row.values)) {
          if (applyTranslationToUnityEntryValues(row.values, item.target, { preferMode: 'add-option' })) {
            updatedAny = true;
          }
          continue;
        }
      }
    }

    if (setNestedJsonValue(parsed, item.context, item.target)) {
      updatedAny = true;
    }
  }

  if (hasLanguagesDb && options.addAndSelectVietnamese) {
    const db = parsed as {
      languages: Array<Record<string, unknown> & { code?: string; fallbackDisplayName?: string }>;
    };
    const res = patchUnityLanguagesDatabase(db, {
      selectFirst: true,
      displayLabel: options.spriteFontCharset
        ? fitTextToSpriteCharset('Tiếng Việt', options.spriteFontCharset)
        : 'Tiếng Việt',
    });
    if (res.updated) {
      updatedAny = true;
    }
  }

  return updatedAny;
}

async function copyDirFiles(srcDir: string, destDir: string): Promise<void> {
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const src = join(srcDir, entry.name);
    const dest = join(destDir, entry.name);
    if (entry.isDirectory()) {
      await mkdir(dest, { recursive: true });
      await copyDirFiles(src, dest);
    } else if (entry.isFile()) {
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(src, dest);
    }
  }
}

function patchDelimitedTableText(
  rawText: string,
  items: PackEntryInput[],
  delimiter: ',' | '\t' | ';' | '|',
  prefix: 'CSV' | 'TSV' | 'SSV' | 'PSV',
): { text: string; updated: boolean } {
  const hasBom = rawText.startsWith('\uFEFF');
  const rows = parseDelimitedRows(hasBom ? rawText.slice(1) : rawText, delimiter);
  let updated = false;
  for (const item of items) {
    const match = item.context.match(new RegExp(`^${prefix}\\[(\\d+),(\\d+)\\]$`));
    if (!match?.[1] || !match[2]) continue;
    const r = Number.parseInt(match[1], 10);
    const c = Number.parseInt(match[2], 10);
    if (rows[r] && c < rows[r].length) {
      rows[r][c] = item.target;
      updated = true;
    }
  }
  if (!updated) return { text: rawText, updated: false };
  return {
    text: (hasBom ? '\uFEFF' : '') + serializeDelimitedRows(rows, delimiter),
    updated: true,
  };
}

function patchUnitySerializedFileBuffer(
  sourceBuf: Buffer,
  textAssetMap: Map<string, PackEntryInput[]>,
  addAndSelectVietnamese: boolean,
): { buffer: Buffer; patchedCount: number } | null {
  const parsedAsset = parseUnityAssetsFile(sourceBuf);
  if (!parsedAsset) return null;

  const replacements = new Map<string, string>();
  const monoFieldEdits = new Map<string, MonoFieldEdit[]>();

  const monoEntries = textAssetMap.get('mono') ?? [];
  for (const item of monoEntries) {
    const match = item.context.match(/MB\[([^,\]]+),(\d+),(\d+)\]/);
    if (!match?.[1] || !match[2] || !match[3]) continue;
    const pathId = match[1];
    const relOffset = Number.parseInt(match[2], 10);
    const oldLen = Number.parseInt(match[3], 10);
    const list = monoFieldEdits.get(pathId) ?? [];
    list.push({ relOffset, oldLen, newText: item.target });
    monoFieldEdits.set(pathId, list);
  }

  const poGroupEntries = textAssetMap.get('po-group') ?? [];
  const poGroupTransMap =
    poGroupEntries.length > 0
      ? new Map(poGroupEntries.map((e) => [e.source, e.target]))
      : null;

  let enTemplateForViSync: PackEntryInput[] | null = null;
  let enNameMatched = false;

  for (const ta of parsedAsset.textAssets) {
    if (
      poGroupTransMap &&
      ta.scriptText.includes('msgid ') &&
      ta.scriptText.includes('msgstr ')
    ) {
      const patchedPo = patchPoContent(ta.scriptText, poGroupTransMap);
      if (patchedPo.updated) {
        replacements.set(ta.pathId, patchedPo.text);
        continue;
      }
    }

    const baseNameNoLang = ta.name.replace(
      /\.(french|german|spanish|italian|russian|polish|portuguese|brazilian|japanese|koreana|korean|schinese|tchinese|danish|finnish|swedish|norwegian|turkish|latam|dutch|czech|hungarian)$/i,
      '',
    );
    const txtEntries =
      textAssetMap.get(`txt:${ta.name}`) ??
      textAssetMap.get(`txt:${baseNameNoLang}`);
    if (txtEntries && txtEntries.length > 0) {
      const patchedTxt = patchPlainParagraphs(ta.scriptText, txtEntries);
      if (patchedTxt.updated) {
        replacements.set(ta.pathId, patchedTxt.text);
        continue;
      }
    }

    const itemEntries =
      textAssetMap.get(`${ta.name}#${ta.pathId}`) ??
      textAssetMap.get(ta.name) ??
      textAssetMap.get(ta.pathId);
    if (!itemEntries || itemEntries.length === 0) continue;

    if (/^(?:en|english|en-us|en_us|en-gb|en_gb)$/i.test(ta.name.trim())) {
      enTemplateForViSync = itemEntries;
      enNameMatched = true;
    }

    const trimmed = ta.scriptText.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const jsonObj = JSON.parse(trimmed) as unknown;
        if (
          patchJsonWithLanguagePolicy(jsonObj, itemEntries, {
            addAndSelectVietnamese,
            fileLower: ta.name.toLowerCase(),
          })
        ) {
          replacements.set(ta.pathId, JSON.stringify(jsonObj));
          continue;
        }
      } catch {
        // Thử PO / TSV / CSV bên dưới
      }
    }

    if (ta.scriptText.includes('msgid ') && ta.scriptText.includes('msgstr ')) {
      const transMap = new Map(itemEntries.map((e) => [e.source, e.target]));
      const patchedPo = patchPoContent(ta.scriptText, transMap);
      if (patchedPo.updated) {
        replacements.set(ta.pathId, patchedPo.text);
        continue;
      }
    }

    if (ta.scriptText.includes('\t') && itemEntries.some((i) => /^TSV\[/.test(i.context))) {
      const patchedTsv = patchDelimitedTableText(ta.scriptText, itemEntries, '\t', 'TSV');
      if (patchedTsv.updated) {
        replacements.set(ta.pathId, patchedTsv.text);
        continue;
      }
    }

    if (ta.scriptText.includes(';') && itemEntries.some((i) => /^SSV\[/.test(i.context))) {
      const patchedSsv = patchDelimitedTableText(ta.scriptText, itemEntries, ';', 'SSV');
      if (patchedSsv.updated) {
        replacements.set(ta.pathId, patchedSsv.text);
        continue;
      }
    }

    if (itemEntries.some((i) => /^XML(?:_CDATA|_ATTR)?\[/.test(i.context))) {
      const patchedXml = patchXmlTextContent(ta.scriptText, itemEntries);
      if (patchedXml.updated) {
        replacements.set(ta.pathId, patchedXml.text);
        continue;
      }
    }

    if (itemEntries.some((i) => /^YAML(?:_LIST)?\[/.test(i.context))) {
      const patchedYaml = patchYamlTextContent(ta.scriptText, itemEntries);
      if (patchedYaml.updated) {
        replacements.set(ta.pathId, patchedYaml.text);
        continue;
      }
    }

    if (itemEntries.some((i) => /^(?:KV|STRINGS|VDF)\[/.test(i.context))) {
      const patchedKv = patchKeyValueOrStringsContent(ta.scriptText, itemEntries);
      if (patchedKv.updated) {
        replacements.set(ta.pathId, patchedKv.text);
        continue;
      }
    }

    if (itemEntries.some((i) => /^PSV\[/.test(i.context))) {
      const patchedPsv = patchDelimitedTableText(ta.scriptText, itemEntries, '|', 'PSV');
      if (patchedPsv.updated) {
        replacements.set(ta.pathId, patchedPsv.text);
        continue;
      }
    }

    const patchedCsv = patchDelimitedTableText(ta.scriptText, itemEntries, ',', 'CSV');
    if (patchedCsv.updated) {
      replacements.set(ta.pathId, patchedCsv.text);
    }
  }

  // Nếu game Unity có sẵn TextAsset 'vi' riêng song song với 'en', đồng bộ bản dịch sang 'vi' nếu chưa có bản vá riêng cho 'vi'
  if (addAndSelectVietnamese && enNameMatched && enTemplateForViSync) {
    const viTa = parsedAsset.textAssets.find(
      (ta) =>
        /^(?:vi|vietnamese|vi-vn|vi_vn)$/i.test(ta.name.trim()) &&
        !replacements.has(ta.pathId) &&
        !textAssetMap.has(ta.name),
    );
    if (viTa) {
      const trimmedVi = viTa.scriptText.trim();
      const transBySource = new Map(enTemplateForViSync.map((e) => [e.source, e.target]));
      if (trimmedVi.startsWith('{') || trimmedVi.startsWith('[')) {
        try {
          const viJson = JSON.parse(trimmedVi) as unknown;
          if (
            patchJsonWithLanguagePolicy(viJson, enTemplateForViSync, {
              addAndSelectVietnamese,
              fileLower: viTa.name.toLowerCase(),
            })
          ) {
            replacements.set(viTa.pathId, JSON.stringify(viJson));
          }
        } catch {
          // Bỏ qua nếu JSON vi không hợp lệ
        }
      } else if (viTa.scriptText.includes('\t')) {
        const rows = parseDelimitedRows(viTa.scriptText, '\t');
        const enTa = parsedAsset.textAssets.find((t) =>
          /^(?:en|english|en-us|en_us|en-gb|en_gb)$/i.test(t.name.trim()),
        );
        if (enTa) {
          const enRows = parseDelimitedRows(enTa.scriptText, '\t');
          const keyToTarget = new Map<string, string>();
          for (const item of enTemplateForViSync) {
            const m = item.context.match(/^TSV\[(\d+),(\d+)\]$/);
            if (!m?.[1]) continue;
            const r = Number.parseInt(m[1], 10);
            const key = enRows[r]?.[0]?.trim();
            if (key) keyToTarget.set(key, item.target);
          }
          let changed = false;
          for (let r = 0; r < rows.length; r += 1) {
            const row = rows[r];
            if (!row || row.length < 2) continue;
            const tr = keyToTarget.get(row[0]?.trim() ?? '') ?? transBySource.get(row[1] ?? '');
            if (tr !== undefined && tr !== row[1]) {
              row[1] = tr;
              changed = true;
            }
          }
          if (changed) {
            replacements.set(viTa.pathId, serializeDelimitedRows(rows, '\t'));
          }
        }
      }
    }
  }

  if (replacements.size === 0 && monoFieldEdits.size === 0) {
    return null;
  }

  const patched = patchUnityAssetsBuffer(sourceBuf, replacements, monoFieldEdits);
  return patched.patchedCount > 0 ? patched : null;
}

export async function buildLocalizationPackage(
  input: BuildPackageInput,
): Promise<BuiltPackageResult> {
  const translatedEntries = input.entries.filter((entry) => entry.target.trim().length > 0);
  if (translatedEntries.length === 0) {
    throw new Error('Chưa có câu nào được dịch để đóng gói. Hãy dịch ít nhất 1 câu trước.');
  }

  const slug =
    input.gameName
      .toLowerCase()
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '') || 'game';
  const packageId = `${slug}-vi-v${input.version}`;
  const packageName = `${packageId}.hokapack`;
  const rootDir = resolveProjectsRoot(input.projectsDir);
  const packageDir = join(rootDir, 'packages', packageId);
  const payloadDir = join(packageDir, 'payload');

  await rm(packageDir, { recursive: true, force: true });
  await mkdir(payloadDir, { recursive: true });

  const manifestFiles: PackageManifest['files'] = [];
  let copiedFontName: string | null = null;
  let effectiveFontPath: string | undefined;
  let unrealPostInstall: PackageManifest['unrealPostInstall'] | undefined;

  if (input.fontFilePath && existsSync(input.fontFilePath)) {
    const fStat = await stat(input.fontFilePath);
    if (fStat.isFile()) {
      effectiveFontPath = input.fontFilePath;
      copiedFontName = basename(input.fontFilePath);
    }
  } else {
    const autoResolved = await resolveBestVietnameseFontFile({
      preferredName: input.fontName,
      styleHint: inferFontStyleHint([input.fontName]),
    });
    if (autoResolved && existsSync(autoResolved.filePath)) {
      effectiveFontPath = autoResolved.filePath;
      copiedFontName = autoResolved.fileName;
    }
  }

  const effectiveCreditText =
    (input.creditsText || 'Việt hóa bởi HOKAVH').trim() || 'Việt hóa bởi HOKAVH';
  let titleCreditAttached = false;
  const preparedEntries =
    input.appendTitleCredit === true
      ? translatedEntries.map((entry) => {
          if (titleCreditAttached) return entry;
          const nextTarget = appendCreditIfTitleEntry(entry, effectiveCreditText);
          if (nextTarget !== entry.target) {
            titleCreditAttached = true;
            return { ...entry, target: nextTarget };
          }
          return entry;
        })
      : translatedEntries;

  if (input.engine === 'Ren’Py') {
    let renpyGamePrefix = '';
    if (!existsSync(join(input.gamePath, 'game'))) {
      try {
        for (const sub of await readdir(input.gamePath, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          if (existsSync(join(input.gamePath, sub.name, 'game'))) {
            renpyGamePrefix = `${sub.name}/`;
            break;
          }
          for (const nested of await readdir(join(input.gamePath, sub.name), { withFileTypes: true }).catch(() => [])) {
            if (nested.isDirectory() && existsSync(join(input.gamePath, sub.name, nested.name, 'game'))) {
              renpyGamePrefix = `${sub.name}/${nested.name}/`;
              break;
            }
          }
          if (renpyGamePrefix) break;
        }
      } catch {
        // Dùng thư mục gốc nếu không tìm thấy
      }
    }

    const stringsLines = [
      '# Tệp Việt hóa được đóng gói bởi HOKAVH',
      'translate vietnamese strings:',
      '',
    ];

    const seenOld = new Set<string>();
    for (const entry of preparedEntries) {
      if (seenOld.has(entry.source)) continue;
      seenOld.add(entry.source);
      stringsLines.push(`    old "${escapeRenPyString(entry.source)}"`);
      stringsLines.push(`    new "${escapeRenPyString(entry.target)}"`);
      stringsLines.push('');
    }

    const stringsRel = `${renpyGamePrefix}game/tl/vietnamese/hokavh_strings.rpy`;
    const stringsDest = join(payloadDir, stringsRel);
    await mkdir(dirname(stringsDest), { recursive: true });
    await writeFile(stringsDest, stringsLines.join('\n'), 'utf8');
    manifestFiles.push({
      packageRelative: stringsRel,
      gameRelative: stringsRel,
      mode: 'add',
    });

    const initLines = [
      ...(input.addAndSelectVietnamese !== false
        ? [
            '# Tự động thêm & kích hoạt ngôn ngữ Tiếng Việt đầu tiên do HOKAVH cài đặt',
            'init -1 python:',
            '    config.default_language = "vietnamese"',
            'init 999 python:',
            '    config.language = "vietnamese"',
            '    if getattr(persistent, "_hokavh_lang_initialized", None) != True:',
            '        preferences.language = "vietnamese"',
            '        persistent._hokavh_lang_initialized = True',
          ]
        : [
            '# HOKAVH khởi tạo ngôn ngữ Tiếng Việt',
            'init 999 python:',
            '    config.language = "vietnamese"',
          ]),
      '    def _hokavh_translate_say_menu(s):',
      '        if not s:',
      '            return s',
      '        if preferences.language == "vietnamese":',
      '            return renpy.translate_string(s, "vietnamese")',
      '        return s',
      '    if hasattr(config, "say_menu_text_filters"):',
      '        if _hokavh_translate_say_menu not in config.say_menu_text_filters:',
      '            config.say_menu_text_filters.append(_hokavh_translate_say_menu)',
      '    else:',
      '        _hokavh_prev_filter = getattr(config, "say_menu_text_filter", None)',
      '        def _hokavh_chained_filter(s):',
      '            if _hokavh_prev_filter:',
      '                s = _hokavh_prev_filter(s)',
      '            return _hokavh_translate_say_menu(s)',
      '        config.say_menu_text_filter = _hokavh_chained_filter',
    ];

    if (copiedFontName && effectiveFontPath) {
      const fontRel = `${renpyGamePrefix}game/tl/vietnamese/fonts/${copiedFontName}`;
      const fontDest = join(payloadDir, fontRel);
      await mkdir(dirname(fontDest), { recursive: true });
      await copyFile(effectiveFontPath, fontDest);
      manifestFiles.push({
        packageRelative: fontRel,
        gameRelative: fontRel,
        mode: 'add',
      });
      initLines.push(`    style.default.font = "tl/vietnamese/fonts/${copiedFontName}"`);
      initLines.push(`    if hasattr(style, "say_dialogue"):`);
      initLines.push(`        style.say_dialogue.font = "tl/vietnamese/fonts/${copiedFontName}"`);
      initLines.push(`    gui.text_font = "tl/vietnamese/fonts/${copiedFontName}"`);
      initLines.push(`    gui.name_text_font = "tl/vietnamese/fonts/${copiedFontName}"`);
      initLines.push(`    gui.interface_text_font = "tl/vietnamese/fonts/${copiedFontName}"`);
      initLines.push(`    gui.button_text_font = "tl/vietnamese/fonts/${copiedFontName}"`);
      initLines.push('    style.rebuild()');
    }

    const creditText = escapeRenPyString(
      (input.creditsText || 'Việt hóa bởi HOKAVH').trim() || 'Việt hóa bởi HOKAVH',
    );

    if (input.showCreditsBanner !== false) {
      initLines.push('    _hokavh_splash_active = True');
      initLines.push('    def _hokavh_hide_splash():');
      initLines.push('        global _hokavh_splash_active');
      initLines.push('        _hokavh_splash_active = False');
      initLines.push('        renpy.restart_interaction()');
      initLines.push('    if "hokavh_credit_overlay" not in config.overlay_screens:');
      initLines.push('        config.overlay_screens.append("hokavh_credit_overlay")');
      initLines.push('');
      initLines.push('screen hokavh_credit_overlay():');
      initLines.push('    zorder 990');
      initLines.push('    if _hokavh_splash_active:');
      initLines.push('        frame:');
      initLines.push('            xalign 0.5');
      initLines.push('            yalign 0.05');
      initLines.push('            padding (18, 9)');
      initLines.push('            background "#111318CC"');
      initLines.push(`            text "${creditText}" size 18 color "#F3F4F6"${copiedFontName ? ` font "tl/vietnamese/fonts/${copiedFontName}"` : ''}`);
      initLines.push('        timer 3.5 action Function(_hokavh_hide_splash)');
      initLines.push('    elif main_menu:');
      initLines.push('        frame:');
      initLines.push('            xalign 0.985');
      initLines.push('            yalign 0.985');
      initLines.push('            padding (12, 6)');
      initLines.push('            background "#111318AA"');
      initLines.push(`            text "${creditText}" size 14 color "#E5E7EB"${copiedFontName ? ` font "tl/vietnamese/fonts/${copiedFontName}"` : ''}`);
    }

    const initRel = `${renpyGamePrefix}game/tl/vietnamese/hokavh_init.rpy`;
    const initDest = join(payloadDir, initRel);
    await writeFile(initDest, initLines.join('\n') + '\n', 'utf8');
    manifestFiles.push({
      packageRelative: initRel,
      gameRelative: initRel,
      mode: 'add',
    });

    // Chèn nút chọn "Tiếng Việt" vào menu Ngôn ngữ của Ren'Py (game/screens.rpy) nếu có
    const screensRel = `${renpyGamePrefix}game/screens.rpy`;
    const screensSrc = join(input.gamePath, screensRel);
    if (existsSync(screensSrc)) {
      try {
        const screensRaw = await readFile(screensSrc, 'utf8');
        if (
          screensRaw.includes('action Language(') &&
          !screensRaw.includes('Language("vietnamese")') &&
          !screensRaw.includes("Language('vietnamese')")
        ) {
          const patchedScreens = screensRaw.replace(
            /^([ \t]*)textbutton\b[^\r\n]*action\s+Language\(/m,
            (line, indent: string) =>
              `${indent}textbutton _("Tiếng Việt") action Language("vietnamese")\n${line}`,
          );
          if (patchedScreens !== screensRaw) {
            const screensDest = join(payloadDir, screensRel);
            await mkdir(dirname(screensDest), { recursive: true });
            await writeFile(screensDest, patchedScreens, 'utf8');
            manifestFiles.push({
              packageRelative: screensRel,
              gameRelative: screensRel,
              mode: 'replace',
            });
          }
        }
      } catch {
        // Bỏ qua nếu screens.rpy không đọc được
      }
    }
  } else if (input.engine === 'RPG Maker') {
    const byFile = new Map<string, PackEntryInput[]>();
    for (const entry of preparedEntries) {
      const list = byFile.get(entry.file) ?? [];
      list.push(entry);
      byFile.set(entry.file, list);
    }

    for (const [relFile, fileEntries] of byFile.entries()) {
      const srcJsonPath = join(input.gamePath, relFile);
      if (!existsSync(srcJsonPath)) continue;
      const lower = relFile.toLowerCase();

      if (lower.endsWith('plugins.js')) {
        try {
          const pluginsRaw = await readFile(srcJsonPath, 'utf8');
          const arrMatch = pluginsRaw.match(/\$plugins\s*=\s*(\[[\s\S]*\])\s*;?/);
          if (arrMatch?.[1]) {
            const list = JSON.parse(arrMatch[1]) as Array<{
              name?: string;
              status?: boolean;
              parameters?: Record<string, string>;
            }>;
            const transBySource = new Map(fileEntries.map((e) => [e.source, e.target]));
            let updatedAny = false;
            for (const pl of list) {
              if (!pl || !pl.parameters) continue;
              for (const [pk, pv] of Object.entries(pl.parameters)) {
                if (typeof pv === 'string' && transBySource.has(pv)) {
                  pl.parameters[pk] = transBySource.get(pv) ?? pv;
                  updatedAny = true;
                }
              }
            }
            if (updatedAny) {
              const outPlugins = `// Generated by RPG Maker / Updated by HOKAVH.\nvar $plugins =\n${JSON.stringify(list, null, 2)};\n`;
              const destPlugins = join(payloadDir, relFile);
              await mkdir(dirname(destPlugins), { recursive: true });
              await writeFile(destPlugins, outPlugins, 'utf8');
              manifestFiles.push({
                packageRelative: relFile,
                gameRelative: relFile,
                mode: 'replace',
              });
            }
          }
        } catch {
          // Bỏ qua nếu plugins.js không phải JSON chuẩn
        }
        continue;
      }

      if (lower.endsWith('.srt') || lower.endsWith('.vtt') || lower.endsWith('.ass')) {
        try {
          const rawSub = await readFile(srcJsonPath, 'utf8');
          const subFmt = lower.endsWith('.ass') ? 'ass' : lower.endsWith('.vtt') ? 'vtt' : 'srt';
          const patched = patchSubtitleContent(
            rawSub,
            subFmt,
            new Map(fileEntries.map((e) => [e.context, e.target])),
          );
          if (patched.updated) {
            const destSub = join(payloadDir, relFile);
            await mkdir(dirname(destSub), { recursive: true });
            await writeFile(destSub, patched.text, 'utf8');
            manifestFiles.push({
              packageRelative: relFile,
              gameRelative: relFile,
              mode: 'replace',
            });
          }
        } catch {
          // Bỏ qua lỗi đọc phụ đề
        }
        continue;
      }

      if (!lower.endsWith('.json')) {
        continue;
      }

      const parsed = JSON.parse(await readFile(srcJsonPath, 'utf8')) as unknown;
      const transBySource = new Map(fileEntries.map((e) => [e.source, e.target]));

      if (lower.endsWith('system.json') && parsed && typeof parsed === 'object') {
        const sys = parsed as {
          gameTitle?: string;
          currencyUnit?: string;
          armorTypes?: Array<string | null>;
          elements?: Array<string | null>;
          equipTypes?: Array<string | null>;
          skillTypes?: Array<string | null>;
          weaponTypes?: Array<string | null>;
          advanced?: { mainFontFilename?: string };
          terms?: {
            basic?: Array<string | null>;
            commands?: Array<string | null>;
            params?: Array<string | null>;
            messages?: Record<string, string | null>;
          };
        };
        if (sys.gameTitle && transBySource.has(sys.gameTitle)) {
          sys.gameTitle = transBySource.get(sys.gameTitle);
        }
        if (sys.currencyUnit && transBySource.has(sys.currencyUnit)) {
          sys.currencyUnit = transBySource.get(sys.currencyUnit);
        }
        const mapStrArr = (arr?: Array<string | null>) =>
          Array.isArray(arr)
            ? arr.map((item) => (item && transBySource.has(item) ? (transBySource.get(item) ?? item) : item))
            : arr;

        sys.armorTypes = mapStrArr(sys.armorTypes);
        sys.elements = mapStrArr(sys.elements);
        sys.equipTypes = mapStrArr(sys.equipTypes);
        sys.skillTypes = mapStrArr(sys.skillTypes);
        sys.weaponTypes = mapStrArr(sys.weaponTypes);
        if (sys.terms) {
          sys.terms.basic = mapStrArr(sys.terms.basic);
          sys.terms.commands = mapStrArr(sys.terms.commands);
          sys.terms.params = mapStrArr(sys.terms.params);
          if (sys.terms.messages && typeof sys.terms.messages === 'object') {
            for (const [k, v] of Object.entries(sys.terms.messages)) {
              if (v && transBySource.has(v)) {
                sys.terms.messages[k] = transBySource.get(v) ?? v;
              }
            }
          }
        }
        if (copiedFontName && sys.advanced && typeof sys.advanced.mainFontFilename === 'string') {
          sys.advanced.mainFontFilename = copiedFontName;
        }
      } else if (/commonevents\.json$/i.test(lower) && Array.isArray(parsed)) {
        for (const ev of parsed) {
          if (!ev || typeof ev !== 'object') continue;
          const commonEv = ev as { list?: Array<{ code?: number; parameters?: unknown[] }> };
          patchRpgEventCommands(commonEv.list, transBySource);
        }
      } else if (/troops\.json$/i.test(lower) && Array.isArray(parsed)) {
        for (const troop of parsed) {
          if (!troop || typeof troop !== 'object') continue;
          const tr = troop as {
            pages?: Array<{ list?: Array<{ code?: number; parameters?: unknown[] }> }>;
          };
          for (const page of tr.pages ?? []) {
            patchRpgEventCommands(page.list, transBySource);
          }
        }
      } else if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as {
            name?: string;
            description?: string;
            nickname?: string;
            profile?: string;
            message1?: string;
            message2?: string;
            message3?: string;
            message4?: string;
          };
          for (const field of [
            'name',
            'description',
            'nickname',
            'profile',
            'message1',
            'message2',
            'message3',
            'message4',
          ] as const) {
            const val = obj[field];
            if (val && transBySource.has(val)) {
              obj[field] = transBySource.get(val);
            }
          }
        }
      } else if (/map\d+\.json$/i.test(lower) && parsed && typeof parsed === 'object') {
        const mapObj = parsed as {
          displayName?: string;
          events?: Array<{
            pages?: Array<{
              list?: Array<{ code?: number; parameters?: unknown[] }>;
            }>;
          } | null>;
        };
        if (mapObj.displayName && transBySource.has(mapObj.displayName)) {
          mapObj.displayName = transBySource.get(mapObj.displayName);
        }
        for (const ev of mapObj.events ?? []) {
          if (!ev) continue;
          for (const page of ev.pages ?? []) {
            patchRpgEventCommands(page.list, transBySource);
          }
        }
      }

      const destJson = join(payloadDir, relFile);
      await mkdir(dirname(destJson), { recursive: true });
      await writeFile(destJson, JSON.stringify(parsed), 'utf8');
      manifestFiles.push({
        packageRelative: relFile,
        gameRelative: relFile,
        mode: 'replace',
      });
    }

    // Xác định thư mục gốc chứa dữ liệu RPG Maker (hỗ trợ cả game bọc trong thư mục con)
    let rpgRootPrefix = '';
    const sampleRpgRel = Array.from(byFile.keys())[0] ?? '';
    const dataFolderMatch = sampleRpgRel.match(/^(.*?)(?:www\/)?data\//i);
    if (dataFolderMatch?.[1]) {
      rpgRootPrefix = dataFolderMatch[1];
    }
    const rpgRootAbs = rpgRootPrefix ? join(input.gamePath, rpgRootPrefix) : input.gamePath;

    if (copiedFontName && effectiveFontPath) {
      const isMv = existsSync(join(rpgRootAbs, 'www'));
      const fontsFolderRel = `${rpgRootPrefix}${isMv ? 'www/fonts' : 'fonts'}`;
      const fontRel = `${fontsFolderRel}/${copiedFontName}`;
      const fontDest = join(payloadDir, fontRel);
      await mkdir(dirname(fontDest), { recursive: true });
      await copyFile(effectiveFontPath, fontDest);
      manifestFiles.push({
        packageRelative: fontRel,
        gameRelative: fontRel,
        mode: 'add',
      });

      const cssCandidates = [
        `${fontsFolderRel}/gamefont.css`,
        `${rpgRootPrefix}${isMv ? 'www/css' : 'css'}/gamefont.css`,
      ];
      for (const gameFontCssRel of cssCandidates) {
        const gameFontCssSrc = join(input.gamePath, gameFontCssRel);
        if (!existsSync(gameFontCssSrc)) continue;
        try {
          const cssRaw = await readFile(gameFontCssSrc, 'utf8');
          const isInCssDir = /(?:^|\/)css\/gamefont\.css$/i.test(gameFontCssRel);
          const fontRef = isInCssDir ? `../fonts/${copiedFontName}` : copiedFontName;
          const patchedCss = cssRaw.replace(
            /url\(["']?[^)"']+\.(?:ttf|otf|woff2?)["']?\)/gi,
            `url("${fontRef}")`,
          );
          if (patchedCss !== cssRaw) {
            const cssDest = join(payloadDir, gameFontCssRel);
            await mkdir(dirname(cssDest), { recursive: true });
            await writeFile(cssDest, patchedCss, 'utf8');
            manifestFiles.push({
              packageRelative: gameFontCssRel,
              gameRelative: gameFontCssRel,
              mode: 'replace',
            });
          }
        } catch {
          // Bỏ qua nếu không đọc được gamefont.css
        }
      }
    }

    if (input.showCreditsBanner !== false) {
      const jsPrefix = `${rpgRootPrefix}${existsSync(join(rpgRootAbs, 'www', 'js')) ? 'www/js' : 'js'}`;
      const pluginsJsRel = `${jsPrefix}/plugins.js`;
      const pluginsJsSrc = join(input.gamePath, pluginsJsRel);

      if (existsSync(pluginsJsSrc)) {
        const creditTextSafe = JSON.stringify(
          (input.creditsText || 'Việt hóa bởi HOKAVH').trim() || 'Việt hóa bởi HOKAVH',
        );
        const pluginCode = [
          '/*: @plugindesc HOKAVH - Hien thi thong tin Viet hoa o man hinh khoi dong va man hinh chinh */',
          '(function() {',
          `  var CREDIT_TEXT = ${creditTextSafe};`,
          '  var splashShown = false;',
          '  function createBadge(id, bottomRight) {',
          '    var old = document.getElementById(id);',
          '    if (old && old.parentNode) old.parentNode.removeChild(old);',
          '    var el = document.createElement("div");',
          '    el.id = id;',
          '    el.textContent = CREDIT_TEXT;',
          '    el.style.position = "fixed";',
          '    el.style.zIndex = "9999";',
          '    el.style.pointerEvents = "none";',
          '    el.style.fontFamily = "\\"Segoe UI\\", Tahoma, sans-serif";',
          '    el.style.color = "#f3f4f6";',
          '    el.style.background = "rgba(17, 19, 24, 0.78)";',
          '    el.style.border = "1px solid rgba(229, 72, 77, 0.45)";',
          '    el.style.borderRadius = "8px";',
          '    if (bottomRight) {',
          '      el.style.right = "16px";',
          '      el.style.bottom = "14px";',
          '      el.style.padding = "6px 12px";',
          '      el.style.fontSize = "13px";',
          '    } else {',
          '      el.style.left = "50%";',
          '      el.style.top = "24px";',
          '      el.style.transform = "translateX(-50%)";',
          '      el.style.padding = "9px 18px";',
          '      el.style.fontSize = "16px";',
          '      el.style.fontWeight = "600";',
          '    }',
          '    document.body.appendChild(el);',
          '    return el;',
          '  }',
          '  var _bootStart = Scene_Boot.prototype.start;',
          '  Scene_Boot.prototype.start = function() {',
          '    _bootStart.call(this);',
          '    if (!splashShown) {',
          '      splashShown = true;',
          '      var splashEl = createBadge("hokavh-splash-credit", false);',
          '      setTimeout(function() {',
          '        if (splashEl && splashEl.parentNode) splashEl.parentNode.removeChild(splashEl);',
          '      }, 3500);',
          '    }',
          '  };',
          '  var _titleStart = Scene_Title.prototype.start;',
          '  Scene_Title.prototype.start = function() {',
          '    _titleStart.call(this);',
          '    createBadge("hokavh-title-credit", true);',
          '  };',
          '  var _titleTerm = Scene_Title.prototype.terminate;',
          '  Scene_Title.prototype.terminate = function() {',
          '    var el = document.getElementById("hokavh-title-credit");',
          '    if (el && el.parentNode) el.parentNode.removeChild(el);',
          '    _titleTerm.call(this);',
          '  };',
          '})();',
        ].join('\n');

        const pluginRel = `${jsPrefix}/plugins/HOKAVH_Credits.js`;
        const pluginDest = join(payloadDir, pluginRel);
        await mkdir(dirname(pluginDest), { recursive: true });
        await writeFile(pluginDest, pluginCode, 'utf8');
        manifestFiles.push({
          packageRelative: pluginRel,
          gameRelative: pluginRel,
          mode: 'add',
        });

        try {
          const pluginsDest = join(payloadDir, pluginsJsRel);
          const readTarget = existsSync(pluginsDest) ? pluginsDest : pluginsJsSrc;
          const pluginsRaw = await readFile(readTarget, 'utf8');
          const arrMatch = pluginsRaw.match(/\$plugins\s*=\s*(\[[\s\S]*\])\s*;?/);
          if (arrMatch?.[1]) {
            const list = JSON.parse(arrMatch[1]) as Array<{
              name: string;
              status: boolean;
              description: string;
              parameters: Record<string, string>;
            }>;
            if (!list.some((p) => p.name === 'HOKAVH_Credits')) {
              list.push({
                name: 'HOKAVH_Credits',
                status: true,
                description: 'Hien thi thong tin Viet hoa boi HOKAVH',
                parameters: {},
              });
              const updatedPluginsJs = `// Generated by RPG Maker / Updated by HOKAVH.\nvar $plugins =\n${JSON.stringify(list, null, 2)};\n`;
              await mkdir(dirname(pluginsDest), { recursive: true });
              await writeFile(pluginsDest, updatedPluginsJs, 'utf8');
              if (!manifestFiles.some((f) => f.gameRelative === pluginsJsRel)) {
                manifestFiles.push({
                  packageRelative: pluginsJsRel,
                  gameRelative: pluginsJsRel,
                  mode: 'replace',
                });
              }
            }
          }
        } catch {
          // Bỏ qua nếu plugins.js có định dạng không chuẩn
        }
      }
    }
  } else {
    // Generic JSON / PO / CSV / Unity .assets / UnityFS (.bundle/data.unity3d) / Godot .pck / ZIP (.nw/.love) export
    const byFile = new Map<string, PackEntryInput[]>();
    const unityAssetGroups = new Map<string, Map<string, PackEntryInput[]>>();
    const unityFsGroups = new Map<string, Map<string, Map<string, PackEntryInput[]>>>();
    const godotPckGroups = new Map<string, Map<string, PackEntryInput[]>>();
    const zipGroups = new Map<string, Map<string, PackEntryInput[]>>();
    const asarGroups = new Map<string, Map<string, PackEntryInput[]>>();
    const unrealPakGroups = new Map<string, Map<string, PackEntryInput[]>>();
    const unrealFTextEntries: Array<{
      namespace: string;
      key: string;
      source: string;
      target: string;
    }> = [];

    for (const entry of preparedEntries) {
      const ftextMatch = entry.context.match(/^UE FText \[(.*?)::(.*?)\]$/);
      if (ftextMatch) {
        unrealFTextEntries.push({
          namespace: ftextMatch[1] ?? '',
          key: ftextMatch[2] ?? '',
          source: entry.source,
          target: entry.target,
        });
        continue;
      }

      const sepIdx = entry.file.indexOf('::');
      if (sepIdx > 0) {
        const archiveOrAssetRel = entry.file.slice(0, sepIdx);
        const innerName = entry.file.slice(sepIdx + 2);
        const lowerPrefix = archiveOrAssetRel.toLowerCase();

        if (
          lowerPrefix.endsWith('.pak') &&
          existsSync(join(input.gamePath, archiveOrAssetRel))
        ) {
          const pakInnerMap =
            unrealPakGroups.get(archiveOrAssetRel) ?? new Map<string, PackEntryInput[]>();
          const list = pakInnerMap.get(innerName) ?? [];
          list.push(entry);
          pakInnerMap.set(innerName, list);
          unrealPakGroups.set(archiveOrAssetRel, pakInnerMap);
        } else if (
          lowerPrefix.endsWith('.pck') &&
          existsSync(join(input.gamePath, archiveOrAssetRel))
        ) {
          const pckInnerMap =
            godotPckGroups.get(archiveOrAssetRel) ?? new Map<string, PackEntryInput[]>();
          const list = pckInnerMap.get(innerName) ?? [];
          list.push(entry);
          pckInnerMap.set(innerName, list);
          godotPckGroups.set(archiveOrAssetRel, pckInnerMap);
        } else if (
          (lowerPrefix.endsWith('.bundle') || basename(lowerPrefix) === 'data.unity3d') &&
          existsSync(join(input.gamePath, archiveOrAssetRel))
        ) {
          const blobSep = innerName.indexOf('::');
          if (blobSep > 0) {
            const blobName = innerName.slice(0, blobSep);
            const assetKey = innerName.slice(blobSep + 2);
            const blobMap =
              unityFsGroups.get(archiveOrAssetRel) ??
              new Map<string, Map<string, PackEntryInput[]>>();
            const assetMap = blobMap.get(blobName) ?? new Map<string, PackEntryInput[]>();
            const list = assetMap.get(assetKey) ?? [];
            list.push(entry);
            assetMap.set(assetKey, list);
            blobMap.set(blobName, assetMap);
            unityFsGroups.set(archiveOrAssetRel, blobMap);
          }
        } else if (
          (lowerPrefix.endsWith('.nw') ||
            lowerPrefix.endsWith('.love') ||
            lowerPrefix.endsWith('.zip') ||
            lowerPrefix.endsWith('.pk3')) &&
          existsSync(join(input.gamePath, archiveOrAssetRel))
        ) {
          const innerMap = zipGroups.get(archiveOrAssetRel) ?? new Map<string, PackEntryInput[]>();
          const list = innerMap.get(innerName) ?? [];
          list.push(entry);
          innerMap.set(innerName, list);
          zipGroups.set(archiveOrAssetRel, innerMap);
        } else if (
          lowerPrefix.endsWith('.asar') &&
          existsSync(join(input.gamePath, archiveOrAssetRel))
        ) {
          const innerMap = asarGroups.get(archiveOrAssetRel) ?? new Map<string, PackEntryInput[]>();
          const list = innerMap.get(innerName) ?? [];
          list.push(entry);
          innerMap.set(innerName, list);
          asarGroups.set(archiveOrAssetRel, innerMap);
        } else {
          const assetMap =
            unityAssetGroups.get(archiveOrAssetRel) ?? new Map<string, PackEntryInput[]>();
          const list = assetMap.get(innerName) ?? [];
          list.push(entry);
          assetMap.set(innerName, list);
          unityAssetGroups.set(archiveOrAssetRel, assetMap);
        }
      } else {
        const list = byFile.get(entry.file) ?? [];
        list.push(entry);
        byFile.set(entry.file, list);
      }
    }

    if (unrealPakGroups.size > 0 || unrealFTextEntries.length > 0) {
      const patchedPakEntries: Array<{ relPath: string; data: Buffer }> = [];
      const contentBaseDir = await findUnrealContentBaseDir(input.gamePath);
      const relContentBase = relative(input.gamePath, contentBaseDir).replace(/\\/g, '/');
      const ioStoreInfo = await detectUnrealIoStoreInfo(input.gamePath);
      let detectedPakVersion = 0;
      let baseDefaultEngineText: string | null = null;
      let baseDefaultEnginePath: string | null = null;
      let blockedDefaultEngine = false;
      let baseUserSettingsText: string | null = null;
      let baseUserSettingsPath: string | null = null;
      let blockedUserSettings = false;
      let selectedUnrealTargetCulture = 'vi';
      let selectedCulturePriority = -1;
      let detectedUprojectPrefix = '';
      try {
        for (const item of await readdir(contentBaseDir, { withFileTypes: true })) {
          if (item.isFile() && item.name.toLowerCase().endsWith('.uproject')) {
            detectedUprojectPrefix = item.name.replace(/\.uproject$/i, '');
            break;
          }
        }
      } catch {
        // Bỏ qua nếu không quét được .uproject
      }

      for (const [pakRel, innerMap] of unrealPakGroups.entries()) {
        try {
          const srcPakPath = join(input.gamePath, pakRel);
          const scan = await readUnrealPakIndex(srcPakPath);
          if (scan.error || scan.entries.length === 0) continue;
          if (scan.version > 0) {
            detectedPakVersion = Math.max(detectedPakVersion, scan.version);
          }
          if (!detectedUprojectPrefix) {
            const uprojEntry = scan.entries.find((e) => /\.uproject$/i.test(e.path));
            if (uprojEntry) {
              detectedUprojectPrefix = basename(uprojEntry.path).replace(/\.uproject$/i, '');
            }
          }

          if (baseDefaultEngineText === null && !blockedDefaultEngine) {
            const engEntry = scan.entries.find((e) =>
              /(?:^|\/)config\/defaultengine\.ini$/i.test(e.path),
            );
            if (engEntry) {
              try {
                baseDefaultEngineText = (
                  await extractUnrealPakEntryData(srcPakPath, engEntry)
                ).toString('utf8');
                baseDefaultEnginePath = engEntry.path;
              } catch {
                blockedDefaultEngine = true;
              }
            }
          }

          if (baseUserSettingsText === null && !blockedUserSettings) {
            const gusEntry = scan.entries.find((e) =>
              /(?:^|\/)config\/defaultgameusersettings\.ini$/i.test(e.path),
            );
            if (gusEntry) {
              try {
                baseUserSettingsText = (
                  await extractUnrealPakEntryData(srcPakPath, gusEntry)
                ).toString('utf8');
                baseUserSettingsPath = gusEntry.path;
              } catch {
                blockedUserSettings = true;
              }
            }
          }

          const pakEntryByLower = new Map(
            scan.entries.map((e) => [e.path.toLowerCase(), e]),
          );
          const hasCompiledUiAssets =
            ioStoreInfo.hasIoStore ||
            scan.entries.some((e) => /\.(uasset|uexp)$/i.test(e.path));

          for (const [innerName, itemEntries] of innerMap.entries()) {
            const matchedPakEntry = pakEntryByLower.get(innerName.toLowerCase());
            if (!matchedPakEntry) continue;

            try {
              const origBuf = await extractUnrealPakEntryData(srcPakPath, matchedPakEntry);
              const lowerInner = innerName.toLowerCase();

              if (lowerInner.endsWith('.locres')) {
                const transByNsKey = new Map<string, string>();
                for (const item of itemEntries) {
                  const m = item.context.match(/UE LocRes \[(.*?)::(.*?)\]$/);
                  if (m) {
                    transByNsKey.set(`${m[1]}::${m[2]}`, item.target);
                  }
                }

                const locFolderPrefix = matchedPakEntry.path
                  .replace(/\/[^/]+\/[^/]+\.locres$/i, '/')
                  .toLowerCase();
                const matchingMeta = scan.entries.find(
                  (e) =>
                    e.path.toLowerCase().endsWith('.locmeta') &&
                    e.path.toLowerCase().startsWith(locFolderPrefix),
                );
                let compiledCultures: string[] = [];
                let origMetaBuf: Buffer | null = null;
                if (matchingMeta) {
                  try {
                    origMetaBuf = await extractUnrealPakEntryData(srcPakPath, matchingMeta);
                    compiledCultures = parseLocmetaCultures(origMetaBuf)?.compiledCultures ?? [];
                  } catch {
                    origMetaBuf = null;
                  }
                }
                const siblingCultures = scan.entries
                  .filter(
                    (e) =>
                      e.path.toLowerCase().startsWith(locFolderPrefix) &&
                      e.path.toLowerCase().endsWith('.locres'),
                  )
                  .map((e) => {
                    const m = e.path.slice(locFolderPrefix.length).match(/^([^/]+)\//);
                    return m?.[1] ?? '';
                  })
                  .filter(Boolean);

                const uiPlan = detectUnrealLanguageUiPlan({
                  compiledCultures,
                  siblingCultures,
                  hasCompiledUiAssets,
                });

                const patchedFromOrig = patchLocresBuffer(origBuf, transByNsKey);
                if (patchedFromOrig.patchedCount > 0) {
                  const isPluginLoc = /\/plugins\//i.test(matchedPakEntry.path);
                  const isPrimaryGameLoc = /\/content\/localization\/game\//i.test(matchedPakEntry.path);
                  const culturePriority = isPrimaryGameLoc ? 2 : isPluginLoc ? 0 : 1;

                  if (input.addAndSelectVietnamese === false) {
                    patchedPakEntries.push({
                      relPath: matchedPakEntry.path,
                      data: patchedFromOrig.buffer,
                    });
                  } else if (uiPlan.mode === 'replace-last' && uiPlan.replacedCultureCode) {
                    if (culturePriority >= selectedCulturePriority) {
                      selectedUnrealTargetCulture = uiPlan.replacedCultureCode;
                      selectedCulturePriority = culturePriority;
                    }
                    const lastRelPath = matchedPakEntry.path.replace(
                      /\/(?:en|en-US|en_US|english)\/([^/]+\.locres)$/i,
                      `/${uiPlan.replacedCultureCode}/$1`,
                    );

                    // Giữ nguyên /en/Game.locres gốc; ghi ĐẦY ĐỦ các khóa (từ bản gốc en) sang ngôn ngữ cuối cùng + /vi/
                    if (
                      !patchedPakEntries.some(
                        (p) => p.relPath.toLowerCase() === lastRelPath.toLowerCase(),
                      )
                    ) {
                      patchedPakEntries.push({
                        relPath: lastRelPath,
                        data: patchedFromOrig.buffer,
                      });
                    }
                    const viRelPath = matchedPakEntry.path.replace(
                      /\/(?:en|en-US|en_US|english)\/([^/]+\.locres)$/i,
                      '/vi/$1',
                    );
                    if (
                      viRelPath.toLowerCase() !== lastRelPath.toLowerCase() &&
                      viRelPath !== matchedPakEntry.path &&
                      !patchedPakEntries.some(
                        (p) => p.relPath.toLowerCase() === viRelPath.toLowerCase(),
                      )
                    ) {
                      patchedPakEntries.push({
                        relPath: viRelPath,
                        data: patchedFromOrig.buffer,
                      });
                    }
                  } else {
                    if (culturePriority > selectedCulturePriority) {
                      selectedUnrealTargetCulture = 'vi';
                      selectedCulturePriority = culturePriority;
                    }
                    // Không thay thế Tiếng Anh; tạo thêm nhánh /vi/Game.locres
                    const viRelPath = matchedPakEntry.path.replace(
                      /\/(?:en|en-US|en_US|english)\/([^/]+\.locres)$/i,
                      '/vi/$1',
                    );
                    const targetRel =
                      viRelPath !== matchedPakEntry.path ? viRelPath : matchedPakEntry.path;
                    if (
                      !patchedPakEntries.some(
                        (p) => p.relPath.toLowerCase() === targetRel.toLowerCase(),
                      )
                    ) {
                      patchedPakEntries.push({
                        relPath: targetRel,
                        data: patchedFromOrig.buffer,
                      });
                    }
                  }

                  if (
                    input.addAndSelectVietnamese !== false &&
                    matchingMeta &&
                    origMetaBuf &&
                    !patchedPakEntries.some(
                      (p) => p.relPath.toLowerCase() === matchingMeta.path.toLowerCase(),
                    )
                  ) {
                    const priorityList =
                      uiPlan.mode === 'replace-last' && uiPlan.replacedCultureCode
                        ? [uiPlan.replacedCultureCode, 'vi']
                        : ['vi'];
                    const patchedMeta = patchLocmetaBuffer(origMetaBuf, priorityList);
                    if (patchedMeta.updated) {
                      patchedPakEntries.push({
                        relPath: matchingMeta.path,
                        data: patchedMeta.buffer,
                      });
                    }
                  }
                }
              } else if (lowerInner.endsWith('.json')) {
                const parsed = JSON.parse(origBuf.toString('utf8')) as unknown;
                let updated = false;
                for (const item of itemEntries) {
                  if (setNestedJsonValue(parsed, item.context, item.target)) {
                    updated = true;
                  }
                }
                if (updated) {
                  patchedPakEntries.push({
                    relPath: matchedPakEntry.path,
                    data: Buffer.from(JSON.stringify(parsed, null, 2), 'utf8'),
                  });
                }
              } else if (lowerInner.endsWith('.po')) {
                const transMap = new Map(itemEntries.map((e) => [e.source, e.target]));
                const patchedPo = patchPoContent(origBuf.toString('utf8'), transMap);
                if (patchedPo.updated) {
                  patchedPakEntries.push({
                    relPath: matchedPakEntry.path,
                    data: Buffer.from(patchedPo.text, 'utf8'),
                  });
                }
              } else if (lowerInner.endsWith('.csv') || lowerInner.endsWith('.tsv')) {
                const delimiter = lowerInner.endsWith('.tsv') ? '\t' : ',';
                const prefix = lowerInner.endsWith('.tsv') ? 'TSV' : 'CSV';
                const patchedTable = patchDelimitedTableText(
                  origBuf.toString('utf8'),
                  itemEntries,
                  delimiter,
                  prefix,
                );
                if (patchedTable.updated) {
                  patchedPakEntries.push({
                    relPath: matchedPakEntry.path,
                    data: Buffer.from(patchedTable.text, 'utf8'),
                  });
                }
              }
            } catch {
              continue;
            }
          }

          // Vá các phông chữ .ufont/.ttf/.otf (TTF/OTF thô) bị thiếu dấu tiếng Việt bên trong .pak
          const ufontEntries = scan.entries.filter(
            (e) =>
              !e.encrypted &&
              e.uncompressedSize > 256 &&
              e.uncompressedSize <= 16 * 1024 * 1024 &&
              /\.(ufont|ttf|otf)$/i.test(e.path) &&
              !/^engine\//i.test(e.path) &&
              !/\/engine\//i.test(e.path),
          );
          if (ufontEntries.length > 0) {
            const fontCache = new Map<string, Buffer>();
            for (const uf of ufontEntries) {
              if (
                patchedPakEntries.some((p) => p.relPath.toLowerCase() === uf.path.toLowerCase())
              ) {
                continue;
              }
              try {
                const ufBuf = await extractUnrealPakEntryData(srcPakPath, uf);
                const insp = inspectFontBuffer(ufBuf);
                if (!insp.valid || insp.coveragePercent >= 100) continue;
                const hint = inferFontStyleHint([basename(uf.path), input.fontName || '']);
                let replacementBuf = fontCache.get(hint);
                if (!replacementBuf) {
                  const resolved = await resolveVietnameseTtfBuffer(
                    input.fontFilePath,
                    input.fontName,
                    hint,
                  );
                  if (resolved) {
                    replacementBuf = resolved.buffer;
                    fontCache.set(hint, replacementBuf);
                  }
                }
                if (replacementBuf) {
                  patchedPakEntries.push({
                    relPath: uf.path,
                    data: replacementBuf,
                  });
                }
              } catch {
                continue;
              }
            }
          }
        } catch {
          continue;
        }
      }

      if (unrealFTextEntries.length > 0) {
        const ftextPrefix =
          relContentBase || detectedUprojectPrefix || basename(contentBaseDir) || '';
        const enLocresRel = ftextPrefix
          ? `${ftextPrefix}/Content/Localization/Game/en/Game.locres`
          : 'Content/Localization/Game/en/Game.locres';
        const viLocresRel = ftextPrefix
          ? `${ftextPrefix}/Content/Localization/Game/vi/Game.locres`
          : 'Content/Localization/Game/vi/Game.locres';
        const locresData = buildLocresV2Buffer(unrealFTextEntries);
        if (input.addAndSelectVietnamese === false) {
          if (!patchedPakEntries.some((p) => p.relPath.toLowerCase() === enLocresRel.toLowerCase())) {
            patchedPakEntries.push({ relPath: enLocresRel, data: locresData });
          }
        } else {
          if (!patchedPakEntries.some((p) => p.relPath.toLowerCase() === viLocresRel.toLowerCase())) {
            patchedPakEntries.push({ relPath: viLocresRel, data: locresData });
          }
          if (!patchedPakEntries.some((p) => p.relPath.toLowerCase() === enLocresRel.toLowerCase())) {
            patchedPakEntries.push({ relPath: enLocresRel, data: locresData });
          }
        }
      }

      if (patchedPakEntries.length > 0) {
        const firstProjPrefix = patchedPakEntries[0]?.relPath.match(/^([^/]+)\/Content\//i)?.[1];
        const iniProjectPrefix =
          relContentBase || firstProjPrefix || detectedUprojectPrefix || basename(contentBaseDir) || '';

        if (baseDefaultEngineText === null && !blockedDefaultEngine) {
          const diskDefaultEngine = join(contentBaseDir, 'Config', 'DefaultEngine.ini');
          if (existsSync(diskDefaultEngine)) {
            try {
              baseDefaultEngineText = await readFile(diskDefaultEngine, 'utf8');
            } catch {
              // Bỏ qua nếu không đọc được
            }
          }
        }

        if (baseDefaultEngineText !== null && !blockedDefaultEngine) {
          const defaultEngineRel =
            baseDefaultEnginePath ||
            (iniProjectPrefix
              ? `${iniProjectPrefix}/Config/DefaultEngine.ini`
              : 'Config/DefaultEngine.ini');
          if (
            !patchedPakEntries.some(
              (p) => p.relPath.toLowerCase() === defaultEngineRel.toLowerCase(),
            )
          ) {
            const engUpdates: Array<{ section: string; key: string; value: string }> = [
              {
                section: 'ConsoleVariables',
                key: 'Localization.AlwaysLoadNativeLocalizationDataDuringInitialization',
                value: '1',
              },
            ];
            if (input.addAndSelectVietnamese !== false) {
              engUpdates.push(
                { section: 'Internationalization', key: 'Culture', value: selectedUnrealTargetCulture },
                { section: 'Internationalization', key: 'Language', value: selectedUnrealTargetCulture },
                { section: 'Internationalization', key: 'Locale', value: selectedUnrealTargetCulture },
              );
            }
            patchedPakEntries.push({
              relPath: defaultEngineRel,
              data: Buffer.from(mergeUnrealIniConfig(baseDefaultEngineText, engUpdates), 'utf8'),
            });
          }
        }

        if (input.addAndSelectVietnamese !== false && !blockedUserSettings) {
          const settingsIniRel =
            baseUserSettingsPath ||
            (iniProjectPrefix
              ? `${iniProjectPrefix}/Config/DefaultGameUserSettings.ini`
              : 'Config/DefaultGameUserSettings.ini');
          if (
            !patchedPakEntries.some((p) => p.relPath.toLowerCase() === settingsIniRel.toLowerCase())
          ) {
            const mergedUserSettings = mergeUnrealIniConfig(baseUserSettingsText, [
              { section: 'Internationalization', key: 'Language', value: selectedUnrealTargetCulture },
              { section: 'Internationalization', key: 'Locale', value: selectedUnrealTargetCulture },
              { section: 'Internationalization', key: 'Culture', value: selectedUnrealTargetCulture },
            ]);
            patchedPakEntries.push({
              relPath: settingsIniRel,
              data: Buffer.from(mergedUserSettings, 'utf8'),
            });
          }
        }

        if (input.addAndSelectVietnamese !== false) {
          const projectNames = Array.from(
            new Set(
              [
                iniProjectPrefix,
                detectedUprojectPrefix,
                basename(contentBaseDir),
                input.gameName.replace(/[^A-Za-z0-9_-]/g, ''),
              ]
                .map((s) => s.trim())
                .filter(Boolean),
            ),
          );
          if (projectNames.length > 0) {
            unrealPostInstall = {
              projectNames,
              targetCulture: selectedUnrealTargetCulture,
            };
          }
        }

        // Đặt trực tiếp trong Content/Paks/*_P.pak để mọi bản Unreal Engine 4/5 (kể cả game không quét ~mods) tự động nạp ưu tiên cao hơn gói gốc
        const modPakRel = relContentBase
          ? `${relContentBase}/Content/Paks/HOKAVH_Vi_999_P.pak`
          : 'Content/Paks/HOKAVH_Vi_999_P.pak';

        const targetPakVersion =
          detectedPakVersion >= 12
            ? 12
            : detectedPakVersion >= 10 || detectedPakVersion === 0
              ? 11
              : detectedPakVersion <= 7
                ? 7
                : 8;

        const modPakBuf = buildUncompressedUnrealPakBuffer(patchedPakEntries, {
          pakVersion: targetPakVersion,
        });
        const destModPak = join(payloadDir, modPakRel);
        await mkdir(dirname(destModPak), { recursive: true });
        await writeFile(destModPak, modPakBuf);
        manifestFiles.push({
          packageRelative: modPakRel,
          gameRelative: modPakRel,
          mode: 'add',
        });

        // UE5 bật bUseIoStore=True sẽ từ chối mount .pak nếu thiếu cặp .utoc / .ucas đi kèm ("utoc not found")
        if (ioStoreInfo.hasIoStore) {
          const companion = buildEmptyUnrealUtocBuffer({
            tocVersion: ioStoreInfo.tocVersion,
            compressionBlockSize: ioStoreInfo.compressionBlockSize,
            containerSeed: modPakRel,
          });
          const modUtocRel = modPakRel.replace(/\.pak$/i, '.utoc');
          const modUcasRel = modPakRel.replace(/\.pak$/i, '.ucas');
          await writeFile(join(payloadDir, modUtocRel), companion.utoc);
          await writeFile(join(payloadDir, modUcasRel), companion.ucas);
          manifestFiles.push(
            {
              packageRelative: modUtocRel,
              gameRelative: modUtocRel,
              mode: 'add',
            },
            {
              packageRelative: modUcasRel,
              gameRelative: modUcasRel,
              mode: 'add',
            },
          );
        }
      }
    }

    for (const [assetRel, textAssetMap] of unityAssetGroups.entries()) {
      const srcAssetPath = join(input.gamePath, assetRel);
      if (!existsSync(srcAssetPath)) continue;

      try {
        const sourceBuf = await readFile(srcAssetPath);
        const patched = patchUnitySerializedFileBuffer(
          sourceBuf,
          textAssetMap,
          input.addAndSelectVietnamese !== false,
        );
        if (patched) {
          const destAsset = join(payloadDir, assetRel);
          await mkdir(dirname(destAsset), { recursive: true });
          await writeFile(destAsset, patched.buffer);
          manifestFiles.push({
            packageRelative: assetRel,
            gameRelative: assetRel,
            mode: 'replace',
          });
        }
      } catch {
        // Bỏ qua nếu .assets không vá được
      }
    }

    for (const [bundleRel, blobMap] of unityFsGroups.entries()) {
      const srcBundlePath = join(input.gamePath, bundleRel);
      if (!existsSync(srcBundlePath)) continue;
      try {
        const bundleBuf = await readFile(srcBundlePath);
        const blobs = extractUnityFsSerializedBlobs(bundleBuf);
        if (blobs.length === 0) continue;

        const blobPatches = new Map<string, Buffer>();
        for (const blob of blobs) {
          const assetMap = blobMap.get(blob.name);
          if (!assetMap) continue;
          const patched = patchUnitySerializedFileBuffer(
            blob.data,
            assetMap,
            input.addAndSelectVietnamese !== false,
          );
          if (patched) {
            blobPatches.set(blob.name, patched.buffer);
          }
        }
        if (blobPatches.size > 0) {
          const rebuilt = patchUnityFsBundle(bundleBuf, blobPatches);
          if (rebuilt.patchedCount > 0) {
            const destBundle = join(payloadDir, bundleRel);
            await mkdir(dirname(destBundle), { recursive: true });
            await writeFile(destBundle, rebuilt.buffer);
            manifestFiles.push({
              packageRelative: bundleRel,
              gameRelative: bundleRel,
              mode: 'replace',
            });
          }
        }
      } catch {
        // Bỏ qua nếu UnityFS bundle không vá được
      }
    }

    for (const [pckRel, innerMap] of godotPckGroups.entries()) {
      const srcPckPath = join(input.gamePath, pckRel);
      if (!existsSync(srcPckPath)) continue;
      try {
        const pckEntries = await readGodotPckIndex(srcPckPath);
        if (pckEntries.length === 0) continue;
        const entryByLower = new Map(pckEntries.map((e) => [e.path.toLowerCase(), e]));
        const pckReplacements = new Map<string, Buffer>();

        for (const [innerPath, fileEntries] of innerMap.entries()) {
          const matchedEntry = entryByLower.get(innerPath.toLowerCase());
          if (!matchedEntry) continue;
          const rawText = (await extractGodotPckEntry(srcPckPath, matchedEntry)).toString('utf8');
          const lowerInner = innerPath.toLowerCase();
          const patched = patchStructuredOrScriptText(rawText, fileEntries, lowerInner, {
            addAndSelectVietnamese: input.addAndSelectVietnamese !== false,
          });
          if (patched?.updated) {
            pckReplacements.set(matchedEntry.path, Buffer.from(patched.text, 'utf8'));
          }
        }

        if (pckReplacements.size > 0) {
          const destPck = join(payloadDir, pckRel);
          const count = await patchGodotPckEntries(srcPckPath, destPck, pckReplacements);
          if (count > 0) {
            manifestFiles.push({
              packageRelative: pckRel,
              gameRelative: pckRel,
              mode: 'replace',
            });
          }
        }
      } catch {
        // Bỏ qua nếu .pck không vá được
      }
    }

    for (const [archiveRel, innerMap] of zipGroups.entries()) {
      try {
        const srcArchive = join(input.gamePath, archiveRel);
        const zipFontPaths: string[] = [];
        const zipCssPaths: string[] = [];
        const zipWoffPaths: string[] = [];
        const origEntries = await readZipMatchedEntries(
          srcArchive,
          (name) => {
            const lower = name.toLowerCase();
            if (lower.endsWith('.ttf') || lower.endsWith('.otf')) {
              zipFontPaths.push(name);
              return true;
            }
            if (lower.endsWith('.woff') || lower.endsWith('.woff2')) {
              zipWoffPaths.push(name);
              return false;
            }
            if (lower === 'style.css' || lower.endsWith('/style.css')) {
              zipCssPaths.push(name);
              return true;
            }
            return innerMap.has(name) || lower === 'data.json';
          },
          64 * 1024 * 1024,
        );
        const replacements = new Map<string, Buffer>();

        const styleHint = inferFontStyleHint([
          ...zipFontPaths,
          ...zipWoffPaths,
          input.fontName || '',
        ]);
        const resolvedTtf = await resolveVietnameseTtfBuffer(
          input.fontFilePath,
          input.fontName,
          styleHint,
        );

        // Phát hiện & tự động mở rộng bảng SpriteFont của Construct 3 để hỗ trợ đủ 134 ký tự tiếng Việt
        let spriteFontCharset = '';
        const dataJsonBuf = origEntries.get('data.json');
        if (dataJsonBuf) {
          const dataJsonText = dataJsonBuf.toString('utf8');
          const referencedPngUrls = new Set<string>();
          try {
            const parsedData = JSON.parse(dataJsonText) as { project?: unknown[] };
            const objTypes = Array.isArray(parsedData.project?.[3])
              ? (parsedData.project![3] as unknown[])
              : [];
            for (const rawDef of objTypes) {
              if (!Array.isArray(rawDef) || rawDef[1] !== 31) continue;
              const tex = rawDef[6];
              if (Array.isArray(tex) && typeof tex[0] === 'string' && tex[6] !== true) {
                referencedPngUrls.add(tex[0]);
              }
            }
          } catch {
            // Bỏ qua nếu data.json không parse được
          }

          if (referencedPngUrls.size > 0) {
            const pngEntries = await readZipMatchedEntries(
              srcArchive,
              (name) => referencedPngUrls.has(name),
              32 * 1024 * 1024,
            );
            const neededTexts: string[] = [];
            for (const fileEntries of innerMap.values()) {
              for (const item of fileEntries) {
                if (item.target) neededTexts.push(item.target);
              }
            }

            const sfExtended = await extendConstruct3SpriteFonts({
              dataJsonText,
              readImageEntry: (url) => pngEntries.get(url),
              ttfFontPath: resolvedTtf?.path ?? null,
              neededTexts,
            });

            if (sfExtended.patchedDataJsonText) {
              replacements.set('data.json', Buffer.from(sfExtended.patchedDataJsonText, 'utf8'));
              for (const [imgPath, imgBuf] of sfExtended.imageReplacements.entries()) {
                replacements.set(imgPath, imgBuf);
              }
            }
            if (
              sfExtended.extendedSheetCount === 0 &&
              sfExtended.remainingLimitedCharsets.length > 0
            ) {
              spriteFontCharset = sfExtended.remainingLimitedCharsets[0] || '';
            }
          } else {
            const fontIdx = dataJsonText.indexOf('"font_languages"');
            const searchSlice =
              fontIdx >= 0
                ? dataJsonText.slice(fontIdx, fontIdx + 16000)
                : dataJsonText.slice(0, 64000);
            const fontLangMatch = searchSlice.match(
              /,\s*(?:true|false),\s*\d+,\s*\d+,\s*"([A-Za-z][^"]{15,400})"/,
            );
            if (fontLangMatch?.[1]) {
              spriteFontCharset = fontLangMatch[1];
            }
          }
        }

        // Vá các font TTF/OTF thiếu dấu tiếng Việt (hoặc theo lựa chọn thủ công của người dùng)
        const manualUserFont = Boolean(input.fontFilePath?.trim());
        if (zipFontPaths.length > 0 && resolvedTtf) {
          for (const fontInnerPath of zipFontPaths) {
            if (manualUserFont) {
              replacements.set(fontInnerPath, resolvedTtf.buffer);
              continue;
            }
            const origFontBuf = origEntries.get(fontInnerPath);
            if (!origFontBuf) continue;
            const insp = inspectFontBuffer(origFontBuf);
            if (!insp.valid || insp.coveragePercent < 100) {
              replacements.set(fontInnerPath, resolvedTtf.buffer);
            }
          }
        } else if (zipWoffPaths.length > 0 && zipCssPaths.length > 0 && resolvedTtf) {
          replacements.set('fonts/hokavh_vi.ttf', resolvedTtf.buffer);
          for (const cssPath of zipCssPaths) {
            const origCss = origEntries.get(cssPath)?.toString('utf8');
            if (!origCss || !/@font-face/i.test(origCss)) continue;
            const patchedCss = origCss.replace(
              /url\((['"]?)[^)'"]+\.(?:woff2?|ttf|otf)\1\)/gi,
              `url('fonts/hokavh_vi.ttf')`,
            );
            if (patchedCss !== origCss) {
              replacements.set(cssPath, Buffer.from(patchedCss, 'utf8'));
            }
          }
        }

        for (const [innerPath, fileEntries] of innerMap.entries()) {
          const origBuf = origEntries.get(innerPath);
          if (!origBuf) continue;
          const lowerInner = innerPath.toLowerCase();
          const rawText = origBuf.toString('utf8');
          const patched = patchStructuredOrScriptText(rawText, fileEntries, lowerInner, {
            addAndSelectVietnamese: input.addAndSelectVietnamese !== false,
            spriteFontCharset,
          });
          if (patched?.updated) {
            replacements.set(innerPath, Buffer.from(patched.text, 'utf8'));
          }
        }

        if (replacements.size > 0) {
          const destArchive = join(payloadDir, archiveRel);
          const patchedCount = await patchZipEntries(srcArchive, destArchive, replacements);
          if (patchedCount > 0) {
            manifestFiles.push({
              packageRelative: archiveRel,
              gameRelative: archiveRel,
              mode: 'replace',
            });
          }
        }
      } catch {
        // Bỏ qua nếu không vá được gói ZIP
      }
    }

    for (const [asarRel, innerMap] of asarGroups.entries()) {
      const srcAsarPath = join(input.gamePath, asarRel);
      if (!existsSync(srcAsarPath)) continue;
      try {
        const asarEntries = await readElectronAsarIndex(srcAsarPath);
        if (asarEntries.length === 0) continue;
        const entryByLower = new Map(asarEntries.map((e) => [e.path.toLowerCase(), e]));
        const asarReplacements = new Map<string, Buffer>();

        for (const [innerPath, fileEntries] of innerMap.entries()) {
          const matchedEntry = entryByLower.get(innerPath.toLowerCase());
          if (!matchedEntry) continue;
          const rawText = (await extractElectronAsarEntry(srcAsarPath, matchedEntry)).toString('utf8');
          const patched = patchStructuredOrScriptText(rawText, fileEntries, innerPath.toLowerCase(), {
            addAndSelectVietnamese: input.addAndSelectVietnamese !== false,
            prettyJson: true,
          });
          if (patched?.updated) {
            asarReplacements.set(matchedEntry.path, Buffer.from(patched.text, 'utf8'));
          }
        }

        if (asarReplacements.size > 0) {
          const destAsar = join(payloadDir, asarRel);
          const count = await patchElectronAsarEntries(srcAsarPath, destAsar, asarReplacements);
          if (count > 0) {
            manifestFiles.push({
              packageRelative: asarRel,
              gameRelative: asarRel,
              mode: 'replace',
            });
          }
        }
      } catch {
        // Bỏ qua nếu .asar không vá được
      }
    }

    for (const [relFile, fileEntries] of byFile.entries()) {
      const srcPath = join(input.gamePath, relFile);
      const lower = relFile.toLowerCase();
      if (!existsSync(srcPath)) continue;

      if (lower.endsWith('.locres')) {
        try {
          const origBuf = await readFile(srcPath);
          const transByNsKey = new Map<string, string>();
          for (const item of fileEntries) {
            const m = item.context.match(/UE LocRes \[(.*?)::(.*?)\]$/);
            if (m) {
              transByNsKey.set(`${m[1]}::${m[2]}`, item.target);
            }
          }
          const patchedLocres = patchLocresBuffer(origBuf, transByNsKey);
          if (patchedLocres.patchedCount > 0) {
            const normRel = relFile.replace(/\\/g, '/');
            const locMetaRel = normRel.replace(/\/[^/]+\/([^/]+)\.locres$/i, '/$1.locmeta');
            const locMetaSrc = join(input.gamePath, locMetaRel);
            let compiledCultures: string[] = [];
            let origMetaBuf: Buffer | null = null;
            if (locMetaRel !== normRel && existsSync(locMetaSrc)) {
              try {
                origMetaBuf = await readFile(locMetaSrc);
                compiledCultures = parseLocmetaCultures(origMetaBuf)?.compiledCultures ?? [];
              } catch {
                origMetaBuf = null;
              }
            }
            const locDirAbs = dirname(dirname(srcPath));
            const siblingCultures = existsSync(locDirAbs)
              ? (await readdir(locDirAbs, { withFileTypes: true }).catch(() => []))
                  .filter((d) => d.isDirectory())
                  .map((d) => d.name)
              : [];
            const uiPlan = detectUnrealLanguageUiPlan({
              compiledCultures,
              siblingCultures,
              hasCompiledUiAssets: true,
            });

            if (input.addAndSelectVietnamese === false) {
              const destLocres = join(payloadDir, normRel);
              await mkdir(dirname(destLocres), { recursive: true });
              await writeFile(destLocres, patchedLocres.buffer);
              manifestFiles.push({
                packageRelative: normRel,
                gameRelative: normRel,
                mode: 'replace',
              });
            } else {
              const targetCulture =
                uiPlan.mode === 'replace-last' && uiPlan.replacedCultureCode
                  ? uiPlan.replacedCultureCode
                  : 'vi';
              const viRel = normRel.replace(
                /\/(?:en|en-US|en_US|english)\/([^/]+\.locres)$/i,
                '/vi/$1',
              );
              const targets = new Set<string>();
              if (uiPlan.mode === 'replace-last' && uiPlan.replacedCultureCode) {
                const lastRel = normRel.replace(
                  /\/(?:en|en-US|en_US|english)\/([^/]+\.locres)$/i,
                  `/${uiPlan.replacedCultureCode}/$1`,
                );
                targets.add(lastRel);
              }
              targets.add(viRel !== normRel ? viRel : normRel);

              for (const tRel of targets) {
                const destLocres = join(payloadDir, tRel);
                await mkdir(dirname(destLocres), { recursive: true });
                await writeFile(destLocres, patchedLocres.buffer);
                manifestFiles.push({
                  packageRelative: tRel,
                  gameRelative: tRel,
                  mode: existsSync(join(input.gamePath, tRel)) ? 'replace' : 'add',
                });
              }

              if (origMetaBuf) {
                const priorityList =
                  uiPlan.mode === 'replace-last' && uiPlan.replacedCultureCode
                    ? [uiPlan.replacedCultureCode, 'vi']
                    : ['vi'];
                const patchedMeta = patchLocmetaBuffer(origMetaBuf, priorityList);
                if (patchedMeta.updated) {
                  const destMeta = join(payloadDir, locMetaRel);
                  await mkdir(dirname(destMeta), { recursive: true });
                  await writeFile(destMeta, patchedMeta.buffer);
                  manifestFiles.push({
                    packageRelative: locMetaRel,
                    gameRelative: locMetaRel,
                    mode: 'replace',
                  });
                }
              }

              const projMatch = normRel.match(/^([^/]+)\/Content\//i);
              const baseDir = await findUnrealContentBaseDir(input.gamePath);
              const pNames = Array.from(
                new Set(
                  [
                    projMatch?.[1] ?? '',
                    basename(baseDir),
                    input.gameName.replace(/[^A-Za-z0-9_-]/g, ''),
                  ]
                    .map((s) => s.trim())
                    .filter(Boolean),
                ),
              );
              if (pNames.length > 0 && !unrealPostInstall) {
                unrealPostInstall = {
                  projectNames: pNames,
                  targetCulture,
                };
              }
            }
            continue;
          }
        } catch {
          // Fall through
        }
      } else if (/\.(png|jpe?g|bmp)$/i.test(lower)) {
        const boxes = fileEntries
          .map((item) => {
            const m = item.context.match(/^OCR Image \[(\d+),(\d+),(\d+),(\d+)\]$/);
            if (!m) return null;
            return {
              x: Number.parseInt(m[1], 10),
              y: Number.parseInt(m[2], 10),
              width: Number.parseInt(m[3], 10),
              height: Number.parseInt(m[4], 10),
              targetText: item.target,
            };
          })
          .filter((b): b is NonNullable<typeof b> => b !== null);
        if (boxes.length > 0) {
          const destImg = join(payloadDir, relFile);
          await mkdir(dirname(destImg), { recursive: true });
          const ok = await renderTranslatedTextOnImage(
            srcPath,
            destImg,
            boxes,
            input.fontFilePath,
          );
          if (ok) {
            manifestFiles.push({
              packageRelative: relFile,
              gameRelative: relFile,
              mode: 'replace',
            });
            continue;
          }
        }
      } else {
        try {
          const rawText = await readFile(srcPath, 'utf8');
          const patched = patchStructuredOrScriptText(rawText, fileEntries, lower, {
            addAndSelectVietnamese: input.addAndSelectVietnamese !== false,
            prettyJson: true,
          });
          if (patched?.updated) {
            const destPath = join(payloadDir, relFile);
            await mkdir(dirname(destPath), { recursive: true });
            await writeFile(destPath, patched.text, 'utf8');
            manifestFiles.push({
              packageRelative: relFile,
              gameRelative: relFile,
              mode: 'replace',
            });
            continue;
          }
        } catch {
          // Fall through to standalone bundle
        }
      }
    }

    const bundleRel = 'hokavh_vi_localization.json';
    await writeFile(
      join(payloadDir, bundleRel),
      JSON.stringify(
        {
          game: input.gameName,
          engine: input.engine,
          version: input.version,
          translations: preparedEntries.map((e) => ({
            file: e.file,
            context: e.context,
            source: e.source,
            target: e.target,
          })),
        },
        null,
        2,
      ),
      'utf8',
    );
    manifestFiles.push({
      packageRelative: bundleRel,
      gameRelative: bundleRel,
      mode: 'add',
    });

    if (copiedFontName && effectiveFontPath) {
      const fontRel = `hokavh_fonts/${copiedFontName}`;
      const fontDest = join(payloadDir, fontRel);
      await mkdir(dirname(fontDest), { recursive: true });
      await copyFile(effectiveFontPath, fontDest);
      manifestFiles.push({
        packageRelative: fontRel,
        gameRelative: fontRel,
        mode: 'add',
      });
    }
  }

  let overlayIncluded = false;
  if (input.useDirectXOverlay !== false) {
    const antiCheat = await scanAntiCheat(input.gamePath);
    if (antiCheat.detected) {
      if (input.useDirectXOverlay === true) {
        throw new Error(
          `Phát hiện Anti-Cheat (${antiCheat.systems.join(', ')}). HOKAVH đã chặn đóng gói Proxy DLL DirectX để bảo vệ tài khoản của bạn. Hãy tắt tùy chọn Overlay DirectX khi đóng gói.`,
        );
      }
    } else {
      const dllStatus = getOverlayDllStatus();
      if (!dllStatus.available || !dllStatus.dllPath) {
        if (input.useDirectXOverlay === true) {
          throw new Error(
            `Chưa tìm thấy tệp hokavh_overlay.dll tại ${dllStatus.expectedPath}. Hãy biên dịch packages/overlay-dll bằng Cargo trước khi đóng gói Overlay DirectX.`,
          );
        }
      } else {
        const proxyName = input.overlayProxyName === 'dxgi.dll' ? 'dxgi.dll' : 'version.dll';
        const overlayPrefixes: string[] = [];
        if (input.engine === 'Unreal Engine') {
          const unrealContentBase = await findUnrealContentBaseDir(input.gamePath);
          const binariesRoot = join(unrealContentBase, 'Binaries');
          const preferredPlatforms = ['Win64', 'WinGDK', 'Win32'];
          const seenBinaryDirs = new Set<string>();

          for (const plat of preferredPlatforms) {
            const candidateDir = join(binariesRoot, plat);
            if (existsSync(candidateDir)) {
              const relDir = relative(input.gamePath, candidateDir).replace(/\\/g, '/');
              if (!seenBinaryDirs.has(relDir.toLowerCase())) {
                seenBinaryDirs.add(relDir.toLowerCase());
                overlayPrefixes.push(relDir ? `${relDir}/` : '');
              }
            }
          }

          if (overlayPrefixes.length === 0 && existsSync(binariesRoot)) {
            const subDirs = await readdir(binariesRoot, { withFileTypes: true }).catch(() => []);
            for (const sub of subDirs) {
              if (!sub.isDirectory() || /^crash/i.test(sub.name)) continue;
              const subPath = join(binariesRoot, sub.name);
              const subFiles = await readdir(subPath).catch(() => []);
              if (subFiles.some((f) => f.toLowerCase().endsWith('.exe'))) {
                const relDir = relative(input.gamePath, subPath).replace(/\\/g, '/');
                overlayPrefixes.push(relDir ? `${relDir}/` : '');
              }
            }
          }
        }
        if (overlayPrefixes.length === 0) {
          overlayPrefixes.push('');
        }

        const overlayConfigJson = JSON.stringify(
          {
            creditsText: effectiveCreditText,
            splashSeconds: input.overlaySplashSeconds ?? 4.5,
            showCornerWatermark: input.showCreditsBanner !== false,
            toggleHotkey: 'Shift+V',
          },
          null,
          2,
        );

        for (const relPrefix of overlayPrefixes) {
          const dllRel = `${relPrefix}${proxyName}`;
          const dllDest = join(payloadDir, dllRel);
          await mkdir(dirname(dllDest), { recursive: true });
          await copyFile(dllStatus.dllPath, dllDest);
          manifestFiles.push({
            packageRelative: dllRel,
            gameRelative: dllRel,
            mode: 'add',
          });

          const configRel = `${relPrefix}hokavh_overlay.json`;
          const configDest = join(payloadDir, configRel);
          await writeFile(configDest, overlayConfigJson, 'utf8');
          manifestFiles.push({
            packageRelative: configRel,
            gameRelative: configRel,
            mode: 'add',
          });
        }
        overlayIncluded = true;
      }
    }
  }

  const builtAt = new Date().toISOString();
  const manifest: PackageManifest = {
    packageId,
    packageName,
    projectId: input.projectId,
    projectName: input.projectName,
    gameName: input.gameName,
    engine: input.engine,
    platform: input.platform,
    version: input.version,
    preferSafeMod: input.preferSafeMod,
    fontFileName: copiedFontName,
    translatedCount: translatedEntries.length,
    builtAt,
    releaseNotes: input.releaseNotes,
    files: manifestFiles,
    ...(unrealPostInstall ? { unrealPostInstall } : {}),
  };

  await writeFile(
    join(packageDir, 'hokapack-manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );

  return {
    packageId,
    packageName,
    packageDir,
    filesWritten: manifestFiles.map((f) => f.gameRelative),
    translatedCount: translatedEntries.length,
    builtAt,
    containsProxyDll: overlayIncluded,
  };
}

export async function installLocalizationPackage(params: {
  packageDir: string;
  gamePath: string;
  gameName: string;
  backupsDir: string;
  autoBackup: boolean;
}): Promise<InstallPackageResult> {
  if (!existsSync(params.gamePath)) {
    throw new Error('Thư mục cài đặt game không tồn tại trên máy.');
  }

  const manifestPath = join(params.packageDir, 'hokapack-manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error('Không tìm thấy gói Việt hóa đã đóng gói. Hãy chạy Đóng gói trước.');
  }

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as PackageManifest;
  const hasProxyDll = manifest.files.some((item) =>
    /(^|[\\/])(version|dxgi)\.dll$/i.test(item.gameRelative),
  );
  if (hasProxyDll) {
    const antiCheat = await scanAntiCheat(params.gamePath);
    if (antiCheat.detected) {
      throw new Error(
        `Gói này có chứa Proxy DLL DirectX (version.dll / dxgi.dll) nhưng thư mục game lại có Anti-Cheat (${antiCheat.systems.join(', ')}). HOKAVH đã hủy cài đặt để tránh nguy cơ bị chặn hoặc khóa tài khoản.`,
      );
    }
  }

  let backupFolderPath: string | undefined;

  if (params.autoBackup) {
    const replaceTargets = manifest.files
      .filter((item) => item.mode === 'replace')
      .map((item) => item.gameRelative);
    const backupRes =
      replaceTargets.length > 0
        ? await backupExactFiles({
            gameName: params.gameName,
            gamePath: params.gamePath,
            relativeFiles: replaceTargets,
            backupsDir: params.backupsDir,
          })
        : await createGameBackup({
            gameName: params.gameName,
            gamePath: params.gamePath,
            backupsDir: params.backupsDir,
          });
    backupFolderPath = backupRes.backupFolderPath;
  }

  const payloadDir = join(params.packageDir, 'payload');
  if (existsSync(payloadDir)) {
    await copyDirFiles(payloadDir, params.gamePath);
  }

  const savedIniBackups: Array<{ path: string; originalContent: string }> = [];
  if (manifest.unrealPostInstall?.targetCulture && manifest.unrealPostInstall.projectNames.length > 0) {
    const iniPaths = findUnrealSavedUserSettingsPaths(
      manifest.unrealPostInstall.projectNames,
      undefined,
      params.gamePath,
    );
    for (const iniPath of iniPaths) {
      try {
        const originalContent = await readFile(iniPath, 'utf8');
        const nextContent = mergeUnrealIniConfig(originalContent, [
          {
            section: 'Internationalization',
            key: 'Culture',
            value: manifest.unrealPostInstall.targetCulture,
          },
          {
            section: 'Internationalization',
            key: 'Language',
            value: manifest.unrealPostInstall.targetCulture,
          },
          {
            section: 'Internationalization',
            key: 'Locale',
            value: manifest.unrealPostInstall.targetCulture,
          },
        ]);
        if (nextContent !== originalContent) {
          savedIniBackups.push({ path: iniPath, originalContent });
          await writeFile(iniPath, nextContent, 'utf8');
        }
      } catch {
        // Bỏ qua nếu GameUserSettings.ini cục bộ đang bị khóa hoặc không ghi được
      }
    }
  }

  const receipt: InstallReceipt = {
    installedAt: new Date().toISOString(),
    packageId: manifest.packageId,
    packageName: manifest.packageName,
    backupFolderPath,
    installedFiles: manifest.files.map((f) => ({
      gameRelative: f.gameRelative,
      mode: f.mode,
    })),
    ...(savedIniBackups.length > 0 ? { savedIniBackups } : {}),
  };

  await writeFile(
    join(params.gamePath, '.hokavh-installed.json'),
    JSON.stringify(receipt, null, 2),
    'utf8',
  );

  return {
    installedFiles: manifest.files.map((f) => f.gameRelative),
    backupFolderPath,
    message: `Đã cài đặt ${manifest.files.length} tệp Việt hóa vào "${params.gameName}".`,
  };
}

export async function uninstallLocalizationPackage(params: {
  gamePath: string;
}): Promise<{ removedFilesCount: number; backupFolderPath?: string; deletedBackup?: boolean }> {
  const receiptPath = join(params.gamePath, '.hokavh-installed.json');
  if (!existsSync(receiptPath)) {
    return { removedFilesCount: 0 };
  }

  const receipt = JSON.parse(await readFile(receiptPath, 'utf8')) as InstallReceipt;
  let removedFilesCount = 0;

  for (const item of receipt.installedFiles) {
    if (item.mode === 'add') {
      const targetPath = join(params.gamePath, item.gameRelative);
      if (existsSync(targetPath)) {
        await rm(targetPath, { force: true });
        removedFilesCount += 1;
      }
    }
  }

  // Nếu có sao lưu của tệp bị thay thế ('replace'), khôi phục lại tệp gốc
  if (receipt.backupFolderPath && existsSync(join(receipt.backupFolderPath, 'files'))) {
    for (const item of receipt.installedFiles) {
      if (item.mode === 'replace') {
        const backupFile = join(receipt.backupFolderPath, 'files', item.gameRelative);
        const targetPath = join(params.gamePath, item.gameRelative);
        if (existsSync(backupFile)) {
          await mkdir(dirname(targetPath), { recursive: true });
          await copyFile(backupFile, targetPath);
          removedFilesCount += 1;
        }
      }
    }
  }

  // Khôi phục GameUserSettings.ini dưới %LOCALAPPDATA% nếu đã từng chỉnh ngôn ngữ khi cài
  if (receipt.savedIniBackups?.length) {
    for (const iniBackup of receipt.savedIniBackups) {
      try {
        if (existsSync(iniBackup.path)) {
          await writeFile(iniBackup.path, iniBackup.originalContent, 'utf8');
        }
      } catch {
        // Bỏ qua nếu tệp cấu hình cục bộ không ghi được
      }
    }
  }

  // Tự động dọn dẹp thư mục sao lưu tạm sinh ra khi cài đặt để tối ưu dung lượng ổ đĩa
  let deletedBackup = false;
  if (
    receipt.backupFolderPath &&
    existsSync(receipt.backupFolderPath) &&
    existsSync(join(receipt.backupFolderPath, 'manifest.json'))
  ) {
    try {
      await rm(receipt.backupFolderPath, { recursive: true, force: true });
      deletedBackup = true;
    } catch {
      deletedBackup = false;
    }
  }

  // Dọn thư mục game/tl/vietnamese nếu trống
  const renpyTlDir = join(params.gamePath, 'game', 'tl', 'vietnamese');
  if (existsSync(renpyTlDir)) {
    try {
      const remaining = await readdir(renpyTlDir);
      if (remaining.length === 0) {
        await rm(renpyTlDir, { recursive: true, force: true });
      } else {
        const fontsDir = join(renpyTlDir, 'fonts');
        if (existsSync(fontsDir) && (await readdir(fontsDir)).length === 0) {
          await rm(fontsDir, { recursive: true, force: true });
        }
        if ((await readdir(renpyTlDir)).length === 0) {
          await rm(renpyTlDir, { recursive: true, force: true });
        }
      }
    } catch {
      // Bỏ qua nếu không xóa được thư mục rỗng
    }
  }

  await rm(receiptPath, { force: true });

  return {
    removedFilesCount,
    backupFolderPath: receipt.backupFolderPath,
    deletedBackup,
  };
}

export async function listAvailablePackagesInRoot(projectsDir: string): Promise<string[]> {
  const packagesDir = join(resolveProjectsRoot(projectsDir), 'packages');
  if (!existsSync(packagesDir)) return [];
  try {
    const dirs = await readdir(packagesDir, { withFileTypes: true });
    return dirs
      .filter((d) => d.isDirectory())
      .map((d) => relative(packagesDir, join(packagesDir, d.name)));
  } catch {
    return [];
  }
}
