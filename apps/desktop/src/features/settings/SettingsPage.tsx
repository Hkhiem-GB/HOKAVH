import { useState } from 'react';
import { Badge, Button, Card, PageHeader, Select } from '../../components/ui';
import { TRANSLATION_STYLES } from '../../data/translation-styles';
import type { AppSettings } from '../../types/workspace';

type SettingsPageProps = {
  settings: AppSettings;
  appVersion: string;
  envSummary: EnvSummary | null;
  updateCheck: AppUpdateCheckResult | null;
  isCheckingUpdates: boolean;
  isDownloadingUpdate: boolean;
  updateProgress: AppUpdateProgress | null;
  updateError: string;
  googleAccount: PublicGoogleAccount | null;
  aiDiscovery: AllAIModelsDiscovery | null;
  authError: string;
  isSigningInGoogle: boolean;
  isCheckingModels: boolean;
  onUpdateSettings: (next: AppSettings) => void;
  onSignInGoogle: () => Promise<void>;
  onSignOutGoogle: () => Promise<void>;
  onSaveGoogleOAuthConfig: (clientId: string, clientSecret: string) => Promise<void>;
  onRefreshAIModels: () => Promise<void>;
  onCheckUpdates: () => Promise<void>;
  onOpenUpdateDownload: (url: string) => Promise<void>;
};

export default function SettingsPage({
  settings,
  appVersion,
  envSummary,
  updateCheck,
  isCheckingUpdates,
  isDownloadingUpdate,
  updateProgress,
  updateError,
  googleAccount,
  aiDiscovery,
  authError,
  isSigningInGoogle,
  isCheckingModels,
  onUpdateSettings,
  onSignInGoogle,
  onSignOutGoogle,
  onSaveGoogleOAuthConfig,
  onRefreshAIModels,
  onCheckUpdates,
  onOpenUpdateDownload,
}: SettingsPageProps) {
  const [savedNotice, setSavedNotice] = useState(false);
  const [pickError, setPickError] = useState('');
  const [pickingField, setPickingField] = useState<'projectsDir' | 'backupsDir' | null>(null);
  const [showOAuthEditor, setShowOAuthEditor] = useState(false);
  const [oauthClientIdInput, setOauthClientIdInput] = useState('');
  const [oauthClientSecretInput, setOauthClientSecretInput] = useState('');
  const [isSavingOAuth, setIsSavingOAuth] = useState(false);
  const [oauthNotice, setOauthNotice] = useState('');

  const needsOAuthSetup = envSummary !== null && !envSummary.hasGoogleClientId;

  const handleSaveOAuth = async () => {
    setIsSavingOAuth(true);
    setOauthNotice('');
    try {
      await onSaveGoogleOAuthConfig(oauthClientIdInput, oauthClientSecretInput);
      setShowOAuthEditor(false);
      setOauthNotice(
        oauthClientIdInput.trim()
          ? 'Đã lưu cấu hình Google OAuth trên máy. Bạn có thể bấm Đăng nhập bằng Google ngay.'
          : 'Đã xóa cấu hình Google OAuth tùy chỉnh.',
      );
    } finally {
      setIsSavingOAuth(false);
    }
  };

  const handleSave = () => {
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2500);
  };

  const handlePickDirectory = async (field: 'projectsDir' | 'backupsDir', title: string) => {
    setPickError('');
    setPickingField(field);

    try {
      const selectedPath = await window.hokavh?.selectDirectory({
        title,
        defaultPath: settings[field],
      });

      if (selectedPath) {
        onUpdateSettings({ ...settings, [field]: selectedPath });
      }
    } catch (cause) {
      setPickError(cause instanceof Error ? cause.message : 'Không thể mở hộp thoại chọn thư mục.');
    } finally {
      setPickingField(null);
    }
  };

  return (
    <div className="workspace-page">
      <PageHeader
        eyebrow="HỆ THỐNG · THIẾT LẬP"
        title="Cài đặt"
        description="Quản lý tài khoản Google, kết nối AI cá nhân (ChatGPT / Gemini AI), cập nhật phiên bản và thiết lập thư mục."
        actions={
          <Button variant="primary" onClick={handleSave}>
            Lưu thiết lập
          </Button>
        }
      />

      {savedNotice && (
        <div className="workspace-notice success">
          Đã lưu các thiết lập mới cho không gian làm việc HOKAVH.
        </div>
      )}

      {pickError && <div className="workspace-notice warning">{pickError}</div>}
      {authError && <div className="workspace-notice warning">{authError}</div>}
      {oauthNotice && <div className="workspace-notice success">{oauthNotice}</div>}
      {updateError && <div className="workspace-notice warning">{updateError}</div>}

      <div className="workspace-grid-2">
        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>Tài khoản Google</h3>
              <p>Đăng nhập tài khoản Google để xác thực người dùng và đồng bộ hồ sơ trên HOKAVH.</p>
            </div>
            <Badge variant={googleAccount?.signedIn ? 'success' : 'default'}>
              {googleAccount?.signedIn ? 'Đã đăng nhập' : 'Chưa đăng nhập'}
            </Badge>
          </div>

          {googleAccount?.signedIn ? (
            <div className="workspace-check-item" style={{ cursor: 'default', alignItems: 'center' }}>
              {googleAccount.picture && (
                <img
                  src={googleAccount.picture}
                  alt={googleAccount.name}
                  style={{ width: 42, height: 42, borderRadius: '50%', objectFit: 'cover' }}
                />
              )}
              <div style={{ flex: 1 }}>
                <strong>{googleAccount.name}</strong>
                <p>{googleAccount.email}</p>
                <p style={{ marginTop: 4 }}>
                  Trạng thái: Đã xác thực tài khoản Google
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => void onSignOutGoogle()}>
                Đăng xuất
              </Button>
            </div>
          ) : (
            <div className="workspace-checklist">
              {needsOAuthSetup && (
                <div className="workspace-notice warning" style={{ marginBottom: 0 }}>
                  Bản phát hành này chưa được nhúng sẵn Google OAuth Client ID. Bạn có thể nhập
                  Client ID (Google Cloud → Desktop app) bên dưới để đăng nhập Google, hoặc dùng
                  trực tiếp Gemini API Key cá nhân ở phần dưới.
                </div>
              )}

              <div className="workspace-actions-row">
                <Button
                  variant="primary"
                  loading={isSigningInGoogle}
                  disabled={needsOAuthSetup}
                  onClick={() => void onSignInGoogle()}
                >
                  {isSigningInGoogle ? 'Đang chờ trình duyệt...' : 'Đăng nhập bằng Google'}
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowOAuthEditor((prev) => !prev)}
                >
                  {showOAuthEditor || needsOAuthSetup
                    ? 'Ẩn cấu hình OAuth'
                    : envSummary?.googleOAuthSource === 'user-config'
                      ? 'Sửa Google OAuth'
                      : 'Cấu hình OAuth riêng'}
                </Button>
              </div>

              {(showOAuthEditor || needsOAuthSetup) && (
                <div className="workspace-form-grid" style={{ marginTop: 8 }}>
                  <div className="workspace-field full">
                    <label htmlFor="settings-google-client-id">
                      Google OAuth Client ID (Desktop app)
                    </label>
                    <input
                      id="settings-google-client-id"
                      className="workspace-input"
                      placeholder="1234567890-xxxx.apps.googleusercontent.com"
                      value={oauthClientIdInput}
                      onChange={(event) => setOauthClientIdInput(event.target.value)}
                    />
                  </div>
                  <div className="workspace-field full">
                    <label htmlFor="settings-google-client-secret">
                      Google OAuth Client Secret (nếu Google Cloud yêu cầu)
                    </label>
                    <input
                      id="settings-google-client-secret"
                      type="password"
                      className="workspace-input"
                      placeholder="GOCSPX-..."
                      value={oauthClientSecretInput}
                      onChange={(event) => setOauthClientSecretInput(event.target.value)}
                    />
                  </div>
                  <div className="workspace-actions-row">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={isSavingOAuth}
                      onClick={() => void handleSaveOAuth()}
                    >
                      Lưu cấu hình Google OAuth
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>

        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>Kiểm tra phiên bản & Cập nhật</h3>
              <p>Theo dõi bản phát hành mới của HOKAVH để cập nhật nhanh chóng.</p>
            </div>
            <Badge variant={updateCheck?.hasUpdate ? 'warning' : 'info'}>v{appVersion}</Badge>
          </div>

          <div className="workspace-checklist">
            <div className="workspace-check-item" style={{ cursor: 'default' }}>
              <div style={{ flex: 1 }}>
                <strong>Phiên bản hiện tại: v{appVersion}</strong>
                {updateCheck ? (
                  <>
                    <p style={{ marginTop: 4 }}>
                      {updateCheck.error
                        ? updateCheck.error
                        : updateCheck.hasUpdate
                          ? `Đã có phiên bản mới v${updateCheck.latestVersion} (${updateCheck.releaseName}).`
                          : updateCheck.configured
                            ? `Bạn đang dùng phiên bản mới nhất (v${updateCheck.latestVersion}).`
                            : updateCheck.releaseNotes}
                    </p>
                    {updateCheck.hasUpdate && updateCheck.releaseNotes && (
                      <p style={{ marginTop: 4 }}>{updateCheck.releaseNotes.slice(0, 180)}</p>
                    )}
                    <p style={{ marginTop: 4, color: 'var(--text-muted)' }}>
                      Kiểm tra lúc: {new Date(updateCheck.checkedAt).toLocaleString('vi-VN')}
                    </p>
                  </>
                ) : (
                  <p>Bấm nút bên dưới để kiểm tra xem ứng dụng đã có bản cập nhật mới chưa.</p>
                )}
              </div>
            </div>

            {(isDownloadingUpdate || updateProgress) && updateProgress && (
              <div className="workspace-check-item" style={{ cursor: 'default', display: 'block' }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    marginBottom: 8,
                  }}
                >
                  <strong>{updateProgress.message}</strong>
                  <span className="workspace-code">
                    {updateProgress.totalBytes > 0
                      ? `${(updateProgress.downloadedBytes / (1024 * 1024)).toFixed(1)} / ${(updateProgress.totalBytes / (1024 * 1024)).toFixed(1)} MB (${updateProgress.percent}%)`
                      : updateProgress.downloadedBytes > 0
                        ? `${(updateProgress.downloadedBytes / (1024 * 1024)).toFixed(1)} MB`
                        : `${updateProgress.percent}%`}
                  </span>
                </div>
                <div
                  style={{
                    width: '100%',
                    height: 8,
                    borderRadius: 999,
                    background: 'rgba(255, 255, 255, 0.08)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${Math.max(4, Math.min(100, updateProgress.percent))}%`,
                      height: '100%',
                      background: 'linear-gradient(90deg, #e5484d, #ff6b6b)',
                      transition: 'width 150ms ease',
                    }}
                  />
                </div>
              </div>
            )}

            <div className="workspace-actions-row">
              <Button
                variant="secondary"
                size="sm"
                loading={isCheckingUpdates}
                disabled={isDownloadingUpdate}
                onClick={() => void onCheckUpdates()}
              >
                {isCheckingUpdates ? 'Đang kiểm tra...' : 'Kiểm tra phiên bản mới'}
              </Button>

              {updateCheck?.hasUpdate && (updateCheck.downloadUrl || updateCheck.releaseUrl) && (
                <Button
                  variant="primary"
                  size="sm"
                  loading={isDownloadingUpdate}
                  onClick={() =>
                    void onOpenUpdateDownload(
                      (updateCheck.downloadUrl || updateCheck.releaseUrl) ?? '',
                    )
                  }
                >
                  {isDownloadingUpdate
                    ? updateProgress?.phase === 'installing'
                      ? 'Đang cài đặt & khởi động lại...'
                      : `Đang tải (${updateProgress?.percent ?? 0}%)...`
                    : `Cập nhật ngay (v${updateCheck.latestVersion})`}
                </Button>
              )}
            </div>
          </div>
        </Card>
      </div>

      <Card>
        <div className="workspace-section-head">
          <div>
            <h3>Model AI khả dụng sau khi đăng nhập</h3>
            <p>
              Chỉ hiển thị các model hiện có và sử dụng được trên tài khoản ChatGPT / Gemini AI của
              bạn.
            </p>
          </div>

          <Button
            variant="secondary"
            size="sm"
            loading={isCheckingModels}
            onClick={() => void onRefreshAIModels()}
          >
            {isCheckingModels ? 'Đang kiểm tra...' : 'Làm mới danh sách Model'}
          </Button>
        </div>

        <div className="workspace-grid-2">
          {(['gemini', 'chatgpt'] as const).map((providerKey) => {
            const info = providerKey === 'gemini' ? aiDiscovery?.gemini : aiDiscovery?.chatgpt;
            const title = providerKey === 'gemini' ? 'Gemini AI (Google)' : 'ChatGPT (OpenAI)';
            const hasModels = Boolean(info && info.models.length > 0);

            return (
              <div key={providerKey} className="workspace-check-item" style={{ cursor: 'default' }}>
                <div style={{ flex: 1 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <strong>{title}</strong>
                    <Badge variant={hasModels ? 'success' : 'default'}>
                      {hasModels ? `${info?.models.length} models khả dụng` : 'Chưa sẵn sàng'}
                    </Badge>
                  </div>

                  {hasModels && info ? (
                    <>
                      <p style={{ marginTop: 6 }}>
                        <strong>Tài khoản / Nguồn:</strong> {info.accountLabel}
                      </p>
                      <p>
                        <strong>Loại tài khoản:</strong> {info.tierLabel}
                      </p>
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 6,
                          marginTop: 10,
                        }}
                      >
                        {info.models.slice(0, 12).map((model) => (
                          <span key={model.id} className="workspace-code">
                            {model.id}
                          </span>
                        ))}
                        {info.models.length > 12 && (
                          <span className="workspace-code">+{info.models.length - 12} khác</span>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <p style={{ marginTop: 6 }}>
                        {providerKey === 'gemini'
                          ? 'Chưa có Gemini API Key. Hãy lấy khóa miễn phí tại Google AI Studio và nhập vào ô API Key Gemini AI bên dưới.'
                          : 'Chưa lấy được model khả dụng. Hãy nhập OpenAI / ChatGPT API Key cá nhân bên dưới để kiểm tra.'}
                      </p>
                      {info?.error && (
                        <p style={{ color: '#ff8589', marginTop: 6 }}>{info.error}</p>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      <div className="workspace-grid-2">
        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>1. Thư mục & An toàn cho game bản quyền</h3>
              <p>Áp dụng khi cài bản Việt hóa vào game từ Steam, Epic hoặc Xbox.</p>
            </div>
          </div>

          <div className="workspace-form-grid">
            <div className="workspace-field full">
              <label>Thư mục lưu dự án Việt hóa</label>
              <div className="workspace-dir-picker">
                <div className="workspace-dir-path" title={settings.projectsDir}>
                  {settings.projectsDir}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={pickingField === 'projectsDir'}
                  disabled={pickingField !== null}
                  onClick={() =>
                    void handlePickDirectory('projectsDir', 'Chọn thư mục lưu dự án Việt hóa')
                  }
                >
                  Chọn thư mục...
                </Button>
              </div>
            </div>

            <div className="workspace-field full">
              <label>Thư mục lưu bản sao lưu tệp gốc</label>
              <div className="workspace-dir-picker">
                <div className="workspace-dir-path" title={settings.backupsDir}>
                  {settings.backupsDir}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={pickingField === 'backupsDir'}
                  disabled={pickingField !== null}
                  onClick={() =>
                    void handlePickDirectory('backupsDir', 'Chọn thư mục lưu bản sao lưu tệp gốc')
                  }
                >
                  Chọn thư mục...
                </Button>
              </div>
            </div>

            <div className="workspace-field full">
              <label className="workspace-check-item">
                <input
                  type="checkbox"
                  checked={settings.autoBackupBeforeInstall}
                  onChange={(event) =>
                    onUpdateSettings({
                      ...settings,
                      autoBackupBeforeInstall: event.target.checked,
                    })
                  }
                />
                <div>
                  <strong>Tự động sao lưu tệp gốc trước khi cài bản Việt hóa</strong>
                  <p>Giúp bạn khôi phục nguyên bản chỉ với một bấm nếu muốn chơi lại bản gốc.</p>
                </div>
              </label>
            </div>

            <div className="workspace-field full">
              <label className="workspace-check-item">
                <input
                  type="checkbox"
                  checked={settings.preferModPatchMode}
                  onChange={(event) =>
                    onUpdateSettings({
                      ...settings,
                      preferModPatchMode: event.target.checked,
                    })
                  }
                />
                <div>
                  <strong>Ưu tiên chế độ cài Mod / Patch tách rời</strong>
                  <p>Hạn chế sửa trực tiếp tệp cốt lõi của game trên Steam, Epic, Xbox.</p>
                </div>
              </label>
            </div>

            <div className="workspace-field full">
              <label className="workspace-check-item">
                <input
                  type="checkbox"
                  checked={settings.warnOnStoreUpdate}
                  onChange={(event) =>
                    onUpdateSettings({
                      ...settings,
                      warnOnStoreUpdate: event.target.checked,
                    })
                  }
                />
                <div>
                  <strong>Nhắc nhở khi game bản quyền có bản cập nhật mới</strong>
                  <p>Tránh tình trạng launcher ghi đè mất bản Việt hóa mà bạn chưa kịp sao lưu.</p>
                </div>
              </label>
            </div>
          </div>
        </Card>

        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>2. Phong cách mặc định & API Key cá nhân</h3>
              <p>API Key chỉ lưu riêng trên thiết bị này để gọi đúng tài khoản AI của bạn.</p>
            </div>
            <Badge variant={settings.aiAssistMode === 'offline-manual' ? 'success' : 'info'}>
              {settings.aiAssistMode === 'offline-manual'
                ? 'Thủ công'
                : settings.aiAssistMode === 'chatgpt'
                  ? 'ChatGPT'
                  : settings.aiAssistMode === 'gemini'
                    ? 'Gemini AI'
                    : 'AI cục bộ'}
            </Badge>
          </div>

          <div className="workspace-form-grid">
            <div className="workspace-field full">
              <label htmlFor="settings-default-profile">Phong cách dịch mặc định khi tạo dự án</label>
              <Select
                id="settings-default-profile"
                value={settings.defaultProfile}
                onChange={(value) => onUpdateSettings({ ...settings, defaultProfile: value })}
                options={TRANSLATION_STYLES.map((style) => ({
                  value: style.name,
                  label: `${style.name} — ${style.badge}`,
                }))}
              />
            </div>

            <div className="workspace-field full">
              <label htmlFor="settings-ai-mode">Chế độ hỗ trợ dịch mặc định</label>
              <Select
                id="settings-ai-mode"
                value={settings.aiAssistMode}
                onChange={(value) =>
                  onUpdateSettings({
                    ...settings,
                    aiAssistMode: value as AppSettings['aiAssistMode'],
                  })
                }
                options={[
                  {
                    value: 'offline-manual',
                    label: 'Dịch thủ công ngoại tuyến',
                    description: 'Tự dịch & dùng Bảng thuật ngữ',
                  },
                  { value: 'chatgpt', label: 'ChatGPT (OpenAI)' },
                  { value: 'gemini', label: 'Gemini AI (Google)' },
                  {
                    value: 'local-llm',
                    label: 'AI chạy cục bộ trên máy',
                    description: 'Ollama / LM Studio',
                  },
                ]}
              />
            </div>

            <div className="workspace-field full">
              <label htmlFor="settings-chatgpt-key">API Key ChatGPT (OpenAI)</label>
              <input
                id="settings-chatgpt-key"
                type="password"
                className="workspace-input"
                placeholder="sk-... (nhập API Key OpenAI của bạn)"
                value={settings.chatgptApiKey}
                onChange={(event) =>
                  onUpdateSettings({ ...settings, chatgptApiKey: event.target.value })
                }
              />
            </div>

            <div className="workspace-field full">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <label htmlFor="settings-gemini-key">API Key Gemini AI (Google AI Studio)</label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void onOpenUpdateDownload('https://aistudio.google.com/apikey')}
                >
                  Lấy API Key miễn phí →
                </Button>
              </div>
              <input
                id="settings-gemini-key"
                type="password"
                className="workspace-input"
                placeholder="AIza... (lấy miễn phí tại Google AI Studio)"
                value={settings.geminiApiKey}
                onChange={(event) =>
                  onUpdateSettings({ ...settings, geminiApiKey: event.target.value })
                }
              />
            </div>

            {settings.aiAssistMode === 'local-llm' && (
              <div className="workspace-field full">
                <label htmlFor="settings-ai-endpoint">Địa chỉ & tên mô hình cục bộ</label>
                <input
                  id="settings-ai-endpoint"
                  className="workspace-input"
                  placeholder="Ví dụ: http://localhost:11434 · qwen2.5:14b"
                  value={settings.aiEndpointOrModel}
                  onChange={(event) =>
                    onUpdateSettings({ ...settings, aiEndpointOrModel: event.target.value })
                  }
                />
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
