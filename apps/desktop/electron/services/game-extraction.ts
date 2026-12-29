import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join, relative } from 'node:path';
import {
  extractElectronAsarEntry,
  extractGodotBinaryTranslationStrings,
  extractGodotGdScriptStrings,
  extractGodotPckEntry,
  extractGodotSceneStrings,
  extractRenPyRpaEntry,
  extractRenPyRpycStrings,
  extractSubtitleEntries,
  extractUnityFsSerializedBlobsFromFile,
  readElectronAsarIndex,
  readGodotPckIndex,
  readRenPyRpaIndex,
} from './archive-parsers';
import {
  analyzeGameDirectory,
  decodeTextBuffer,
  readTextFileWithEncoding,
} from './file-analyzer';
import type { DetectedDataFormat, DetectedEncoding, FileCategory, GameAnalysisSummary } from './file-analyzer';
import { ocrImagesOfflineWindows } from './image-ocr';
import { inspectPeBinary } from './pe-inspector';
import {
  extractStructuredUnityLocalizationObjects,
  loadUnityMonoScriptNames,
  parseUnityAssetsFile,
  scanUnityMonoBehaviourStrings,
} from './unity-assets';
import {
  collectUnrealPakFiles,
  extractUnrealFTextEntries,
  extractUnrealPakEntryData,
  findLooseLocresFiles,
  findLooseUnrealFilesByExt,
  getPakFileLabel,
  isPreferredEnglishLocresPath,
  parseLocmetaCultures,
  parseLocresBuffer,
  readLooseFileBuffer,
  readUnrealPakIndex,
} from './unreal-assets';
import { detectUnrealLanguageUiPlan } from './language-ui';
import { readZipMatchedEntries } from './zip-archive';

export type ExtractScopeInput = {
  dialogue: boolean;
  uiAndMenu: boolean;
  itemsAndSkills: boolean;
  systemNotes: boolean;
};

export type ExtractParserConfig = {
  encodingOverride?: DetectedEncoding | 'auto';
  customExtensions?: string[];
  customJsonKeys?: string[];
  customRegex?: string;
  includeImagesWithText?: boolean;
  includeSubtitles?: boolean;
};

export type ExtractionFileReport = {
  file: string;
  format: string;
  status: 'ok' | 'skipped' | 'error';
  extractedCount: number;
  message?: string;
};

export type ExtractedTextItem = {
  id: string;
  file: string;
  context: string;
  source: string;
};

export type ExtractGameTextResult = {
  entries: ExtractedTextItem[];
  scannedFiles: string[];
  note: string;
  cancelled?: boolean;
  fileReports?: ExtractionFileReport[];
  analysis?: {
    totalFiles: number;
    totalBytes: number;
    cacheHits: number;
    durationMs: number;
    categoryCounts: Record<FileCategory, number>;
    encodingCounts: Record<string, number>;
  };
};

// Chỉ giới hạn kích thước mỗi tệp đơn lẻ (16 MB) để tránh đọc nhầm file asset nhị phân khổng lồ
const MAX_SINGLE_FILE_BYTES = 16 * 1024 * 1024;

const NON_TRANSLATABLE_EXTENSION_RE =
  /\.(wav|wem|ogg|mp3|flac|aac|m4a|bnk|pck|mp4|webm|avi|mov|mkv|png|jpg|jpeg|webp|gif|bmp|tga|dds|psd|svg|ico|fbx|obj|glb|gltf|blend|prefab|mat|physicmaterial|shader|cginc|hlsl|anim|controller|overridecontroller|unity|asset|resource|ress|dll|exe|so|dylib|bin|dat|pak|vpk|rpa|rpyc|rpy|js|ts|css|html|htm|php|py|cs|cpp|h|json|xml|yaml|yml|ini|cfg|log|txt|csv|tsv|ttf|otf|woff|woff2|bak|tmp|meta)$/i;

const GUID_PATTERN_RE =
  /[{(]?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[)}]?/i;

const TECHNICAL_STANDALONE_TOKEN_RE =
  /^(?:true|false|null|undefined|nan|none|nil|sfx|bgm|vo|wem|wav|ogg|mp3|bnk|guid|uuid|mac|win32|win64|dx11|dx12|vulkan|opengl|metal)$/i;

function isNonTranslatableTechnicalString(trimmed: string): boolean {
  if (TECHNICAL_STANDALONE_TOKEN_RE.test(trimmed)) return true;
  if (/^#[0-9a-f]{3,8}$/i.test(trimmed)) return true;
  if (/^(?:https?:|file:|asset:|res:|user:|steam:|mailto:)/i.test(trimmed)) return true;

  if (!trimmed.includes(' ')) {
    if (GUID_PATTERN_RE.test(trimmed)) return true;
    if (NON_TRANSLATABLE_EXTENSION_RE.test(trimmed)) return true;
    if (/^[A-Za-z0-9_.\-{}[\]]+(?:[\\/][A-Za-z0-9_.\-{}[\]]+)+$/.test(trimmed)) return true;
    if (/^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/.test(trimmed)) return true;
    if (/^[a-z0-9]+(?:\.[a-z0-9_-]+)+$/i.test(trimmed)) return true;
    if (/^[0-9a-f]{16,}$/i.test(trimmed)) return true;
    if (
      /^[a-z][a-zA-Z0-9]*[A-Z0-9][a-zA-Z0-9]*$/.test(trimmed) ||
      /^[A-Z][a-z]+[A-Z][a-zA-Z0-9]*$/.test(trimmed) ||
      /^[A-Za-z]+\d+$/.test(trimmed)
    ) {
      return true;
    }
  } else if (GUID_PATTERN_RE.test(trimmed) && NON_TRANSLATABLE_EXTENSION_RE.test(trimmed)) {
    return true;
  }

  return false;
}

function shouldKeepText(text: string, skipEmptyOrNumeric: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (!skipEmptyOrNumeric) return true;
  if (/^[\d\s.,:;!?+\-*/=_%(){}[\]<>\\/|]+$/.test(trimmed)) return false;
  if (isNonTranslatableTechnicalString(trimmed)) return false;
  return /[a-zA-Z\u00C0-\u1EF9\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(trimmed);
}

const SKIP_DIRS = new Set([
  'renpy',
  'tl',
  'node_modules',
  '.git',
  '.hokavh_manual_backup',
  'easyanticheat',
  'battleye',
  '__pycache__',
  'generatedsoundbanks',
  'soundbanks',
  'wwise',
  'fmod',
  'shaders',
  'materials',
  'animations',
  'steam_settings',
  'goldberg',
  'gse',
  'linkneverdie.com-gse',
  'install-cr',
  'install-cr2',
  '_commonredist',
  'commonredist',
  'redist',
  'directx',
  'logs',
  'saved',
  'crashreportclient',
  'crashreports',
]);

function isSkippedDirName(dirName: string): boolean {
  const lower = dirName.toLowerCase();
  if (SKIP_DIRS.has(lower)) return true;
  // Chỉ bỏ qua thư mục giả lập Steam/GSE (vd: LinkNeverDie.Com-GSE), tuyệt đối không bỏ qua thư mục game chính có tag repack
  if (/(?:^|[._-])gse$|^gse[._-]|^goldberg(?:[._-]|$)/i.test(lower)) return true;
  return false;
}

async function isDirectoryPath(targetPath: string): Promise<boolean> {
  try {
    return (await stat(targetPath)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Tìm thư mục gốc chứa dữ liệu engine: ưu tiên depth 0 (game bản quyền),
 * chỉ quét sâu tối đa 2 cấp nếu gặp thư mục bọc launcher/crack bên ngoài.
 */
async function findNestedDirectories(
  baseDir: string,
  predicate: (dirName: string, fullPath: string) => Promise<boolean> | boolean,
  maxDepth = 2,
): Promise<string[]> {
  const matched: string[] = [];
  const walk = async (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let dirEntries;
    try {
      dirEntries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of dirEntries) {
      if (!entry.isDirectory()) continue;
      if (isSkippedDirName(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      if (await predicate(entry.name, fullPath)) {
        matched.push(fullPath);
      } else if (depth < maxDepth) {
        await walk(fullPath, depth + 1);
      }
    }
  };
  await walk(baseDir, 0);
  return matched;
}

async function collectFiles(
  dir: string,
  extensions: string[],
  maxDepth = 8,
  depth = 0,
): Promise<string[]> {
  if (depth > maxDepth) return [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (isSkippedDirName(entry.name)) {
        continue;
      }
      results.push(...(await collectFiles(fullPath, extensions, maxDepth, depth + 1)));
    } else if (entry.isFile() && extensions.includes(extname(entry.name).toLowerCase())) {
      results.push(fullPath);
    }
  }
  return results;
}

function unescapeRenPyString(value: string): string {
  return value.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function parseRenPyContent(
  fileLabel: string,
  content: string,
  scope: ExtractScopeInput,
  skipEmptyOrNumeric: boolean,
  entries: ExtractedTextItem[],
): number {
  let added = 0;
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    let matchedOnLine = false;

    if (scope.uiAndMenu) {
      const uiMatch =
        trimmed.match(/^(?:textbutton|text|tooltip)\s+(?:_\()?\s*"((?:\\.|[^"\\])+)"/) ??
        trimmed.match(/^"((?:\\.|[^"\\]){2,200})"\s*:\s*$/);
      if (uiMatch?.[1]) {
        const text = unescapeRenPyString(uiMatch[1]);
        if (shouldKeepText(text, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: fileLabel,
            context: 'Ren’Py UI / Menu',
            source: text,
          });
          matchedOnLine = true;
          added += 1;
        }
      }
    }

    if (!matchedOnLine && (scope.dialogue || scope.uiAndMenu)) {
      const gettextMatches = trimmed.matchAll(/_\(\s*"((?:\\.|[^"\\])+)"\s*\)/g);
      for (const gm of gettextMatches) {
        if (!gm[1]) continue;
        const text = unescapeRenPyString(gm[1]);
        if (shouldKeepText(text, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: fileLabel,
            context: 'Ren’Py UI / Chuỗi _()',
            source: text,
          });
          matchedOnLine = true;
          added += 1;
        }
      }
    }

    if (!matchedOnLine && scope.dialogue) {
      if (
        /^(?:define|default|image|transform|style|init|label|screen|scene|show|play|stop|queue|jump|call|return|python|\$)\b/.test(
          trimmed,
        )
      ) {
        continue;
      }
      const sayMatch =
        trimmed.match(/^[a-zA-Z0-9_]+\s+"((?:\\.|[^"\\])+)"/) ??
        trimmed.match(/^"((?:\\.|[^"\\])+)"(?:\s+if\b.*)?$/);
      if (sayMatch?.[1]) {
        const text = unescapeRenPyString(sayMatch[1]);
        if (shouldKeepText(text, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: fileLabel,
            context: 'Lời thoại Ren’Py',
            source: text,
          });
          added += 1;
        }
      }
    }
  }
  return added;
}

async function extractRenPy(
  gamePath: string,
  scope: ExtractScopeInput,
  skipEmptyOrNumeric: boolean,
  encodingOverride?: DetectedEncoding | 'auto',
  signal?: AbortSignal,
): Promise<ExtractGameTextResult> {
  let gameDir = join(gamePath, 'game');
  if (!(await isDirectoryPath(gameDir))) {
    const nested = await findNestedDirectories(
      gamePath,
      async (dirName, fullPath) =>
        dirName.toLowerCase() === 'game' && (await isDirectoryPath(join(fullPath, '..', 'renpy'))),
      2,
    );
    if (nested[0]) gameDir = nested[0];
  }

  const files = await collectFiles(gameDir, ['.rpy'], 8);
  const rpycFiles = await collectFiles(gameDir, ['.rpyc', '.rpymc'], 8);
  const rpaFiles = await collectFiles(gameDir, ['.rpa'], 4);
  const entries: ExtractedTextItem[] = [];
  const scannedFiles: string[] = [];
  const fileReports: ExtractionFileReport[] = [];
  const extractedRpyBaseNames = new Set<string>();

  for (const filePath of files) {
    if (signal?.aborted) break;
    const rel = relative(gamePath, filePath).replace(/\\/g, '/');
    extractedRpyBaseNames.add(rel.replace(/\.rpy$/i, '').toLowerCase());
    try {
      const info = await stat(filePath);
      if (info.size > MAX_SINGLE_FILE_BYTES) {
        fileReports.push({
          file: rel,
          format: 'rpy',
          status: 'skipped',
          extractedCount: 0,
          message: 'Vượt quá giới hạn 16 MB.',
        });
        continue;
      }
      const { text: content } = await readTextFileWithEncoding(filePath, encodingOverride);
      const count = parseRenPyContent(rel, content, scope, skipEmptyOrNumeric, entries);
      if (count > 0) scannedFiles.push(rel);
      fileReports.push({ file: rel, format: 'rpy', status: 'ok', extractedCount: count });
    } catch (err) {
      fileReports.push({
        file: rel,
        format: 'rpy',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : 'Lỗi đọc tệp .rpy.',
      });
    }
  }

  // Trích xuất tệp biên dịch .rpyc rời nếu không có .rpy nguồn tương ứng
  for (const rpycPath of rpycFiles) {
    if (signal?.aborted) break;
    const rel = relative(gamePath, rpycPath).replace(/\\/g, '/');
    const baseKey = rel.replace(/\.rpym?c$/i, '').toLowerCase();
    if (extractedRpyBaseNames.has(baseKey)) continue;
    try {
      const info = await stat(rpycPath);
      if (info.size === 0 || info.size > MAX_SINGLE_FILE_BYTES) continue;
      const buf = await readFile(rpycPath);
      const strings = extractRenPyRpycStrings(buf);
      let count = 0;
      for (let i = 0; i < strings.length; i += 1) {
        const text = strings[i]!;
        if (shouldKeepText(text, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: rel,
            context: `RPYC[${i}]`,
            source: text,
          });
          count += 1;
        }
      }
      if (count > 0) scannedFiles.push(rel);
      fileReports.push({
        file: rel,
        format: 'rpyc',
        status: count > 0 ? 'ok' : 'skipped',
        extractedCount: count,
      });
    } catch (err) {
      fileReports.push({
        file: rel,
        format: 'rpyc',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : 'Lỗi đọc tệp .rpyc.',
      });
    }
  }

  // Quét tiếp bên trong các gói lưu trữ .rpa (RPA-2.0 / RPA-3.0 / RPA-3.2)
  for (const rpaPath of rpaFiles) {
    if (signal?.aborted) break;
    const relRpa = relative(gamePath, rpaPath).replace(/\\/g, '/');
    try {
      const rpaEntries = await readRenPyRpaIndex(rpaPath);
      const rpaBaseSet = new Set(
        rpaEntries
          .filter((e) => /\.rpym?$/i.test(e.path))
          .map((e) => e.path.replace(/\.rpym?$/i, '').toLowerCase()),
      );
      let rpaCount = 0;
      for (const item of rpaEntries) {
        if (signal?.aborted) break;
        const lowerInner = item.path.toLowerCase();
        const isRawRpy = lowerInner.endsWith('.rpy') || lowerInner.endsWith('.rpym');
        const isRpyc = lowerInner.endsWith('.rpyc') || lowerInner.endsWith('.rpymc');
        if (!isRawRpy && !isRpyc) continue;
        if (isRpyc && rpaBaseSet.has(lowerInner.replace(/\.rpym?c$/i, ''))) continue;
        if (item.length <= 0 || item.length > MAX_SINGLE_FILE_BYTES) continue;
        const buf = await extractRenPyRpaEntry(rpaPath, item);
        const label = `${relRpa}::${item.path}`;
        let count = 0;
        if (isRawRpy) {
          const { text } = decodeTextBuffer(buf, encodingOverride);
          count = parseRenPyContent(label, text, scope, skipEmptyOrNumeric, entries);
        } else {
          const strings = extractRenPyRpycStrings(buf);
          for (let i = 0; i < strings.length; i += 1) {
            if (shouldKeepText(strings[i]!, skipEmptyOrNumeric)) {
              entries.push({
                id: randomUUID(),
                file: label,
                context: `RPYC[${i}]`,
                source: strings[i]!,
              });
              count += 1;
            }
          }
        }
        if (count > 0) {
          scannedFiles.push(label);
          rpaCount += count;
        }
      }
      fileReports.push({
        file: relRpa,
        format: 'rpa',
        status: 'ok',
        extractedCount: rpaCount,
        message: `Đã quét ${rpaEntries.length} mục trong gói .rpa.`,
      });
    } catch (err) {
      fileReports.push({
        file: relRpa,
        format: 'rpa',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : 'Không đọc được gói .rpa.',
      });
    }
  }

  return {
    entries,
    scannedFiles,
    fileReports,
    cancelled: Boolean(signal?.aborted),
    note:
      entries.length > 0
        ? `Đã trích xuất toàn bộ ${entries.length} chuỗi từ ${scannedFiles.length} tệp .rpy / .rpyc / .rpa (không giới hạn).`
        : 'Không tìm thấy chuỗi .rpy, .rpyc hoặc bên trong gói .rpa.',
  };
}

function collectRpgEventCommands(
  list: Array<{ code?: number; parameters?: unknown[] }> | undefined,
  rel: string,
  contextPrefix: string,
  skipEmptyOrNumeric: boolean,
  entries: ExtractedTextItem[],
): void {
  for (const cmd of list ?? []) {
    if ((cmd.code === 401 || cmd.code === 405) && typeof cmd.parameters?.[0] === 'string') {
      const text = cmd.parameters[0];
      if (shouldKeepText(text, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: rel,
          context: contextPrefix,
          source: text,
        });
      }
    } else if (cmd.code === 102 && Array.isArray(cmd.parameters?.[0])) {
      for (const choice of cmd.parameters[0]) {
        if (typeof choice === 'string' && shouldKeepText(choice, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: rel,
            context: `${contextPrefix} · Lựa chọn`,
            source: choice,
          });
        }
      }
    }
  }
}

async function extractRpgMakerPlugins(
  gamePath: string,
  skipEmptyOrNumeric: boolean,
  parserConfig: ExtractParserConfig | undefined,
  entries: ExtractedTextItem[],
  scannedFiles: string[],
  fileReports: ExtractionFileReport[],
  signal?: AbortSignal,
): Promise<void> {
  const pluginCandidates = [
    join(gamePath, 'www', 'js', 'plugins.js'),
    join(gamePath, 'js', 'plugins.js'),
  ];
  for (const pluginPath of pluginCandidates) {
    if (signal?.aborted) break;
    const rel = relative(gamePath, pluginPath).replace(/\\/g, '/');
    try {
      const info = await stat(pluginPath);
      if (!info.isFile() || info.size === 0 || info.size > MAX_SINGLE_FILE_BYTES) continue;
      const decoded = await readTextFileWithEncoding(pluginPath, parserConfig?.encodingOverride);
      const eqIdx = decoded.text.indexOf('=');
      if (eqIdx < 0) continue;
      const jsonPart = decoded.text
        .slice(eqIdx + 1)
        .trim()
        .replace(/;\s*$/, '');
      const plugins = JSON.parse(jsonPart) as Array<{
        name?: string;
        status?: boolean;
        parameters?: Record<string, unknown>;
      }>;
      if (!Array.isArray(plugins)) continue;

      const before = entries.length;
      for (const pl of plugins) {
        if (!pl || typeof pl !== 'object' || pl.status === false || !pl.parameters) continue;
        const pluginName = pl.name || 'Plugin';
        for (const [paramKey, paramVal] of Object.entries(pl.parameters)) {
          if (typeof paramVal !== 'string') continue;
          const trimmed = paramVal.trim();
          if (!trimmed || trimmed === 'true' || trimmed === 'false') continue;
          if (/^[#0-9.,\-+]+$/.test(trimmed)) continue;
          if (TECHNICAL_JSON_KEYS.has(paramKey.toLowerCase()) && !trimmed.includes(' ')) continue;
          if (shouldKeepText(trimmed, skipEmptyOrNumeric) && trimmed.length <= 400) {
            entries.push({
              id: randomUUID(),
              file: rel,
              context: `RPG Plugin [${pluginName}] -> ${paramKey}`,
              source: paramVal,
            });
          }
        }
      }
      const added = entries.length - before;
      if (added > 0) scannedFiles.push(rel);
      fileReports.push({
        file: rel,
        format: `RPG Plugins (${decoded.encoding})`,
        status: added > 0 ? 'ok' : 'skipped',
        extractedCount: added,
      });
      break;
    } catch (err) {
      fileReports.push({
        file: rel,
        format: 'RPG Plugins',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

async function extractRpgMaker(
  gamePath: string,
  scope: ExtractScopeInput,
  skipEmptyOrNumeric: boolean,
  parserConfig?: ExtractParserConfig,
  signal?: AbortSignal,
): Promise<ExtractGameTextResult> {
  const candidates = [join(gamePath, 'www', 'data'), join(gamePath, 'data')];
  let dataDir = '';
  for (const dir of candidates) {
    if (await isDirectoryPath(dir)) {
      dataDir = dir;
      break;
    }
  }
  if (!dataDir) {
    const nested = await findNestedDirectories(
      gamePath,
      async (dirName, fullPath) => {
        const lower = dirName.toLowerCase();
        if (lower === 'www' && (await isDirectoryPath(join(fullPath, 'data')))) return true;
        if (lower === 'data' && (await isDirectoryPath(fullPath))) {
          try {
            await stat(join(fullPath, 'System.json'));
            return true;
          } catch {
            return false;
          }
        }
        return false;
      },
      2,
    );
    if (nested[0]) {
      dataDir = nested[0].toLowerCase().endsWith('www') ? join(nested[0], 'data') : nested[0];
    }
  }

  if (!dataDir) {
    return {
      entries: [],
      scannedFiles: [],
      fileReports: [],
      note: 'Không tìm thấy thư mục data/ chứa tệp JSON của RPG Maker (nếu là bản XP/VX/VX Ace dùng tệp .rgssad/.rgss3a cần giải nén trước).',
    };
  }

  const files = await collectFiles(dataDir, ['.json'], 2);
  const entries: ExtractedTextItem[] = [];
  const scannedFiles: string[] = [];
  const fileReports: ExtractionFileReport[] = [];

  for (const filePath of files) {
    if (signal?.aborted) break;
    const rel = relative(gamePath, filePath).replace(/\\/g, '/');
    const lower = rel.toLowerCase();

    try {
      const info = await stat(filePath);
      if (info.size > MAX_SINGLE_FILE_BYTES) {
        fileReports.push({
          file: rel,
          format: 'RPG JSON',
          status: 'skipped',
          extractedCount: 0,
          message: 'Vượt quá giới hạn 16 MB',
        });
        continue;
      }
      const decoded = await readTextFileWithEncoding(filePath, parserConfig?.encodingOverride);
      const parsed = JSON.parse(decoded.text) as unknown;
      const before = entries.length;
      scannedFiles.push(rel);

      if (lower.endsWith('system.json') && parsed && typeof parsed === 'object') {
        const sys = parsed as {
          gameTitle?: string;
          currencyUnit?: string;
          armorTypes?: Array<string | null>;
          elements?: Array<string | null>;
          equipTypes?: Array<string | null>;
          skillTypes?: Array<string | null>;
          weaponTypes?: Array<string | null>;
          terms?: {
            basic?: Array<string | null>;
            commands?: Array<string | null>;
            params?: Array<string | null>;
            messages?: Record<string, string | null>;
          };
        };

        if (scope.uiAndMenu) {
          if (sys.gameTitle && shouldKeepText(sys.gameTitle, skipEmptyOrNumeric)) {
            entries.push({
              id: randomUUID(),
              file: rel,
              context: 'Tên game (System)',
              source: sys.gameTitle,
            });
          }
          if (sys.currencyUnit && shouldKeepText(sys.currencyUnit, skipEmptyOrNumeric)) {
            entries.push({
              id: randomUUID(),
              file: rel,
              context: 'Đơn vị tiền tệ',
              source: sys.currencyUnit,
            });
          }
          for (const group of [
            { items: sys.terms?.commands, label: 'Menu lệnh hệ thống' },
            { items: sys.terms?.basic, label: 'Thuật ngữ cơ bản (HP/MP/LV)' },
            { items: sys.terms?.params, label: 'Chỉ số nhân vật' },
          ]) {
            for (const item of group.items ?? []) {
              if (item && shouldKeepText(item, skipEmptyOrNumeric)) {
                entries.push({
                  id: randomUUID(),
                  file: rel,
                  context: group.label,
                  source: item,
                });
              }
            }
          }
          for (const [msgKey, msgVal] of Object.entries(sys.terms?.messages ?? {})) {
            if (msgVal && shouldKeepText(msgVal, skipEmptyOrNumeric)) {
              entries.push({
                id: randomUUID(),
                file: rel,
                context: `Thông báo hệ thống (${msgKey})`,
                source: msgVal,
              });
            }
          }
        }

        if (scope.itemsAndSkills) {
          for (const group of [
            { items: sys.elements, label: 'Hệ nguyên tố' },
            { items: sys.skillTypes, label: 'Loại kỹ năng' },
            { items: sys.weaponTypes, label: 'Loại vũ khí' },
            { items: sys.armorTypes, label: 'Loại giáp' },
            { items: sys.equipTypes, label: 'Vị trí trang bị' },
          ]) {
            for (const item of group.items ?? []) {
              if (item && shouldKeepText(item, skipEmptyOrNumeric)) {
                entries.push({
                  id: randomUUID(),
                  file: rel,
                  context: group.label,
                  source: item,
                });
              }
            }
          }
        }
      } else if (
        Array.isArray(parsed) &&
        /(items|weapons|armors|skills|states|enemies|actors|classes)\.json$/i.test(lower)
      ) {
        if (scope.itemsAndSkills || scope.dialogue) {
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
            if (obj.name && shouldKeepText(obj.name, skipEmptyOrNumeric)) {
              entries.push({
                id: randomUUID(),
                file: rel,
                context: 'Tên thực thể / vật phẩm / kỹ năng',
                source: obj.name,
              });
            }
            if (obj.nickname && shouldKeepText(obj.nickname, skipEmptyOrNumeric)) {
              entries.push({
                id: randomUUID(),
                file: rel,
                context: 'Biệt danh nhân vật',
                source: obj.nickname,
              });
            }
            if (obj.description && shouldKeepText(obj.description, skipEmptyOrNumeric)) {
              entries.push({
                id: randomUUID(),
                file: rel,
                context: 'Mô tả vật phẩm / kỹ năng',
                source: obj.description,
              });
            }
            if (obj.profile && shouldKeepText(obj.profile, skipEmptyOrNumeric)) {
              entries.push({
                id: randomUUID(),
                file: rel,
                context: 'Tiểu sử nhân vật',
                source: obj.profile,
              });
            }
            for (const msgField of ['message1', 'message2', 'message3', 'message4'] as const) {
              const msg = obj[msgField];
              if (msg && shouldKeepText(msg, skipEmptyOrNumeric)) {
                entries.push({
                  id: randomUUID(),
                  file: rel,
                  context: `Thông báo chiến đấu (${msgField})`,
                  source: msg,
                });
              }
            }
          }
        }
      } else if (scope.dialogue && /map\d+\.json$/i.test(lower) && parsed && typeof parsed === 'object') {
        const mapObj = parsed as {
          displayName?: string;
          events?: Array<{
            name?: string;
            pages?: Array<{
              list?: Array<{ code?: number; parameters?: unknown[] }>;
            }>;
          } | null>;
        };
        if (mapObj.displayName && shouldKeepText(mapObj.displayName, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: rel,
            context: 'Tên bản đồ hiển thị',
            source: mapObj.displayName,
          });
        }
        for (const ev of mapObj.events ?? []) {
          if (!ev) continue;
          for (const page of ev.pages ?? []) {
            collectRpgEventCommands(
              page.list,
              rel,
              `Thoại sự kiện (${ev.name || 'NPC'})`,
              skipEmptyOrNumeric,
              entries,
            );
          }
        }
      } else if (scope.dialogue && /commonevents\.json$/i.test(lower) && Array.isArray(parsed)) {
        for (const ev of parsed) {
          if (!ev || typeof ev !== 'object') continue;
          const commonEv = ev as {
            name?: string;
            list?: Array<{ code?: number; parameters?: unknown[] }>;
          };
          collectRpgEventCommands(
            commonEv.list,
            rel,
            `Sự kiện chung (${commonEv.name || 'CommonEvent'})`,
            skipEmptyOrNumeric,
            entries,
          );
        }
      } else if (scope.dialogue && /troops\.json$/i.test(lower) && Array.isArray(parsed)) {
        for (const troop of parsed) {
          if (!troop || typeof troop !== 'object') continue;
          const tr = troop as {
            name?: string;
            pages?: Array<{ list?: Array<{ code?: number; parameters?: unknown[] }> }>;
          };
          for (const page of tr.pages ?? []) {
            collectRpgEventCommands(
              page.list,
              rel,
              `Thoại trận đấu (${tr.name || 'Troop'})`,
              skipEmptyOrNumeric,
              entries,
            );
          }
        }
      }
      const added = entries.length - before;
      fileReports.push({
        file: rel,
        format: `RPG JSON (${decoded.encoding})`,
        status: added > 0 ? 'ok' : 'skipped',
        extractedCount: added,
      });
    } catch (err) {
      fileReports.push({
        file: rel,
        format: 'RPG JSON',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
  }

  if ((scope.uiAndMenu || scope.systemNotes) && !signal?.aborted) {
    await extractRpgMakerPlugins(
      gamePath,
      skipEmptyOrNumeric,
      parserConfig,
      entries,
      scannedFiles,
      fileReports,
      signal,
    );
  }

  return {
    entries,
    scannedFiles,
    fileReports,
    cancelled: Boolean(signal?.aborted),
    note:
      entries.length > 0
        ? `Đã trích xuất toàn bộ ${entries.length} chuỗi từ ${scannedFiles.length} tệp RPG Maker (bao gồm data/ & plugins.js).`
        : 'Không trích xuất được chuỗi văn bản nào từ dữ liệu RPG Maker.',
  };
}

async function extractGodotGame(
  gamePath: string,
  skipEmptyOrNumeric: boolean,
  parserConfig?: ExtractParserConfig,
  signal?: AbortSignal,
): Promise<ExtractGameTextResult> {
  const entries: ExtractedTextItem[] = [];
  const scannedFiles: string[] = [];
  const fileReports: ExtractionFileReport[] = [];

  // 1. Quét file rời trên đĩa (.tscn, .tres, .gd, .translation, .po, .csv, .tsv, .json, .yaml, phụ đề)
  const looseFiles = await collectFiles(
    gamePath,
    ['.tscn', '.tres', '.gd', '.translation', '.po', '.pot', '.csv', '.tsv', '.json', '.yaml', '.yml', '.srt', '.vtt', '.ass'],
    8,
  );
  for (const filePath of looseFiles) {
    if (signal?.aborted) break;
    const rel = relative(gamePath, filePath).replace(/\\/g, '/');
    const lower = rel.toLowerCase();
    const isSceneOrRes = lower.endsWith('.tscn') || lower.endsWith('.tres');
    const isGd = lower.endsWith('.gd');
    const isBinTrans = lower.endsWith('.translation');
    if (!isSceneOrRes && !isGd && !isBinTrans && !isLocalizationCandidateFile(rel)) continue;

    try {
      const info = await stat(filePath);
      if (info.size > MAX_SINGLE_FILE_BYTES) {
        fileReports.push({
          file: rel,
          format: extname(lower) || 'Godot',
          status: 'skipped',
          extractedCount: 0,
          message: 'Vượt quá giới hạn 16 MB',
        });
        continue;
      }
      const before = entries.length;
      if (isBinTrans) {
        const binBuf = await readFile(filePath);
        const binStrings = extractGodotBinaryTranslationStrings(binBuf);
        binStrings.forEach((txt, idx) => {
          if (shouldKeepText(txt, skipEmptyOrNumeric)) {
            entries.push({
              id: randomUUID(),
              file: rel,
              context: `Godot Translation [${idx}]`,
              source: txt,
            });
          }
        });
        const added = entries.length - before;
        if (added > 0) scannedFiles.push(rel);
        fileReports.push({
          file: rel,
          format: 'Godot Translation (RSRC)',
          status: added > 0 ? 'ok' : 'skipped',
          extractedCount: added,
        });
        continue;
      }

      const decoded = await readTextFileWithEncoding(filePath, parserConfig?.encodingOverride);
      if (isSceneOrRes) {
        const sceneItems = extractGodotSceneStrings(decoded.text);
        for (const item of sceneItems) {
          if (shouldKeepText(item.source, skipEmptyOrNumeric)) {
            entries.push({
              id: randomUUID(),
              file: rel,
              context: item.context,
              source: item.source,
            });
          }
        }
      } else if (isGd) {
        const gdItems = extractGodotGdScriptStrings(decoded.text);
        for (const item of gdItems) {
          if (shouldKeepText(item.source, skipEmptyOrNumeric)) {
            entries.push({
              id: randomUUID(),
              file: rel,
              context: item.context,
              source: item.source,
            });
          }
        }
      } else {
        extractEntriesFromTextContent(rel, decoded.text, skipEmptyOrNumeric, entries, undefined, parserConfig);
      }
      const added = entries.length - before;
      if (added > 0) scannedFiles.push(rel);
      fileReports.push({
        file: rel,
        format: `${extname(lower) || 'Godot'} (${decoded.encoding})`,
        status: added > 0 ? 'ok' : 'skipped',
        extractedCount: added,
      });
    } catch (err) {
      fileReports.push({
        file: rel,
        format: 'Godot Loose',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 2. Quét gói .pck của Godot (GDPC)
  const pckFiles = await collectFiles(gamePath, ['.pck'], 3);
  for (const pckPath of pckFiles) {
    if (signal?.aborted) break;
    const pckRel = relative(gamePath, pckPath).replace(/\\/g, '/');
    try {
      const pckEntries = await readGodotPckIndex(pckPath);
      if (pckEntries.length === 0) {
        fileReports.push({
          file: pckRel,
          format: 'Godot PCK',
          status: 'skipped',
          extractedCount: 0,
          message: 'Gói .pck trống hoặc không chứa bảng mục lục GDPC',
        });
        continue;
      }

      const candidateEntries = pckEntries.filter((e) => {
        const lower = e.path.toLowerCase();
        if (lower.endsWith('.tscn') || lower.endsWith('.tres') || lower.endsWith('.gd') || lower.endsWith('.translation')) {
          return true;
        }
        if (/\.(po|pot|csv|tsv|json|yaml|yml|xml|ini|txt|srt|vtt|ass)$/i.test(lower)) {
          return !isExcludedTextFile(lower, basename(lower));
        }
        return false;
      });

      for (const entry of candidateEntries) {
        if (signal?.aborted) break;
        if (entry.size <= 0 || entry.size > 16 * 1024 * 1024) continue;
        const label = `${pckRel}::${entry.path}`;
        try {
          const buf = await extractGodotPckEntry(pckPath, entry);
          const before = entries.length;
          const lower = entry.path.toLowerCase();
          if (lower.endsWith('.translation')) {
            const binStrings = extractGodotBinaryTranslationStrings(buf);
            binStrings.forEach((txt, idx) => {
              if (shouldKeepText(txt, skipEmptyOrNumeric)) {
                entries.push({
                  id: randomUUID(),
                  file: label,
                  context: `Godot Translation [${idx}]`,
                  source: txt,
                });
              }
            });
            const added = entries.length - before;
            if (added > 0) scannedFiles.push(label);
            fileReports.push({
              file: label,
              format: 'Godot PCK (RSRC Translation)',
              status: added > 0 ? 'ok' : 'skipped',
              extractedCount: added,
            });
            continue;
          }
          const decoded = decodeTextBuffer(buf, parserConfig?.encodingOverride);
          if (lower.endsWith('.tscn') || lower.endsWith('.tres')) {
            for (const item of extractGodotSceneStrings(decoded.text)) {
              if (shouldKeepText(item.source, skipEmptyOrNumeric)) {
                entries.push({
                  id: randomUUID(),
                  file: label,
                  context: item.context,
                  source: item.source,
                });
              }
            }
          } else if (lower.endsWith('.gd')) {
            for (const item of extractGodotGdScriptStrings(decoded.text)) {
              if (shouldKeepText(item.source, skipEmptyOrNumeric)) {
                entries.push({
                  id: randomUUID(),
                  file: label,
                  context: item.context,
                  source: item.source,
                });
              }
            }
          } else {
            extractEntriesFromTextContent(
              label,
              decoded.text,
              skipEmptyOrNumeric,
              entries,
              undefined,
              parserConfig,
            );
          }
          const added = entries.length - before;
          if (added > 0) scannedFiles.push(label);
          fileReports.push({
            file: label,
            format: `Godot PCK (${decoded.encoding})`,
            status: added > 0 ? 'ok' : 'skipped',
            extractedCount: added,
          });
        } catch (err) {
          fileReports.push({
            file: label,
            format: 'Godot PCK Entry',
            status: 'error',
            extractedCount: 0,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } catch (err) {
      fileReports.push({
        file: pckRel,
        format: 'Godot PCK',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    entries,
    scannedFiles,
    fileReports,
    cancelled: Boolean(signal?.aborted),
    note:
      entries.length > 0
        ? `Đã trích xuất ${entries.length} chuỗi từ ${scannedFiles.length} tệp / gói .pck của Godot.`
        : 'Chưa tìm thấy tệp .tscn, .tres, .po, .csv hoặc .json dạng mở trong thư mục / gói .pck Godot (có thể game đã biên dịch nhị phân .scn/.translation).',
  };
}

export function parseDelimitedRows(content: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    const next = content[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell);
      currentCell = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  return rows;
}

export function parseCsvRows(content: string): string[][] {
  return parseDelimitedRows(content, ',');
}

function unescapePoString(value: string): string {
  return value.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function parsePoEntries(content: string): Array<{ idText: string; strText: string }> {
  const items: Array<{ idText: string; strText: string }> = [];
  const blocks = content.split(/\r?\n\r?\n+/);

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    let mode: 'id' | 'str' | null = null;
    let idBuf = '';
    let strBuf = '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;

      if (line.startsWith('msgid ')) {
        mode = 'id';
        const m = line.match(/^msgid\s+"((?:\\.|[^"\\])*)"$/);
        if (m?.[1] !== undefined) idBuf += unescapePoString(m[1]);
      } else if (line.startsWith('msgstr ')) {
        mode = 'str';
        const m = line.match(/^msgstr\s+"((?:\\.|[^"\\])*)"$/);
        if (m?.[1] !== undefined) strBuf += unescapePoString(m[1]);
      } else if (line.startsWith('"') && mode) {
        const m = line.match(/^"((?:\\.|[^"\\])*)"$/);
        if (m?.[1] !== undefined) {
          if (mode === 'id') idBuf += unescapePoString(m[1]);
          else strBuf += unescapePoString(m[1]);
        }
      }
    }

    if (idBuf.trim().length > 0) {
      items.push({ idText: idBuf, strText: strBuf });
    }
  }

  return items;
}

const EXCLUDED_JSON_FILENAMES = new Set([
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'jsconfig.json',
  'hokapack-manifest.json',
  'hokavh_overlay.json',
  'hokavh_vi_localization.json',
  'runtimeinitializeonloads.json',
  'scriptingassemblies.json',
  'buildplayerdata.json',
  'unityconnectsettings.json',
  'soundbanksinfo.json',
  'plugininfo.json',
  'catalog.json',
  'unlocker.json',
  'branches.json',
  'manifest.json',
  'project.json',
  'build.json',
  'achievements.json',
  'stats.json',
]);

const TECHNICAL_JSON_KEYS = new Set([
  'code',
  'id',
  'uid',
  'guid',
  'uuid',
  'key',
  'tag',
  'path',
  'file',
  'filename',
  'sourcepath',
  'objectpath',
  'url',
  'uri',
  'icon',
  'sprite',
  'prefab',
  'shader',
  'model',
  'kind',
  'type',
  'version',
  'commit',
  'channel',
  'builtutc',
  'hash',
  'checksum',
  'seed',
  'localecode',
  'layout',
  'color',
  'hex',
  'nation',
  'date',
  'shortid',
  'soundbank',
  'soundbanks',
  'bank',
  'bus',
  'sfx',
  'wem',
  'wav',
  'media',
  'streamedfiles',
  'includedmemoryfiles',
  'referencedby',
  'switchgroup',
  'stategroup',
  'rtpc',
  'plugin',
  'platform',
]);

function isExcludedTextFile(lowerRel: string, fileLower: string): boolean {
  const normalizedRel = `/${lowerRel.replace(/^\/+/, '')}`;
  const isExplicitTextFile =
    /(subtitle|dialogue|dialog|localization|locale|lang|strings|captions|transcript|story|quest)/i.test(
      fileLower,
    );

  const inTechnicalMediaDir =
    normalizedRel.includes('/generatedsoundbanks/') ||
    normalizedRel.includes('/soundbanks/') ||
    normalizedRel.includes('/wwise/') ||
    normalizedRel.includes('/fmod/') ||
    normalizedRel.includes('/addressables/') ||
    normalizedRel.includes('/aa/') ||
    ((normalizedRel.includes('/audio/') ||
      normalizedRel.includes('/sfx/') ||
      normalizedRel.includes('/bgm/') ||
      normalizedRel.includes('/music/') ||
      normalizedRel.includes('/shaders/') ||
      normalizedRel.includes('/materials/') ||
      normalizedRel.includes('/animations/')) &&
      !isExplicitTextFile);

  return (
    EXCLUDED_JSON_FILENAMES.has(fileLower) ||
    inTechnicalMediaDir ||
    fileLower.startsWith('.hokavh') ||
    /(?:^|[._-])lnd(?:[._-]|\.)/i.test(fileLower) ||
    fileLower.includes('linkneverdie') ||
    fileLower === 'settings_save.xml' ||
    fileLower === 'notices.txt' ||
    fileLower.startsWith('steam_appid') ||
    fileLower === 'steam_emu.ini' ||
    /^steam_api.*\.ini$/i.test(fileLower) ||
    /^(?:codex|rune|flt|tenoke|onlinefix|smartsteamemu|ali213|3dmgame).*\.ini$/i.test(fileLower) ||
    /^(?:gse|goldberg)[._\s-]/i.test(fileLower) ||
    /^manifest_.*\.txt$/i.test(fileLower) ||
    normalizedRel.includes('/steam_settings/') ||
    normalizedRel.includes('/engine/config/') ||
    normalizedRel.includes('/config/windowsnoeditor/') ||
    normalizedRel.includes('/config/windows/') ||
    fileLower.endsWith('.deps.json') ||
    fileLower.endsWith('.runtimeconfig.json') ||
    fileLower.endsWith('-ofl.txt') ||
    fileLower === 'steamworks.net.txt' ||
    fileLower === 'supported_languages.txt' ||
    fileLower === 'depots.txt' ||
    fileLower === 'swconfig.ini' ||
    /^configs?\..*\.ini$/i.test(fileLower) ||
    fileLower === 'boot.config' ||
    (fileLower === 'settings.ini' && /_data\/settings\.ini$/i.test(normalizedRel)) ||
    /^huongdan(?:[._-].*)?\.txt$/i.test(fileLower) ||
    fileLower.startsWith('license') ||
    fileLower.startsWith('copying') ||
    fileLower.startsWith('readme') ||
    /^credits\.(?:txt|md|rst)$/i.test(fileLower) ||
    lowerRel.includes('steaminput/') ||
    lowerRel.includes('_burstdebuginformation_donotship/') ||
    lowerRel.includes('/easyanticheat/') ||
    lowerRel.includes('/battleye/')
  );
}

type DelimitedPrefix = 'CSV' | 'TSV' | 'SSV' | 'PSV';

function extractDelimitedTable(
  content: string,
  delimiter: ',' | '\t' | ';' | '|',
  prefix: DelimitedPrefix,
  fileLabel: string,
  skipEmptyOrNumeric: boolean,
  entries: ExtractedTextItem[],
): boolean {
  const rows = parseDelimitedRows(content, delimiter);
  if (rows.length === 0) return false;
  if (rows.length >= 2 && rows[0].length < 2) return false;

  const expectedCols = rows[0].length;
  const consistentCols = rows.every((r) => r.length === expectedCols || r.length === 1);
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const hasLocHeader = headers.some((h) =>
    /^(key|id|tag|context|term|en|en-us|en_us|en-gb|en_gb|english|source|original|text|dialogue|value|message|string|label|title|description|content|text_en|en_text)$/i.test(
      h,
    ),
  );
  if (rows.length >= 2 && !hasLocHeader && !consistentCols) {
    return false;
  }

  let targetCol = headers.findIndex((h) =>
    /^(en|en-us|en_us|en-gb|en_gb|english|text|source|dialogue|value|message|string|content|text_en|en_text)$/i.test(
      h,
    ),
  );
  if (targetCol < 0 && hasLocHeader) {
    targetCol = headers.findIndex((h) => /^en(?:[-_\s]|$)|english/i.test(h));
  }
  const startRow = hasLocHeader ? 1 : 0;
  let added = false;

  for (let r = startRow; r < rows.length; r += 1) {
    const row = rows[r];
    if (!row) continue;
    if (targetCol >= 0) {
      const cell = row[targetCol] ?? '';
      if (shouldKeepText(cell, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: fileLabel,
          context: `${prefix}[${r},${targetCol}]`,
          source: cell,
        });
        added = true;
      }
    } else {
      for (let c = 0; c < row.length; c += 1) {
        const cell = row[c] ?? '';
        if (c === 0 && row.length > 1 && /^[A-Za-z0-9_./:-]+$/.test(cell.trim())) {
          continue;
        }
        if (shouldKeepText(cell, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: fileLabel,
            context: `${prefix}[${r},${c}]`,
            source: cell,
          });
          added = true;
        }
      }
    }
  }
  return added;
}

const DEDICATED_LOC_EXTS = new Set([
  '.po',
  '.pot',
  '.csv',
  '.tsv',
  '.xliff',
  '.xlf',
  '.resx',
  '.strings',
  '.arb',
  '.vdf',
  '.properties',
  '.yaml',
  '.yml',
  '.loc',
  '.lng',
  '.lang',
  '.str',
  '.msg',
]);

function isLocalizationCandidateFile(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  const fileLower = basename(lower);
  if (isExcludedTextFile(lower, fileLower)) return false;

  const ext = extname(lower);
  if (DEDICATED_LOC_EXTS.has(ext)) return true;

  const looksLikeLocalizationPath =
    /(?:^|[\\/._-])(locale|locales|lang|langs|language|languages|localization|l10n|i18n|translation|translations|dialogue|dialogues|dialog|dialogs|story|script|scripts|chapter|chapters|quest|quests|item|items|skill|skills|ui|menu|menus|string|strings|text|texts|subtitle|subtitles|caption|captions|en|english|en-us|en_us|streamingassets|data)(?:$|[\\/._-])/i.test(
      lower,
    );

  return looksLikeLocalizationPath;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function unescapeQuotedString(value: string): string {
  return value
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, '\\');
}

function extractXmlEntries(
  content: string,
  fileLabel: string,
  skipEmptyOrNumeric: boolean,
  entries: ExtractedTextItem[],
): boolean {
  let added = false;

  // CDATA blocks
  let cdataIdx = 0;
  for (const m of content.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    const val = (m[1] ?? '').trim();
    if (shouldKeepText(val, skipEmptyOrNumeric)) {
      entries.push({
        id: randomUUID(),
        file: fileLabel,
        context: `XML_CDATA[${cdataIdx}]`,
        source: val,
      });
      added = true;
    }
    cdataIdx += 1;
  }

  // Element inner text (không giới hạn 400 ký tự để không mất đoạn thoại/mô tả dài)
  let idx = 0;
  for (const match of content.matchAll(/>([^<>]+)</g)) {
    const raw = match[1]?.trim() ?? '';
    if (!raw || raw.startsWith('![')) {
      idx += 1;
      continue;
    }
    const val = decodeXmlEntities(raw);
    if (shouldKeepText(val, skipEmptyOrNumeric)) {
      entries.push({
        id: randomUUID(),
        file: fileLabel,
        context: `XML[${idx}]`,
        source: val,
      });
      added = true;
    }
    idx += 1;
  }

  // Translatable XML attributes (ví dụ <entry text="..." title="..." />)
  let attrIdx = 0;
  for (const match of content.matchAll(
    /\b(?:text|title|label|description|caption|message|hint|tooltip|dialogue|value)="([^"\r\n]{2,1000})"/gi,
  )) {
    const val = decodeXmlEntities(match[1]?.trim() ?? '');
    if (shouldKeepText(val, skipEmptyOrNumeric)) {
      entries.push({
        id: randomUUID(),
        file: fileLabel,
        context: `XML_ATTR[${attrIdx}]`,
        source: val,
      });
      added = true;
    }
    attrIdx += 1;
  }

  return added;
}

const YAML_LANG_KEY_RE =
  /^(?:en|en-us|en_us|en-gb|en_gb|english|fr|french|de|german|es|spanish|it|italian|ja|japanese|ko|korean|koreana|pl|polish|pt|pt-br|pt_br|portuguese|ru|russian|tr|turkish|zh|zh-cn|zh-tw|zh-hans|zh-hant|vi|vietnamese|uk|ukrainian|cs|czech|nl|dutch|th|thai|id|indonesian)$/i;

function extractYamlEntries(
  content: string,
  fileLabel: string,
  skipEmptyOrNumeric: boolean,
  entries: ExtractedTextItem[],
): boolean {
  const lines = content.split(/\r?\n/);
  const topKeys: string[] = [];
  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith('#') || raw.trim() === '---') continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent === 0) {
      const m = raw.match(/^([A-Za-z0-9_.-]+)\s*:/);
      if (m?.[1]) topKeys.push(m[1]);
    }
  }
  const hasEnTopKey =
    topKeys.filter((k) => YAML_LANG_KEY_RE.test(k)).length >= 2 &&
    topKeys.some((k) => /^(?:en|en-us|en_us|en-gb|en_gb|english)$/i.test(k));

  let activeTopLangOk = true;
  let added = false;

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') return;
    const indent = rawLine.length - rawLine.trimStart().length;

    const kvMatch = trimmed.match(/^([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*:\s*(.*)$/);
    if (kvMatch) {
      const rawKey = kvMatch[1]!.replace(/^['"]|['"]$/g, '');
      const rawVal = kvMatch[2]!.trim();
      if (indent === 0 && hasEnTopKey) {
        activeTopLangOk = /^(?:en|en-us|en_us|en-gb|en_gb|english)$/i.test(rawKey);
      }
      if (!activeTopLangOk) return;
      if (!rawVal || rawVal === '|' || rawVal === '>' || rawVal === '|-' || rawVal === '>-') return;
      if (TECHNICAL_JSON_KEYS.has(rawKey.toLowerCase()) && !rawVal.includes(' ')) return;

      let cleanVal = rawVal.replace(/\s+#.*$/, '').trim();
      if (
        (cleanVal.startsWith('"') && cleanVal.endsWith('"')) ||
        (cleanVal.startsWith("'") && cleanVal.endsWith("'"))
      ) {
        cleanVal = unescapeQuotedString(cleanVal.slice(1, -1));
      }
      if (shouldKeepText(cleanVal, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: fileLabel,
          context: `YAML[${idx}]`,
          source: cleanVal,
        });
        added = true;
      }
      return;
    }

    if (!activeTopLangOk) return;
    const listMatch = trimmed.match(/^-\s+(.+)$/);
    if (listMatch?.[1]) {
      let cleanVal = listMatch[1].trim().replace(/\s+#.*$/, '').trim();
      if (
        (cleanVal.startsWith('"') && cleanVal.endsWith('"')) ||
        (cleanVal.startsWith("'") && cleanVal.endsWith("'"))
      ) {
        cleanVal = unescapeQuotedString(cleanVal.slice(1, -1));
      }
      if (shouldKeepText(cleanVal, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: fileLabel,
          context: `YAML_LIST[${idx}]`,
          source: cleanVal,
        });
        added = true;
      }
    }
  });

  return added;
}

function extractEntriesFromTextContent(
  relLabel: string,
  content: string,
  skipEmptyOrNumeric: boolean,
  entries: ExtractedTextItem[],
  spriteFontCharset?: string,
  parserConfig?: ExtractParserConfig,
  detectedFormat?: DetectedDataFormat,
): boolean {
  const lower = relLabel.toLowerCase();
  let extractedFromFile = false;

  if (parserConfig?.customRegex?.trim()) {
    try {
      const customRe = new RegExp(parserConfig.customRegex, 'gm');
      let m: RegExpExecArray | null;
      let matchIdx = 0;
      while ((m = customRe.exec(content)) !== null) {
        const captured = (m[1] ?? m[0] ?? '').trim();
        if (captured && shouldKeepText(captured, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: relLabel,
            context: `Regex[${matchIdx}]`,
            source: captured,
          });
          extractedFromFile = true;
        }
        matchIdx += 1;
        if (matchIdx > 50000 || m[0] === '') break;
      }
      if (extractedFromFile) return true;
    } catch {
      // Nếu regex người dùng nhập không hợp lệ, chuyển tiếp về parser chuẩn bên dưới
    }
  }

  if (lower.endsWith('.po') || lower.endsWith('.pot') || detectedFormat === 'po' || detectedFormat === 'pot') {
    const poItems = parsePoEntries(content);
    for (const item of poItems) {
      if (shouldKeepText(item.idText, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: 'Tệp ngôn ngữ .po',
          source: item.idText,
        });
        extractedFromFile = true;
      }
    }
  } else if (
    lower.endsWith('.srt') ||
    lower.endsWith('.vtt') ||
    lower.endsWith('.ass') ||
    lower.endsWith('.ssa') ||
    detectedFormat === 'srt' ||
    detectedFormat === 'vtt' ||
    detectedFormat === 'ass'
  ) {
    const subFmt =
      lower.endsWith('.ass') || lower.endsWith('.ssa') || detectedFormat === 'ass'
        ? 'ass'
        : lower.endsWith('.vtt') || detectedFormat === 'vtt'
          ? 'vtt'
          : 'srt';
    const subs = extractSubtitleEntries(content, subFmt);
    for (const sub of subs) {
      if (shouldKeepText(sub.source, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: sub.context,
          source: sub.source,
        });
        extractedFromFile = true;
      }
    }
  } else if (lower.endsWith('.tscn') || lower.endsWith('.tres') || detectedFormat === 'tscn') {
    const sceneItems = extractGodotSceneStrings(content);
    for (const item of sceneItems) {
      if (shouldKeepText(item.source, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: item.context,
          source: item.source,
        });
        extractedFromFile = true;
      }
    }
  } else if (lower.endsWith('.ks')) {
    const lines = content.split(/\r?\n/);
    lines.forEach((rawLine, idx) => {
      const trimmed = rawLine.trim();
      if (
        !trimmed ||
        trimmed.startsWith(';') ||
        trimmed.startsWith('*') ||
        trimmed.startsWith('@') ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))
      ) {
        return;
      }
      const cleanLine = trimmed.startsWith('#') ? trimmed.slice(1).trim() : trimmed;
      if (shouldKeepText(cleanLine, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: trimmed.startsWith('#') ? `Tyrano Nhân vật [${idx}]` : `Tyrano Thoại [${idx}]`,
          source: cleanLine,
        });
        extractedFromFile = true;
      }
    });
  } else if (lower.endsWith('.csv') || detectedFormat === 'csv') {
    extractedFromFile =
      extractDelimitedTable(content, ',', 'CSV', relLabel, skipEmptyOrNumeric, entries) ||
      extractDelimitedTable(content, ';', 'SSV', relLabel, skipEmptyOrNumeric, entries) ||
      extractDelimitedTable(content, '|', 'PSV', relLabel, skipEmptyOrNumeric, entries);
  } else if (lower.endsWith('.tsv') || detectedFormat === 'tsv') {
    extractedFromFile = extractDelimitedTable(
      content,
      '\t',
      'TSV',
      relLabel,
      skipEmptyOrNumeric,
      entries,
    );
  } else if (
    lower.endsWith('.json') ||
    lower.endsWith('.arb') ||
    detectedFormat === 'json' ||
    detectedFormat === 'arb'
  ) {
    try {
      const parsed = JSON.parse(content) as unknown;
      const before = entries.length;
      extractTextItemsFromJsonContent(
        parsed,
        relLabel,
        skipEmptyOrNumeric,
        entries,
        spriteFontCharset,
        parserConfig?.customJsonKeys,
      );
      extractedFromFile = entries.length > before;
    } catch {
      extractedFromFile = false;
    }
  } else if (lower.endsWith('.xliff') || lower.endsWith('.xlf') || detectedFormat === 'xliff') {
    let idx = 0;
    for (const m of content.matchAll(/<source\b[^>]*>([\s\S]*?)<\/source>/gi)) {
      const val = decodeXmlEntities((m[1] ?? '').replace(/<[^>]+>/g, '').trim());
      if (shouldKeepText(val, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: `XLIFF[${idx}]`,
          source: val,
        });
        extractedFromFile = true;
      }
      idx += 1;
    }
  } else if (lower.endsWith('.resx') || detectedFormat === 'resx') {
    for (const m of content.matchAll(
      /<data\s+[^>]*name="([^"]+)"[^>]*>[\s\S]*?<value>([\s\S]*?)<\/value>[\s\S]*?<\/data>/gi,
    )) {
      const key = m[1] ?? '';
      const val = decodeXmlEntities((m[2] ?? '').trim());
      if (!key.startsWith('>>') && shouldKeepText(val, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: `RESX[${key}]`,
          source: val,
        });
        extractedFromFile = true;
      }
    }
  } else if (lower.endsWith('.xml') || detectedFormat === 'xml') {
    extractedFromFile = extractXmlEntries(content, relLabel, skipEmptyOrNumeric, entries);
  } else if (lower.endsWith('.strings') || detectedFormat === 'strings') {
    const lines = content.split(/\r?\n/);
    lines.forEach((rawLine, idx) => {
      const m = rawLine.trim().match(/^"((?:\\.|[^"\\])+)"\s*=\s*"((?:\\.|[^"\\])*)"\s*;?$/);
      if (!m?.[2]) return;
      const val = unescapeQuotedString(m[2]);
      if (shouldKeepText(val, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: `STRINGS[${idx}]`,
          source: val,
        });
        extractedFromFile = true;
      }
    });
  } else if (lower.endsWith('.vdf') || detectedFormat === 'vdf') {
    const lines = content.split(/\r?\n/);
    lines.forEach((rawLine, idx) => {
      const m = rawLine.trim().match(/^"((?:\\.|[^"\\])+)"\s+"((?:\\.|[^"\\])+)"$/);
      if (!m?.[1] || !m?.[2]) return;
      const keyLower = m[1].toLowerCase();
      if (keyLower === 'language' || keyLower === 'lang') return;
      const val = unescapeQuotedString(m[2]);
      if (shouldKeepText(val, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: `VDF[${idx}]`,
          source: val,
        });
        extractedFromFile = true;
      }
    });
  } else if (lower.endsWith('.lua') || detectedFormat === 'lua') {
    // Bảng dữ liệu / bản địa hóa Lua (LÖVE2D, Factorio, Don't Starve, custom engines)
    const lines = content.split(/\r?\n/);
    lines.forEach((rawLine, idx) => {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('--')) return;
      const kv =
        trimmed.match(/^(?:\[\s*["']([^"']+)["']\s*\]|([A-Za-z0-9_.-]+))\s*=\s*"((?:\\.|[^"\\])+)"/) ??
        trimmed.match(/^(?:\[\s*["']([^"']+)["']\s*\]|([A-Za-z0-9_.-]+))\s*=\s*'((?:\\.|[^'\\])+)'/) ??
        trimmed.match(/^(?:\[\s*["']([^"']+)["']\s*\]|([A-Za-z0-9_.-]+))\s*=\s*\[\[([\s\S]+?)\]\]/);
      if (kv?.[3]) {
        const key = (kv[1] ?? kv[2] ?? '').toLowerCase();
        if (TECHNICAL_JSON_KEYS.has(key) && !kv[3].includes(' ')) return;
        const val = unescapeQuotedString(kv[3]);
        if (shouldKeepText(val, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: relLabel,
            context: `LUA[${idx}]`,
            source: val,
          });
          extractedFromFile = true;
        }
        return;
      }
      // Chuỗi đứng độc lập trong mảng Lua: "Hello traveler",
      const arrItem = trimmed.match(/^"((?:\\.|[^"\\]){3,1000})"\s*,?$/);
      if (arrItem?.[1]) {
        const val = unescapeQuotedString(arrItem[1]);
        if (shouldKeepText(val, skipEmptyOrNumeric) && val.includes(' ')) {
          entries.push({
            id: randomUUID(),
            file: relLabel,
            context: `LUA_ARR[${idx}]`,
            source: val,
          });
          extractedFromFile = true;
        }
      }
    });
  } else if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    // Tệp ngôn ngữ JavaScript (locales/en.js, tyrano/lang.js, i18n/en.mjs...)
    const lines = content.split(/\r?\n/);
    lines.forEach((rawLine, idx) => {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return;
      const kv =
        trimmed.match(/^(?:["']([^"']+)["']|([A-Za-z0-9_$-]+))\s*:\s*"((?:\\.|[^"\\])+)"\s*,?$/) ??
        trimmed.match(/^(?:["']([^"']+)["']|([A-Za-z0-9_$-]+))\s*:\s*'((?:\\.|[^'\\])+)'\s*,?$/);
      if (kv?.[3]) {
        const key = (kv[1] ?? kv[2] ?? '').toLowerCase();
        if (TECHNICAL_JSON_KEYS.has(key) && !kv[3].includes(' ')) return;
        const val = unescapeQuotedString(kv[3]);
        if (shouldKeepText(val, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: relLabel,
            context: `JS[${idx}]`,
            source: val,
          });
          extractedFromFile = true;
        }
      }
    });
  } else if (lower.endsWith('.html') || lower.endsWith('.htm') || detectedFormat === 'html') {
    // Twine / SugarCube / Harlowe / HTML5 Visual Novel
    let twIdx = 0;
    for (const m of content.matchAll(/<tw-passagedata\b[^>]*>([\s\S]*?)<\/tw-passagedata>/gi)) {
      const rawPassage = decodeXmlEntities((m[1] ?? '').trim());
      for (const line of rawPassage.split(/\r?\n/)) {
        const clean = line.trim();
        if (!clean || (clean.startsWith('<<') && clean.endsWith('>>'))) continue;
        if (shouldKeepText(clean, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: relLabel,
            context: `TWINE[${twIdx}]`,
            source: clean,
          });
          extractedFromFile = true;
        }
        twIdx += 1;
      }
    }
    if (!extractedFromFile) {
      const stripped = content
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
      extractedFromFile = extractXmlEntries(stripped, relLabel, skipEmptyOrNumeric, entries);
    }
  } else if (lower.endsWith('.md') || lower.endsWith('.markdown') || detectedFormat === 'markdown') {
    const blocks = content.split(/\r?\n\r?\n+/);
    blocks.forEach((blk, idx) => {
      const trimmed = blk.replace(/^#+\s+/, '').trim();
      if (trimmed.includes(' ') && shouldKeepText(trimmed, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: `MD[${idx}]`,
          source: trimmed,
        });
        extractedFromFile = true;
      }
    });
  } else if (lower.endsWith('.yaml') || lower.endsWith('.yml') || detectedFormat === 'yaml') {
    extractedFromFile = extractYamlEntries(content, relLabel, skipEmptyOrNumeric, entries);
  } else if (
    lower.endsWith('.ini') ||
    lower.endsWith('.cfg') ||
    lower.endsWith('.properties') ||
    lower.endsWith('.toml') ||
    detectedFormat === 'ini' ||
    detectedFormat === 'properties' ||
    detectedFormat === 'toml'
  ) {
    const lines = content.split(/\r?\n/);
    lines.forEach((rawLine, idx) => {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('!') || trimmed.startsWith('[')) {
        return;
      }
      const sepIdx = rawLine.indexOf('=');
      if (sepIdx <= 0) return;
      const key = rawLine.slice(0, sepIdx).trim().toLowerCase();
      if (TECHNICAL_JSON_KEYS.has(key)) return;
      const val = rawLine.slice(sepIdx + 1).trim();
      const cleanVal =
        (val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))
          ? unescapeQuotedString(val.slice(1, -1))
          : val;
      if (shouldKeepText(cleanVal, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: relLabel,
          context: `KV[${idx}]`,
          source: cleanVal,
        });
        extractedFromFile = true;
      }
    });
  } else {
    // Hỗ trợ .txt, .lang, .lng, .loc, .str, .msg và extension tùy chỉnh: tự nhận diện cấu trúc nội dung
    const trimmedContent = content.trim();
    if (trimmedContent.startsWith('{') || trimmedContent.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmedContent) as unknown;
        const before = entries.length;
        extractTextItemsFromJsonContent(
          parsed,
          relLabel,
          skipEmptyOrNumeric,
          entries,
          spriteFontCharset,
          parserConfig?.customJsonKeys,
        );
        if (entries.length > before) return true;
      } catch {
        // fallback bên dưới
      }
    }
    if (trimmedContent.startsWith('<?xml') || (/^<[A-Za-z_][\w:-]*[\s>]/.test(trimmedContent) && trimmedContent.includes('>'))) {
      if (extractXmlEntries(content, relLabel, skipEmptyOrNumeric, entries)) return true;
    }
    if (/^\s*msgid\s+"/m.test(content) && /^\s*msgstr\s+"/m.test(content)) {
      const poItems = parsePoEntries(content);
      for (const item of poItems) {
        if (shouldKeepText(item.idText, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: relLabel,
            context: 'Tệp ngôn ngữ .po',
            source: item.idText,
          });
          extractedFromFile = true;
        }
      }
      if (extractedFromFile) return true;
    }
    if (/^\s*"(?:lang|Tokens)"\s*\{/im.test(content)) {
      const lines = content.split(/\r?\n/);
      lines.forEach((rawLine, idx) => {
        const m = rawLine.trim().match(/^"((?:\\.|[^"\\])+)"\s+"((?:\\.|[^"\\])+)"$/);
        if (!m?.[1] || !m?.[2]) return;
        const val = unescapeQuotedString(m[2]);
        if (shouldKeepText(val, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: relLabel,
            context: `VDF[${idx}]`,
            source: val,
          });
          extractedFromFile = true;
        }
      });
      if (extractedFromFile) return true;
    }
    if (
      (content.includes('\t') && extractDelimitedTable(content, '\t', 'TSV', relLabel, skipEmptyOrNumeric, entries)) ||
      (content.includes(';') && extractDelimitedTable(content, ';', 'SSV', relLabel, skipEmptyOrNumeric, entries)) ||
      (content.includes(',') && extractDelimitedTable(content, ',', 'CSV', relLabel, skipEmptyOrNumeric, entries))
    ) {
      return true;
    }

    // Thử dạng Key=Value nếu đa số dòng hợp lệ có dấu '='
    const nonEmptyLines = content.split(/\r?\n/).filter((l) => {
      const t = l.trim();
      return t.length > 0 && !t.startsWith('#') && !t.startsWith(';');
    });
    const kvLines = nonEmptyLines.filter((l) => /^[^=\r\n]{1,64}=.+/.test(l.trim()));
    if (nonEmptyLines.length >= 2 && kvLines.length >= Math.ceil(nonEmptyLines.length * 0.6)) {
      content.split(/\r?\n/).forEach((rawLine, idx) => {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('[')) return;
        const eqIdx = rawLine.indexOf('=');
        if (eqIdx <= 0) return;
        const val = rawLine.slice(eqIdx + 1).trim().replace(/^"(.*)"$/, '$1');
        if (shouldKeepText(val, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: relLabel,
            context: `KV[${idx}]`,
            source: val,
          });
          extractedFromFile = true;
        }
      });
      if (extractedFromFile) return true;
    }

    // Văn bản thuần: ưu tiên tách từng đoạn nếu có dòng trống phân cách, hoặc từng dòng nếu là danh sách chuỗi
    const paragraphs = content.split(/\r?\n\r?\n+/);
    if (paragraphs.length > 1 || lower.endsWith('.txt')) {
      if (paragraphs.length === 1 && nonEmptyLines.length >= 2) {
        content.split(/\r?\n/).forEach((line, idx) => {
          const t = line.trim();
          if (shouldKeepText(t, skipEmptyOrNumeric) && (t.includes(' ') || isLocalizationCandidateFile(relLabel))) {
            entries.push({
              id: randomUUID(),
              file: relLabel,
              context: `LINE[${idx}]`,
              source: t,
            });
            extractedFromFile = true;
          }
        });
      } else {
        paragraphs.forEach((para, idx) => {
          const trimmed = para.trim();
          if (trimmed.includes(' ') && shouldKeepText(trimmed, skipEmptyOrNumeric)) {
            entries.push({
              id: randomUUID(),
              file: relLabel,
              context: `TXT[${idx}]`,
              source: trimmed,
            });
            extractedFromFile = true;
          }
        });
      }
    } else {
      content.split(/\r?\n/).forEach((line, idx) => {
        const t = line.trim();
        if (t.includes(' ') && shouldKeepText(t, skipEmptyOrNumeric)) {
          entries.push({
            id: randomUUID(),
            file: relLabel,
            context: `Custom[${idx}]`,
            source: t,
          });
          extractedFromFile = true;
        }
      });
    }
  }

  return extractedFromFile;
}

const RUNTIME_PE_SKIP_RE =
  /^(?:dxcompiler|dxil|d3d\d+|d3dcompiler.*|vcruntime.*|msvcp.*|msvcr.*|ucrtbase|concrt.*|api-ms-.*|ext-ms-.*|steam_api.*|steamclient.*|galaxy.*|eos_sdk.*|unityplayer|mono.*|libcef|cef.*|chrome_elf|ffmpeg.*|avcodec.*|avformat.*|avutil.*|swscale.*|nw|node|electron|python\d+|sqlite3|zlib.*|libpng.*|libcurl.*|openssl.*|libssl.*|libcrypto.*|unins.*|setup.*|crash.*|unitycrashhandler.*|notification_helper.*|vcredist.*|dxsetup.*)\.?(?:dll|exe)$/i;

const STRUCTURED_TEXT_FORMATS = new Set<DetectedDataFormat>([
  'json',
  'xml',
  'po',
  'pot',
  'csv',
  'tsv',
  'ini',
  'yaml',
  'properties',
  'strings',
  'xliff',
  'resx',
  'vdf',
  'toml',
  'arb',
  'lua',
  'html',
  'markdown',
  'tscn',
  'srt',
  'vtt',
  'ass',
]);

function buildGenericZeroEntriesNote(
  engine: string,
  analysis: GameAnalysisSummary | undefined,
  peDiagnoses: Array<{ rel: string; runtimeHint: string | null; hasEmbeddedGodotPck: boolean }>,
): string {
  const archiveExts = Array.from(
    new Set(
      (analysis?.archives ?? [])
        .map((a) => extname(a.relativePath).toLowerCase() || a.format)
        .filter(Boolean),
    ),
  );

  if (archiveExts.length > 0) {
    return `Không trích xuất được chuỗi từ gói dữ liệu (${archiveExts.join(', ')}) của game ${engine}. Có thể gói lưu ở định dạng nhị phân riêng hoặc không chứa tệp ngôn ngữ mở. Bạn có thể thử Cấu hình Parser nâng cao hoặc nạp dữ liệu mẫu trong Trình biên tập.`;
  }

  const godotExe = peDiagnoses.find((p) => p.hasEmbeddedGodotPck);
  if (godotExe) {
    return `Phát hiện ${godotExe.rel} có nhúng gói Godot PCK bên trong tệp thực thi (.exe). Hiện HOKAVH mới trích xuất trực tiếp tệp .pck rời hoặc tệp văn bản mở; hãy thử chọn lại engine Godot nếu có .pck rời hoặc nạp dữ liệu mẫu trong Trình biên tập.`;
  }

  if (peDiagnoses.length > 0) {
    const summary = peDiagnoses
      .slice(0, 2)
      .map((p) => (p.runtimeHint ? `${p.rel} (${p.runtimeHint})` : p.rel))
      .join(', ');
    return `Không tìm thấy tệp ngôn ngữ mở (.json, .po, .csv, .txt...) hay gói tài nguyên riêng. Game (${engine}) biên dịch văn bản trực tiếp vào mã nhị phân thực thi (${summary}), nên không thể trích xuất và đóng gói lại an toàn theo tệp rời. Nếu game có tệp dữ liệu riêng ở đuôi khác, hãy thử Cấu hình Parser nâng cao hoặc nạp dữ liệu mẫu trong Trình biên tập.`;
  }

  return `Không tìm thấy tệp ngôn ngữ mở (.json, .po, .csv, .xml, .txt...) trong thư mục game ${engine}. Nếu game dùng đuôi tệp riêng, hãy nhập ở mục Cấu hình Parser nâng cao hoặc nạp dữ liệu mẫu trong Trình biên tập.`;
}

async function extractGenericTextFiles(
  gamePath: string,
  engine: string,
  skipEmptyOrNumeric: boolean,
  parserConfig?: ExtractParserConfig,
  signal?: AbortSignal,
  analysis?: GameAnalysisSummary,
): Promise<ExtractGameTextResult> {
  const baseExts = [
    '.po',
    '.pot',
    '.json',
    '.arb',
    '.csv',
    '.tsv',
    '.ini',
    '.cfg',
    '.xml',
    '.xliff',
    '.xlf',
    '.resx',
    '.strings',
    '.properties',
    '.yaml',
    '.yml',
    '.toml',
    '.vdf',
    '.lua',
    '.html',
    '.htm',
    '.md',
    '.markdown',
    '.js',
    '.mjs',
    '.cjs',
    '.loc',
    '.lng',
    '.lang',
    '.str',
    '.msg',
    '.txt',
    '.tscn',
    '.tres',
  ];
  if (parserConfig?.includeSubtitles !== false) {
    baseExts.push('.srt', '.vtt', '.ass', '.ssa');
  }
  if (engine === 'TyranoBuilder') {
    baseExts.push('.ks');
  }
  const normalizedCustomExts = (parserConfig?.customExtensions ?? [])
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .map((e) => (e.startsWith('.') ? e : `.${e}`));
  const allExts = Array.from(new Set([...baseExts, ...normalizedCustomExts]));

  const files = await collectFiles(gamePath, allExts, 8);
  const entries: ExtractedTextItem[] = [];
  const scannedFiles: string[] = [];
  const fileReports: ExtractionFileReport[] = [];
  const processedRelPaths = new Set<string>();

  const processLooseTextFile = async (
    filePath: string,
    rel: string,
    detectedFormat?: DetectedDataFormat,
  ): Promise<void> => {
    const lowerRel = rel.toLowerCase();
    processedRelPaths.add(lowerRel);

    if (isExcludedTextFile(lowerRel, basename(lowerRel))) {
      fileReports.push({
        file: rel,
        format: detectedFormat || extname(lowerRel) || 'text',
        status: 'skipped',
        extractedCount: 0,
        message: 'Tệp giấy phép / thông tin hệ thống (bỏ qua)',
      });
      return;
    }

    const isCustomExt = normalizedCustomExts.some((ext) => lowerRel.endsWith(ext));
    const isJsCode = /\.(js|mjs|cjs)$/i.test(lowerRel);
    const isHtml = /\.(html|htm)$/i.test(lowerRel);
    const isLocHint = isLocalizationCandidateFile(rel);

    // JS/HTML chỉ quét khi đường dẫn gợi ý bản địa hóa hoặc sẽ kiểm tra nội dung Twine bên dưới
    if (isJsCode && !isCustomExt && !isLocHint) {
      return;
    }

    const isGeneralTextExt =
      /\.(po|pot|json|arb|csv|tsv|ini|cfg|xml|xliff|xlf|resx|strings|properties|yaml|yml|toml|vdf|lua|md|markdown|loc|lng|lang|str|msg|txt|srt|vtt|ass|ssa|ks|tscn|tres)$/i.test(
        lowerRel,
      );
    const isStructuredLoc =
      detectedFormat !== undefined &&
      (STRUCTURED_TEXT_FORMATS.has(detectedFormat) || detectedFormat === 'plain-text');

    if (!isCustomExt && !isGeneralTextExt && !isHtml && !isLocHint && !isStructuredLoc) {
      return;
    }

    try {
      const info = await stat(filePath);
      if (info.size > MAX_SINGLE_FILE_BYTES) {
        fileReports.push({
          file: rel,
          format: detectedFormat || extname(lowerRel) || 'text',
          status: 'skipped',
          extractedCount: 0,
          message: 'Vượt quá giới hạn 16 MB',
        });
        return;
      }
      const decoded = await readTextFileWithEncoding(filePath, parserConfig?.encodingOverride);
      if (isHtml && !isCustomExt && !isLocHint && !/<tw-passagedata\b/i.test(decoded.text)) {
        return;
      }
      const before = entries.length;
      if (
        extractEntriesFromTextContent(
          rel,
          decoded.text,
          skipEmptyOrNumeric,
          entries,
          undefined,
          parserConfig,
          detectedFormat,
        )
      ) {
        scannedFiles.push(rel);
      }
      const added = entries.length - before;
      fileReports.push({
        file: rel,
        format: `${detectedFormat || extname(lowerRel) || 'text'} (${decoded.encoding})`,
        status: added > 0 ? 'ok' : 'skipped',
        extractedCount: added,
      });
    } catch (err) {
      fileReports.push({
        file: rel,
        format: detectedFormat || extname(lowerRel) || 'text',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const LOCALE_SEGMENT_RE =
    /(^|[\\/._-])(en-us|en_us|en-gb|en_gb|english|en|de-de|de_de|german|de|fr-fr|fr_fr|french|fr|es-es|es_es|es-419|es-mx|spanish|es|it-it|it_it|italian|it|ja-jp|ja_jp|japanese|ja|ko-kr|ko_kr|koreana|korean|ko|pl-pl|pl_pl|polish|pl|pt-br|pt_br|pt-pt|pt_pt|portuguese|brazilian|pt|ru-ru|ru_ru|russian|ru|tr-tr|tr_tr|turkish|tr|zh-hans|zh_hans|zh-hant|zh_hant|zh-cn|zh_cn|zh-tw|zh_tw|schinese|tchinese|chinese|zh|vi-vn|vi_vn|vietnamese|vi|uk-ua|ukrainian|uk|cs-cz|czech|cs|nl-nl|dutch|nl|th-th|thai|th|id-id|indonesian|id|bg-bg|bulgarian|bg|ro-ro|romanian|ro|el-gr|greek|el|nb-no|norwegian|nb|no|fi-fi|finnish|fi|sv-se|swedish|sv|da-dk|danish|da|ar-sa|arabic|ar|fa-ir|fa|hu-hu|hungarian|hu)(?=$|[\\/._-])/gi;

  const filterEnglishSiblingPaths = <T>(items: T[], getPath: (item: T) => string): T[] => {
    const groups = new Map<string, Array<{ item: T; isEn: boolean; isLang: boolean }>>();
    for (const item of items) {
      const p = getPath(item).replace(/\\/g, '/');
      let hasLang = false;
      let hasEn = false;
      const key = p.replace(LOCALE_SEGMENT_RE, (_full, sep: string, tok: string) => {
        hasLang = true;
        if (/^(?:en|english|en-us|en_us|en-gb|en_gb)$/i.test(tok)) {
          hasEn = true;
        }
        return `${sep}<LOC>`;
      }).toLowerCase();
      const list = groups.get(key) ?? [];
      list.push({ item, isEn: hasEn, isLang: hasLang });
      groups.set(key, list);
    }

    const filtered: T[] = [];
    for (const list of groups.values()) {
      const hasAnyEn = list.length > 1 && list.some((x) => x.isEn);
      for (const x of list) {
        if (hasAnyEn && x.isLang && !x.isEn) continue;
        filtered.push(x.item);
      }
    }
    return filtered;
  };

  const filteredFiles = filterEnglishSiblingPaths(files, (fp) => relative(gamePath, fp));
  for (const filePath of filteredFiles) {
    if (signal?.aborted) break;
    const rel = relative(gamePath, filePath).replace(/\\/g, '/');
    await processLooseTextFile(filePath, rel);
  }

  // Quét bổ sung các tệp văn bản phát hiện qua chữ ký nội dung (file-analyzer) nhưng dùng đuôi mở rộng khác (.dat, .bin, .lang...)
  if (!signal?.aborted && analysis?.textCandidates.length) {
    for (const candidate of analysis.textCandidates) {
      if (signal?.aborted) break;
      const lowerRel = candidate.relativePath.toLowerCase();
      if (processedRelPaths.has(lowerRel)) continue;
      if (
        !STRUCTURED_TEXT_FORMATS.has(candidate.format) &&
        candidate.format !== 'plain-text' &&
        !isLocalizationCandidateFile(candidate.relativePath)
      ) {
        continue;
      }
      await processLooseTextFile(candidate.fullPath, candidate.relativePath, candidate.format);
    }
  }

  // Quét thêm bên trong các gói nén ZIP phổ biến (package.nw của NW.js/Construct, *.love, *.zip, *.pk3...)
  try {
    const collectedZips = await collectFiles(gamePath, ['.nw', '.love', '.zip', '.pk3'], 3);
    const zipArchiveMap = new Map<string, string>();
    for (const p of collectedZips) {
      zipArchiveMap.set(relative(gamePath, p).replace(/\\/g, '/').toLowerCase(), p);
    }
    for (const arch of analysis?.archives ?? []) {
      if (arch.format === 'zip') {
        zipArchiveMap.set(arch.relativePath.toLowerCase(), arch.fullPath);
      }
    }

    for (const archivePath of zipArchiveMap.values()) {
      if (signal?.aborted) break;
      const archiveRel = relative(gamePath, archivePath).replace(/\\/g, '/');
      const zipEntries = await readZipMatchedEntries(
        archivePath,
        (innerName) => {
          const innerLower = innerName.toLowerCase();
          if (innerLower === 'data.json') {
            return true;
          }
          if (
            innerLower.startsWith('node_modules/') ||
            innerLower.endsWith('icons.json') ||
            /^save\d*\.json$/i.test(basename(innerLower))
          ) {
            return false;
          }
          const extOk = /\.(po|pot|json|arb|csv|tsv|ini|cfg|xml|xliff|xlf|resx|strings|properties|yaml|yml|toml|vdf|lua|html|htm|md|txt|srt|vtt|ass|ks)$/i.test(innerLower);
          return extOk && !isExcludedTextFile(innerLower, basename(innerLower)) && (isLocalizationCandidateFile(innerName) || /\.(po|pot|csv|tsv|xliff|xlf|resx|strings|yaml|yml|srt|vtt|ass|ks)$/i.test(innerLower));
        },
        16 * 1024 * 1024,
      );

      let spriteFontCharset = '';
      const dataJsonBuf = zipEntries.get('data.json');
      if (dataJsonBuf) {
        const dataJsonText = decodeTextBuffer(dataJsonBuf, parserConfig?.encodingOverride).text;
        const fontIdx = dataJsonText.indexOf('"font_languages"');
        const searchSlice =
          fontIdx >= 0 ? dataJsonText.slice(fontIdx, fontIdx + 16000) : dataJsonText.slice(0, 64000);
        const fontLangMatch = searchSlice.match(
          /,\s*(?:true|false),\s*\d+,\s*\d+,\s*"([A-Za-z][^"]{15,400})"/,
        );
        if (fontLangMatch?.[1]) {
          spriteFontCharset = fontLangMatch[1];
        }
      }

      for (const [innerName, buf] of zipEntries.entries()) {
        if (signal?.aborted) break;
        if (innerName.toLowerCase() === 'data.json') continue;
        const label = `${archiveRel}::${innerName}`;
        try {
          const decoded = decodeTextBuffer(buf, parserConfig?.encodingOverride);
          const before = entries.length;
          if (
            extractEntriesFromTextContent(
              label,
              decoded.text,
              skipEmptyOrNumeric,
              entries,
              spriteFontCharset,
              parserConfig,
            )
          ) {
            scannedFiles.push(label);
          }
          const added = entries.length - before;
          fileReports.push({
            file: label,
            format: `ZIP (${decoded.encoding})`,
            status: added > 0 ? 'ok' : 'skipped',
            extractedCount: added,
          });
        } catch (err) {
          fileReports.push({
            file: label,
            format: 'ZIP',
            status: 'error',
            extractedCount: 0,
            message: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
      }
    }
  } catch (err) {
    fileReports.push({
      file: gamePath,
      format: 'ZIP/NW/LOVE Archive',
      status: 'error',
      extractedCount: 0,
      message: err instanceof Error ? err.message : String(err),
    });
  }

  // Quét thêm bên trong gói Electron ASAR (resources/app.asar)
  try {
    const collectedAsars = await collectFiles(gamePath, ['.asar'], 4);
    const asarMap = new Map<string, string>();
    for (const p of collectedAsars) {
      asarMap.set(relative(gamePath, p).replace(/\\/g, '/').toLowerCase(), p);
    }
    for (const arch of analysis?.archives ?? []) {
      if (arch.format === 'asar') {
        asarMap.set(arch.relativePath.toLowerCase(), arch.fullPath);
      }
    }

    for (const asarPath of asarMap.values()) {
      if (signal?.aborted) break;
      const asarRel = relative(gamePath, asarPath).replace(/\\/g, '/');
      const asarEntries = await readElectronAsarIndex(asarPath);
      const matchedEntries = asarEntries.filter((e) => {
        const lowerInner = e.path.toLowerCase();
        if (lowerInner.startsWith('node_modules/') || isExcludedTextFile(lowerInner, basename(lowerInner))) {
          return false;
        }
        if (/\.(js|mjs|cjs)$/i.test(lowerInner)) {
          return isLocalizationCandidateFile(lowerInner);
        }
        return /\.(po|pot|json|arb|csv|tsv|ini|cfg|xml|xliff|xlf|resx|strings|properties|yaml|yml|toml|vdf|lua|html|htm|md|markdown|txt|srt|vtt|ass|ks)$/i.test(
          lowerInner,
        );
      });
      const filteredAsarEntries = filterEnglishSiblingPaths(matchedEntries, (e) => e.path);

      for (const item of filteredAsarEntries) {
        if (signal?.aborted) break;
        if (item.size <= 0 || item.size > MAX_SINGLE_FILE_BYTES) continue;
        const label = `${asarRel}::${item.path}`;
        try {
          const buf = await extractElectronAsarEntry(asarPath, item);
          const decoded = decodeTextBuffer(buf, parserConfig?.encodingOverride);
          const before = entries.length;
          if (
            extractEntriesFromTextContent(
              label,
              decoded.text,
              skipEmptyOrNumeric,
              entries,
              undefined,
              parserConfig,
            )
          ) {
            scannedFiles.push(label);
          }
          const added = entries.length - before;
          fileReports.push({
            file: label,
            format: `ASAR (${decoded.encoding})`,
            status: added > 0 ? 'ok' : 'skipped',
            extractedCount: added,
          });
        } catch (err) {
          fileReports.push({
            file: label,
            format: 'ASAR',
            status: 'error',
            extractedCount: 0,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
  } catch (err) {
    fileReports.push({
      file: gamePath,
      format: 'Electron ASAR',
      status: 'error',
      extractedCount: 0,
      message: err instanceof Error ? err.message : String(err),
    });
  }

  // Kiểm tra tài nguyên PE RT_STRING & chẩn đoán tệp thực thi khi chưa có chuỗi mở (chỉ áp dụng cho engine không phải Unity/UE/...)
  const peDiagnoses: Array<{ rel: string; runtimeHint: string | null; hasEmbeddedGodotPck: boolean }> = [];
  if (!signal?.aborted && analysis && engine === 'Khác') {
    const peFiles = analysis.files
      .filter((f) => f.format === 'pe' && !RUNTIME_PE_SKIP_RE.test(basename(f.relativePath)))
      .sort((a, b) => b.size - a.size);

    for (const peFile of peFiles.slice(0, 6)) {
      if (signal?.aborted) break;
      const peInfo = await inspectPeBinary(peFile.fullPath);
      if (!peInfo.isPe) continue;

      let addedFromPe = 0;
      for (const resItem of peInfo.stringResources) {
        if (!shouldKeepText(resItem.text, skipEmptyOrNumeric)) continue;
        entries.push({
          id: randomUUID(),
          file: peFile.relativePath,
          context: `PE RT_STRING [${resItem.id}]`,
          source: resItem.text,
        });
        addedFromPe += 1;
      }

      if (addedFromPe > 0) {
        scannedFiles.push(peFile.relativePath);
      }
      peDiagnoses.push({
        rel: peFile.relativePath,
        runtimeHint: peInfo.runtimeHint,
        hasEmbeddedGodotPck: peInfo.hasEmbeddedGodotPck,
      });

      fileReports.push({
        file: peFile.relativePath,
        format: peInfo.runtimeHint ? `PE (${peInfo.runtimeHint})` : 'PE Executable',
        status: addedFromPe > 0 ? 'ok' : 'skipped',
        extractedCount: addedFromPe,
        message:
          addedFromPe > 0
            ? undefined
            : peInfo.hasEmbeddedGodotPck
              ? 'Nhúng Godot PCK bên trong tệp thực thi'
              : 'Không có bảng chuỗi RT_STRING; văn bản biên dịch trong mã nhị phân',
      });
    }
  }

  return {
    entries,
    scannedFiles,
    fileReports,
    cancelled: Boolean(signal?.aborted),
    note:
      entries.length > 0
        ? `Đã trích xuất toàn bộ ${entries.length} chuỗi từ ${scannedFiles.length} tệp ngôn ngữ (${engine}) — không giới hạn.`
        : buildGenericZeroEntriesNote(engine, analysis, peDiagnoses),
  };
}

function extractTextItemsFromJsonContent(
  parsed: unknown,
  fileLabel: string,
  skipEmptyOrNumeric: boolean,
  entries: ExtractedTextItem[],
  spriteFontCharset?: string,
  customJsonKeys?: string[],
): void {
  // Nhận diện bảng đa ngôn ngữ Construct 2/3 (c2array: { c2array: true, data: [[[...]]] })
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    (parsed as { c2array?: unknown }).c2array === true &&
    Array.isArray((parsed as { data?: unknown[] }).data)
  ) {
    const c2Data = (parsed as { data: unknown[][][] }).data;
    let langX = c2Data.findIndex(
      (col) =>
        Array.isArray(col) &&
        Array.isArray(col[0]) &&
        col[0].some((cell) => typeof cell === 'string' && /^(english|en)$/i.test(cell.trim())),
    );
    if (langX < 0 && c2Data.length > 1 && Array.isArray(c2Data[1])) {
      langX = 1;
    }

    if (langX >= 0 && Array.isArray(c2Data[langX])) {
      const colRows = c2Data[langX]!;
      const sectionHeaders = Array.isArray(c2Data[0]?.[0]) ? c2Data[0]![0]! : [];
      const rowLabels = Array.isArray(c2Data[0]) ? c2Data[0]! : [];
      let matchedC2 = false;

      for (let y = 1; y < colRows.length; y += 1) {
        const row = colRows[y];
        if (!Array.isArray(row)) continue;

        for (let z = 0; z < row.length; z += 1) {
          const cell = row[z];
          if (typeof cell !== 'string') continue;
          if (!shouldKeepText(cell, skipEmptyOrNumeric)) continue;

          const headerCell = sectionHeaders[z];
          const sectionLabel =
            typeof headerCell === 'string' && headerCell.trim()
              ? headerCell.trim()
              : `Mục ${z + 1}`;
          const rowKeyCell = rowLabels[y]?.[z];
          const isLanguageSelectorCell =
            (typeof rowKeyCell === 'string' && /language/i.test(rowKeyCell)) ||
            (y <= 3 && /^(english|en)$/i.test(cell.trim()));
          const spriteFontLimited =
            Boolean(spriteFontCharset) &&
            (!spriteFontCharset?.includes('ế') || !spriteFontCharset?.includes('ệ'));

          const langBadge = isLanguageSelectorCell
            ? spriteFontLimited
              ? c2Data.length >= 3
                ? '[CHỌN NGÔN NGỮ · Thay cột cuối -> Tieng Viet] '
                : '[CHỌN NGÔN NGỮ · SpriteFont hạn chế dấu] '
              : c2Data.length >= 3
                ? '[CHỌN NGÔN NGỮ · Giữ Tiếng Anh, thay cột cuối] '
                : '[CHỌN NGÔN NGỮ] '
            : '';

          entries.push({
            id: randomUUID(),
            file: fileLabel,
            context: `${langBadge}${sectionLabel} · Dòng ${y} @ data[${langX}][${y}][${z}]`,
            source: cell,
          });
          matchedC2 = true;
        }
      }

      if (matchedC2) return;
    }
  }

  // Nhận diện bảng đa ngôn ngữ Unity: { tableName?, entries: [{ key, values: [{ localeCode, text }] }] }
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray((parsed as { entries?: unknown[] }).entries)
  ) {
    const obj = parsed as {
      tableName?: string;
      entries: Array<{
        key?: string;
        values?: Array<{ localeCode?: string; text?: string }>;
      }>;
    };
    const tablePrefix = obj.tableName ? `${obj.tableName} · ` : '';
    let matchedTable = false;

    obj.entries.forEach((row, rowIdx) => {
      if (!row || !Array.isArray(row.values)) return;
      let valIdx = row.values.findIndex(
        (v) => v && typeof v.localeCode === 'string' && /^en(-|_|$)/i.test(v.localeCode),
      );
      if (valIdx < 0) {
        valIdx = row.values.findIndex((v) => v && typeof v.text === 'string' && v.text.trim());
      }
      if (valIdx >= 0) {
        const chosen = row.values[valIdx];
        if (chosen && typeof chosen.text === 'string' && shouldKeepText(chosen.text, skipEmptyOrNumeric)) {
          matchedTable = true;
          entries.push({
            id: randomUUID(),
            file: fileLabel,
            context: `${tablePrefix}${row.key || `#${rowIdx}`} @ entries[${rowIdx}].values[${valIdx}].text`,
            source: chosen.text,
          });
        }
      }
    });

    if (matchedTable) return;
  }

  // Nhận diện language_database Unity: { languages: [{ code, fallbackDisplayName }] }
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray((parsed as { languages?: unknown[] }).languages)
  ) {
    const db = parsed as {
      languages: Array<{ code?: string; fallbackDisplayName?: string }>;
    };
    const enIdx = db.languages.findIndex(
      (l) => l && typeof l.code === 'string' && /^en(-|_|$)/i.test(l.code),
    );
    if (enIdx >= 0) {
      const lang = db.languages[enIdx];
      if (lang?.fallbackDisplayName) {
        entries.push({
          id: randomUUID(),
          file: fileLabel,
          context: `[CHỌN NGÔN NGỮ] Tên ngôn ngữ hiển thị trong Cài đặt @ languages[${enIdx}].fallbackDisplayName`,
          source: lang.fallbackDisplayName,
        });
      }
      return;
    }
  }

  const customKeySet = new Set(
    (customJsonKeys ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean),
  );
  const walk = (node: unknown, keyPath: string, lastKey: string) => {
    if (typeof node === 'string') {
      const trimmed = node.trim();
      const keyLower = lastKey.toLowerCase();
      if (customKeySet.size > 0 && !customKeySet.has(keyLower) && TECHNICAL_JSON_KEYS.has(keyLower)) {
        return;
      }
      if (!customKeySet.has(keyLower) && TECHNICAL_JSON_KEYS.has(keyLower) && !trimmed.includes(' ')) {
        return;
      }
      if (shouldKeepText(node, skipEmptyOrNumeric)) {
        entries.push({
          id: randomUUID(),
          file: fileLabel,
          context: keyPath || 'JSON text',
          source: node,
        });
      }
    } else if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${keyPath}[${idx}]`, lastKey));
    } else if (node && typeof node === 'object') {
      const objEntries = Object.entries(node as Record<string, unknown>);
      // Nếu object có các khóa ngôn ngữ song song (vd { en: "...", fr: "...", de: "..." }), chỉ lấy nhánh Tiếng Anh
      const langEntries = objEntries.filter(([k]) => YAML_LANG_KEY_RE.test(k.trim()));
      const enEntry = langEntries.find(([k]) =>
        /^(?:en|en-us|en_us|en-gb|en_gb|english)$/i.test(k.trim()),
      );
      if (langEntries.length >= 2 && enEntry) {
        const [k, v] = enEntry;
        walk(v, keyPath ? `${keyPath}.${k}` : k, k);
        return;
      }

      for (const [k, v] of objEntries) {
        // Bỏ qua khóa metadata @key của tệp .arb
        if (k.startsWith('@')) continue;
        walk(v, keyPath ? `${keyPath}.${k}` : k, k);
      }
    }
  };
  walk(parsed, '', '');
}

const NON_ENGLISH_ASSET_SUFFIX_RE =
  /\.(french|german|spanish|italian|russian|polish|portuguese|brazilian|japanese|koreana|korean|schinese|tchinese|danish|finnish|swedish|norwegian|turkish|latam|dutch|czech|hungarian)$/i;

async function readSplitAssetParts(partPaths: string[], maxBytes: number): Promise<Buffer | null> {
  const sorted = [...partPaths].sort((a, b) => {
    const na = Number(a.match(/\.split(\d+)$/i)?.[1] ?? 0);
    const nb = Number(b.match(/\.split(\d+)$/i)?.[1] ?? 0);
    return na - nb;
  });
  const chunks: Buffer[] = [];
  let total = 0;
  for (const part of sorted) {
    const info = await stat(part);
    if (!info.isFile()) return null;
    total += info.size;
    if (total > maxBytes) return null;
    chunks.push(await readFile(part));
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : null;
}

async function extractUnityBinaryAssets(
  gamePath: string,
  skipEmptyOrNumeric: boolean,
  allowMonoFallback: boolean,
  parserConfig?: ExtractParserConfig,
  signal?: AbortSignal,
): Promise<{
  entries: ExtractedTextItem[];
  scannedFiles: string[];
  hasUnityFsBundle: boolean;
  fileReports: ExtractionFileReport[];
}> {
  // Hỗ trợ các tệp .assets lớn lên tới 1.5 GB
  const MAX_UNITY_ASSET_BYTES = 1536 * 1024 * 1024;
  const entries: ExtractedTextItem[] = [];
  const scannedFiles: string[] = [];
  const fileReports: ExtractionFileReport[] = [];
  let hasUnityFsBundle = false;

  // Tìm các tệp .assets, *.split0, level* và data.unity3d trong thư mục *_Data
  let unityBasePath = gamePath;
  const candidateDataDirs: string[] = [];
  try {
    const rootChildren = await readdir(gamePath, { withFileTypes: true });
    for (const child of rootChildren) {
      if (!child.isDirectory()) continue;
      if (child.name.endsWith('_Data') || child.name.toLowerCase() === 'data') {
        candidateDataDirs.push(join(gamePath, child.name));
      }
    }
  } catch {
    return { entries, scannedFiles, hasUnityFsBundle, fileReports };
  }

  if (candidateDataDirs.length === 0) {
    const nestedDataDirs = await findNestedDirectories(
      gamePath,
      (dirName) => dirName.endsWith('_Data'),
      3,
    );
    for (const dataDir of nestedDataDirs) {
      candidateDataDirs.push(dataDir);
      unityBasePath = join(dataDir, '..');
    }
  }

  const candidateAssetFiles: string[] = [];
  const splitAssetGroups = new Map<string, string[]>();
  const bundleFiles: string[] = [];

  for (const dataDir of candidateDataDirs) {
    let dataEntries;
    try {
      dataEntries = await readdir(dataDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of dataEntries) {
      if (!item.isFile()) continue;
      const lower = item.name.toLowerCase();
      if (lower === 'data.unity3d' || lower.endsWith('.bundle')) {
        hasUnityFsBundle = true;
        bundleFiles.push(join(dataDir, item.name));
        continue;
      }
      if (lower.endsWith('.ress') || lower.endsWith('.resource')) continue;
      const splitMatch = item.name.match(/^(.+\.(?:assets)|level\d+)\.split\d+$/i);
      if (splitMatch?.[1]) {
        const baseKey = join(dataDir, splitMatch[1]);
        const list = splitAssetGroups.get(baseKey) ?? [];
        list.push(join(dataDir, item.name));
        splitAssetGroups.set(baseKey, list);
        continue;
      }
      if (lower.endsWith('.assets') || /^level\d+$/.test(lower)) {
        candidateAssetFiles.push(join(dataDir, item.name));
      }
    }

    // Quét thêm gói Addressables / AssetBundles (.bundle / .unity3d) trong toàn bộ StreamingAssets
    const streamingDir = join(dataDir, 'StreamingAssets');
    if (await isDirectoryPath(streamingDir)) {
      const saBundles = await collectFiles(streamingDir, ['.bundle', '.unity3d'], 5);
      if (saBundles.length > 0) {
        hasUnityFsBundle = true;
        const locGroup = saBundles.filter((b) => /localization/i.test(basename(b)));
        const hasEnLocBundle = locGroup.some((b) =>
          /(?:^|[_-])(?:english|en|en-us|en_us)(?:[_.-]|$)/i.test(basename(b)),
        );
        for (const b of saBundles) {
          const base = basename(b).toLowerCase();
          if (
            hasEnLocBundle &&
            base.includes('localization-string-tables-') &&
            !/(?:^|[_-])(?:english|en|en-us|en_us)(?:[_.-]|$)/i.test(base)
          ) {
            continue;
          }
          bundleFiles.push(b);
        }
      }
    }
  }

  const LANG_TEXTASSET_NAME_RE =
    /^(?:en|english|en-us|en_us|en-gb|en_gb|fr|french|de|german|es|spanish|es-419|es-es|es-mx|it|italian|ja|japanese|ko|korean|koreana|pl|polish|pt|pt-br|pt-pt|portuguese|brazilian|ru|russian|tr|turkish|zh|zh-cn|zh-tw|zh-hans|zh-hant|schinese|tchinese|vi|vietnamese|uk|ukrainian|cs|czech|nl|dutch|th|thai|id|indonesian|bg|bulgarian|ro|romanian|el|greek|nb|no|norwegian|fi|finnish|sv|swedish|da|danish|ar|arabic|fa|hu|hungarian|qps-cjk|qps-tall)$/i;

  const scriptNames = await loadUnityMonoScriptNames(unityBasePath);
  const handledMonoIdsByAsset = new Map<string, Set<string>>();
  const monoScanPaths: Array<{ assetFilePath: string; relAsset: string }> = [];
  const monoScanBuffers: Array<{ buf: Buffer; relAsset: string; forceMono: boolean }> = [];
  let hasStrongStructured = false;
  const processSerializedAssetBuffer = (
    buf: Buffer,
    relAsset: string,
    diskAssetPath?: string,
  ): void => {
    const parsedAsset = parseUnityAssetsFile(buf);
    if (!parsedAsset) {
      fileReports.push({
        file: relAsset,
        format: 'Unity SerializedFile',
        status: 'skipped',
        extractedCount: 0,
        message: 'Không giải mã được bảng mục lục SerializedFile',
      });
      return;
    }

    if (
      diskAssetPath &&
      allowMonoFallback &&
      !basename(relAsset).toLowerCase().startsWith('globalgamemanagers')
    ) {
      monoScanPaths.push({ assetFilePath: diskAssetPath, relAsset });
    } else if (!diskAssetPath && allowMonoFallback && relAsset.toLowerCase().includes('.bundle::')) {
      monoScanBuffers.push({
        buf,
        relAsset,
        forceMono: /localization-string-tables-/i.test(relAsset),
      });
    }

    const beforeAsset = entries.length;
    let foundStructuredLocalization = false;

    // 1. Trích xuất các đối tượng bản địa hóa có cấu trúc (I2 LanguageSourceAsset / Unity StringTable)
    if (!basename(relAsset).toLowerCase().startsWith('globalgamemanagers')) {
      const structured = extractStructuredUnityLocalizationObjects(buf, parsedAsset, scriptNames);
      if (structured.handledPathIds.size > 0) {
        handledMonoIdsByAsset.set(relAsset, structured.handledPathIds);
      }
      for (const m of structured.entries) {
        if (!shouldKeepText(m.text, skipEmptyOrNumeric)) continue;
        entries.push({
          id: randomUUID(),
          file: `${relAsset}::mono`,
          context: `${m.format} [${m.key}] @ MB[${m.pathId},${m.relOffset},${m.oldLen}]`,
          source: m.text,
        });
        foundStructuredLocalization = true;
        hasStrongStructured = true;
      }
    }

    // 2. Trích xuất TextAsset (JSON, XML, PO, CSV/TSV/SSV, YAML, .strings, KV, TXT...)
    if (parsedAsset.textAssets.length > 0) {
      const poAssets: typeof parsedAsset.textAssets = [];
      const textAssetNamesLower = new Set(parsedAsset.textAssets.map((t) => t.name.toLowerCase()));
      const langAssets = parsedAsset.textAssets.filter((t) => LANG_TEXTASSET_NAME_RE.test(t.name.trim()));
      const hasEnglishLangAsset =
        langAssets.length >= 2 &&
        langAssets.some((t) => /^(?:en|english|en-us|en_us|en-gb|en_gb)$/i.test(t.name.trim()));

      const nameCounts = new Map<string, number>();
      for (const t of parsedAsset.textAssets) {
        const key = t.name || t.pathId;
        nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
      }

      for (const ta of parsedAsset.textAssets) {
        const nameLower = ta.name.toLowerCase();
        if (
          hasEnglishLangAsset &&
          LANG_TEXTASSET_NAME_RE.test(ta.name.trim()) &&
          !/^(?:en|english|en-us|en_us|en-gb|en_gb)$/i.test(ta.name.trim())
        ) {
          continue;
        }
        if (
          !ta.scriptText.trim() ||
          nameLower.includes('linebreaking') ||
          nameLower.includes('unity default') ||
          nameLower.endsWith('-ofl') ||
          nameLower === 'license' ||
          nameLower === 'copying' ||
          nameLower === 'notice' ||
          nameLower === 'readme' ||
          nameLower.includes('buildinfo') ||
          nameLower.includes('performancetest') ||
          nameLower.includes('third-party')
        ) {
          continue;
        }
        let isBinary = false;
        const headSample = ta.scriptText.slice(0, 512);
        for (let i = 0; i < headSample.length; i += 1) {
          const code = headSample.charCodeAt(i);
          if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
            isBinary = true;
            break;
          }
        }
        if (isBinary) {
          continue;
        }

        if (ta.scriptText.includes('msgid ') && ta.scriptText.includes('msgstr ')) {
          poAssets.push(ta);
          continue;
        }

        const rawTaKey = ta.name || ta.pathId;
        const uniqueTaKey =
          (nameCounts.get(rawTaKey) ?? 0) > 1 ? `${rawTaKey}#${ta.pathId}` : rawTaKey;
        const fileLabel = `${relAsset}::${uniqueTaKey}`;
        const trimmed = ta.scriptText.trim();

        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            const jsonObj = JSON.parse(trimmed) as unknown;
            const before = entries.length;
            extractTextItemsFromJsonContent(
              jsonObj,
              fileLabel,
              skipEmptyOrNumeric,
              entries,
              undefined,
              parserConfig?.customJsonKeys,
            );
            if (entries.length > before) {
              foundStructuredLocalization = true;
              hasStrongStructured = true;
            }
            // Luôn bỏ qua bước đọc văn bản thuần nếu tệp đã là JSON hợp lệ (ví dụ file animation/số liệu)
            continue;
          } catch {
            // Không phải JSON hợp lệ -> thử XML/CSV/TSV/YAML hoặc văn bản thuần bên dưới
          }
        }

        if (trimmed.startsWith('<?xml') || (/^<[A-Za-z_][\w:-]*[\s>]/.test(trimmed) && trimmed.includes('>'))) {
          const beforeXml = entries.length;
          if (extractXmlEntries(ta.scriptText, fileLabel, skipEmptyOrNumeric, entries) && entries.length > beforeXml) {
            foundStructuredLocalization = true;
            hasStrongStructured = true;
            continue;
          }
        }

        const beforeTsv = entries.length;
        if (
          ta.scriptText.includes('\t') &&
          extractDelimitedTable(ta.scriptText, '\t', 'TSV', fileLabel, skipEmptyOrNumeric, entries)
        ) {
          if (entries.length > beforeTsv) {
            foundStructuredLocalization = true;
            if (entries.length - beforeTsv >= 12) hasStrongStructured = true;
            continue;
          }
        }

        const beforeSsv = entries.length;
        if (
          ta.scriptText.includes(';') &&
          extractDelimitedTable(ta.scriptText, ';', 'SSV', fileLabel, skipEmptyOrNumeric, entries)
        ) {
          if (entries.length > beforeSsv) {
            foundStructuredLocalization = true;
            if (entries.length - beforeSsv >= 12) hasStrongStructured = true;
            continue;
          }
        }

        const beforeDelimited = entries.length;
        if (extractDelimitedTable(ta.scriptText, ',', 'CSV', fileLabel, skipEmptyOrNumeric, entries)) {
          if (entries.length > beforeDelimited) {
            foundStructuredLocalization = true;
            if (entries.length - beforeDelimited >= 12) hasStrongStructured = true;
            continue;
          }
        }

        // Văn bản thuần / YAML / Key-Value / LINE nhiều đoạn (như IntroSlides, PlayerContract...)
        // Nếu có biến thể hậu tố ngôn ngữ (.french, .german...) thì chỉ lấy bản gốc để tránh trùng lặp
        const dotMatch = ta.name.match(NON_ENGLISH_ASSET_SUFFIX_RE);
        if (dotMatch) {
          const baseNameLower = ta.name.slice(0, dotMatch.index).toLowerCase();
          if (textAssetNamesLower.has(baseNameLower)) {
            continue;
          }
        }

        const paragraphs = ta.scriptText.split(/\r?\n\r?\n+/);
        let addedTxt = false;
        paragraphs.forEach((para, idx) => {
          const cleanPara = para.trim();
          if (
            cleanPara.length >= 12 &&
            cleanPara.includes(' ') &&
            /[a-zA-Z\u00C0-\u1EF9]/.test(cleanPara) &&
            shouldKeepText(cleanPara, skipEmptyOrNumeric)
          ) {
            entries.push({
              id: randomUUID(),
              file: `${relAsset}::txt:${ta.name}`,
              context: `TXT[${idx}]`,
              source: cleanPara,
            });
            addedTxt = true;
          }
        });
        if (!addedTxt && !nameLower.includes('license') && !nameLower.includes('credits')) {
          const beforeFallback = entries.length;
          if (
            extractEntriesFromTextContent(
              `${fileLabel}.txt`,
              ta.scriptText,
              skipEmptyOrNumeric,
              entries,
              undefined,
              parserConfig,
            )
          ) {
            for (let ei = beforeFallback; ei < entries.length; ei += 1) {
              const e = entries[ei]!;
              e.file = e.context.startsWith('LINE[') || e.context.startsWith('TXT[')
                ? `${relAsset}::txt:${ta.name}`
                : fileLabel;
            }
            addedTxt = entries.length > beforeFallback;
            if (entries.length - beforeFallback >= 12) hasStrongStructured = true;
          }
        }
        if (addedTxt) {
          foundStructuredLocalization = true;
        }
      }

      // Gộp các tệp .po đa ngôn ngữ trong cùng .assets để tránh lặp 18 lần cùng bộ msgid
      if (poAssets.length > 0) {
        const primaryPo =
          poAssets.find((p) => /^(en|english|en_us)/i.test(p.name)) ??
          poAssets.find((p) => /^french$/i.test(p.name)) ??
          poAssets[0];
        const poFileLabel =
          poAssets.length > 1 ? `${relAsset}::po-group` : `${relAsset}::${primaryPo.name}`;

        const poItems = parsePoEntries(primaryPo.scriptText);
        for (const po of poItems) {
          if (shouldKeepText(po.idText, skipEmptyOrNumeric)) {
            entries.push({
              id: randomUUID(),
              file: poFileLabel,
              context:
                poAssets.length > 1
                  ? `Tệp .po (${poAssets.length} ngôn ngữ)`
                  : `Unity TextAsset .po (${primaryPo.name})`,
              source: po.idText,
            });
            foundStructuredLocalization = true;
            hasStrongStructured = true;
          }
        }
      }
    }

    if (foundStructuredLocalization && !scannedFiles.includes(relAsset)) {
      scannedFiles.push(relAsset);
    }

    const added = entries.length - beforeAsset;
    fileReports.push({
      file: relAsset,
      format: 'Unity Asset',
      status: added > 0 ? 'ok' : 'skipped',
      extractedCount: added,
    });
  };

  for (const assetFilePath of candidateAssetFiles) {
    if (signal?.aborted) break;
    const relAsset = relative(gamePath, assetFilePath).replace(/\\/g, '/');
    try {
      const info = await stat(assetFilePath);
      if (!info.isFile() || info.size === 0 || info.size > MAX_UNITY_ASSET_BYTES) {
        fileReports.push({
          file: relAsset,
          format: 'Unity Asset',
          status: 'skipped',
          extractedCount: 0,
          message: 'Tệp rỗng hoặc vượt giới hạn 1.5 GB',
        });
        continue;
      }
      const buf = await readFile(assetFilePath);
      processSerializedAssetBuffer(buf, relAsset, assetFilePath);
    } catch (err) {
      fileReports.push({
        file: relAsset,
        format: 'Unity Asset',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Hỗ trợ ghép các mảnh .assets.split0/.split1... của Unity Web/Desktop
  for (const [basePath, parts] of splitAssetGroups.entries()) {
    if (signal?.aborted) break;
    const relAsset = relative(gamePath, basePath).replace(/\\/g, '/');
    try {
      const merged = await readSplitAssetParts(parts, 512 * 1024 * 1024);
      if (!merged) {
        fileReports.push({
          file: relAsset,
          format: 'Unity SplitAsset',
          status: 'skipped',
          extractedCount: 0,
          message: 'Không ghép được mảnh .split (vượt quá 512 MB)',
        });
        continue;
      }
      processSerializedAssetBuffer(merged, relAsset);
    } catch (err) {
      fileReports.push({
        file: relAsset,
        format: 'Unity SplitAsset',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Hỗ trợ giải nén chọn lọc gói UnityFS (data.unity3d / *.bundle LZ4)
  for (let bIdx = 0; bIdx < bundleFiles.length; bIdx += 1) {
    if (signal?.aborted) break;
    const bundlePath = bundleFiles[bIdx]!;
    const bundleRel = relative(gamePath, bundlePath).replace(/\\/g, '/');
    try {
      const info = await stat(bundlePath);
      if (!info.isFile() || info.size === 0 || info.size > 512 * 1024 * 1024) {
        fileReports.push({
          file: bundleRel,
          format: 'UnityFS Bundle',
          status: 'skipped',
          extractedCount: 0,
          message: 'Bundle rỗng hoặc vượt 512 MB',
        });
        continue;
      }
      const blobs = await extractUnityFsSerializedBlobsFromFile(bundlePath);
      if (blobs.length === 0) {
        fileReports.push({
          file: bundleRel,
          format: 'UnityFS Bundle',
          status: 'skipped',
          extractedCount: 0,
          message: 'Bundle chỉ chứa tài nguyên media hoặc không có SerializedFile giải nén được',
        });
        continue;
      }
      for (const blob of blobs) {
        if (signal?.aborted) break;
        const label = `${bundleRel}::${blob.name}`;
        processSerializedAssetBuffer(blob.data, label);
      }
    } catch (err) {
      fileReports.push({
        file: bundleRel,
        format: 'UnityFS Bundle',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    if ((bIdx + 1) % 8 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  if (
    allowMonoFallback &&
    (!hasStrongStructured || monoScanBuffers.some((b) => b.forceMono)) &&
    !signal?.aborted
  ) {
    for (const item of monoScanBuffers) {
      if (signal?.aborted) break;
      if (!item.forceMono && hasStrongStructured) continue;
      try {
        const parsed = parseUnityAssetsFile(item.buf);
        if (!parsed) continue;
        const monoStrings = scanUnityMonoBehaviourStrings(
          item.buf,
          parsed,
          scriptNames,
          handledMonoIdsByAsset.get(item.relAsset),
        );
        if (monoStrings.length === 0) continue;
        for (const m of monoStrings) {
          entries.push({
            id: randomUUID(),
            file: `${item.relAsset}::mono`,
            context: `${m.scriptName || 'UI'} @ MB[${m.pathId},${m.relOffset},${m.oldLen}]`,
            source: m.text,
          });
        }
        if (!scannedFiles.includes(item.relAsset)) {
          scannedFiles.push(item.relAsset);
        }
        fileReports.push({
          file: `${item.relAsset}::mono`,
          format: 'UnityFS Addressables StringTable',
          status: 'ok',
          extractedCount: monoStrings.length,
        });
      } catch {
        continue;
      }
    }

    if (!hasStrongStructured && monoScanPaths.length > 0) {
      for (const item of monoScanPaths) {
        if (signal?.aborted) break;
        try {
          const buf = await readFile(item.assetFilePath);
          const parsed = parseUnityAssetsFile(buf);
          if (!parsed) continue;
          const monoStrings = scanUnityMonoBehaviourStrings(
            buf,
            parsed,
            scriptNames,
            handledMonoIdsByAsset.get(item.relAsset),
          );
          if (monoStrings.length === 0) continue;
          for (const m of monoStrings) {
            entries.push({
              id: randomUUID(),
              file: `${item.relAsset}::mono`,
              context: `${m.scriptName || 'UI'} @ MB[${m.pathId},${m.relOffset},${m.oldLen}]`,
              source: m.text,
            });
          }
          if (!scannedFiles.includes(item.relAsset)) {
            scannedFiles.push(item.relAsset);
          }
          fileReports.push({
            file: `${item.relAsset}::mono`,
            format: 'Unity MonoBehaviour UI',
            status: 'ok',
            extractedCount: monoStrings.length,
          });
        } catch (err) {
          fileReports.push({
            file: `${item.relAsset}::mono`,
            format: 'Unity MonoBehaviour UI',
            status: 'error',
            extractedCount: 0,
            message: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
      }
    }
  }

  return { entries, scannedFiles, hasUnityFsBundle, fileReports };
}

async function extractUnrealEngineText(
  gamePath: string,
  skipEmptyOrNumeric: boolean,
  parserConfig?: ExtractParserConfig,
  signal?: AbortSignal,
): Promise<ExtractGameTextResult> {
  const entries: ExtractedTextItem[] = [];
  const scannedFiles: string[] = [];
  const fileReports: ExtractionFileReport[] = [];
  const diagnostics: string[] = [];

  // 1. Quét file .locres rời trên ổ đĩa (nếu game không nén hoặc đã giải nén)
  const looseLocres = await findLooseLocresFiles(gamePath);
  const preferredLoose = looseLocres.filter((p) => isPreferredEnglishLocresPath(p));
  const selectedLoose = preferredLoose.length > 0 ? preferredLoose : looseLocres;

  for (const locPath of selectedLoose) {
    try {
      const buf = await readLooseFileBuffer(locPath);
      const parsed = parseLocresBuffer(buf);
      if (!parsed || parsed.entries.length === 0) continue;

      const rel = relative(gamePath, locPath).replace(/\\/g, '/');
      let added = false;
      for (const item of parsed.entries) {
        if (!shouldKeepText(item.text, skipEmptyOrNumeric)) continue;
        const isLangOption =
          item.text.trim().toLowerCase() === 'english' &&
          /(?:lang|language|locale|culture|settings)/i.test(`${item.namespace}.${item.key}`);
        entries.push({
          id: randomUUID(),
          file: rel,
          context: isLangOption
            ? `[CHỌN NGÔN NGỮ] UE LocRes [${item.namespace}::${item.key}]`
            : `UE LocRes [${item.namespace}::${item.key}]`,
          source: item.text,
        });
        added = true;
      }
      if (added) scannedFiles.push(rel);
    } catch {
      continue;
    }
  }

  // 2. Quét các tệp .pak của Unreal Engine để tìm .locres, tệp văn bản (.json/.csv/.po) hoặc FText trong .uasset/.uexp
  const { contentBaseDir, pakFiles, hasIoStore } = await collectUnrealPakFiles(gamePath);
  const pakSummaries: string[] = [];
  const scannedPaks: Array<{ pakPath: string; scan: Awaited<ReturnType<typeof readUnrealPakIndex>> }> =
    [];
  const compiledCultures: string[] = [];
  const siblingCultures: string[] = [];
  let hasCompiledUiAssets = hasIoStore;

  for (const locPath of selectedLoose) {
    const folderMatch = locPath.replace(/\\/g, '/').match(/\/Localization\/[^/]+\/([^/]+)\/[^/]+\.locres$/i);
    if (folderMatch?.[1]) {
      siblingCultures.push(folderMatch[1]);
    }
  }

  for (const pakPath of pakFiles) {
    const scan = await readUnrealPakIndex(pakPath);
    if (scan.error) {
      diagnostics.push(`${basename(pakPath)}: ${scan.error}`);
      continue;
    }
    scannedPaks.push({ pakPath, scan });

    const locresEntries = scan.entries.filter((e) => e.path.toLowerCase().endsWith('.locres'));
    const uassetCount = scan.entries.filter((e) => /\.(uasset|uexp)$/i.test(e.path)).length;
    if (uassetCount > 0) hasCompiledUiAssets = true;

    for (const le of locresEntries) {
      const m = le.path.match(/\/Localization\/(?!Engine\/)[^/]+\/([^/]+)\/[^/]+\.locres$/i);
      if (m?.[1]) siblingCultures.push(m[1]);
    }
    const locmetaEntry = scan.entries.find(
      (e) =>
        e.path.toLowerCase().endsWith('.locmeta') &&
        !/\/engine\//i.test(e.path) &&
        !/onlinesubsystem/i.test(e.path),
    );
    if (locmetaEntry) {
      try {
        const metaBuf = await extractUnrealPakEntryData(pakPath, locmetaEntry);
        const metaParsed = parseLocmetaCultures(metaBuf);
        if (metaParsed?.compiledCultures?.length) {
          compiledCultures.push(...metaParsed.compiledCultures);
        }
      } catch {
        // Bỏ qua nếu .locmeta không đọc được
      }
    }
    const codecs = scan.compressionMethods.filter((c) => c && c !== 'None').join(', ') || 'None';
    pakSummaries.push(
      `${basename(pakPath)} (v${scan.version}, ${scan.entries.length} mục, nén: ${codecs}, .locres: ${locresEntries.length}, .uasset/.uexp: ${uassetCount})`,
    );

    const preferredPakLocres = locresEntries.filter((e) => isPreferredEnglishLocresPath(e.path));
    const candidateLocres = preferredPakLocres.length > 0 ? preferredPakLocres : locresEntries;
    const gameLocres = candidateLocres.filter((e) => {
      const lower = e.path.toLowerCase();
      return !lower.startsWith('engine/') && !lower.includes('/engine/');
    });
    const chosenLocres = gameLocres.length > 0 ? gameLocres : candidateLocres;

    for (const pakEntry of chosenLocres) {
      try {
        const buf = await extractUnrealPakEntryData(pakPath, pakEntry);
        const parsed = parseLocresBuffer(buf);
        if (!parsed || parsed.entries.length === 0) continue;

        const fileLabel = getPakFileLabel(pakPath, pakEntry.path, gamePath);
        let added = false;
        for (const item of parsed.entries) {
          if (!shouldKeepText(item.text, skipEmptyOrNumeric)) continue;
          const isLangOption =
            item.text.trim().toLowerCase() === 'english' &&
            /(?:lang|language|locale|culture|settings)/i.test(`${item.namespace}.${item.key}`);
          entries.push({
            id: randomUUID(),
            file: fileLabel,
            context: isLangOption
              ? `[CHỌN NGÔN NGỮ] UE LocRes [${item.namespace}::${item.key}]`
              : `UE LocRes [${item.namespace}::${item.key}]`,
            source: item.text,
          });
          added = true;
        }
        if (added) scannedFiles.push(fileLabel);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        diagnostics.push(`${basename(pakPath)} (${basename(pakEntry.path)}): ${msg}`);
      }
    }

    // Nếu trong .pak có các file văn bản bản địa hóa (.json/.po/.csv/.ini) của game (bỏ qua Engine/)
    const textPakEntries = scan.entries.filter((e) => {
      const lower = e.path.toLowerCase();
      if (lower.startsWith('engine/') || lower.includes('/engine/')) return false;
      if (!/\.(po|json|csv|tsv|ini|txt)$/i.test(lower)) return false;
      if (e.uncompressedSize <= 0 || e.uncompressedSize > MAX_SINGLE_FILE_BYTES) return false;
      return isLocalizationCandidateFile(e.path);
    });

    for (const pakEntry of textPakEntries) {
      try {
        const buf = await extractUnrealPakEntryData(pakPath, pakEntry);
        const content = buf.toString('utf8');
        const fileLabel = getPakFileLabel(pakPath, pakEntry.path, gamePath);
        if (extractEntriesFromTextContent(fileLabel, content, skipEmptyOrNumeric, entries)) {
          scannedFiles.push(fileLabel);
        }
      } catch {
        continue;
      }
    }
  }

  // 2b. Nếu không có .locres (hoặc quá ít chuỗi < 10), quét FText bên trong .uexp / .uasset của game
  if (entries.length < 10) {
    const seenFTextKeys = new Set<string>();
    const isTranslatableUassetPath = (assetPath: string): boolean => {
      const lower = assetPath.toLowerCase();
      if (!/\.(uexp|uasset)$/i.test(lower)) return false;
      if (lower.startsWith('engine/') || lower.includes('/engine/')) return false;
      return !/\/(?:shaders|materials|textures|audio|sound|music|animations|anims|meshes|vfx|particles|niagara|fonts)\//i.test(
        `/${lower}`,
      );
    };

    for (const { pakPath, scan } of scannedPaks) {
      const assetEntries = scan.entries.filter(
        (e) =>
          !e.encrypted &&
          e.uncompressedSize >= 48 &&
          e.uncompressedSize <= MAX_SINGLE_FILE_BYTES &&
          isTranslatableUassetPath(e.path) &&
          (e.compressionMethod === 'None' ||
            e.compressionMethod === 'Zlib' ||
            e.compressionMethod === 'Gzip' ||
            /oodle/i.test(e.compressionMethod)),
      );

      for (const pakEntry of assetEntries) {
        try {
          const buf = await extractUnrealPakEntryData(pakPath, pakEntry);
          const ftextItems = extractUnrealFTextEntries(buf);
          if (ftextItems.length === 0) continue;

          const fileLabel = getPakFileLabel(pakPath, pakEntry.path, gamePath);
          let added = false;
          for (const item of ftextItems) {
            if (!shouldKeepText(item.text, skipEmptyOrNumeric)) continue;
            const uniq = `${item.namespace}::${item.key}`;
            if (seenFTextKeys.has(uniq)) continue;
            seenFTextKeys.add(uniq);
            entries.push({
              id: randomUUID(),
              file: fileLabel,
              context: `UE FText [${item.namespace}::${item.key}]`,
              source: item.text,
            });
            added = true;
          }
          if (added) scannedFiles.push(fileLabel);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!diagnostics.includes(msg)) diagnostics.push(msg);
        }
      }
    }

    if (entries.length < 10 && (await isDirectoryPath(join(contentBaseDir, 'Content')))) {
      const looseAssets = await findLooseUnrealFilesByExt(
        join(contentBaseDir, 'Content'),
        ['.uexp', '.uasset'],
        6,
      );
      for (const assetPath of looseAssets) {
        const rel = relative(gamePath, assetPath).replace(/\\/g, '/');
        if (!isTranslatableUassetPath(rel)) continue;
        try {
          const info = await stat(assetPath);
          if (info.size < 48 || info.size > MAX_SINGLE_FILE_BYTES) continue;
          const buf = await readFile(assetPath);
          const ftextItems = extractUnrealFTextEntries(buf);
          let added = false;
          for (const item of ftextItems) {
            if (!shouldKeepText(item.text, skipEmptyOrNumeric)) continue;
            const uniq = `${item.namespace}::${item.key}`;
            if (seenFTextKeys.has(uniq)) continue;
            seenFTextKeys.add(uniq);
            entries.push({
              id: randomUUID(),
              file: rel,
              context: `UE FText [${item.namespace}::${item.key}]`,
              source: item.text,
            });
            added = true;
          }
          if (added) scannedFiles.push(rel);
        } catch {
          continue;
        }
      }
    }
  }

  // 3. Quét thêm tệp văn bản mở bên ngoài .pak (không để <= 5 dòng cấu hình rác che mất chẩn đoán .pak)
  if (!signal?.aborted) {
    const externalRes = await extractGenericTextFiles(
      gamePath,
      'Unreal Engine',
      skipEmptyOrNumeric,
      parserConfig,
      signal,
    );
    const acceptExternal =
      entries.length > 0 ||
      externalRes.entries.length > 5 ||
      (pakFiles.length === 0 && !hasIoStore);

    if (acceptExternal && externalRes.entries.length > 0) {
      entries.push(...externalRes.entries);
      scannedFiles.push(...externalRes.scannedFiles);
    }
    if (externalRes.fileReports?.length) {
      fileReports.push(...externalRes.fileReports);
    }
  }
  const allFiles = Array.from(new Set(scannedFiles));
  for (const diag of diagnostics) {
    fileReports.push({
      file: gamePath,
      format: 'Unreal PAK',
      status: 'error',
      extractedCount: 0,
      message: diag,
    });
  }

  if (entries.length > 0) {
    const uiPlan = detectUnrealLanguageUiPlan({
      compiledCultures,
      siblingCultures,
      hasCompiledUiAssets,
    });
    fileReports.push({
      file: gamePath,
      format: 'Giao diện Ngôn ngữ',
      status: 'ok',
      extractedCount: 0,
      message: uiPlan.summary,
    });
    return {
      entries,
      scannedFiles: allFiles,
      fileReports,
      cancelled: Boolean(signal?.aborted),
      note: `Đã trích xuất toàn bộ ${entries.length} chuỗi từ ${allFiles.length} nguồn dữ liệu Unreal Engine. ${uiPlan.summary}`,
    };
  }

  const reasons: string[] = [];
  if (pakFiles.length === 0) {
    reasons.push('Không tìm thấy tệp .pak nào trong Content/Paks');
  }
  if (pakSummaries.length > 0) {
    reasons.push(`Đã quét: ${pakSummaries.slice(0, 2).join('; ')}`);
  }
  if (diagnostics.length > 0) {
    reasons.push(diagnostics.slice(0, 2).join(' · '));
  }
  if (hasIoStore) {
    reasons.push('Game dùng gói UE5 IoStore (.utoc/.ucas)');
  }

  return {
    entries: [],
    scannedFiles: allFiles,
    fileReports,
    cancelled: Boolean(signal?.aborted),
    note:
      reasons.length > 0
        ? `Chưa trích xuất được văn bản Unreal Engine (${reasons.join(' | ')}). Game chưa có tệp .locres rời mà đặt chữ trực tiếp trong .uasset/.uexp hoặc gói IoStore/nén riêng — bạn vẫn có thể nạp dữ liệu mẫu trong Trình biên tập.`
        : 'Không tìm thấy tệp .locres hay tệp ngôn ngữ mở trong .pak / thư mục game Unreal Engine này. Bạn vẫn có thể nạp dữ liệu mẫu trong Trình biên tập.',
  };
}

async function scanLooseSubtitles(
  gamePath: string,
  skipEmptyOrNumeric: boolean,
  parserConfig: ExtractParserConfig | undefined,
  entries: ExtractedTextItem[],
  scannedFiles: string[],
  fileReports: ExtractionFileReport[],
  signal?: AbortSignal,
): Promise<void> {
  const subFiles = await collectFiles(gamePath, ['.srt', '.vtt', '.ass'], 6);
  for (const filePath of subFiles) {
    if (signal?.aborted) break;
    const rel = relative(gamePath, filePath).replace(/\\/g, '/');
    if (scannedFiles.includes(rel)) continue;
    try {
      const info = await stat(filePath);
      if (info.size > MAX_SINGLE_FILE_BYTES) continue;
      const decoded = await readTextFileWithEncoding(filePath, parserConfig?.encodingOverride);
      const before = entries.length;
      extractEntriesFromTextContent(rel, decoded.text, skipEmptyOrNumeric, entries, undefined, parserConfig);
      const added = entries.length - before;
      if (added > 0) scannedFiles.push(rel);
      fileReports.push({
        file: rel,
        format: `Subtitle ${extname(rel).toLowerCase()} (${decoded.encoding})`,
        status: added > 0 ? 'ok' : 'skipped',
        extractedCount: added,
      });
    } catch (err) {
      fileReports.push({
        file: rel,
        format: 'Subtitle',
        status: 'error',
        extractedCount: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

export async function extractGameText(params: {
  gamePath: string;
  engine: string;
  scope: ExtractScopeInput;
  skipEmptyOrNumeric: boolean;
  parserConfig?: ExtractParserConfig;
  signal?: AbortSignal;
}): Promise<ExtractGameTextResult> {
  const { parserConfig, signal } = params;
  if (!(await isDirectoryPath(params.gamePath))) {
    return {
      entries: [],
      scannedFiles: [],
      fileReports: [],
      cancelled: false,
      note: `Thư mục game không tồn tại hoặc ổ đĩa chưa được kết nối: ${params.gamePath}. Vui lòng kiểm tra lại đường dẫn thư mục game.`,
    };
  }
  const analysis = await analyzeGameDirectory(params.gamePath, { useCache: true }, signal);

  let baseResult: ExtractGameTextResult;
  if (signal?.aborted) {
    baseResult = {
      entries: [],
      scannedFiles: [],
      fileReports: [],
      cancelled: true,
      note: 'Quá trình quét & trích xuất đã được hủy bởi người dùng.',
    };
  } else if (params.engine === 'Ren’Py') {
    baseResult = await extractRenPy(
      params.gamePath,
      params.scope,
      params.skipEmptyOrNumeric,
      parserConfig?.encodingOverride,
      signal,
    );
  } else if (params.engine === 'RPG Maker') {
    baseResult = await extractRpgMaker(
      params.gamePath,
      params.scope,
      params.skipEmptyOrNumeric,
      parserConfig,
      signal,
    );
  } else if (params.engine === 'Godot') {
    baseResult = await extractGodotGame(
      params.gamePath,
      params.skipEmptyOrNumeric,
      parserConfig,
      signal,
    );
  } else if (params.engine === 'Unreal Engine') {
    baseResult = await extractUnrealEngineText(
      params.gamePath,
      params.skipEmptyOrNumeric,
      parserConfig,
      signal,
    );
  } else if (params.engine === 'Unity') {
    const [externalRes, unityRes] = await Promise.all([
      extractGenericTextFiles(
        params.gamePath,
        params.engine,
        params.skipEmptyOrNumeric,
        parserConfig,
        signal,
        analysis,
      ),
      extractUnityBinaryAssets(
        params.gamePath,
        params.skipEmptyOrNumeric,
        params.scope.uiAndMenu || params.scope.dialogue,
        parserConfig,
        signal,
      ),
    ]);
    const allEntries = [...unityRes.entries, ...externalRes.entries];
    const allFiles = Array.from(new Set([...unityRes.scannedFiles, ...externalRes.scannedFiles]));
    const combinedReports = [
      ...(unityRes.fileReports ?? []),
      ...(externalRes.fileReports ?? []),
    ];
    baseResult = {
      entries: allEntries,
      scannedFiles: allFiles,
      fileReports: combinedReports,
      cancelled: Boolean(signal?.aborted),
      note:
        allEntries.length > 0
          ? `Đã trích xuất toàn bộ ${allEntries.length} chuỗi từ ${allFiles.length} tệp tài nguyên Unity (TextAsset / .split / UnityFS & MonoBehaviour UI).`
          : unityRes.hasUnityFsBundle
            ? 'Game Unity này nén toàn bộ tài nguyên vào AssetBundle data.unity3d / .bundle — chưa trích xuất được chuỗi TextAsset bên trong.'
            : 'Không tìm thấy chuỗi văn bản mở, TextAsset hoặc MonoBehaviour UI trong thư mục Unity này.',
    };
  } else {
    baseResult = await extractGenericTextFiles(
      params.gamePath,
      params.engine,
      params.skipEmptyOrNumeric,
      parserConfig,
      signal,
      analysis,
    );
  }

  const fileReports: ExtractionFileReport[] = [...(baseResult.fileReports ?? [])];
  const scannedFiles = [...baseResult.scannedFiles];
  const entries = [...baseResult.entries];

  // Quét phụ đề (.srt/.vtt/.ass) cho mọi engine nếu không tắt
  if (
    !signal?.aborted &&
    parserConfig?.includeSubtitles !== false &&
    (params.engine === 'Ren’Py' || params.engine === 'RPG Maker')
  ) {
    await scanLooseSubtitles(
      params.gamePath,
      params.skipEmptyOrNumeric,
      parserConfig,
      entries,
      scannedFiles,
      fileReports,
      signal,
    );
  }

  // OCR ngoại tuyến cho hình ảnh UI có chứa chữ (nếu người dùng bật)
  if (
    !signal?.aborted &&
    parserConfig?.includeImagesWithText &&
    analysis.imageTextCandidates.length > 0
  ) {
    const candidatePaths = analysis.imageTextCandidates.slice(0, 40).map((f) => f.fullPath);
    const ocrResults = await ocrImagesOfflineWindows(candidatePaths, signal);
    for (const ocrRes of ocrResults) {
      const relImg = relative(params.gamePath, ocrRes.imagePath).replace(/\\/g, '/');
      if (ocrRes.error) {
        fileReports.push({
          file: relImg,
          format: 'UI Image OCR',
          status: 'error',
          extractedCount: 0,
          message: ocrRes.error,
        });
        continue;
      }
      let imgAdded = 0;
      for (const line of ocrRes.lines) {
        if (!shouldKeepText(line.text, params.skipEmptyOrNumeric)) continue;
        entries.push({
          id: randomUUID(),
          file: relImg,
          context: `OCR Image [${line.x},${line.y},${line.width},${line.height}]`,
          source: line.text,
        });
        imgAdded += 1;
      }
      if (imgAdded > 0 && !scannedFiles.includes(relImg)) {
        scannedFiles.push(relImg);
      }
      fileReports.push({
        file: relImg,
        format: 'UI Image OCR',
        status: imgAdded > 0 ? 'ok' : 'skipped',
        extractedCount: imgAdded,
      });
    }
  }

  return {
    entries,
    scannedFiles: Array.from(new Set(scannedFiles)),
    fileReports,
    cancelled: Boolean(signal?.aborted || baseResult.cancelled),
    note: signal?.aborted
      ? `Đã hủy giữa chừng (giữ lại ${entries.length} chuỗi từ ${scannedFiles.length} tệp đã quét).`
      : baseResult.note,
    analysis: {
      totalFiles: analysis.totalFiles,
      totalBytes: analysis.totalBytes,
      cacheHits: analysis.cacheHits,
      durationMs: analysis.durationMs,
      categoryCounts: analysis.categoryCounts,
      encodingCounts: analysis.encodingCounts,
    },
  };
}
