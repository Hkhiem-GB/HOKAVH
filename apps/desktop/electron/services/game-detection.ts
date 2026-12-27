import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { scanAntiCheat } from './anti-cheat';
import type { AntiCheatScanResult } from './anti-cheat';

export type GameEngine =
  | 'Ren’Py'
  | 'RPG Maker'
  | 'Godot'
  | 'Unity'
  | 'Unreal Engine'
  | 'NW.js / Construct'
  | 'Electron / HTML5'
  | 'LÖVE2D'
  | 'TyranoBuilder'
  | 'Khác';

export type GameDetectionResult = {
  path: string;
  name: string;
  engine: GameEngine;
  version: string;
  detected: boolean;
  confidence: 'high' | 'medium' | 'low';
  notes: string[];
  imageDataUrl: string | null;
  antiCheat?: AntiCheatScanResult;
};

export type DetectGameOptions = {
  extractExeIcon?: (exePath: string) => Promise<string | null>;
};

type DirectoryEntry = {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
};

type PeMetadata = {
  exePath: string;
  productName: string;
  fileDescription: string;
  productVersion: string;
  fileVersion: string;
  companyName: string;
  isGenericRuntime: boolean;
};

type StoreMetadata = {
  platformHint?: 'Steam' | 'Epic Games' | 'Xbox / PC Game Pass' | 'GOG';
  name: string;
  version: string;
  steamAppId?: string;
  steamLauncherPath?: string;
  imagePaths: string[];
  notes: string[];
};

type ArchiveMetadata = {
  archiveName: string;
  archiveKind: 'nwjs' | 'electron' | 'love2d' | 'java';
  name: string;
  version: string;
  imageDataUrl: string | null;
  notes: string[];
};

const EXCLUDED_EXE_PATTERN =
  /unins|uninstall|setup|redist|vcredist|dxsetup|dxwebsetup|dotnet|crash|unitycrashhandler|notification_helper|crashpad|ueprereq|prereq|report|updater|launcher_helper|cefsubprocess|bootstrap|gbemu|steamclient_loader|smartsteamloader|(?:^|[\s._-])(?:gse|change[\s._-]*name|settings?|creat(?:e)?[\s._-]*shortcuts?)(?:$|[\s._-]|\.exe)/i;

const LND_EXE_PATTERN = /(?:^|[\s._-])lnd(?:$|[\s._-]|\.exe)/i;

const GENERIC_RUNTIME_PATTERN =
  /^(nwjs|electron|chromium|node\.?js|unity|unityplayer|unreal|unreal engine|godot|godot engine|ren'?py|python|java|cef|microsoft|valve|steam|bootstrapper|game|application|gbemu|goldberg|gse|lnd game launcher|game launcher|linkneverdie|change name|settings|create shortcut|creat shortcut)$/i;

const UNWANTED_PE_NAME_PATTERN =
  /(gbemu|goldberg|gse\s*-|change\s*name|linkneverdie|creat(?:e)?\s*shortcut|lnd\s+game\s+launcher)/i;

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
};

async function readDirectory(path: string): Promise<DirectoryEntry[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
      isFile: entry.isFile(),
    }));
  } catch {
    return [];
  }
}

async function readTextFile(path: string, maxBytes = 2 * 1024 * 1024): Promise<string> {
  try {
    const fileStat = await stat(path);
    if (!fileStat.isFile() || fileStat.size > maxBytes) {
      return '';
    }
    return await readFile(path, 'utf8');
  } catch {
    return '';
  }
}

async function readImageAsDataUrl(filePath: string): Promise<string | null> {
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > 5 * 1024 * 1024) {
      return null;
    }

    const extension = extname(filePath).toLowerCase();
    const mimeType = IMAGE_MIME_TYPES[extension];
    if (!mimeType) return null;

    const imageBuffer = await readFile(filePath);
    return `data:${mimeType};base64,${imageBuffer.toString('base64')}`;
  } catch {
    return null;
  }
}

function bufferToDataUrl(buffer: Buffer, fileName: string): string | null {
  if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) return null;
  const extension = extname(fileName).toLowerCase();
  const mimeType = IMAGE_MIME_TYPES[extension];
  if (!mimeType) return null;
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

function extractQuotedValue(content: string, pattern: RegExp): string {
  const match = content.match(pattern);
  return match?.[1]?.trim() ?? '';
}

function cleanName(value: string): string {
  return value
    .replace(/\.exe$/i, '')
    .replace(/[-_\s]+lnd\s*(?:game\s*)?launcher$/i, '')
    .replace(/-Win(?:64|32)-Shipping$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/^[-.\s]+|[-.\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanFolderDisplayName(folderBaseName: string): string {
  const withoutTags = folderBaseName
    .replace(/(?:[._\s-]+)?(?:v?\d+(?:\.\d+){1,3}|linkneverdie(?:\.com)?|lnd|codex|rune|plaza|tenoke|fitgirl|dodi|repack|crack).*$/i, '')
    .replace(/\./g, ' ');
  return cleanName(withoutTags);
}

function isMeaningfulName(value: string): boolean {
  const trimmed = cleanName(value);
  if (trimmed.length < 2) return false;
  if (GENERIC_RUNTIME_PATTERN.test(trimmed)) return false;
  if (UNWANTED_PE_NAME_PATTERN.test(trimmed)) return false;
  if (/^v?\d+(?:\.\d+){1,3}$/i.test(trimmed)) return false;
  return true;
}

function normalizeVersion(value: string): string {
  const cleaned = value
    .replace(/^v(?=\d)/i, '')
    .replace(/,\s*/g, '.')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || /^0(?:\.0+){1,3}$/.test(cleaned)) {
    return '';
  }

  return cleaned;
}

function extractVersionFromFolderName(folderName: string): string {
  const match = folderName.match(/(?:^|[._\s-])v?(\d+\.\d+(?:\.\d+){0,2})(?:$|[._\s-])/i);
  return match?.[1] ? normalizeVersion(match[1]) : '';
}

function normalizeCompare(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function findExecutableCandidates(rootPath: string, rootEntries: DirectoryEntry[]): Promise<string[]> {
  const rawFolderNorm = normalizeCompare(basename(rootPath));
  const cleanFolderNorm = normalizeCompare(cleanFolderDisplayName(basename(rootPath)));
  const subDirNorms = new Set(
    rootEntries.filter((entry) => entry.isDirectory).map((entry) => normalizeCompare(entry.name)),
  );
  const candidates: Array<{ path: string; score: number }> = [];

  const collectFromDir = async (dirPath: string, entries: DirectoryEntry[], depth: number) => {
    for (const entry of entries) {
      if (entry.isFile && entry.name.toLowerCase().endsWith('.exe')) {
        if (EXCLUDED_EXE_PATTERN.test(entry.name)) continue;

        const fullPath = join(dirPath, entry.name);
        const exeNorm = normalizeCompare(cleanName(entry.name));
        const isLndExe = LND_EXE_PATTERN.test(entry.name);
        let score = depth === 0 ? 40 : 15;

        // Ưu tiên hàng đầu file có chữ LND (ví dụ: _Game - LND Game Launcher.exe)
        if (isLndExe) {
          score += depth === 0 ? 500 : 420;
        }

        // Sau LND, ưu tiên file .exe khớp tên game / thư mục game
        const folderMatched =
          (cleanFolderNorm &&
            exeNorm &&
            (exeNorm === cleanFolderNorm ||
              cleanFolderNorm.includes(exeNorm) ||
              exeNorm.includes(cleanFolderNorm))) ||
          (rawFolderNorm &&
            exeNorm &&
            (exeNorm === rawFolderNorm ||
              rawFolderNorm.includes(exeNorm) ||
              exeNorm.includes(rawFolderNorm)));
        if (folderMatched) {
          score += 150;
        }
        if (exeNorm && subDirNorms.has(exeNorm)) {
          score += 70;
        }
        if (/-Win(?:64|32)-Shipping\.exe$/i.test(entry.name)) {
          score += 55;
        }
        if (/launcher/i.test(entry.name) && !isLndExe) {
          score -= 15;
        }

        try {
          const fileStat = await stat(fullPath);
          score += Math.min(20, Math.floor(fileStat.size / (1024 * 1024)));
        } catch {
          // Bỏ qua lỗi đọc kích thước
        }

        candidates.push({ path: fullPath, score });
      } else if (entry.isDirectory && depth < 2) {
        const lower = entry.name.toLowerCase();
        if (
          lower.endsWith('_data') ||
          lower === 'node_modules' ||
          lower === 'locales' ||
          lower === 'icons' ||
          lower === 'paks' ||
          lower === 'streamingassets' ||
          lower === '.egstore'
        ) {
          continue;
        }
        const subPath = join(dirPath, entry.name);
        const subEntries = await readDirectory(subPath);
        await collectFromDir(subPath, subEntries, depth + 1);
      }
    }
  };

  await collectFromDir(rootPath, rootEntries, 0);
  candidates.sort((a, b) => b.score - a.score);
  return candidates.map((item) => item.path);
}

function extractPeStringValue(rsrcBuffer: Buffer, key: string): string {
  const keyBuf = Buffer.from(`${key}\0`, 'utf16le');
  let searchFrom = 0;

  while (searchFrom < rsrcBuffer.length) {
    const keyOffset = rsrcBuffer.indexOf(keyBuf, searchFrom);
    if (keyOffset === -1) break;
    searchFrom = keyOffset + 2;

    if (keyOffset < 6) continue;

    const wLength = rsrcBuffer.readUInt16LE(keyOffset - 6);
    const wValueLength = rsrcBuffer.readUInt16LE(keyOffset - 4);
    const wType = rsrcBuffer.readUInt16LE(keyOffset - 2);

    if (wType !== 1 || wValueLength <= 1 || wValueLength > 260 || wLength < 8 || wLength > 2048) {
      continue;
    }

    let valueOffset = keyOffset + keyBuf.length;
    if (valueOffset + 2 <= rsrcBuffer.length && rsrcBuffer.readUInt16LE(valueOffset) === 0) {
      valueOffset += 2;
    }

    const maxBytes = Math.min(rsrcBuffer.length - valueOffset, wValueLength * 2);
    if (maxBytes <= 0) continue;

    let endOffset = valueOffset;
    while (endOffset + 1 < valueOffset + maxBytes) {
      if (rsrcBuffer.readUInt16LE(endOffset) === 0) break;
      endOffset += 2;
    }

    const extracted = rsrcBuffer
      .subarray(valueOffset, endOffset)
      .toString('utf16le')
      .replace(/\0/g, '')
      .trim();

    if (extracted) return extracted;
  }

  return '';
}

async function readPeVersionInfo(exePath: string): Promise<PeMetadata | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(exePath, 'r');
    const headerBuf = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(headerBuf, 0, headerBuf.length, 0);
    if (bytesRead < 256 || headerBuf.toString('ascii', 0, 2) !== 'MZ') {
      return null;
    }

    const peOffset = headerBuf.readUInt32LE(0x3c);
    if (peOffset + 24 >= bytesRead || headerBuf.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
      return null;
    }

    const numberOfSections = headerBuf.readUInt16LE(peOffset + 6);
    const sizeOfOptionalHeader = headerBuf.readUInt16LE(peOffset + 20);
    const sectionTableStart = peOffset + 24 + sizeOfOptionalHeader;

    let rsrcOffset = 0;
    let rsrcSize = 0;

    for (let i = 0; i < numberOfSections; i += 1) {
      const offset = sectionTableStart + i * 40;
      if (offset + 40 > bytesRead) break;

      const sectionName = headerBuf.toString('ascii', offset, offset + 8).replace(/\0.*$/, '');
      if (sectionName === '.rsrc') {
        rsrcSize = headerBuf.readUInt32LE(offset + 16);
        rsrcOffset = headerBuf.readUInt32LE(offset + 20);
        break;
      }
    }

    if (rsrcOffset === 0 || rsrcSize === 0) {
      return null;
    }

    const bytesToRead = Math.min(rsrcSize, 8 * 1024 * 1024);
    const rsrcBuf = Buffer.alloc(bytesToRead);
    const readRes = await handle.read(rsrcBuf, 0, bytesToRead, rsrcOffset);
    const slice = rsrcBuf.subarray(0, readRes.bytesRead);

    const productName = extractPeStringValue(slice, 'ProductName');
    const fileDescription = extractPeStringValue(slice, 'FileDescription');
    const productVersion = normalizeVersion(extractPeStringValue(slice, 'ProductVersion'));
    const fileVersion = normalizeVersion(extractPeStringValue(slice, 'FileVersion'));
    const companyName = extractPeStringValue(slice, 'CompanyName');

    const isGenericRuntime =
      GENERIC_RUNTIME_PATTERN.test(productName.trim()) ||
      GENERIC_RUNTIME_PATTERN.test(fileDescription.trim()) ||
      UNWANTED_PE_NAME_PATTERN.test(productName.trim()) ||
      UNWANTED_PE_NAME_PATTERN.test(fileDescription.trim()) ||
      UNWANTED_PE_NAME_PATTERN.test(companyName.trim());

    return {
      exePath,
      productName,
      fileDescription,
      productVersion,
      fileVersion,
      companyName,
      isGenericRuntime,
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

type ZipEntryMeta = {
  fileName: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

async function readZipSelectedEntries(
  zipPath: string,
  predicate: (entryName: string, uncompressedSize: number) => boolean,
): Promise<Map<string, Buffer>> {
  const result = new Map<string, Buffer>();
  let handle: Awaited<ReturnType<typeof open>> | null = null;

  try {
    const fileStat = await stat(zipPath);
    if (!fileStat.isFile() || fileStat.size < 22) return result;

    handle = await open(zipPath, 'r');
    const tailLen = Math.min(fileStat.size, 65557);
    const tailOffset = fileStat.size - tailLen;
    const tailBuf = Buffer.alloc(tailLen);
    await handle.read(tailBuf, 0, tailLen, tailOffset);

    let eocdPos = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos === -1) return result;

    const cdSize = tailBuf.readUInt32LE(eocdPos + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdPos + 16);
    if (cdSize === 0 || cdSize > 12 * 1024 * 1024 || cdOffset + cdSize > fileStat.size) {
      return result;
    }

    const cdBuf = Buffer.alloc(cdSize);
    await handle.read(cdBuf, 0, cdSize, cdOffset);

    const matched: ZipEntryMeta[] = [];
    let cursor = 0;
    while (cursor + 46 <= cdBuf.length) {
      if (cdBuf.readUInt32LE(cursor) !== 0x02014b50) break;

      const compressionMethod = cdBuf.readUInt16LE(cursor + 10);
      const compressedSize = cdBuf.readUInt32LE(cursor + 20);
      const uncompressedSize = cdBuf.readUInt32LE(cursor + 24);
      const fileNameLen = cdBuf.readUInt16LE(cursor + 28);
      const extraLen = cdBuf.readUInt16LE(cursor + 30);
      const commentLen = cdBuf.readUInt16LE(cursor + 32);
      const localHeaderOffset = cdBuf.readUInt32LE(cursor + 42);

      const fileName = cdBuf.toString('utf8', cursor + 46, cursor + 46 + fileNameLen);
      cursor += 46 + fileNameLen + extraLen + commentLen;

      if (
        (compressionMethod === 0 || compressionMethod === 8) &&
        uncompressedSize > 0 &&
        uncompressedSize <= 3 * 1024 * 1024 &&
        predicate(fileName, uncompressedSize)
      ) {
        matched.push({
          fileName,
          compressionMethod,
          compressedSize,
          uncompressedSize,
          localHeaderOffset,
        });
      }
    }

    for (const entry of matched) {
      const lfh = Buffer.alloc(30);
      await handle.read(lfh, 0, 30, entry.localHeaderOffset);
      if (lfh.readUInt32LE(0) !== 0x04034b50) continue;

      const fnLen = lfh.readUInt16LE(26);
      const exLen = lfh.readUInt16LE(28);
      const dataStart = entry.localHeaderOffset + 30 + fnLen + exLen;

      const rawBuf = Buffer.alloc(entry.compressedSize);
      await handle.read(rawBuf, 0, entry.compressedSize, dataStart);

      try {
        const content =
          entry.compressionMethod === 0 ? rawBuf : inflateRawSync(rawBuf);
        result.set(entry.fileName.replace(/\\/g, '/'), content);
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

async function readSteamStoreMetadata(rootPath: string): Promise<StoreMetadata | null> {
  const steamAppIdFile = await readTextFile(join(rootPath, 'steam_appid.txt'), 1024);
  const directAppId = steamAppIdFile.match(/\d+/)?.[0] ?? '';

  const parentDir = dirname(rootPath);
  const maybeSteamAppsDir =
    basename(parentDir).toLowerCase() === 'common' ? dirname(parentDir) : '';
  const folderName = basename(rootPath).toLowerCase();

  let appId = directAppId;
  let gameName = '';
  let buildId = '';
  let launcherPath = '';

  const inspectManifest = async (manifestPath: string): Promise<boolean> => {
    const content = await readTextFile(manifestPath, 512 * 1024);
    if (!content) return false;

    const manifestInstallDir = extractQuotedValue(content, /"installdir"\s+"([^"]+)"/i);
    const manifestAppId = extractQuotedValue(content, /"appid"\s+"(\d+)"/i);
    const matchesDir = manifestInstallDir.toLowerCase() === folderName;
    const matchesId = Boolean(directAppId && manifestAppId === directAppId);

    if (!matchesDir && !matchesId) return false;

    appId = manifestAppId || appId;
    gameName = extractQuotedValue(content, /"name"\s+"([^"]+)"/i);
    buildId = extractQuotedValue(content, /"buildid"\s+"(\d+)"/i);
    launcherPath = extractQuotedValue(content, /"LauncherPath"\s+"([^"]+)"/i).replace(
      /\\\\/g,
      '\\',
    );
    return true;
  };

  if (maybeSteamAppsDir && existsSync(maybeSteamAppsDir)) {
    if (directAppId) {
      await inspectManifest(join(maybeSteamAppsDir, `appmanifest_${directAppId}.acf`));
    }
    if (!gameName) {
      const files = await readDirectory(maybeSteamAppsDir);
      for (const file of files) {
        if (file.isFile && /^appmanifest_\d+\.acf$/i.test(file.name)) {
          if (await inspectManifest(join(maybeSteamAppsDir, file.name))) break;
        }
      }
    }
  }

  if (!appId && !gameName) return null;

  const steamRoots = new Set<string>([
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    'D:\\Steam',
    'E:\\Steam',
  ]);
  if (launcherPath) {
    steamRoots.add(dirname(launcherPath));
  }
  if (maybeSteamAppsDir) {
    steamRoots.add(dirname(maybeSteamAppsDir));
  }

  const imagePaths: string[] = [];
  if (appId) {
    const cacheNames = [
      'library_600x900.jpg',
      'library_600x900.png',
      'header.jpg',
      'header.png',
      'library_hero.jpg',
      'logo.png',
      'icon.jpg',
      'icon.png',
    ];
    for (const root of steamRoots) {
      const cacheRoot = join(root, 'appcache', 'librarycache');
      if (!existsSync(cacheRoot)) continue;

      const appCacheFolder = join(cacheRoot, appId);
      for (const fileName of cacheNames) {
        const candidate = join(appCacheFolder, fileName);
        if (existsSync(candidate)) imagePaths.push(candidate);
      }
      for (const fileName of cacheNames) {
        const flatCandidate = join(cacheRoot, `${appId}_${fileName}`);
        if (existsSync(flatCandidate)) imagePaths.push(flatCandidate);
      }

      if (existsSync(appCacheFolder) && imagePaths.length === 0) {
        const cacheFiles = await readDirectory(appCacheFolder);
        for (const cf of cacheFiles) {
          if (cf.isFile && IMAGE_MIME_TYPES[extname(cf.name).toLowerCase()]) {
            imagePaths.push(join(appCacheFolder, cf.name));
          }
        }
      }
      if (imagePaths.length > 0) break;
    }
  }

  return {
    platformHint: 'Steam',
    name: gameName,
    version: '',
    steamAppId: appId || undefined,
    steamLauncherPath: launcherPath || undefined,
    imagePaths,
    notes: [
      gameName
        ? `Đọc tên game chính thức từ Steam manifest (AppID ${appId || '?'}).`
        : `Tìm thấy Steam AppID ${appId}.`,
      ...(buildId ? [`Steam Build ID: ${buildId}.`] : []),
    ],
  };
}

async function readStoreMetadata(rootPath: string, rootEntries: DirectoryEntry[]): Promise<StoreMetadata> {
  const combined: StoreMetadata = {
    name: '',
    version: '',
    imagePaths: [],
    notes: [],
  };

  // 1. Steam
  const steamMeta = await readSteamStoreMetadata(rootPath);
  if (steamMeta) {
    combined.platformHint = 'Steam';
    combined.name = steamMeta.name || combined.name;
    combined.steamAppId = steamMeta.steamAppId;
    combined.imagePaths.push(...steamMeta.imagePaths);
    combined.notes.push(...steamMeta.notes);
  }

  // 2. GOG
  const gogInfo = rootEntries.find(
    (entry) => entry.isFile && /^goggame-\d+\.info$/i.test(entry.name),
  );
  if (gogInfo) {
    const content = await readTextFile(join(rootPath, gogInfo.name));
    if (content) {
      try {
        const parsed = JSON.parse(content) as { name?: string; version?: string };
        if (parsed.name && !combined.name) combined.name = parsed.name.trim();
        if (parsed.version) combined.version = normalizeVersion(parsed.version);
        combined.notes.push('Đọc thông tin game từ gói GOG.');
      } catch {
        // Bỏ qua JSON lỗi
      }
    }
  }

  // 3. Xbox / Microsoft Store
  const msConfig = rootEntries.find(
    (entry) =>
      entry.isFile &&
      (entry.name.toLowerCase() === 'microsoftgame.config' ||
        entry.name.toLowerCase() === 'appxmanifest.xml'),
  );
  if (msConfig) {
    const xml = await readTextFile(join(rootPath, msConfig.name));
    if (xml) {
      const displayName = extractQuotedValue(xml, /<DisplayName>([^<]+)<\/DisplayName>/i);
      const identityVersion =
        extractQuotedValue(xml, /<Identity[^>]*\bVersion="([^"]+)"/i) ||
        extractQuotedValue(xml, /<ShellVisuals[^>]*\bDefaultDisplayName="([^"]+)"/i);
      const logoRel =
        extractQuotedValue(xml, /Square150x150Logo="([^"]+)"/i) ||
        extractQuotedValue(xml, /<Logo>([^<]+)<\/Logo>/i) ||
        extractQuotedValue(xml, /StoreLogo="([^"]+)"/i) ||
        extractQuotedValue(xml, /SplashScreenImage="([^"]+)"/i);

      if (displayName && !combined.name) combined.name = displayName;
      if (identityVersion && !combined.version) combined.version = normalizeVersion(identityVersion);
      if (logoRel) {
        const fullLogo = join(rootPath, logoRel);
        if (existsSync(fullLogo)) combined.imagePaths.push(fullLogo);
      }
      combined.platformHint = 'Xbox / PC Game Pass';
      combined.notes.push(`Đọc thông tin từ ${msConfig.name}.`);
    }
  }

  // 4. Epic Games Manifests
  const epicManifestDir = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
  if (existsSync(epicManifestDir)) {
    const normalizedRoot = rootPath.replace(/[\\/]+$/, '').toLowerCase();
    const manifestFiles = await readDirectory(epicManifestDir);
    for (const file of manifestFiles) {
      if (!file.isFile || !file.name.toLowerCase().endsWith('.item')) continue;
      const content = await readTextFile(join(epicManifestDir, file.name));
      if (!content) continue;
      try {
        const parsed = JSON.parse(content) as {
          InstallLocation?: string;
          DisplayName?: string;
          AppVersionString?: string;
        };
        if (
          parsed.InstallLocation &&
          parsed.InstallLocation.replace(/[\\/]+$/, '').toLowerCase() === normalizedRoot
        ) {
          if (parsed.DisplayName && !combined.name) combined.name = parsed.DisplayName.trim();
          if (parsed.AppVersionString && !combined.version) {
            combined.version = normalizeVersion(parsed.AppVersionString);
          }
          combined.platformHint = 'Epic Games';
          combined.notes.push('Đọc thông tin từ Epic Games Manifest.');
          break;
        }
      } catch {
        continue;
      }
    }
  }

  return combined;
}

async function readAsarArchiveMetadata(rootPath: string): Promise<ArchiveMetadata | null> {
  const asarPath = join(rootPath, 'resources', 'app.asar');
  const unpackedPkgPath = join(rootPath, 'resources', 'app', 'package.json');

  if (existsSync(unpackedPkgPath)) {
    const raw = await readTextFile(unpackedPkgPath);
    if (raw) {
      try {
        const pkg = JSON.parse(raw) as { productName?: string; name?: string; version?: string };
        return {
          archiveName: 'resources/app/package.json',
          archiveKind: 'electron',
          name: (pkg.productName || pkg.name || '').trim(),
          version: normalizeVersion(pkg.version || ''),
          imageDataUrl: null,
          notes: ['Phát hiện cấu trúc ứng dụng/game Electron (resources/app).'],
        };
      } catch {
        // Bỏ qua lỗi
      }
    }
  }

  if (!existsSync(asarPath)) return null;

  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(asarPath, 'r');
    const preHeader = Buffer.alloc(16);
    const { bytesRead } = await handle.read(preHeader, 0, 16, 0);
    if (bytesRead < 16) return null;

    const payloadSize = preHeader.readUInt32LE(4);
    const headerStringSize = preHeader.readUInt32LE(12);
    if (headerStringSize <= 0 || headerStringSize > 8 * 1024 * 1024) return null;

    const headerBuf = Buffer.alloc(headerStringSize);
    await handle.read(headerBuf, 0, headerStringSize, 16);
    const tree = JSON.parse(headerBuf.toString('utf8')) as {
      files?: Record<string, { size?: number; offset?: string }>;
    };

    const pkgEntry = tree.files?.['package.json'];
    if (!pkgEntry?.size || pkgEntry.offset === undefined) return null;

    const dataStart = 8 + payloadSize + Number(pkgEntry.offset);
    const pkgBuf = Buffer.alloc(Math.min(pkgEntry.size, 512 * 1024));
    await handle.read(pkgBuf, 0, pkgBuf.length, dataStart);
    const pkg = JSON.parse(pkgBuf.toString('utf8')) as {
      productName?: string;
      name?: string;
      version?: string;
    };

    return {
      archiveName: 'resources/app.asar',
      archiveKind: 'electron',
      name: (pkg.productName || pkg.name || '').trim(),
      version: normalizeVersion(pkg.version || ''),
      imageDataUrl: null,
      notes: ['Đã đọc package.json bên trong gói Electron app.asar.'],
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readZipPackageMetadata(
  rootPath: string,
  rootEntries: DirectoryEntry[],
): Promise<ArchiveMetadata | null> {
  // 1. NW.js / Construct 3 / RPG Maker package.nw
  const packageNw = rootEntries.find(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'package.nw',
  );
  const packageJsonOnDisk = rootEntries.find(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'package.json',
  );

  if (packageJsonOnDisk) {
    const raw = await readTextFile(join(rootPath, packageJsonOnDisk.name));
    if (raw) {
      try {
        const pkg = JSON.parse(raw) as {
          name?: string;
          productName?: string;
          version?: string;
          window?: { title?: string; icon?: string };
        };
        const iconPath = pkg.window?.icon ? join(rootPath, pkg.window.icon) : '';
        const imageDataUrl = iconPath && existsSync(iconPath) ? await readImageAsDataUrl(iconPath) : null;
        return {
          archiveName: 'package.json',
          archiveKind: 'nwjs',
          name: (pkg.window?.title || pkg.productName || pkg.name || '').trim(),
          version: normalizeVersion(pkg.version || ''),
          imageDataUrl,
          notes: ['Đã đọc tên và phiên bản từ package.json.'],
        };
      } catch {
        // Bỏ qua
      }
    }
  }

  if (packageNw) {
    const zipEntries = await readZipSelectedEntries(join(rootPath, packageNw.name), (fileName) => {
      const lower = fileName.toLowerCase().replace(/\\/g, '/');
      return (
        lower === 'package.json' ||
        lower === 'icons.json' ||
        lower === 'index.html' ||
        lower.startsWith('icons/') ||
        lower === 'icon.png'
      );
    });

    const pkgRaw = zipEntries.get('package.json')?.toString('utf8') ?? '';
    let name = '';
    let version = '';
    let iconRel = '';
    const iconCandidates: string[] = [];

    if (pkgRaw) {
      try {
        const pkg = JSON.parse(pkgRaw) as {
          name?: string;
          productName?: string;
          version?: string;
          window?: { title?: string; icon?: string };
          'c3-app-icons'?: Array<{ src?: string; width?: number }>;
        };
        name = (pkg.window?.title || pkg.productName || pkg.name || '').trim();
        version = normalizeVersion(pkg.version || '');
        iconRel = (pkg.window?.icon || '').replace(/\\/g, '/');
        if (Array.isArray(pkg['c3-app-icons'])) {
          const sorted = [...pkg['c3-app-icons']].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
          for (const item of sorted) {
            if (item.src) iconCandidates.push(item.src.replace(/\\/g, '/'));
          }
        }
      } catch {
        // Bỏ qua
      }
    }

    if (!name) {
      const indexHtml = zipEntries.get('index.html')?.toString('utf8') ?? '';
      name = extractQuotedValue(indexHtml, /<title>([^<]+)<\/title>/i);
    }

    let imageDataUrl: string | null = null;
    for (const candidateRel of [iconRel, ...iconCandidates, ...zipEntries.keys()]) {
      if (!candidateRel) continue;
      const buf = zipEntries.get(candidateRel);
      if (buf && IMAGE_MIME_TYPES[extname(candidateRel).toLowerCase()]) {
        imageDataUrl = bufferToDataUrl(buf, candidateRel);
        if (imageDataUrl) break;
      }
    }

    return {
      archiveName: packageNw.name,
      archiveKind: 'nwjs',
      name,
      version,
      imageDataUrl,
      notes: [
        `Đã giải mã metadata bên trong gói ${packageNw.name} (NW.js / HTML5).`,
        ...(version ? [`Đọc được phiên bản ${version} từ ${packageNw.name}.`] : []),
      ],
    };
  }

  // 2. LÖVE2D (.love)
  const loveFile = rootEntries.find(
    (entry) => entry.isFile && extname(entry.name).toLowerCase() === '.love',
  );
  if (loveFile) {
    const zipEntries = await readZipSelectedEntries(join(rootPath, loveFile.name), (fileName) => {
      const lower = fileName.toLowerCase();
      return lower === 'conf.lua' || lower === 'icon.png' || lower.endsWith('/icon.png');
    });
    const confLua = zipEntries.get('conf.lua')?.toString('utf8') ?? '';
    const title = extractQuotedValue(confLua, /t(?:\.window)?\.title\s*=\s*["']([^"']+)["']/i);
    const ver = normalizeVersion(
      extractQuotedValue(confLua, /t\.version\s*=\s*["']([^"']+)["']/i),
    );
    const iconBuf = zipEntries.get('icon.png');
    return {
      archiveName: loveFile.name,
      archiveKind: 'love2d',
      name: title,
      version: ver,
      imageDataUrl: iconBuf ? bufferToDataUrl(iconBuf, 'icon.png') : null,
      notes: [`Đã đọc metadata từ gói ${loveFile.name} (LÖVE2D).`],
    };
  }

  // 3. Java JAR (.jar)
  const jarFile = rootEntries.find(
    (entry) => entry.isFile && extname(entry.name).toLowerCase() === '.jar',
  );
  if (jarFile) {
    const zipEntries = await readZipSelectedEntries(join(rootPath, jarFile.name), (fileName) => {
      const lower = fileName.toUpperCase();
      return lower === 'META-INF/MANIFEST.MF' || lower.endsWith('ICON.PNG');
    });
    const manifest = zipEntries.get('META-INF/MANIFEST.MF')?.toString('utf8') ?? '';
    const title = extractQuotedValue(manifest, /^Implementation-Title:\s*(.+)$/im);
    const ver = normalizeVersion(
      extractQuotedValue(manifest, /^Implementation-Version:\s*(.+)$/im),
    );
    return {
      archiveName: jarFile.name,
      archiveKind: 'java',
      name: title,
      version: ver,
      imageDataUrl: null,
      notes: [`Đã đọc metadata từ gói ${jarFile.name} (Java).`],
    };
  }

  // 4. Electron app.asar
  return readAsarArchiveMetadata(rootPath);
}

async function detectRenPy(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<GameDetectionResult | null> {
  const gameDirectory = entries.find(
    (entry) => entry.isDirectory && entry.name.toLowerCase() === 'game',
  );
  const renpyDirectory = entries.find(
    (entry) => entry.isDirectory && entry.name.toLowerCase() === 'renpy',
  );

  if (!gameDirectory || !renpyDirectory) return null;

  const optionsPath = join(rootPath, gameDirectory.name, 'options.rpy');
  const options = await readTextFile(optionsPath);

  const name = extractQuotedValue(options, /^\s*define\s+config\.name\s*=\s*["']([^"']+)["']/m);
  const version = normalizeVersion(
    extractQuotedValue(options, /^\s*define\s+config\.version\s*=\s*["']([^"']+)["']/m),
  );

  return {
    path: rootPath,
    name: name || '',
    engine: 'Ren’Py',
    imageDataUrl: null,
    version,
    detected: true,
    confidence: name ? 'high' : 'medium',
    notes: [
      'Phát hiện cấu trúc thư mục game/ và renpy/.',
      name ? 'Đã đọc tên game từ options.rpy.' : 'Chưa tìm thấy tên game trong options.rpy.',
      version ? `Đã đọc phiên bản ${version} từ options.rpy.` : 'Chưa thấy phiên bản trong options.rpy.',
    ],
  };
}

async function detectRpgMaker(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<GameDetectionResult | null> {
  const wwwDirectory = entries.find(
    (entry) => entry.isDirectory && entry.name.toLowerCase() === 'www',
  );
  const dataDirectory = entries.find(
    (entry) => entry.isDirectory && entry.name.toLowerCase() === 'data',
  );

  const systemCandidates = [
    wwwDirectory ? join(rootPath, wwwDirectory.name, 'data', 'System.json') : '',
    dataDirectory ? join(rootPath, dataDirectory.name, 'System.json') : '',
  ].filter(Boolean);

  for (const systemPath of systemCandidates) {
    const systemContent = await readTextFile(systemPath);
    if (!systemContent) continue;

    try {
      const system = JSON.parse(systemContent) as { gameTitle?: string };
      const title = system.gameTitle?.trim() || '';
      return {
        path: rootPath,
        name: title,
        engine: 'RPG Maker',
        imageDataUrl: null,
        version: '',
        detected: true,
        confidence: title ? 'high' : 'medium',
        notes: [
          'Phát hiện tệp dữ liệu System.json của RPG Maker.',
          title ? 'Đã đọc tên game từ System.json.' : 'Chưa tìm thấy tên game trong System.json.',
        ],
      };
    } catch {
      continue;
    }
  }

  const gameIni = entries.find((entry) => entry.isFile && entry.name.toLowerCase() === 'game.ini');
  if (gameIni) {
    const content = await readTextFile(join(rootPath, gameIni.name));
    const title = extractQuotedValue(content, /^\s*Title\s*=\s*(.+)$/im);
    const rgssArchive = entries.find(
      (entry) => entry.isFile && /\.(rgssad|rgss2a|rgss3a)$/i.test(entry.name),
    );
    const rtp = extractQuotedValue(content, /^\s*RTP\s*=\s*(.+)$/im);
    const legacyHint =
      rgssArchive || /rgss/i.test(rtp)
        ? `Phát hiện RPG Maker XP/VX/VX Ace${rgssArchive ? ` (${rgssArchive.name})` : ''}.`
        : 'Phát hiện file Game.ini.';

    return {
      path: rootPath,
      name: title,
      engine: 'RPG Maker',
      imageDataUrl: null,
      version: '',
      detected: true,
      confidence: title ? 'high' : 'medium',
      notes: [
        legacyHint,
        title ? 'Đã đọc tên game từ Game.ini.' : 'Chưa tìm thấy tên game trong Game.ini.',
      ],
    };
  }

  return null;
}

async function hasMagicPrefix(filePath: string, magicAscii: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(filePath, 'r');
    const buf = Buffer.alloc(magicAscii.length);
    const { bytesRead } = await handle.read(buf, 0, magicAscii.length, 0);
    return bytesRead === magicAscii.length && buf.toString('ascii') === magicAscii;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function hasGodotEmbeddedPckTail(filePath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile() || fileStat.size < 64) return false;
    handle = await open(filePath, 'r');
    const tailLen = Math.min(16, fileStat.size);
    const buf = Buffer.alloc(tailLen);
    const { bytesRead } = await handle.read(buf, 0, tailLen, fileStat.size - tailLen);
    return bytesRead >= 4 && buf.subarray(0, bytesRead).includes('GDPC');
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function detectGodot(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<GameDetectionResult | null> {
  const projectFile = entries.find(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'project.godot',
  );
  let pckFile = entries.find(
    (entry) => entry.isFile && extname(entry.name).toLowerCase() === '.pck',
  );
  if (!pckFile) {
    for (const entry of entries) {
      if (!entry.isFile || extname(entry.name).toLowerCase() !== '.dat') continue;
      if (await hasMagicPrefix(join(rootPath, entry.name), 'GDPC')) {
        pckFile = entry;
        break;
      }
    }
  }

  let embeddedExe: DirectoryEntry | undefined;
  if (!projectFile && !pckFile) {
    for (const entry of entries) {
      if (!entry.isFile || extname(entry.name).toLowerCase() !== '.exe') continue;
      if (EXCLUDED_EXE_PATTERN.test(entry.name)) continue;
      if (await hasGodotEmbeddedPckTail(join(rootPath, entry.name))) {
        embeddedExe = entry;
        break;
      }
    }
  }

  if (!projectFile && !pckFile && !embeddedExe) return null;
  const pckValid = pckFile ? await hasMagicPrefix(join(rootPath, pckFile.name), 'GDPC') : Boolean(embeddedExe);

  const projectContent = projectFile ? await readTextFile(join(rootPath, projectFile.name)) : '';
  const name = extractQuotedValue(projectContent, /^\s*config\/name\s*=\s*"([^"]+)"/m);
  const version = normalizeVersion(
    extractQuotedValue(projectContent, /^\s*config\/version\s*=\s*"([^"]+)"/m),
  );

  return {
    path: rootPath,
    name:
      name ||
      (pckFile
        ? cleanName(basename(pckFile.name, extname(pckFile.name)))
        : embeddedExe
          ? cleanName(basename(embeddedExe.name, '.exe'))
          : ''),
    engine: 'Godot',
    imageDataUrl: null,
    version,
    detected: true,
    confidence: name || pckValid ? 'high' : 'medium',
    notes: [
      projectFile
        ? 'Phát hiện file project.godot.'
        : embeddedExe
          ? `Phát hiện gói Godot nhúng trực tiếp trong ${embeddedExe.name} (chữ ký GDPC).`
          : `Phát hiện gói Godot (${pckFile?.name}${pckValid ? ' · chữ ký GDPC' : ''}).`,
      ...(name ? ['Đã đọc tên game từ project.godot.'] : []),
      ...(version ? [`Đọc được phiên bản ${version} từ project.godot.`] : []),
    ],
  };
}

async function detectUnity(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<GameDetectionResult | null> {
  const dataDirectory = entries.find(
    (entry) => entry.isDirectory && entry.name.toLowerCase().endsWith('_data'),
  );
  const unityPlayerEntry = entries.find(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'unityplayer.dll',
  );
  const gameAssembly = entries.some(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'gameassembly.dll',
  );

  if (!dataDirectory && !unityPlayerEntry && !gameAssembly) return null;
  if (!dataDirectory && !unityPlayerEntry) return null;

  let appInfoName = '';
  let companyName = '';
  if (dataDirectory) {
    const appInfo = await readTextFile(join(rootPath, dataDirectory.name, 'app.info'), 4096);
    if (appInfo) {
      const lines = appInfo
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      companyName = lines[0] ?? '';
      appInfoName = lines[1] ?? '';
    }
  }

  let unityEngineVersion = '';
  if (unityPlayerEntry) {
    const playerMeta = await readPeVersionInfo(join(rootPath, unityPlayerEntry.name));
    if (playerMeta?.productVersion) {
      unityEngineVersion = playerMeta.productVersion.split(' ')[0] ?? '';
    }
  }

  const folderFallbackName = dataDirectory ? cleanName(dataDirectory.name.replace(/_Data$/i, '')) : '';

  return {
    path: rootPath,
    name: appInfoName || folderFallbackName,
    engine: 'Unity',
    imageDataUrl: null,
    version: '',
    detected: true,
    confidence: 'high',
    notes: [
      'Phát hiện cấu trúc Unity (*_Data / UnityPlayer.dll).',
      appInfoName
        ? `Đọc tên game "${appInfoName}"${companyName ? ` (${companyName})` : ''} từ app.info.`
        : 'Tên game được suy ra từ thư mục *_Data.',
      ...(unityEngineVersion ? [`Phiên bản Unity Engine: ${unityEngineVersion}.`] : []),
    ],
  };
}

async function detectUnreal(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<GameDetectionResult | null> {
  let unrealBasePath = rootPath;

  let binariesDirectory = entries.find(
    (entry) => entry.isDirectory && entry.name.toLowerCase() === 'binaries',
  );
  let contentDirectory = entries.find(
    (entry) => entry.isDirectory && entry.name.toLowerCase() === 'content',
  );
  let uprojectEntry = entries.find(
    (entry) => entry.isFile && extname(entry.name).toLowerCase() === '.uproject',
  );

  // Nhiều game Unreal đặt Content/ và Binaries/ bên trong thư mục con (ví dụ RaccoonGame/Content)
  if (!uprojectEntry && (!binariesDirectory || !contentDirectory)) {
    for (const sub of entries) {
      if (!sub.isDirectory) continue;
      const subPath = join(rootPath, sub.name);
      const subEntries = await readDirectory(subPath);
      const subBin = subEntries.find(
        (entry) => entry.isDirectory && entry.name.toLowerCase() === 'binaries',
      );
      const subContent = subEntries.find(
        (entry) => entry.isDirectory && entry.name.toLowerCase() === 'content',
      );
      const subUproject = subEntries.find(
        (entry) => entry.isFile && extname(entry.name).toLowerCase() === '.uproject',
      );
      if (subUproject || (subBin && subContent)) {
        unrealBasePath = subPath;
        binariesDirectory = subBin;
        contentDirectory = subContent;
        uprojectEntry = subUproject;
        break;
      }
    }
  }

  if (!uprojectEntry && !contentDirectory) return null;

  const hasBinariesDir = Boolean(binariesDirectory);
  const hasPaks = contentDirectory ? await hasUnrealPaks(unrealBasePath) : false;
  if (!uprojectEntry && !hasPaks && !hasBinariesDir) return null;

  let uprojectName = '';
  let engineAssoc = '';
  if (uprojectEntry) {
    const raw = await readTextFile(join(unrealBasePath, uprojectEntry.name));
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { EngineAssociation?: string; Description?: string };
        engineAssoc = parsed.EngineAssociation?.trim() || '';
        uprojectName = cleanName(basename(uprojectEntry.name, '.uproject'));
      } catch {
        uprojectName = cleanName(basename(uprojectEntry.name, '.uproject'));
      }
    }
  }

  return {
    path: rootPath,
    name: uprojectName,
    engine: 'Unreal Engine',
    imageDataUrl: null,
    version: '',
    detected: true,
    confidence: 'medium',
    notes: [
      'Phát hiện cấu trúc Unreal Engine (Content / Binaries / .uproject).',
      ...(engineAssoc ? [`Phiên bản Unreal Engine: ${engineAssoc}.`] : []),
    ],
  };
}

async function hasUnrealPaks(rootPath: string): Promise<boolean> {
  const contentPath = join(rootPath, 'Content');
  const contentEntries = await readDirectory(contentPath);
  const paksDirectory = contentEntries.find(
    (entry) => entry.isDirectory && entry.name.toLowerCase() === 'paks',
  );
  if (!paksDirectory) return false;

  const pakEntries = await readDirectory(join(contentPath, paksDirectory.name));
  return pakEntries.some((entry) => {
    if (!entry.isFile) return false;
    const ext = extname(entry.name).toLowerCase();
    return ext === '.pak' || ext === '.utoc' || ext === '.ucas';
  });
}

async function detectTyranoBuilder(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<GameDetectionResult | null> {
  const hasTyranoDir = entries.some(
    (entry) => entry.isDirectory && entry.name.toLowerCase() === 'tyrano',
  );
  const hasScenarioDir = existsSync(join(rootPath, 'data', 'scenario'));
  if (!hasTyranoDir && !hasScenarioDir) return null;

  return {
    path: rootPath,
    name: '',
    engine: 'TyranoBuilder',
    imageDataUrl: null,
    version: '',
    detected: true,
    confidence: hasTyranoDir ? 'high' : 'medium',
    notes: ['Phát hiện cấu trúc TyranoBuilder (tyrano/ · data/scenario/).'],
  };
}

async function detectNwjsConstruct(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<GameDetectionResult | null> {
  const hasPackageNw = entries.some(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'package.nw',
  );
  const hasConstructJs = entries.some(
    (entry) =>
      entry.isFile &&
      /^(?:c2runtime|c3runtime)\.js$/i.test(entry.name),
  );
  const hasNwDll = entries.some(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'nw.dll',
  );
  if (!hasPackageNw && !hasConstructJs && !hasNwDll) return null;

  return {
    path: rootPath,
    name: '',
    engine: 'NW.js / Construct',
    imageDataUrl: null,
    version: '',
    detected: true,
    confidence: hasPackageNw || hasConstructJs ? 'high' : 'medium',
    notes: [
      hasPackageNw
        ? 'Phát hiện gói package.nw (NW.js / Construct).'
        : 'Phát hiện runtime NW.js / Construct.',
    ],
  };
}

async function detectLove2d(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<GameDetectionResult | null> {
  const loveFile = entries.find(
    (entry) => entry.isFile && extname(entry.name).toLowerCase() === '.love',
  );
  const hasLoveDll = entries.some(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'love.dll',
  );
  if (!loveFile && !hasLoveDll) return null;

  return {
    path: rootPath,
    name: loveFile ? cleanName(basename(loveFile.name, '.love')) : '',
    engine: 'LÖVE2D',
    imageDataUrl: null,
    version: '',
    detected: true,
    confidence: loveFile ? 'high' : 'medium',
    notes: [
      loveFile ? `Phát hiện gói LÖVE2D (${loveFile.name}).` : 'Phát hiện thư viện love.dll (LÖVE2D).',
    ],
  };
}

async function detectElectronHtml5(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<GameDetectionResult | null> {
  const hasAsar = existsSync(join(rootPath, 'resources', 'app.asar'));
  const hasResourcesApp = existsSync(join(rootPath, 'resources', 'app'));
  const hasIndexHtml = entries.some(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'index.html',
  );
  const hasPackageJson = entries.some(
    (entry) => entry.isFile && entry.name.toLowerCase() === 'package.json',
  );

  if (!hasAsar && !hasResourcesApp && !(hasIndexHtml && hasPackageJson)) return null;

  return {
    path: rootPath,
    name: '',
    engine: 'Electron / HTML5',
    imageDataUrl: null,
    version: '',
    detected: true,
    confidence: hasAsar || hasResourcesApp ? 'high' : 'medium',
    notes: [
      hasAsar
        ? 'Phát hiện cấu trúc Electron (resources/app.asar).'
        : 'Phát hiện game web/desktop HTML5 + package.json.',
    ],
  };
}

async function findLocalDiskImage(
  rootPath: string,
  entries: DirectoryEntry[],
): Promise<string | null> {
  const preferredNames = ['cover', 'banner', 'poster', 'splash', 'title', 'logo', 'icon', 'game'];

  const searchDirectories = [
    rootPath,
    join(rootPath, 'icons'),
    join(rootPath, 'game'),
    join(rootPath, 'game', 'gui'),
    join(rootPath, 'www'),
    join(rootPath, 'www', 'img'),
    join(rootPath, 'Content'),
    join(rootPath, 'Content', 'Splash'),
    join(rootPath, 'assets'),
    join(rootPath, 'images'),
    join(rootPath, 'img'),
  ];

  const dataDir = entries.find(
    (entry) => entry.isDirectory && entry.name.toLowerCase().endsWith('_data'),
  );
  if (dataDir) {
    searchDirectories.push(join(rootPath, dataDir.name));
    searchDirectories.push(join(rootPath, dataDir.name, 'Resources'));
  }

  const candidates: Array<{ path: string; priority: number; sizeHint: number }> = [];

  for (const directory of searchDirectories) {
    const directoryEntries = directory === rootPath ? entries : await readDirectory(directory);

    for (const entry of directoryEntries) {
      if (!entry.isFile) continue;

      const extension = extname(entry.name).toLowerCase();
      if (!IMAGE_MIME_TYPES[extension]) continue;

      const fileName = basename(entry.name, extension).toLowerCase();
      const preferredIndex = preferredNames.findIndex(
        (name) =>
          fileName === name ||
          fileName.startsWith(`${name}_`) ||
          fileName.startsWith(`${name}-`),
      );

      // Ưu tiên ảnh phân giải lớn hơn (ví dụ icon-256.png > icon-16.png)
      const numericSize = Number(fileName.match(/(\d{2,4})/)?.[1] ?? 0);

      candidates.push({
        path: join(directory, entry.name),
        priority: preferredIndex === -1 ? 100 : preferredIndex,
        sizeHint: numericSize,
      });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority || b.sizeHint - a.sizeHint);

  for (const candidate of candidates) {
    const dataUrl = await readImageAsDataUrl(candidate.path);
    if (dataUrl) return dataUrl;
  }

  return null;
}

async function resolveGameImage(
  rootPath: string,
  entries: DirectoryEntry[],
  storeMeta: StoreMetadata,
  archiveMeta: ArchiveMetadata | null,
  primaryExePath: string | null,
  options?: DetectGameOptions,
): Promise<{ imageDataUrl: string | null; imageSourceNote: string | null }> {
  // 1. Ảnh bìa từ thư viện nền tảng (Steam librarycache / Microsoft Store manifest...)
  for (const storeImgPath of storeMeta.imagePaths) {
    const dataUrl = await readImageAsDataUrl(storeImgPath);
    if (dataUrl) {
      return {
        imageDataUrl: dataUrl,
        imageSourceNote: `Đã lấy ảnh đại diện từ ${basename(storeImgPath)}.`,
      };
    }
  }

  // 2. Ảnh trực tiếp trong thư mục game (bao gồm icons/, Content/Splash/, *_Data/...)
  const localDataUrl = await findLocalDiskImage(rootPath, entries);
  if (localDataUrl) {
    return {
      imageDataUrl: localDataUrl,
      imageSourceNote: 'Đã lấy ảnh đại diện từ tệp hình ảnh trong thư mục game.',
    };
  }

  // 3. Ảnh đóng gói bên trong gói .nw / .love / app.asar
  if (archiveMeta?.imageDataUrl) {
    return {
      imageDataUrl: archiveMeta.imageDataUrl,
      imageSourceNote: `Đã trích xuất biểu tượng game từ ${archiveMeta.archiveName}.`,
    };
  }

  // 4. Icon nhúng trực tiếp bên trong tệp thực thi .exe (hoạt động với mọi cách đóng gói)
  if (primaryExePath && options?.extractExeIcon) {
    try {
      const exeIcon = await options.extractExeIcon(primaryExePath);
      if (exeIcon) {
        return {
          imageDataUrl: exeIcon,
          imageSourceNote: `Đã trích xuất biểu tượng từ tệp thực thi ${basename(primaryExePath)}.`,
        };
      }
    } catch {
      // Bỏ qua nếu không lấy được icon từ .exe
    }
  }

  return {
    imageDataUrl: null,
    imageSourceNote: null,
  };
}

export async function detectGame(
  rootPath: string,
  options?: DetectGameOptions,
): Promise<GameDetectionResult> {
  const entries = await readDirectory(rootPath);

  if (entries.length === 0) {
    throw new Error('Không thể đọc thư mục đã chọn hoặc thư mục đang trống.');
  }

  const [antiCheat, exeCandidates, storeMeta, archiveMeta] = await Promise.all([
    scanAntiCheat(rootPath),
    findExecutableCandidates(rootPath, entries),
    readStoreMetadata(rootPath, entries),
    readZipPackageMetadata(rootPath, entries),
  ]);

  const primaryExePath = exeCandidates[0] ?? null;
  let peMeta: PeMetadata | null = null;
  for (const exeCandidate of exeCandidates.slice(0, 4)) {
    const meta = await readPeVersionInfo(exeCandidate);
    if (meta && !meta.isGenericRuntime && isMeaningfulName(meta.productName || meta.fileDescription)) {
      peMeta = meta;
      break;
    }
    if (!peMeta && meta && !meta.isGenericRuntime) {
      peMeta = meta;
    }
  }

  const detectOnPath = async (
    targetPath: string,
    targetEntries: DirectoryEntry[],
  ): Promise<GameDetectionResult | null> => {
    const detectors = [
      () => detectRenPy(targetPath, targetEntries),
      () => detectRpgMaker(targetPath, targetEntries),
      () => detectGodot(targetPath, targetEntries),
      () => detectUnity(targetPath, targetEntries),
      () => detectUnreal(targetPath, targetEntries),
      () => detectTyranoBuilder(targetPath, targetEntries),
      () => detectNwjsConstruct(targetPath, targetEntries),
      () => detectLove2d(targetPath, targetEntries),
      () => detectElectronHtml5(targetPath, targetEntries),
    ];

    for (const detector of detectors) {
      const result = await detector();
      if (result) {
        return { ...result, path: rootPath };
      }
    }
    return null;
  };

  let engineResult: GameDetectionResult | null = await detectOnPath(rootPath, entries);

  // Hỗ trợ thư mục game crack có launcher ở gốc và dữ liệu game nằm sâu thêm 1 thư mục con
  if (!engineResult) {
    const skipSubdirs = new Set([
      '_commonredist',
      'commonredist',
      'redist',
      'directx',
      'steam_settings',
      'goldberg',
      'gse',
      'crack',
      'saved',
      'logs',
      'engine',
    ]);
    for (const entry of entries) {
      if (!entry.isDirectory || skipSubdirs.has(entry.name.toLowerCase())) continue;
      const subPath = join(rootPath, entry.name);
      const subEntries = await readDirectory(subPath);
      const subDetected = await detectOnPath(subPath, subEntries);
      if (subDetected) {
        engineResult = subDetected;
        break;
      }
    }
  }

  // Chọn tên game theo độ tin cậy từ cao đến thấp (tránh tên runtime như nwjs, notification_helper...)
  const peDisplayName =
    peMeta && !peMeta.isGenericRuntime
      ? [peMeta.productName, peMeta.fileDescription].find((item) => isMeaningfulName(item)) ?? ''
      : '';
  const exeFileName = primaryExePath ? cleanName(basename(primaryExePath, '.exe')) : '';
  const safeExeName = isMeaningfulName(exeFileName) ? exeFileName : '';
  const archiveName = archiveMeta && isMeaningfulName(archiveMeta.name) ? cleanName(archiveMeta.name) : '';
  const folderName = cleanFolderDisplayName(basename(rootPath));

  const resolvedName =
    storeMeta.name ||
    engineResult?.name ||
    peDisplayName ||
    archiveName ||
    safeExeName ||
    folderName ||
    basename(rootPath);

  // Chọn phiên bản từ metadata chính xác nhất (bỏ qua chuỗi version runtime engine kiểu Unity 6000.6.0f1)
  const rawPeVersion =
    peMeta && !peMeta.isGenericRuntime
      ? peMeta.productVersion || peMeta.fileVersion
      : '';
  const isEngineBuildVersion = /^\d{4}\.\d+\.\d+[abfp]\d+/i.test(rawPeVersion);
  const peVersion = isEngineBuildVersion ? '' : rawPeVersion;
  const peFallbackVersion = isEngineBuildVersion ? rawPeVersion.split(' ')[0] ?? '' : '';
  const folderVersion = extractVersionFromFolderName(basename(rootPath));

  const resolvedVersion =
    engineResult?.version ||
    archiveMeta?.version ||
    storeMeta.version ||
    peVersion ||
    folderVersion ||
    peFallbackVersion ||
    'Chưa xác định';

  const { imageDataUrl, imageSourceNote } = await resolveGameImage(
    rootPath,
    entries,
    storeMeta,
    archiveMeta,
    primaryExePath,
    options,
  );

  const notes: string[] = [];
  if (engineResult) {
    notes.push(...engineResult.notes);
  } else {
    notes.push(
      archiveMeta
        ? `Phát hiện gói đóng gói ${archiveMeta.archiveKind.toUpperCase()} (${archiveMeta.archiveName}).`
        : primaryExePath
          ? `Quét trực tiếp tệp thực thi ${basename(primaryExePath)}.`
          : 'Không thấy engine chuẩn; tự động tổng hợp từ thông tin thư mục game.',
    );
  }

  for (const note of [...storeMeta.notes, ...(archiveMeta?.notes ?? [])]) {
    if (!notes.includes(note)) notes.push(note);
  }

  if (peMeta && !peMeta.isGenericRuntime && (peVersion || peDisplayName)) {
    notes.push(
      `Đọc metadata từ ${basename(peMeta.exePath)}${peVersion ? ` (phiên bản ${peVersion})` : ''}.`,
    );
  } else if (folderVersion && resolvedVersion === folderVersion) {
    notes.push(`Suy ra phiên bản ${folderVersion} từ tên thư mục cài đặt.`);
  }

  if (imageSourceNote) {
    notes.push(imageSourceNote);
  } else {
    notes.push('Không tìm thấy ảnh đại diện tự động — bạn có thể thêm ảnh thủ công.');
  }

  if (antiCheat.detected) {
    notes.push(
      `Cảnh báo Anti-Cheat: ${antiCheat.systems.join(', ')} (${antiCheat.evidence.join(', ')}).`,
    );
  }

  const detected = Boolean(engineResult || archiveMeta || storeMeta.name || peMeta || primaryExePath);
  const confidence: GameDetectionResult['confidence'] = engineResult
    ? engineResult.confidence
    : storeMeta.name || archiveMeta || (peMeta && !peMeta.isGenericRuntime)
      ? 'medium'
      : 'low';

  return {
    path: rootPath,
    name: resolvedName,
    engine: engineResult?.engine ?? 'Khác',
    version: resolvedVersion,
    detected,
    confidence,
    notes,
    imageDataUrl,
    antiCheat,
  };
}
