import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Badge, Select } from '../../../components/ui';
import { AI_PROVIDERS, TRANSLATION_STYLES } from '../../../data/translation-styles';
import type {
  AIProvider,
  Game,
  LocalizationProject,
  TranslationMode,
} from '../../../types/workspace';

type CreateProjectDialogProps = {
  open: boolean;
  games: Game[];
  initialGameId?: string;
  editingProject?: LocalizationProject | null;
  defaultProfile?: string;
  aiDiscovery?: AllAIModelsDiscovery | null;
  googleAccount?: PublicGoogleAccount | null;
  onRefreshAIModels?: () => Promise<void>;
  onSignInGoogle?: () => Promise<void>;
  onOpenSettings?: () => void;
  onClose: () => void;
  onCreate: (project: Omit<LocalizationProject, 'id' | 'createdAt' | 'updatedAt'>) => void;
  onSaveEdit?: (
    projectId: string,
    updates: Partial<
      Pick<
        LocalizationProject,
        | 'name'
        | 'sourceLanguage'
        | 'targetLanguage'
        | 'profile'
        | 'customStyleNote'
        | 'translationMode'
        | 'aiProvider'
        | 'aiModel'
      >
    >,
  ) => void;
};

type FormData = {
  gameId: string;
  name: string;
  sourceLanguage: string;
  targetLanguage: string;
  profile: string;
  customStyleNote: string;
  translationMode: TranslationMode;
  aiProvider: AIProvider;
  aiModel: string;
};

export default function CreateProjectDialog({
  open,
  games,
  initialGameId = '',
  editingProject = null,
  defaultProfile = 'Tự nhiên',
  aiDiscovery = null,
  googleAccount = null,
  onRefreshAIModels,
  onSignInGoogle,
  onOpenSettings,
  onClose,
  onCreate,
  onSaveEdit,
}: CreateProjectDialogProps) {
  if (!open && !editingProject) return null;

  return (
    <CreateProjectDialogContent
      games={games}
      initialGameId={initialGameId}
      editingProject={editingProject}
      defaultProfile={defaultProfile}
      aiDiscovery={aiDiscovery}
      googleAccount={googleAccount}
      onRefreshAIModels={onRefreshAIModels}
      onSignInGoogle={onSignInGoogle}
      onOpenSettings={onOpenSettings}
      onClose={onClose}
      onCreate={onCreate}
      onSaveEdit={onSaveEdit}
    />
  );
}

function CreateProjectDialogContent({
  games,
  initialGameId,
  editingProject,
  defaultProfile,
  aiDiscovery,
  googleAccount,
  onRefreshAIModels,
  onSignInGoogle,
  onOpenSettings,
  onClose,
  onCreate,
  onSaveEdit,
}: Omit<CreateProjectDialogProps, 'open'>) {
  const isEditing = Boolean(editingProject);
  const preselectedGame = games.find((game) => game.id === initialGameId);
  const validDefaultProfile =
    defaultProfile && TRANSLATION_STYLES.some((s) => s.name === defaultProfile)
      ? defaultProfile
      : 'Tự nhiên';

  const getAvailableModels = (providerId: AIProvider): AIModelInfo[] => {
    const liveModels =
      providerId === 'chatgpt' ? aiDiscovery?.chatgpt.models : aiDiscovery?.gemini.models;
    return liveModels ?? [];
  };

  const initialProvider: AIProvider = editingProject?.aiProvider ?? 'gemini';
  const initialModels = getAvailableModels(initialProvider);

  const [form, setForm] = useState<FormData>(() => ({
    gameId: editingProject ? editingProject.game.id : preselectedGame ? preselectedGame.id : '',
    name: editingProject
      ? editingProject.name
      : preselectedGame
        ? `Việt hóa ${preselectedGame.name}`
        : '',
    sourceLanguage: editingProject?.sourceLanguage ?? 'Tiếng Anh',
    targetLanguage: editingProject?.targetLanguage ?? 'Tiếng Việt',
    profile: editingProject?.profile ?? validDefaultProfile,
    customStyleNote: editingProject?.customStyleNote ?? '',
    translationMode: editingProject?.translationMode ?? (initialModels.length > 0 ? 'ai' : 'manual'),
    aiProvider: initialProvider,
    aiModel: editingProject?.aiModel ?? initialModels[0]?.id ?? '',
  }));
  const [error, setError] = useState('');
  const [isRefreshingModels, setIsRefreshingModels] = useState(false);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const selectedGame =
    games.find((game) => game.id === form.gameId) ?? editingProject?.game ?? undefined;
  const selectedStyle = TRANSLATION_STYLES.find((style) => style.name === form.profile);
  const selectedProvider = AI_PROVIDERS.find((provider) => provider.id === form.aiProvider);
  const activeDiscovery =
    form.aiProvider === 'chatgpt' ? aiDiscovery?.chatgpt : aiDiscovery?.gemini;
  const availableModels = getAvailableModels(form.aiProvider);
  const hasLiveModels = Boolean(activeDiscovery && activeDiscovery.models.length > 0);

  const updateField = <K extends keyof FormData>(key: K, value: FormData[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setError('');
  };

  const handleProviderChange = (providerId: AIProvider) => {
    const nextModels = getAvailableModels(providerId);
    setForm((current) => ({
      ...current,
      aiProvider: providerId,
      aiModel: nextModels[0]?.id ?? '',
    }));
    setError('');
  };

  const handleRefresh = async () => {
    if (!onRefreshAIModels) return;
    setIsRefreshingModels(true);
    try {
      await onRefreshAIModels();
    } finally {
      setIsRefreshingModels(false);
    }
  };

  const handleGameChange = (gameId: string) => {
    const nextGame = games.find((game) => game.id === gameId);
    const currentGame = games.find((game) => game.id === form.gameId);

    setForm((current) => {
      const currentDefaultName = currentGame ? `Việt hóa ${currentGame.name}` : '';

      const shouldUpdateName = !current.name.trim() || current.name === currentDefaultName;

      return {
        ...current,
        gameId,
        name: shouldUpdateName && nextGame ? `Việt hóa ${nextGame.name}` : current.name,
      };
    });

    setError('');
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!selectedGame) {
      setError('Vui lòng chọn một game trong thư viện.');
      return;
    }

    const name = form.name.trim();

    if (!name) {
      setError('Vui lòng nhập tên dự án.');
      return;
    }

    if (form.translationMode === 'ai' && availableModels.length === 0) {
      setError(
        `Chưa có model khả dụng cho ${selectedProvider?.name ?? 'AI đã chọn'}. Hãy đăng nhập / nhập API Key trong Cài đặt hoặc chọn Dịch thủ công.`,
      );
      return;
    }

    const chosenModel =
      availableModels.some((m) => m.id === form.aiModel)
        ? form.aiModel
        : (availableModels[0]?.id ?? '');

    if (isEditing && editingProject && onSaveEdit) {
      onSaveEdit(editingProject.id, {
        name,
        sourceLanguage: form.sourceLanguage,
        targetLanguage: form.targetLanguage,
        profile: form.profile,
        customStyleNote: form.customStyleNote.trim() || undefined,
        translationMode: form.translationMode,
        aiProvider: form.translationMode === 'ai' ? form.aiProvider : undefined,
        aiModel: form.translationMode === 'ai' ? chosenModel : undefined,
      });
      onClose();
      return;
    }

    onCreate({
      name,
      game: selectedGame,
      sourceLanguage: form.sourceLanguage,
      targetLanguage: form.targetLanguage,
      profile: form.profile,
      customStyleNote: form.customStyleNote.trim() || undefined,
      translationMode: form.translationMode,
      aiProvider: form.translationMode === 'ai' ? form.aiProvider : undefined,
      aiModel: form.translationMode === 'ai' ? chosenModel : undefined,
      status: 'not-started',
      translatedLines: 0,
      totalLines: 0,
    });
  };

  return (
    <div
      className="create-project-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="create-project-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-project-title"
      >
        <div className="create-project-header">
          <div>
            <h2 id="create-project-title">
              {isEditing ? 'Chỉnh sửa dự án Việt hóa' : 'Tạo dự án Việt hóa'}
            </h2>
            <p>
              {isEditing
                ? 'Cập nhật tên dự án, phong cách ngôn ngữ hoặc AI sử dụng để dịch.'
                : 'Chọn game, phong cách và phương thức dịch. Dự án mới mặc định ở trạng thái Chưa Việt hóa và sẵn sàng bấm Bắt đầu.'}
            </p>
          </div>

          <button
            type="button"
            className="create-project-close"
            onClick={onClose}
            aria-label="Đóng hộp thoại"
          >
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="create-project-body">
            <div className="create-project-fields">
              <label className="create-project-field full">
                <span>
                  Tên dự án <b>*</b>
                </span>
                <input
                  value={form.name}
                  onChange={(event) => updateField('name', event.target.value)}
                  placeholder="Ví dụ: Việt hóa Hollow Knight"
                  maxLength={120}
                  required
                />
              </label>

              <div className="create-project-field full">
                <label htmlFor="project-game">
                  Chọn game <b>*</b>
                </label>

                {games.length > 0 ? (
                  <>
                    <Select
                      id="project-game"
                      placeholder="Chọn game trong thư viện..."
                      value={form.gameId}
                      disabled={isEditing}
                      onChange={handleGameChange}
                      options={games.map((game) => ({
                        value: game.id,
                        label: `${game.name} · ${game.engine}`,
                        description: game.platform ?? 'Bản rời (DRM-Free)',
                      }))}
                    />

                    {selectedGame && (
                      <div className="create-project-selected-game">
                        {selectedGame.imageDataUrl ? (
                          <img
                            className="selected-game-thumb"
                            src={selectedGame.imageDataUrl}
                            alt={selectedGame.name}
                          />
                        ) : (
                          <div className="selected-game-icon" aria-hidden="true">
                            <svg
                              width="20"
                              height="20"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <rect x="3" y="4" width="18" height="16" rx="3" />
                              <circle cx="8.5" cy="9.5" r="1.5" />
                              <path d="m21 16-4.8-4.8a1.5 1.5 0 0 0-2.1 0L7 18" />
                            </svg>
                          </div>
                        )}

                        <div className="selected-game-info">
                          <strong>{selectedGame.name}</strong>
                          <span>
                            {selectedGame.engine} · {selectedGame.platform ?? 'Bản rời'} ·{' '}
                            {selectedGame.version}
                          </span>
                        </div>

                        <Badge variant="success">Đã chọn</Badge>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="create-project-no-games">
                    <span>▣</span>
                    <div>
                      <strong>Thư viện game đang trống</strong>
                      <p>Hãy thêm ít nhất một game vào Thư viện game trước khi tạo dự án.</p>
                    </div>
                  </div>
                )}
              </div>

              <div className="create-project-field">
                <span>Ngôn ngữ nguồn</span>
                <Select
                  ariaLabel="Ngôn ngữ nguồn"
                  value={form.sourceLanguage}
                  onChange={(value) => updateField('sourceLanguage', value)}
                  options={[
                    { value: 'Tiếng Anh', label: 'Tiếng Anh' },
                    { value: 'Tiếng Nhật', label: 'Tiếng Nhật' },
                    { value: 'Tiếng Trung', label: 'Tiếng Trung' },
                    { value: 'Tiếng Hàn', label: 'Tiếng Hàn' },
                    { value: 'Tiếng Pháp', label: 'Tiếng Pháp' },
                    { value: 'Tiếng Đức', label: 'Tiếng Đức' },
                    { value: 'Ngôn ngữ khác', label: 'Ngôn ngữ khác' },
                  ]}
                />
              </div>

              <div className="create-project-field">
                <span>Ngôn ngữ đích</span>
                <Select
                  ariaLabel="Ngôn ngữ đích"
                  value={form.targetLanguage}
                  onChange={(value) => updateField('targetLanguage', value)}
                  options={[
                    { value: 'Tiếng Việt', label: 'Tiếng Việt' },
                    { value: 'Tiếng Anh', label: 'Tiếng Anh' },
                    { value: 'Tiếng Nhật', label: 'Tiếng Nhật' },
                    { value: 'Tiếng Trung', label: 'Tiếng Trung' },
                    { value: 'Tiếng Hàn', label: 'Tiếng Hàn' },
                  ]}
                />
              </div>

              <div className="create-project-field full">
                <span>Phong cách dịch (Hồ sơ dịch thuật)</span>
                <Select
                  ariaLabel="Phong cách dịch"
                  value={form.profile}
                  onChange={(value) => updateField('profile', value)}
                  options={TRANSLATION_STYLES.map((style) => ({
                    value: style.name,
                    label: `${style.name} — ${style.badge}`,
                  }))}
                />
                <small>
                  {selectedStyle
                    ? `${selectedStyle.summary} Ví dụ: ${selectedStyle.toneExample}`
                    : 'Hồ sơ quyết định phong cách và quy tắc ngôn ngữ của bản dịch.'}
                </small>
              </div>

              {(form.profile === 'Tùy chỉnh' || form.customStyleNote.trim().length > 0) && (
                <label className="create-project-field full">
                  <span>Ghi chú phong cách & cách xưng hô riêng</span>
                  <textarea
                    value={form.customStyleNote}
                    onChange={(event) => updateField('customStyleNote', event.target.value)}
                    placeholder="Ví dụ: Nhân vật chính xưng 'tôi' với người lạ, 'cậu - tớ' với bạn bè; giữ nguyên tên kỹ năng tiếng Anh..."
                  />
                </label>
              )}

              <div className="create-project-field full">
                <span>Phương thức dịch</span>
                <div className="create-project-choice-grid">
                  <button
                    type="button"
                    className={`create-project-choice-card ${form.translationMode === 'manual' ? 'active' : ''}`}
                    onClick={() => updateField('translationMode', 'manual')}
                  >
                    <div className="create-project-choice-top">
                      <strong>Dịch thủ công</strong>
                      <Badge variant={form.translationMode === 'manual' ? 'success' : 'default'}>
                        Tự biên tập
                      </Badge>
                    </div>
                    <p>Bạn tự dịch từng câu trong Trình biên tập, kết hợp gợi ý từ Bảng thuật ngữ.</p>
                  </button>

                  <button
                    type="button"
                    className={`create-project-choice-card ${form.translationMode === 'ai' ? 'active' : ''}`}
                    onClick={() => updateField('translationMode', 'ai')}
                  >
                    <div className="create-project-choice-top">
                      <strong>Dịch bằng AI</strong>
                      <Badge variant={form.translationMode === 'ai' ? 'accent' : 'default'}>
                        ChatGPT / Gemini AI
                      </Badge>
                    </div>
                    <p>
                      Dùng AI dịch theo đúng phong cách & Bảng thuật ngữ, sau đó bạn có thể sửa lại.
                    </p>
                  </button>
                </div>
              </div>

              {form.translationMode === 'ai' && (
                <div className="create-project-field full">
                  <div className="create-project-ai-panel">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap',
                      }}
                    >
                      <span>Chọn AI dùng cho dự án này</span>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {!googleAccount?.signedIn && onSignInGoogle && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => void onSignInGoogle()}
                          >
                            Đăng nhập Google
                          </Button>
                        )}
                        {onRefreshAIModels && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            loading={isRefreshingModels}
                            onClick={() => void handleRefresh()}
                          >
                            Làm mới models
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="create-project-choice-grid">
                      {AI_PROVIDERS.map((provider) => {
                        const discovery =
                          provider.id === 'chatgpt'
                            ? aiDiscovery?.chatgpt
                            : aiDiscovery?.gemini;
                        const liveCount = discovery?.models.length ?? 0;

                        return (
                          <button
                            key={provider.id}
                            type="button"
                            className={`create-project-choice-card ${form.aiProvider === provider.id ? 'active' : ''}`}
                            onClick={() => handleProviderChange(provider.id)}
                          >
                            <div className="create-project-choice-top">
                              <strong>{provider.name}</strong>
                              <Badge variant={liveCount > 0 ? 'success' : 'default'}>
                                {liveCount > 0 ? `${liveCount} models khả dụng` : 'Chưa có model'}
                              </Badge>
                            </div>
                            <p>
                              {discovery
                                ? `${discovery.accountLabel} · ${discovery.tierLabel}`
                                : provider.description}
                            </p>
                          </button>
                        );
                      })}
                    </div>

                    {selectedProvider && (
                      <div className="create-project-field" style={{ marginTop: 4 }}>
                        <span>
                          Mô hình khả dụng ({selectedProvider.name})
                        </span>

                        {hasLiveModels ? (
                          <Select
                            ariaLabel="Chọn mô hình AI"
                            value={
                              availableModels.some((m) => m.id === form.aiModel)
                                ? form.aiModel
                                : (availableModels[0]?.id ?? '')
                            }
                            onChange={(value) => updateField('aiModel', value)}
                            options={availableModels.map((model) => ({
                              value: model.id,
                              label: model.displayName,
                            }))}
                          />
                        ) : (
                          <div className="workspace-notice warning" style={{ marginTop: 4 }}>
                            <div>
                              {form.aiProvider === 'gemini'
                                ? 'Chưa có model Gemini khả dụng. Hãy đăng nhập Google (cấp quyền Gemini API) hoặc nhập Gemini API Key cá nhân trong Cài đặt.'
                                : 'Chưa có model ChatGPT khả dụng. Hãy nhập API Key ChatGPT cá nhân trong Cài đặt rồi bấm Làm mới models.'}
                            </div>
                            {activeDiscovery?.error && (
                              <div style={{ marginTop: 6, color: '#ff8589' }}>
                                {activeDiscovery.error}
                              </div>
                            )}
                            {onOpenSettings && (
                              <div style={{ marginTop: 8 }}>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => {
                                    onClose();
                                    onOpenSettings();
                                  }}
                                >
                                  Mở Cài đặt để kết nối
                                </Button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {error && (
              <div className="create-project-error" role="alert">
                {error}
              </div>
            )}
          </div>

          <div className="create-project-footer">
            <Button type="button" variant="ghost" onClick={onClose}>
              Hủy
            </Button>
            <Button
              type="submit"
              disabled={
                (!isEditing && games.length === 0) ||
                (form.translationMode === 'ai' && availableModels.length === 0)
              }
            >
              {isEditing ? 'Lưu thay đổi' : 'Tạo dự án'}
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
