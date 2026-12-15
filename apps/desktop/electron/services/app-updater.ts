import { app, BrowserWindow, shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { getEnvConfig } from './env';

const execFileAsync = promisify(execFile);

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
  if (!resourcesDir || !existsSync(join(resourcesDir, 'app.asar'))) {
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

function buildHotPatchScript(params: {
  targetPid: number;
  stageDir: string;
  resourcesDir: string;
  currentExePath: string;
  patchFilePath: string;
}): string {
  const stageDir = escapePowerShellSingleQuoted(params.stageDir);
  const resourcesDir = escapePowerShellSingleQuoted(params.resourcesDir);
  const currentExe = escapePowerShellSingleQuoted(params.currentExePath);
  const patchFile = escapePowerShellSingleQuoted(params.patchFilePath);

  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$targetPid = ${params.targetPid}`,
    `$stageDir = '${stageDir}'`,
    `$resourcesDir = '${resourcesDir}'`,
    `$currentExe = '${currentExe}'`,
    `$patchFile = '${patchFile}'`,
    'for ($i = 0; $i -lt 120; $i++) {',
    '  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }',
    '  Start-Sleep -Milliseconds 50',
    '}',
    '$srcAsar = Join-Path $stageDir "app.asar"',
    '$dstAsar = Join-Path $resourcesDir "app.asar"',
    'if (Test-Path -LiteralPath $srcAsar) {',
    '  for ($r = 0; $r -lt 40; $r++) {',
    '    try {',
    '      [System.IO.File]::Copy($srcAsar, $dstAsar, $true)',
    '      break',
    '    } catch {',
    '      Start-Sleep -Milliseconds 50',
    '    }',
    '  }',
    '}',
    '$srcUnpacked = Join-Path $stageDir "app.asar.unpacked"',
    'if (Test-Path -LiteralPath $srcUnpacked) {',
    '  Copy-Item -LiteralPath $srcUnpacked -Destination $resourcesDir -Recurse -Force',
    '}',
    '$srcOverlay = Join-Path $stageDir "overlay"',
    'if (Test-Path -LiteralPath $srcOverlay) {',
    '  Copy-Item -LiteralPath $srcOverlay -Destination $resourcesDir -Recurse -Force',
    '}',
    'if (Test-Path -LiteralPath $currentExe) {',
    '  Start-Process -FilePath $currentExe',
    '}',
    'Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue',
    'Remove-Item -LiteralPath $patchFile -Force -ErrorAction SilentlyContinue',
    'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
  ].join('\r\n');
}

function buildWindowsUpdateScript(params: {
  targetPid: number;
  downloadedPath: string;
  portableTargetPath: string;
  currentExePath: string;
  installDirPath: string;
  isPortable: boolean;
}): string {
  const downloaded = escapePowerShellSingleQuoted(params.downloadedPath);
  const portableTarget = escapePowerShellSingleQuoted(params.portableTargetPath);
  const currentExe = escapePowerShellSingleQuoted(params.currentExePath);
  const installDir = escapePowerShellSingleQuoted(params.installDirPath);

  if (params.isPortable) {
    return [
      '$ErrorActionPreference = "SilentlyContinue"',
      `$targetPid = ${params.targetPid}`,
      `$downloaded = '${downloaded}'`,
      `$targetExe = '${portableTarget}'`,
      'for ($i = 0; $i -lt 120; $i++) {',
      '  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }',
      '  Start-Sleep -Milliseconds 50',
      '}',
      'for ($retry = 0; $retry -lt 40; $retry++) {',
      '  try {',
      '    [System.IO.File]::Copy($downloaded, $targetExe, $true)',
      '    break',
      '  } catch {',
      '    Start-Sleep -Milliseconds 75',
      '  }',
      '}',
      'if (Test-Path -LiteralPath $targetExe) {',
      '  Start-Process -FilePath $targetExe',
      '}',
      'Remove-Item -LiteralPath $downloaded -Force -ErrorAction SilentlyContinue',
      'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
    ].join('\r\n');
  }

  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$targetPid = ${params.targetPid}`,
    `$installer = '${downloaded}'`,
    `$currentExe = '${currentExe}'`,
    `$installDir = '${installDir}'`,
    'for ($i = 0; $i -lt 120; $i++) {',
    '  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }',
    '  Start-Sleep -Milliseconds 50',
    '}',
    '$proc = Start-Process -FilePath $installer -ArgumentList "/S /D=$installDir" -Wait -PassThru',
    'if (-not $proc -or $proc.ExitCode -ne 0) {',
    '  $proc = Start-Process -FilePath $installer -Wait -PassThru',
    '}',
    'if (Test-Path -LiteralPath $currentExe) {',
    '  Start-Process -FilePath $currentExe',
    '}',
    'Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue',
    'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
  ].join('\r\n');
}

function exitQuicklyForUpdate(): void {
  setTimeout(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.destroy();
      }
    }
    app.exit(0);
  }, 150);
}

async function extractZipOnWindows(archivePath: string, destinationDir: string): Promise<void> {
  await rm(destinationDir, { recursive: true, force: true }).catch(() => undefined);
  await mkdir(destinationDir, { recursive: true });

  const src = escapePowerShellSingleQuoted(archivePath);
  const dst = escapePowerShellSingleQuoted(destinationDir);
  await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${src}', '${dst}')`,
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
    isHotPatch ? 92 : 99,
    isHotPatch ? 'Đang tải gói cập nhật nhanh...' : 'Đang tải bản cập nhật về máy...',
    onProgress,
  );

  if (isHotPatch) {
    onProgress?.({
      phase: 'downloading',
      percent: 95,
      downloadedBytes,
      totalBytes,
      message: 'Đang chuẩn bị gói cập nhật (< 3 giây)...',
    });

    const stageDir = join(updateDir, 'staged');
    await extractZipOnWindows(destPath, stageDir);

    const manifestPath = join(stageDir, 'hotupdate-manifest.json');
    if (existsSync(manifestPath)) {
      const manifestRaw = await readFile(manifestPath, 'utf8');
      const manifest = JSON.parse(manifestRaw.replace(/^\uFEFF/, '')) as HotUpdateManifest;
      if (
        manifest.electronVersion &&
        manifest.electronVersion !== process.versions.electron
      ) {
        await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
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

    if (!existsSync(join(stageDir, 'app.asar'))) {
      throw new Error('Gói cập nhật nhanh không hợp lệ (thiếu app.asar).');
    }

    onProgress?.({
      phase: 'installing',
      percent: 100,
      downloadedBytes,
      totalBytes,
      message: 'Đang ghi đè nhanh và khởi động lại HOKAVH...',
    });

    const scriptPath = join(updateDir, 'apply-hotupdate.ps1');
    const scriptContent = buildHotPatchScript({
      targetPid: process.pid,
      stageDir,
      resourcesDir: process.resourcesPath,
      currentExePath: process.execPath,
      patchFilePath: destPath,
    });

    await writeFile(scriptPath, `\uFEFF${scriptContent}`, 'utf8');

    const helper = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    helper.unref();

    exitQuicklyForUpdate();
    return { started: true, filePath: destPath };
  }

  onProgress?.({
    phase: 'installing',
    percent: 100,
    downloadedBytes,
    totalBytes,
    message: 'Đang cài đè phiên bản mới và tự khởi động lại HOKAVH...',
  });

  if (process.platform === 'win32') {
    const portableExe = process.env.PORTABLE_EXECUTABLE_FILE?.trim() ?? '';
    const scriptPath = join(updateDir, 'apply-update.ps1');
    const scriptContent = buildWindowsUpdateScript({
      targetPid: process.pid,
      downloadedPath: destPath,
      portableTargetPath: portableExe,
      currentExePath: process.execPath,
      installDirPath: dirname(process.execPath),
      isPortable: Boolean(portableExe),
    });

    await writeFile(scriptPath, `\uFEFF${scriptContent}`, 'utf8');

    const helper = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    helper.unref();
  } else {
    const openError = await shell.openPath(destPath);
    if (openError) {
      throw new Error(`Đã tải tệp về ${destPath} nhưng không mở được trình cài đặt: ${openError}`);
    }
  }

  exitQuicklyForUpdate();
  return { started: true, filePath: destPath };
}
