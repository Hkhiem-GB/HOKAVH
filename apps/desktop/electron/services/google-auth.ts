import { app, shell } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import {
  deleteGoogleAuthSession,
  getDatabaseStatus,
  loadGoogleAuthSession,
  saveGoogleAuthSession,
} from '@hokavh/database';
import type { AuthSessionDocument } from '@hokavh/database';
import { getEnvConfig } from './env';

export type PublicGoogleAccount = {
  signedIn: boolean;
  email: string;
  name: string;
  picture?: string;
  scopes: string[];
  hasGeminiScope: boolean;
};

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GEMINI_SCOPE = 'https://www.googleapis.com/auth/generative-language';
const REQUESTED_SCOPES = ['openid', 'email', 'profile', GEMINI_SCOPE];

function getLocalSessionPath(): string {
  return join(app.getPath('userData'), 'google-auth-session.json');
}

function toBase64Url(input: Buffer): string {
  return input.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function readStoredSession(): Promise<AuthSessionDocument | null> {
  if (getDatabaseStatus().connected) {
    try {
      const fromDb = await loadGoogleAuthSession();
      if (fromDb) return fromDb;
    } catch {
      // Fallback sang file cục bộ nếu DB chưa sẵn sàng
    }
  }

  const localPath = getLocalSessionPath();
  if (!existsSync(localPath)) return null;

  try {
    const raw = await readFile(localPath, 'utf8');
    return JSON.parse(raw) as AuthSessionDocument;
  } catch {
    return null;
  }
}

async function persistSession(session: AuthSessionDocument): Promise<void> {
  try {
    await writeFile(getLocalSessionPath(), JSON.stringify(session, null, 2), 'utf8');
  } catch {
    // Bỏ qua lỗi ghi file phụ
  }

  if (getDatabaseStatus().connected) {
    try {
      await saveGoogleAuthSession(session);
    } catch {
      // Đã có bản sao cục bộ
    }
  }
}

function toPublicAccount(session: AuthSessionDocument | null): PublicGoogleAccount {
  if (!session) {
    return {
      signedIn: false,
      email: '',
      name: '',
      scopes: [],
      hasGeminiScope: false,
    };
  }

  return {
    signedIn: true,
    email: session.email,
    name: session.name,
    picture: session.picture,
    scopes: session.scopes,
    hasGeminiScope: session.scopes.some(
      (scope) =>
        scope === 'https://www.googleapis.com/auth/generative-language' ||
        scope.includes('cloud-platform'),
    ),
  };
}

async function refreshAccessTokenIfNeeded(
  session: AuthSessionDocument,
): Promise<AuthSessionDocument> {
  if (Date.now() < session.expiresAt - 60_000) {
    return session;
  }

  if (!session.refreshToken) {
    return session;
  }

  const env = getEnvConfig();
  if (!env.googleClientId) {
    return session;
  }

  const body = new URLSearchParams({
    client_id: env.googleClientId,
    grant_type: 'refresh_token',
    refresh_token: session.refreshToken,
  });

  if (env.googleClientSecret) {
    body.set('client_secret', env.googleClientSecret);
  }

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });

  if (!response.ok) {
    return session;
  }

  const tokenData = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
    scope?: string;
  };

  if (!tokenData.access_token) {
    return session;
  }

  const updated: AuthSessionDocument = {
    ...session,
    accessToken: tokenData.access_token,
    expiresAt: Date.now() + (tokenData.expires_in ?? 3600) * 1000,
    scopes: tokenData.scope ? tokenData.scope.split(' ') : session.scopes,
    updatedAt: new Date().toISOString(),
  };

  await persistSession(updated);
  return updated;
}

export async function getValidGoogleAccessToken(): Promise<string | null> {
  const session = await readStoredSession();
  if (!session) return null;

  const fresh = await refreshAccessTokenIfNeeded(session);
  if (Date.now() >= fresh.expiresAt && !fresh.refreshToken) {
    return null;
  }
  return fresh.accessToken;
}

export async function getGoogleAccountStatus(): Promise<PublicGoogleAccount> {
  const session = await readStoredSession();
  if (!session) return toPublicAccount(null);
  const fresh = await refreshAccessTokenIfNeeded(session);
  return toPublicAccount(fresh);
}

export async function signInWithGoogle(): Promise<PublicGoogleAccount> {
  const env = getEnvConfig();
  if (!env.googleClientId) {
    throw new Error(
      'Chưa cấu hình Google OAuth Client ID. Hãy nhập Client ID của Google Cloud (Desktop app) ngay trong mục Cài đặt -> Tài khoản Google hoặc trong file .env rồi thử lại.',
    );
  }

  const codeVerifier = toBase64Url(randomBytes(32));
  const codeChallenge = toBase64Url(createHash('sha256').update(codeVerifier).digest());
  const state = toBase64Url(randomBytes(16));

  const authCode = await new Promise<string>((resolveCode, rejectCode) => {
    const server = createServer((req, res) => {
      if (!req.url) {
        res.writeHead(400);
        res.end('Yeu cau khong hop le.');
        return;
      }

      const requestUrl = new URL(req.url, 'http://127.0.0.1');
      if (requestUrl.pathname !== '/callback') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const errorParam = requestUrl.searchParams.get('error');
      const returnedState = requestUrl.searchParams.get('state');
      const code = requestUrl.searchParams.get('code');

      if (errorParam) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<html><body style="font-family:sans-serif;background:#111318;color:#f3f4f6;padding:32px"><h2>Đăng nhập đã bị hủy</h2><p>Bạn có thể đóng tab này và quay lại HOKAVH.</p></body></html>',
        );
        cleanup();
        rejectCode(new Error(`Google OAuth trả về lỗi: ${errorParam}`));
        return;
      }

      if (!code || returnedState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<html><body style="font-family:sans-serif;background:#111318;color:#f3f4f6;padding:32px"><h2>Xác thực không hợp lệ</h2></body></html>',
        );
        cleanup();
        rejectCode(new Error('Mã xác thực Google OAuth không khớp trạng thái bảo mật.'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<html><body style="font-family:sans-serif;background:#111318;color:#f3f4f6;padding:32px"><h2>Đăng nhập HOKAVH thành công!</h2><p>Bạn có thể đóng cửa sổ trình duyệt này và quay lại ứng dụng.</p></body></html>',
      );
      cleanup();
      resolveCode(code);
    });

    const timeout = setTimeout(() => {
      cleanup();
      rejectCode(new Error('Hết thời gian chờ đăng nhập Google (3 phút).'));
    }, 180_000);

    const cleanup = () => {
      clearTimeout(timeout);
      server.close();
    };

    server.on('error', (err) => {
      cleanup();
      rejectCode(err);
    });

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        cleanup();
        rejectCode(new Error('Không khởi tạo được cổng loopback cho Google OAuth.'));
        return;
      }

      const redirectUri = `http://127.0.0.1:${address.port}/callback`;
      const authUrl = new URL(GOOGLE_AUTH_URL);
      authUrl.searchParams.set('client_id', env.googleClientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', REQUESTED_SCOPES.join(' '));
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('access_type', 'offline');
      authUrl.searchParams.set('prompt', 'consent');

      // Lưu redirectUri vào biến closure qua server metadata
      (server as unknown as { __redirectUri?: string }).__redirectUri = redirectUri;
      void shell.openExternal(authUrl.toString());
    });

    // Helper đọc lại redirectUri khi exchange token
    server.on('listening', () => {
      const address = server.address();
      if (address && typeof address !== 'string') {
        lastRedirectUri = `http://127.0.0.1:${address.port}/callback`;
      }
    });
  });

  const tokenBody = new URLSearchParams({
    client_id: env.googleClientId,
    code: authCode,
    code_verifier: codeVerifier,
    redirect_uri: lastRedirectUri,
    grant_type: 'authorization_code',
  });

  if (env.googleClientSecret) {
    tokenBody.set('client_secret', env.googleClientSecret);
  }

  const tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenBody,
  });

  if (!tokenResponse.ok) {
    const errText = await tokenResponse.text();
    throw new Error(`Không đổi được Google token (${tokenResponse.status}): ${errText}`);
  }

  const tokenData = (await tokenResponse.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };

  const userInfoResponse = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });

  if (!userInfoResponse.ok) {
    throw new Error('Không lấy được thông tin tài khoản Google.');
  }

  const userInfo = (await userInfoResponse.json()) as {
    email?: string;
    name?: string;
    picture?: string;
  };

  const session: AuthSessionDocument = {
    provider: 'google',
    email: userInfo.email ?? '',
    name: userInfo.name ?? userInfo.email ?? 'Người dùng Google',
    picture: userInfo.picture,
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresAt: Date.now() + (tokenData.expires_in ?? 3600) * 1000,
    scopes: tokenData.scope ? tokenData.scope.split(' ') : REQUESTED_SCOPES,
    updatedAt: new Date().toISOString(),
  };

  await persistSession(session);
  return toPublicAccount(session);
}

let lastRedirectUri = '';

export async function signOutGoogle(): Promise<void> {
  const localPath = getLocalSessionPath();
  if (existsSync(localPath)) {
    await rm(localPath, { force: true });
  }

  if (getDatabaseStatus().connected) {
    try {
      await deleteGoogleAuthSession();
    } catch {
      // Bỏ qua nếu DB không khả dụng
    }
  }
}
