import { app, shell } from 'electron';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { getEnvConfig } from './env';

export type AppUpdateCheckResult = {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  configured: boolean;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string | null;
  downloadUrl: string | null;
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

    const preferredAsset = isRunningPortable()
      ? assets.find((asset) => /portable.*\.exe$/i.test(asset.name ?? '')) ??
        assets.find((asset) => /\.(exe|msi|zip)$/i.test(asset.name ?? ''))
      : assets.find((asset) => /(installer|setup).*\.exe$/i.test(asset.name ?? '')) ??
        assets.find((asset) => /\.exe$/i.test(asset.name ?? '') && !/portable/i.test(asset.name ?? '')) ??
        assets.find((asset) => /\.(exe|msi|zip)$/i.test(asset.name ?? ''));

    return {
      currentVersion,
      latestVersion,
      hasUpdate,
      configured: true,
      releaseName: data.name || `v${latestVersion}`,
      releaseNotes: data.body?.trim() ?? '',
      releaseUrl: data.html_url ?? null,
      downloadUrl: preferredAsset?.browser_download_url ?? data.html_url ?? null,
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
      'for ($i = 0; $i -lt 60; $i++) {',
      '  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }',
      '  Start-Sleep -Milliseconds 300',
      '}',
      'Start-Sleep -Milliseconds 400',
      'for ($retry = 0; $retry -lt 20; $retry++) {',
      '  try {',
      '    Copy-Item -LiteralPath $downloaded -Destination $targetExe -Force -ErrorAction Stop',
      '    break',
      '  } catch {',
      '    Start-Sleep -Milliseconds 350',
      '  }',
      '}',
      'Remove-Item -LiteralPath $downloaded -Force -ErrorAction SilentlyContinue',
      'if (Test-Path -LiteralPath $targetExe) {',
      '  Start-Process -FilePath $targetExe',
      '}',
      'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
    ].join('\r\n');
  }

  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$targetPid = ${params.targetPid}`,
    `$installer = '${downloaded}'`,
    `$currentExe = '${currentExe}'`,
    `$installDir = '${installDir}'`,
    'for ($i = 0; $i -lt 60; $i++) {',
    '  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }',
    '  Start-Sleep -Milliseconds 300',
    '}',
    'Start-Sleep -Milliseconds 400',
    '$proc = Start-Process -FilePath $installer -ArgumentList "/S /D=$installDir" -Wait -PassThru',
    'if (-not $proc -or $proc.ExitCode -ne 0) {',
    '  $proc = Start-Process -FilePath $installer -Wait -PassThru',
    '}',
    'Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue',
    'if (Test-Path -LiteralPath $currentExe) {',
    '  Start-Process -FilePath $currentExe',
    '}',
    'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
  ].join('\r\n');
}

export async function downloadAndInstallUpdate(
  url: string,
  onProgress?: (progress: AppUpdateProgress) => void,
): Promise<{ started: boolean; filePath: string }> {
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

  onProgress?.({
    phase: 'downloading',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    message: 'Đang kết nối máy chủ tải bản cập nhật...',
  });

  const response = await fetch(parsed.toString(), {
    headers: { 'User-Agent': `HOKAVH/${app.getVersion()}` },
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`Không tải được tệp cài đặt (HTTP ${response.status}).`);
  }

  const rawName = basename(parsed.pathname) || 'HOKAVH-Update-Installer.exe';
  const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!/\.exe$/i.test(safeName)) {
    await shell.openExternal(parsed.toString());
    return { started: false, filePath: '' };
  }

  const updateDir = join(app.getPath('temp'), 'hokavh-updates');
  await mkdir(updateDir, { recursive: true });
  const partPath = join(updateDir, `${safeName}.part`);
  const destPath = join(updateDir, safeName);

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
        if (now - lastEmitAt >= 120) {
          lastEmitAt = now;
          const percent =
            totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
          onProgress?.({
            phase: 'downloading',
            percent,
            downloadedBytes,
            totalBytes,
            message: 'Đang tải bản cập nhật về máy...',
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

  onProgress?.({
    phase: 'installing',
    percent: 100,
    downloadedBytes,
    totalBytes: totalBytes || downloadedBytes,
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

  setTimeout(() => {
    app.quit();
  }, 450);

  return { started: true, filePath: destPath };
}
