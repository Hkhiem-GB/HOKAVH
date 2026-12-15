import { app, shell } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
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
    const exeAsset =
      assets.find((asset) => /setup.*\.exe$/i.test(asset.name ?? '')) ??
      assets.find((asset) => /\.(exe|msi|zip)$/i.test(asset.name ?? ''));

    return {
      currentVersion,
      latestVersion,
      hasUpdate,
      configured: true,
      releaseName: data.name || `v${latestVersion}`,
      releaseNotes: data.body?.trim() ?? '',
      releaseUrl: data.html_url ?? null,
      downloadUrl: exeAsset?.browser_download_url ?? data.html_url ?? null,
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

export async function downloadAndInstallUpdate(
  url: string,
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

  const response = await fetch(parsed.toString(), {
    headers: { 'User-Agent': `HOKAVH/${app.getVersion()}` },
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`Không tải được tệp cài đặt (HTTP ${response.status}).`);
  }

  const rawName = basename(parsed.pathname) || 'HOKAVH-Update-Setup.exe';
  const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!/\.exe$/i.test(safeName)) {
    await shell.openExternal(parsed.toString());
    return { started: false, filePath: '' };
  }

  const updateDir = join(app.getPath('temp'), 'hokavh-updates');
  await mkdir(updateDir, { recursive: true });
  const destPath = join(updateDir, safeName);

  const bytes = Buffer.from(await response.arrayBuffer());
  await writeFile(destPath, bytes);

  const openError = await shell.openPath(destPath);
  if (openError) {
    throw new Error(`Đã tải tệp về ${destPath} nhưng không mở được trình cài đặt: ${openError}`);
  }

  setTimeout(() => {
    app.quit();
  }, 450);

  return { started: true, filePath: destPath };
}
