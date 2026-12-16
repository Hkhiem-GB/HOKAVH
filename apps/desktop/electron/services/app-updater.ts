import { app, BrowserWindow, shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { getEnvConfig } from './env';

const execFileAsync = promisify(execFile);
const nodeRequire = createRequire(import.meta.url);

/**
 * Electron mặc định vá `fs` để coi tệp `.asar` như thư mục ảo, khiến `rm` / `cp` trên `.asar` lỗi hoặc bị kẹt lại.
 * Luôn dùng `original-fs` (nếu có) cho các thao tác tệp `.asar` khi hot-update.
 */
function getRawFs(): typeof nodeFs {
  try {
    return nodeRequire('original-fs') as typeof nodeFs;
  } catch {
    return nodeFs;
  }
}

export type AppUpdateCheckResult = {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  configured: boolean;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string | null;
  downloadUrl: string | null;
  fallbackDownloadUrl: string | null;
  updateKind: 'hot-patch' | 'installer' | 'portable' | 'browser';
  checkedAt: string;
  error: string | null;
};

export type AppUpdateProgress = {
  phase: 'downloading' | 'installing' | 'error';
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
};

type HotUpdateManifest = {
  version?: string;
  electronVersion?: string;
};

function compareSemver(latest: string, current: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0);

  const a = parse(latest);
  const b = parse(current);
  const maxLen = Math.max(a.length, b.length);

  for (let i = 0; i < maxLen; i += 1) {
    const numA = a[i] ?? 0;
    const numB = b[i] ?? 0;
    if (numA > numB) return 1;
    if (numA < numB) return -1;
  }
  return 0;
}

function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

function isRunningPortable(): boolean {
  return Boolean(process.env.PORTABLE_EXECUTABLE_FILE?.trim());
}

async function canUseHotUpdate(): Promise<boolean> {
  if (process.platform !== 'win32' || !app.isPackaged || isRunningPortable()) {
    return false;
  }

  const resourcesDir = process.resourcesPath;
  if (!resourcesDir || !getRawFs().existsSync(join(resourcesDir, 'app.asar'))) {
    return false;
  }

  const probePath = join(resourcesDir, `.hokavh-write-probe-${process.pid}`);
  try {
    await writeFile(probePath, 'ok', 'utf8');
    await rm(probePath, { force: true });
    return true;
  } catch {
    return false;
  }
}

export async function checkAppUpdates(): Promise<AppUpdateCheckResult> {
  const currentVersion = app.getVersion();
  const env = getEnvConfig();
  const checkedAt = new Date().toISOString();

  if (!env.updateRepo) {
    return {
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      configured: false,
      releaseName: `HOKAVH v${currentVersion}`,
      releaseNotes:
        'Chưa cấu hình HOKAVH_UPDATE_REPO (ví dụ: ten-tai-khoan/hokavh) trong tệp .env để kiểm tra bản phát hành mới trên GitHub.',
      releaseUrl: null,
      downloadUrl: null,
      fallbackDownloadUrl: null,
      updateKind: 'browser',
      checkedAt,
      error: null,
    };
  }

  try {
    const response = await fetch(
      `https://api.github.com/repos/${env.updateRepo}/releases/latest`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `HOKAVH/${currentVersion}`,
        },
      },
    );

    if (!response.ok) {
      return {
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        configured: true,
        releaseName: `HOKAVH v${currentVersion}`,
        releaseNotes: '',
        releaseUrl: null,
        downloadUrl: null,
        fallbackDownloadUrl: null,
        updateKind: 'browser',
        checkedAt,
        error: `Không kiểm tra được bản cập nhật (HTTP ${response.status}).`,
      };
    }

    const data = (await response.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };

    const latestVersion = (data.tag_name || currentVersion).replace(/^v/i, '');
    const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
    const assets = data.assets ?? [];

    const hotPatchAsset = assets.find((asset) =>
      /\.hokavh-patch$/i.test(asset.name ?? ''),
    );
    const installerAsset =
      assets.find((asset) => /(installer|setup).*\.exe$/i.test(asset.name ?? '')) ??
      assets.find((asset) => /\.exe$/i.test(asset.name ?? '') && !/portable/i.test(asset.name ?? ''));
    const portableAsset = assets.find((asset) => /portable.*\.exe$/i.test(asset.name ?? ''));

    let downloadUrl: string | null = data.html_url ?? null;
    let fallbackDownloadUrl: string | null = null;
    let updateKind: AppUpdateCheckResult['updateKind'] = 'browser';

    if (isRunningPortable()) {
      if (portableAsset?.browser_download_url) {
        downloadUrl = portableAsset.browser_download_url;
        updateKind = 'portable';
      } else if (installerAsset?.browser_download_url) {
        downloadUrl = installerAsset.browser_download_url;
        updateKind = 'installer';
      }
    } else if (hotPatchAsset?.browser_download_url && (await canUseHotUpdate())) {
      downloadUrl = hotPatchAsset.browser_download_url;
      fallbackDownloadUrl = installerAsset?.browser_download_url ?? data.html_url ?? null;
      updateKind = 'hot-patch';
    } else if (installerAsset?.browser_download_url) {
      downloadUrl = installerAsset.browser_download_url;
      updateKind = 'installer';
    } else if (portableAsset?.browser_download_url) {
      downloadUrl = portableAsset.browser_download_url;
      updateKind = 'portable';
    }

    return {
      currentVersion,
      latestVersion,
      hasUpdate,
      configured: true,
      releaseName: data.name || `v${latestVersion}`,
      releaseNotes: data.body?.trim() ?? '',
      releaseUrl: data.html_url ?? null,
      downloadUrl,
      fallbackDownloadUrl,
      updateKind,
      checkedAt,
      error: null,
    };
  } catch (error) {
    return {
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      configured: true,
      releaseName: `HOKAVH v${currentVersion}`,
      releaseNotes: '',
      releaseUrl: null,
      downloadUrl: null,
      fallbackDownloadUrl: null,
      updateKind: 'browser',
      checkedAt,
      error: error instanceof Error ? error.message : 'Lỗi kết nối khi kiểm tra cập nhật.',
    };
  }
}

export async function openSafeExternalUrl(url: string): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Chỉ hỗ trợ mở đường dẫn HTTP/HTTPS hợp lệ.');
  }
  await shell.openExternal(parsed.toString());
}

function validateGitHubReleaseUrl(url: string): URL {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    throw new Error('Chỉ hỗ trợ tải bản cập nhật qua HTTPS.');
  }

  const allowedHosts = [
    'github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
  ];
  const isAllowedHost = allowedHosts.some(
    (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`),
  );
  if (!isAllowedHost) {
    throw new Error('Nguồn tải bản cập nhật không nằm trong tên miền GitHub hợp lệ.');
  }
  return parsed;
}

async function downloadFileWithProgress(
  url: URL,
  destPath: string,
  maxPercent: number,
  message: string,
  onProgress?: (progress: AppUpdateProgress) => void,
): Promise<{ downloadedBytes: number; totalBytes: number }> {
  const partPath = `${destPath}.part`;
  const response = await fetch(url.toString(), {
    headers: { 'User-Agent': `HOKAVH/${app.getVersion()}` },
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`Không tải được bản cập nhật (HTTP ${response.status}).`);
  }

  const totalBytes = Number(response.headers.get('content-length')) || 0;
  let downloadedBytes = 0;

  if (response.body) {
    const reader = response.body.getReader();
    const writer = createWriteStream(partPath);
    let lastEmitAt = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        downloadedBytes += value.byteLength;
        await new Promise<void>((resolveWrite, rejectWrite) => {
          writer.write(Buffer.from(value), (err) => {
            if (err) rejectWrite(err);
            else resolveWrite();
          });
        });

        const now = Date.now();
        if (now - lastEmitAt >= 100) {
          lastEmitAt = now;
          const percent =
            totalBytes > 0
              ? Math.min(maxPercent, Math.round((downloadedBytes / totalBytes) * maxPercent))
              : 0;
          onProgress?.({
            phase: 'downloading',
            percent,
            downloadedBytes,
            totalBytes,
            message,
          });
        }
      }

      await new Promise<void>((resolveEnd, rejectEnd) => {
        writer.end((err?: Error | null) => {
          if (err) rejectEnd(err);
          else resolveEnd();
        });
      });
    } catch (error) {
      writer.destroy();
      await rm(partPath, { force: true }).catch(() => undefined);
      throw error;
    }
  } else {
    const bytes = Buffer.from(await response.arrayBuffer());
    downloadedBytes = bytes.byteLength;
    await writeFile(partPath, bytes);
  }

  await rm(destPath, { force: true }).catch(() => undefined);
  await rename(partPath, destPath);
  return { downloadedBytes, totalBytes: totalBytes || downloadedBytes };
}

/**
 * Tạo script .cmd siêu nhẹ (khởi chạy ~20ms, không chờ PowerShell/AMSI)
 * Thực hiện hoán đổi file ngay trên cùng phân vùng (atomic move) rồi mở lại app tức thì.
 */
function buildFastHotSwapCmd(params: {
  targetPid: number;
  stagedAsarPath: string;
  targetAsarPath: string;
  stagedUnpackedDir: string;
  targetUnpackedDir: string;
  currentExePath: string;
  installDirPath: string;
}): string {
  const hasUnpacked = Boolean(params.stagedUnpackedDir);
  return [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    `set "SRC=${params.stagedAsarPath}"`,
    `set "DST=${params.targetAsarPath}"`,
    `set "EXE=${params.currentExePath}"`,
    `set "DIR=${params.installDirPath}"`,
    `set "PID=${params.targetPid}"`,
    '',
    'for /L %%i in (1,1,15) do (',
    '  move /Y "%SRC%" "%DST%" >nul 2>&1',
    '  if not errorlevel 1 goto swapped',
    '  if %%i EQU 3 taskkill /F /PID %PID% >nul 2>&1',
    '  ping -n 2 127.0.0.1 >nul 2>&1',
    ')',
    '',
    ':swapped',
    ...(hasUnpacked
      ? [
          `if exist "${params.stagedUnpackedDir}" (`,
          `  robocopy "${params.stagedUnpackedDir}" "${params.targetUnpackedDir}" /E /IS /IT /R:2 /W:1 >nul 2>&1`,
          `  rmdir /S /Q "${params.stagedUnpackedDir}" >nul 2>&1`,
          ')',
        ]
      : []),
    'if exist "%EXE%" start "" /D "%DIR%" "%EXE%"',
    '(goto) 2>nul & del "%~f0"',
  ].join('\r\n');
}

function buildFastPortableSwapCmd(params: {
  targetPid: number;
  stagedPortablePath: string;
  targetPortablePath: string;
}): string {
  return [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    `set "SRC=${params.stagedPortablePath}"`,
    `set "DST=${params.targetPortablePath}"`,
    `set "PID=${params.targetPid}"`,
    '',
    'for /L %%i in (1,1,15) do (',
    '  move /Y "%SRC%" "%DST%" >nul 2>&1',
    '  if not errorlevel 1 goto swapped',
    '  if %%i EQU 3 taskkill /F /PID %PID% >nul 2>&1',
    '  ping -n 2 127.0.0.1 >nul 2>&1',
    ')',
    '',
    ':swapped',
    'if exist "%DST%" start "" "%DST%"',
    '(goto) 2>nul & del "%~f0"',
  ].join('\r\n');
}

function buildFastInstallerCmd(params: {
  targetPid: number;
  installerPath: string;
  currentExePath: string;
  installDirPath: string;
}): string {
  return [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    `set "INST=${params.installerPath}"`,
    `set "EXE=${params.currentExePath}"`,
    `set "DIR=${params.installDirPath}"`,
    `set "PID=${params.targetPid}"`,
    '',
    'for /L %%i in (1,1,15) do (',
    '  tasklist /FI "PID eq %PID%" 2>nul | find "%PID%" >nul || goto runinst',
    '  if %%i EQU 3 taskkill /F /PID %PID% >nul 2>&1',
    '  ping -n 2 127.0.0.1 >nul 2>&1',
    ')',
    '',
    ':runinst',
    '"%INST%" /S /D=%DIR%',
    'if errorlevel 1 "%INST%"',
    'del /F /Q "%INST%" >nul 2>&1',
    'if exist "%EXE%" start "" /D "%DIR%" "%EXE%"',
    '(goto) 2>nul & del "%~f0"',
  ].join('\r\n');
}

function spawnDetachedCmd(cmdPath: string): void {
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${cmdPath}"`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
  child.unref();
}

function exitQuicklyForUpdate(): void {
  setTimeout(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.destroy();
      }
    }
    app.exit(0);
  }, 80);
}

async function cleanupOldStagingDirs(updateDir: string): Promise<void> {
  const rawFs = getRawFs();
  const entries = await readdir(updateDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory() && /^staged(?:-\d+-\d+)?$/i.test(entry.name)) {
      await rawFs.promises
        .rm(join(updateDir, entry.name), { recursive: true, force: true })
        .catch(() => undefined);
    }
  }
}

async function extractZipOnWindows(archivePath: string, destinationDir: string): Promise<void> {
  const rawFs = getRawFs();
  await rawFs.promises.rm(destinationDir, { recursive: true, force: true }).catch(() => undefined);
  await mkdir(dirname(destinationDir), { recursive: true });

  const src = escapePowerShellSingleQuoted(archivePath);
  const dst = escapePowerShellSingleQuoted(destinationDir);
  await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `if (Test-Path -LiteralPath '${dst}') { Remove-Item -LiteralPath '${dst}' -Recurse -Force }; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${src}', '${dst}')`,
    ],
    { windowsHide: true },
  );
}

export async function downloadAndInstallUpdate(
  url: string,
  onProgress?: (progress: AppUpdateProgress) => void,
  fallbackUrl?: string | null,
): Promise<{ started: boolean; filePath: string }> {
  const parsed = validateGitHubReleaseUrl(url);
  const rawName = basename(parsed.pathname) || 'HOKAVH-Update-Installer.exe';
  const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');

  const isHotPatch = /\.hokavh-patch$/i.test(safeName);
  const isExe = /\.exe$/i.test(safeName);

  if (!isHotPatch && !isExe) {
    await shell.openExternal(parsed.toString());
    return { started: false, filePath: '' };
  }

  const updateDir = join(app.getPath('temp'), 'hokavh-updates');
  await mkdir(updateDir, { recursive: true });
  const destPath = join(updateDir, safeName);

  onProgress?.({
    phase: 'downloading',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    message: isHotPatch
      ? 'Đang kết nối tải gói cập nhật nhanh...'
      : 'Đang kết nối máy chủ tải bản cập nhật...',
  });

  const { downloadedBytes, totalBytes } = await downloadFileWithProgress(
    parsed,
    destPath,
    isHotPatch ? 90 : 97,
    isHotPatch ? 'Đang tải gói cập nhật nhanh...' : 'Đang tải bản cập nhật về máy...',
    onProgress,
  );

  if (isHotPatch) {
    const rawFs = getRawFs();
    onProgress?.({
      phase: 'downloading',
      percent: 94,
      downloadedBytes,
      totalBytes,
      message: 'Đang giải nén & chuẩn bị tệp sẵn sàng...',
    });

    await cleanupOldStagingDirs(updateDir);
    const stageDir = join(updateDir, `staged-${Date.now()}-${process.pid}`);
    await extractZipOnWindows(destPath, stageDir);

    try {
      const manifestPath = join(stageDir, 'hotupdate-manifest.json');
      if (rawFs.existsSync(manifestPath)) {
        const manifestRaw = await readFile(manifestPath, 'utf8');
        const manifest = JSON.parse(manifestRaw.replace(/^\uFEFF/, '')) as HotUpdateManifest;
        if (
          manifest.electronVersion &&
          manifest.electronVersion !== process.versions.electron
        ) {
          await rawFs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
          await rm(destPath, { force: true }).catch(() => undefined);
          if (fallbackUrl) {
            onProgress?.({
              phase: 'downloading',
              percent: 0,
              downloadedBytes: 0,
              totalBytes: 0,
              message: 'Nhân ứng dụng thay đổi, đang tải bộ cài đầy đủ...',
            });
            return downloadAndInstallUpdate(fallbackUrl, onProgress, null);
          }
          throw new Error('Phiên bản mới yêu cầu cài lại từ bộ cài đầy đủ trên GitHub Releases.');
        }
      }

      const extractedAsar = join(stageDir, 'app.asar');
      if (!rawFs.existsSync(extractedAsar)) {
        throw new Error('Gói cập nhật nhanh không hợp lệ (thiếu app.asar).');
      }

      onProgress?.({
        phase: 'downloading',
        percent: 98,
        downloadedBytes,
        totalBytes,
        message: 'Đang chép sẵn vào thư mục cài đặt...',
      });

      const resourcesDir = process.resourcesPath;
      const stagedAsarOnSameDrive = join(resourcesDir, '.hokavh-new-app.asar');
      await rawFs.promises.rm(stagedAsarOnSameDrive, { force: true }).catch(() => undefined);
      await rawFs.promises.copyFile(extractedAsar, stagedAsarOnSameDrive);

      // Overlay DLL không bị khóa bởi HOKAVH.exe -> cập nhật luôn trước khi thoát app
      const extractedOverlay = join(stageDir, 'overlay');
      if (rawFs.existsSync(extractedOverlay)) {
        await rawFs.promises
          .cp(extractedOverlay, join(resourcesDir, 'overlay'), {
            recursive: true,
            force: true,
          })
          .catch(() => undefined);
      }

      const extractedUnpacked = join(stageDir, 'app.asar.unpacked');
      let stagedUnpackedOnSameDrive = '';
      if (rawFs.existsSync(extractedUnpacked)) {
        stagedUnpackedOnSameDrive = join(resourcesDir, '.hokavh-new-unpacked');
        await rawFs.promises
          .rm(stagedUnpackedOnSameDrive, { recursive: true, force: true })
          .catch(() => undefined);
        await rawFs.promises.cp(extractedUnpacked, stagedUnpackedOnSameDrive, {
          recursive: true,
          force: true,
        });
      }

      await rm(destPath, { force: true }).catch(() => undefined);

      onProgress?.({
        phase: 'installing',
        percent: 100,
        downloadedBytes,
        totalBytes,
        message: 'Đang ghi đè tức thì và khởi động lại HOKAVH...',
      });

      const cmdPath = join(updateDir, 'apply-hotupdate.cmd');
      const cmdContent = buildFastHotSwapCmd({
        targetPid: process.pid,
        stagedAsarPath: stagedAsarOnSameDrive,
        targetAsarPath: join(resourcesDir, 'app.asar'),
        stagedUnpackedDir: stagedUnpackedOnSameDrive,
        targetUnpackedDir: join(resourcesDir, 'app.asar.unpacked'),
        currentExePath: process.execPath,
        installDirPath: dirname(process.execPath),
      });

      await writeFile(cmdPath, cmdContent, 'utf8');
      spawnDetachedCmd(cmdPath);

      exitQuicklyForUpdate();
      return { started: true, filePath: stagedAsarOnSameDrive };
    } finally {
      await rawFs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  onProgress?.({
    phase: 'installing',
    percent: 100,
    downloadedBytes,
    totalBytes,
    message: 'Đang ghi đè phiên bản mới và tự khởi động lại HOKAVH...',
  });

  if (process.platform === 'win32') {
    const portableExe = process.env.PORTABLE_EXECUTABLE_FILE?.trim() ?? '';
    const cmdPath = join(updateDir, 'apply-update.cmd');

    if (portableExe) {
      const stagedPortable = join(dirname(portableExe), `.hokavh-new-${basename(portableExe)}`);
      let finalStagePath = destPath;
      try {
        await getRawFs().promises.copyFile(destPath, stagedPortable);
        await rm(destPath, { force: true }).catch(() => undefined);
        finalStagePath = stagedPortable;
      } catch {
        // Nếu thư mục Portable không cho ghi trước, giữ file tạm trong TEMP
      }

      const cmdContent = buildFastPortableSwapCmd({
        targetPid: process.pid,
        stagedPortablePath: finalStagePath,
        targetPortablePath: portableExe,
      });
      await writeFile(cmdPath, cmdContent, 'utf8');
    } else {
      const cmdContent = buildFastInstallerCmd({
        targetPid: process.pid,
        installerPath: destPath,
        currentExePath: process.execPath,
        installDirPath: dirname(process.execPath),
      });
      await writeFile(cmdPath, cmdContent, 'utf8');
    }

    spawnDetachedCmd(cmdPath);
  } else {
    const openError = await shell.openPath(destPath);
    if (openError) {
      throw new Error(`Đã tải tệp về ${destPath} nhưng không mở được trình cài đặt: ${openError}`);
    }
  }

  exitQuicklyForUpdate();
  return { started: true, filePath: destPath };
}
