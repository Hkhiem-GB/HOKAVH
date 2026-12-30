import { useMemo, useRef, useState } from 'react';
import { Badge, Button, Card, PageHeader, Select } from '../../components/ui';
import { ProjectBanner } from '../../components/ui/ProjectBanner';
import { AI_PROVIDERS, TRANSLATION_STYLES } from '../../data/translation-styles';
import { resolveVietnameseLanguageName } from '../../utils/language-names';
import {
  buildNeighborContextMap,
  buildSampleEntriesForBrief,
  buildTranslationPlan,
  chunkTranslationEntries,
} from '../../utils/translation-memory';
import { validateTranslationEntry } from '../../utils/translation-validator';
import type {
  AIProvider,
  AppSettings,
  GameLocalizationBrief,
  GlossaryTerm,
  LocalizationProject,
  TranslationEntry,
  TranslationLineStatus,
  TranslationMode,
} from '../../types/workspace';

type TranslationEditorPageProps = {
  projects: LocalizationProject[];
  activeProjectId: string;
  entries: TranslationEntry[];
  glossaryTerms: GlossaryTerm[];
  settings: AppSettings;
  aiDiscovery: AllAIModelsDiscovery | null;
  onSelectProject: (id: string) => void;
  onChangeProjectProfile: (projectId: string, profile: string) => void;
  onChangeTranslationMethod: (
    projectId: string,
    translationMode: TranslationMode,
    aiProvider?: AIProvider,
    aiModel?: string,
  ) => void;
  onUpdateEntry: (entryId: string, target: string, status: TranslationLineStatus) => void;
  onApplyBatchTranslations: (results: Array<{ id: string; target: string }>) => void;
  onUpdateProjectBrief?: (projectId: string, brief: GameLocalizationBrief) => void;
  onAddSampleEntries: (projectId: string) => void;
  onGoToProjects: () => void;
  onGoToExtraction: () => void;
};

type EditorFilter = 'all' | TranslationLineStatus | 'same-as-source';

const statusLabel: Record<
  TranslationLineStatus,
  { label: string; variant: 'default' | 'success' | 'warning' | 'info' }
> = {
  untranslated: { label: 'Chưa dịch', variant: 'default' },
  translated: { label: 'Đã dịch', variant: 'success' },
  'needs-review': { label: 'Cần xem lại', variant: 'warning' },
  skipped: { label: 'Đã bỏ qua', variant: 'info' },
};

export default function TranslationEditorPage({
  projects,
  activeProjectId,
  entries,
  glossaryTerms,
  settings,
  aiDiscovery,
  onSelectProject,
  onChangeProjectProfile,
  onChangeTranslationMethod,
  onUpdateEntry,
  onApplyBatchTranslations,
  onUpdateProjectBrief,
  onAddSampleEntries,
  onGoToProjects,
  onGoToExtraction,
}: TranslationEditorPageProps) {
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? projects[0];
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<EditorFilter>('all');
  const [page, setPage] = useState(1);
  const [showStylePicker, setShowStylePicker] = useState(false);
  const [isTranslatingBatch, setIsTranslatingBatch] = useState(false);
  const [isTranslatingAll, setIsTranslatingAll] = useState(false);
  const [autoProgress, setAutoProgress] = useState<{ done: number; total: number } | null>(null);
  const [translatingEntryId, setTranslatingEntryId] = useState<string | null>(null);
  const [aiMessage, setAiMessage] = useState('');
  const [aiError, setAiError] = useState('');
  const cancelAutoRef = useRef(false);

  const PAGE_SIZE = 100;

  const projectEntries = useMemo(
    () => (activeProject ? entries.filter((item) => item.projectId === activeProject.id) : []),
    [entries, activeProject],
  );

  const sameAsSourceEntries = useMemo(
    () =>
      projectEntries.filter(
        (item) =>
          item.status === 'translated' &&
          item.target.trim().length > 0 &&
          item.target.trim().toLowerCase() === item.source.trim().toLowerCase() &&
          /[A-Za-z\u00C0-\u1EF9\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(
            item.source,
          ),
      ),
    [projectEntries],
  );

  const fixableLanguageEntries = useMemo(() => {
    const out: Array<{ id: string; source: string; target: string }> = [];
    for (const item of projectEntries) {
      if (item.status === 'skipped') continue;
      if (item.target.trim().toLowerCase() === 'tiếng việt') continue;
      const viName = resolveVietnameseLanguageName(item.source, item.context, item.file);
      if (
        viName &&
        (item.status === 'untranslated' ||
          !item.target.trim() ||
          item.target.trim().toLowerCase() === item.source.trim().toLowerCase())
      ) {
        out.push({ id: item.id, source: item.source, target: viName });
      }
    }
    return out;
  }, [projectEntries]);

  const filteredEntries = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return projectEntries.filter((entry) => {
      const matchesStatus =
        filter === 'all'
          ? true
          : filter === 'same-as-source'
            ? entry.status === 'translated' &&
              entry.target.trim().length > 0 &&
              entry.target.trim().toLowerCase() === entry.source.trim().toLowerCase()
            : entry.status === filter;
      const matchesKeyword =
        !keyword ||
        entry.source.toLowerCase().includes(keyword) ||
        entry.target.toLowerCase().includes(keyword) ||
        entry.context.toLowerCase().includes(keyword) ||
        entry.file.toLowerCase().includes(keyword);
      return matchesStatus && matchesKeyword;
    });
  }, [projectEntries, filter, search]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedEntries = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredEntries.slice(start, start + PAGE_SIZE);
  }, [filteredEntries, safePage]);

  const translatedCount = projectEntries.filter((item) => item.status === 'translated').length;
  const skippedCount = projectEntries.filter((item) => item.status === 'skipped').length;
  const untranslatedEntries = projectEntries.filter((item) => item.status === 'untranslated');
  const reviewCount = projectEntries.filter((item) => item.status === 'needs-review').length;
  const progress =
    projectEntries.length > 0
      ? Math.round(((translatedCount + skippedCount) / projectEntries.length) * 100)
      : 0;

  const activeStyle = TRANSLATION_STYLES.find((style) => style.name === activeProject?.profile);
  const activeProviderId: AIProvider = activeProject?.aiProvider ?? 'gemini';
  const currentAiProvider = AI_PROVIDERS.find((p) => p.id === activeProviderId);
  const liveModels =
    activeProviderId === 'chatgpt'
      ? (aiDiscovery?.chatgpt.models ?? [])
      : (aiDiscovery?.gemini.models ?? []);

  const resolvedModel =
    liveModels.length > 0
      ? activeProject?.aiModel && liveModels.some((m) => m.id === activeProject.aiModel)
        ? activeProject.aiModel
        : liveModels[0].id
      : (activeProject?.aiModel || '');

  const handleMethodSelect = (value: string) => {
    if (!activeProject) return;
    setAiError('');
    setAiMessage('');
    if (value === 'manual') {
      onChangeTranslationMethod(activeProject.id, 'manual');
      return;
    }
    const providerId = value as AIProvider;
    const providerModels =
      providerId === 'chatgpt'
        ? (aiDiscovery?.chatgpt.models ?? [])
        : (aiDiscovery?.gemini.models ?? []);
    onChangeTranslationMethod(
      activeProject.id,
      'ai',
      providerId,
      providerModels[0]?.id ?? '',
    );
  };

  const neighborMap = useMemo(() => buildNeighborContextMap(projectEntries), [projectEntries]);

  const ensureProjectBrief = async (): Promise<GameLocalizationBrief | undefined> => {
    if (!activeProject) return undefined;
    if (activeProject.localizationBrief) return activeProject.localizationBrief;
    if (!resolvedModel) return undefined;

    const sampleEntries = buildSampleEntriesForBrief(projectEntries);
    if (sampleEntries.length === 0) return undefined;

    try {
      const brief = await window.hokavh.analyzeGameLocalizationContext({
        provider: activeProviderId,
        model: resolvedModel,
        sourceLanguage: activeProject.sourceLanguage,
        targetLanguage: activeProject.targetLanguage,
        styleName: activeProject.profile,
        styleSummary: activeStyle?.summary,
        customStyleNote: activeProject.customStyleNote,
        gameName: activeProject.game.name,
        engine: activeProject.game.engine,
        sampleEntries,
        openaiApiKey: settings.chatgptApiKey,
        geminiApiKey: settings.geminiApiKey,
      });
      onUpdateProjectBrief?.(activeProject.id, brief);
      return brief;
    } catch {
      return undefined;
    }
  };

  const runAITranslation = async (
    targetItems: Array<TranslationEntry & { draftTarget?: string }>,
    briefOverride?: GameLocalizationBrief,
  ): Promise<{ count: number; results: Array<{ id: string; target: string }> }> => {
    if (!activeProject || targetItems.length === 0) return { count: 0, results: [] };
    if (!resolvedModel) {
      setAiError(
        `Chưa có model ${currentAiProvider?.name ?? 'AI'} khả dụng. Hãy vào Cài đặt để đăng nhập hoặc nhập API Key.`,
      );
      return { count: 0, results: [] };
    }

    setAiError('');
    setAiMessage('');

    const projectGlossary = glossaryTerms
      .filter((term) => term.scope === 'shared' || term.scope === activeProject.id)
      .map((term) => ({
        source: term.source,
        target: term.target,
        notes: term.notes,
      }));

    const localizationBrief = briefOverride ?? activeProject.localizationBrief ?? (await ensureProjectBrief());

    const response = await window.hokavh.translateEntriesWithAI({
      provider: activeProviderId,
      model: resolvedModel,
      sourceLanguage: activeProject.sourceLanguage,
      targetLanguage: activeProject.targetLanguage,
      styleName: activeProject.profile,
      styleSummary: activeStyle?.summary,
      customStyleNote: activeProject.customStyleNote,
      gameName: activeProject.game.name,
      localizationBrief,
      entries: targetItems.map((item) => {
        const neighbor = neighborMap.get(item.id);
        return {
          id: item.id,
          source: item.source,
          context: item.context,
          file: item.file,
          ...(item.draftTarget ? { draftTarget: item.draftTarget } : {}),
          ...(neighbor?.prevSource ? { prevSource: neighbor.prevSource } : {}),
          ...(neighbor?.nextSource ? { nextSource: neighbor.nextSource } : {}),
        };
      }),
      glossary: projectGlossary,
      openaiApiKey: settings.chatgptApiKey,
      geminiApiKey: settings.geminiApiKey,
    });

    if (response.results.length > 0) {
      onApplyBatchTranslations(response.results);
      setAiMessage(
        `Đã dịch ${response.results.length} dòng bằng ${currentAiProvider?.name ?? response.provider} (${response.model}) theo phong cách "${activeProject.profile}".`,
      );
    }
    return { count: response.results.length, results: response.results };
  };

  const handleTranslateBatch = async () => {
    if (!activeProject || untranslatedEntries.length === 0) return;
    setIsTranslatingBatch(true);
    try {
      const batch = untranslatedEntries.slice(0, 25);
      await runAITranslation(batch);
    } catch (error) {
      setAiError(error instanceof Error ? error.message : 'Không thể gọi API dịch thuật AI.');
    } finally {
      setIsTranslatingBatch(false);
    }
  };

  const handleTranslateAll = async () => {
    if (!activeProject || untranslatedEntries.length === 0) return;
    if (!resolvedModel) {
      setAiError(
        `Chưa có model ${currentAiProvider?.name ?? 'AI'} khả dụng. Hãy vào Cài đặt để đăng nhập hoặc nhập API Key.`,
      );
      return;
    }

    const queue = [...untranslatedEntries];
    const total = queue.length;
    const plan = buildTranslationPlan(queue, projectEntries);
    const sourceDraftMap = new Map<string, string>();
    for (const item of projectEntries) {
      if (item.status === 'translated' && item.target.trim()) {
        if (!sourceDraftMap.has(item.source)) {
          sourceDraftMap.set(item.source, item.target);
        }
      }
    }

    let completed = 0;
    const translatedIds = new Set<string>();
    const entryById = new Map(queue.map((e) => [e.id, e]));

    const applyExpanded = (items: Array<{ id: string; target: string }>) => {
      const batchToApply: Array<{ id: string; target: string }> = [];
      for (const res of items) {
        if (!res.target.trim()) continue;
        if (!translatedIds.has(res.id)) {
          translatedIds.add(res.id);
          batchToApply.push({ id: res.id, target: res.target });
        }
        const origin = entryById.get(res.id);
        if (origin && !sourceDraftMap.has(origin.source)) {
          sourceDraftMap.set(origin.source, res.target);
        }
        const peers = plan.sameContextPeersByRepId.get(res.id) ?? [];
        for (const peer of peers) {
          if (!translatedIds.has(peer.id)) {
            translatedIds.add(peer.id);
            batchToApply.push({ id: peer.id, target: res.target });
          }
        }
      }
      if (batchToApply.length > 0) {
        onApplyBatchTranslations(batchToApply);
        completed = translatedIds.size;
        setAutoProgress({ done: Math.min(completed, total), total });
      }
    };

    cancelAutoRef.current = false;
    setIsTranslatingAll(true);
    setAiError('');
    setAiMessage('');
    setAutoProgress({ done: 0, total });

    try {
      const brief = await ensureProjectBrief();
      if (plan.instantMatches.length > 0) {
        applyExpanded(plan.instantMatches);
      }

      const runChunkList = async (
        chunks: Array<Array<TranslationEntry & { draftTarget?: string }>>,
      ): Promise<boolean> => {
        for (const rawChunk of chunks) {
          if (cancelAutoRef.current) {
            setAiMessage(
              `Đã tạm dừng theo yêu cầu. Đã dịch xong ${completed}/${total} câu — bạn có thể bấm "Dịch hết tất cả" để chạy tiếp các câu còn lại.`,
            );
            return false;
          }

          const chunk = rawChunk.map((item) => ({
            ...item,
            draftTarget: item.draftTarget ?? sourceDraftMap.get(item.source),
          }));

          let resOut: { count: number; results: Array<{ id: string; target: string }> };
          try {
            resOut = await runAITranslation(chunk, brief);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.includes('429')) {
              await new Promise((resolve) => window.setTimeout(resolve, 2500));
              if (cancelAutoRef.current) return false;
              resOut = await runAITranslation(chunk, brief);
            } else {
              throw err;
            }
          }

          applyExpanded(resOut.results);
        }
        return true;
      };

      const primaryChunks = chunkTranslationEntries(plan.primaryQueue, 20, 3200);
      if (!(await runChunkList(primaryChunks))) return;

      if (plan.crossContextPending.length > 0) {
        const verifyChunks = chunkTranslationEntries(plan.crossContextPending, 30, 3400);
        if (!(await runChunkList(verifyChunks))) return;
      }

      const leftover = queue.filter((item) => !translatedIds.has(item.id));
      if (leftover.length > 0 && !cancelAutoRef.current) {
        const recoveryChunks = chunkTranslationEntries(leftover, 10, 2000);
        await runChunkList(recoveryChunks);
      }

      if (!cancelAutoRef.current) {
        setAiMessage(
          `Hoàn tất dịch ${completed}/${total} câu (đã tái sử dụng ${plan.instantMatches.length} câu trùng ngữ cảnh) bằng ${currentAiProvider?.name ?? activeProviderId} (${resolvedModel})!`,
        );
      }
    } catch (error) {
      setAiError(
        `Đã dịch được ${completed}/${total} câu trước khi gặp lỗi: ${
          error instanceof Error ? error.message : 'Không thể gọi API dịch thuật AI.'
        }`,
      );
    } finally {
      setIsTranslatingAll(false);
    }
  };

  const handleStopTranslateAll = () => {
    cancelAutoRef.current = true;
  };

  const handleTranslateSingle = async (entry: TranslationEntry) => {
    if (!activeProject) return;
    setTranslatingEntryId(entry.id);
    try {
      await runAITranslation([entry]);
    } catch (error) {
      setAiError(error instanceof Error ? error.message : 'Không thể gọi API dịch thuật AI.');
    } finally {
      setTranslatingEntryId(null);
    }
  };

  const handleApplyVietnameseLanguageNames = () => {
    if (fixableLanguageEntries.length === 0) return;
    onApplyBatchTranslations(
      fixableLanguageEntries.map((item) => ({ id: item.id, target: item.target })),
    );
    setAiError('');
    setAiMessage(
      `Đã chuyển ${fixableLanguageEntries.length} tên ngôn ngữ (vd: ${fixableLanguageEntries
        .slice(0, 3)
        .map((x) => `${x.source} → ${x.target}`)
        .join(', ')}) sang tiếng Việt.`,
    );
  };

  const handleRetranslateSameAsSource = async () => {
    if (!activeProject || sameAsSourceEntries.length === 0) return;
    setIsTranslatingBatch(true);
    try {
      const chunk = sameAsSourceEntries.slice(0, 25);
      await runAITranslation(chunk);
    } catch (error) {
      setAiError(error instanceof Error ? error.message : 'Không thể gọi API dịch thuật AI.');
    } finally {
      setIsTranslatingBatch(false);
    }
  };

  return (
    <div className="workspace-page">
      <PageHeader
        eyebrow="BƯỚC 4 · BIÊN TẬP BẢN DỊCH"
        title="Trình biên tập bản dịch"
        description="Dịch từng câu theo phong cách đã chọn, giữ nguyên mã biến và đối chiếu với Bảng thuật ngữ."
        actions={
          activeProject && (
            <div className="workspace-actions-row">
              <div style={{ minWidth: 200 }}>
                <Select
                  ariaLabel="Chọn cách dịch cho dự án"
                  size="sm"
                  value={
                    activeProject.translationMode === 'ai'
                      ? (activeProject.aiProvider ?? 'gemini')
                      : 'manual'
                  }
                  onChange={handleMethodSelect}
                  options={[
                    { value: 'manual', label: 'Dịch thủ công' },
                    { value: 'chatgpt', label: 'AI: ChatGPT (OpenAI)' },
                    { value: 'gemini', label: 'AI: Gemini AI (Google)' },
                  ]}
                />
              </div>

              {activeProject.translationMode === 'ai' && (
                <>
                  {isTranslatingAll ? (
                    <Button variant="danger" onClick={handleStopTranslateAll}>
                      Dừng dịch ({autoProgress?.done ?? 0}/{autoProgress?.total ?? 0})
                    </Button>
                  ) : (
                    <>
                      <Button
                        variant="secondary"
                        loading={isTranslatingBatch}
                        disabled={untranslatedEntries.length === 0 || !resolvedModel}
                        onClick={() => void handleTranslateBatch()}
                      >
                        {isTranslatingBatch
                          ? 'Đang dịch...'
                          : `Dịch nhanh (${Math.min(untranslatedEntries.length, 25)} câu)`}
                      </Button>
                      <Button
                        variant="primary"
                        disabled={untranslatedEntries.length === 0 || !resolvedModel || isTranslatingBatch}
                        onClick={() => void handleTranslateAll()}
                      >
                        Dịch hết tất cả ({untranslatedEntries.length} câu)
                      </Button>
                    </>
                  )}
                </>
              )}

              <Button variant="secondary" onClick={() => setShowStylePicker((prev) => !prev)}>
                {showStylePicker ? 'Ẩn bảng phong cách' : `Phong cách: ${activeProject.profile}`}
              </Button>
            </div>
          )
        }
      />

      <ProjectBanner
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={onSelectProject}
        onGoToProjects={onGoToProjects}
      />

      {isTranslatingAll && autoProgress && (
        <div className="workspace-notice">
          <strong>Đang tự động dịch toàn bộ câu thoại...</strong>{' '}
          ({autoProgress.done}/{autoProgress.total} câu đã xử lý). Mọi lô đã dịch xong được lưu tự động ngay lập tức.
        </div>
      )}
      {aiError && <div className="workspace-notice warning">{aiError}</div>}
      {aiMessage && <div className="workspace-notice success">{aiMessage}</div>}

      {activeProject ? (
        <>
          {showStylePicker && (
            <Card>
              <div className="workspace-section-head">
                <div>
                  <h3>Chọn phong cách dịch cho dự án này</h3>
                  <p>
                    Đổi phong cách sẽ áp dụng cho hướng dẫn giọng văn và gợi ý dịch của toàn dự án.
                  </p>
                </div>
              </div>

              <div className="style-pill-grid">
                {TRANSLATION_STYLES.map((style) => (
                  <button
                    key={style.name}
                    type="button"
                    className={`style-pill-card ${activeProject.profile === style.name ? 'active' : ''}`}
                    onClick={() => onChangeProjectProfile(activeProject.id, style.name)}
                  >
                    <strong>
                      <span>{style.name}</span>
                      <Badge variant={activeProject.profile === style.name ? 'danger' : 'default'}>
                        {style.badge}
                      </Badge>
                    </strong>
                    <p>{style.summary}</p>
                  </button>
                ))}
              </div>
            </Card>
          )}

          <div className="workspace-stats-3">
            <Card className="workspace-stat-box">
              <span>Tiến độ hoàn thành</span>
              <strong>{progress}%</strong>
              <small>
                {translatedCount}/{projectEntries.length} dòng đã duyệt xong
              </small>
            </Card>

            <Card className="workspace-stat-box">
              <span>Phong cách đang áp dụng</span>
              <strong style={{ fontSize: 18 }}>{activeProject.profile}</strong>
              <small>
                {activeProject.customStyleNote ||
                  activeStyle?.summary ||
                  'Giọng văn tùy chỉnh theo dự án'}
              </small>
            </Card>

            <Card className="workspace-stat-box">
              <span>Phương thức dịch</span>
              <strong style={{ fontSize: 18 }}>
                {activeProject.translationMode === 'ai'
                  ? `AI · ${currentAiProvider?.name ?? 'ChatGPT / Gemini'}`
                  : 'Dịch thủ công'}
              </strong>
              <small>
                {activeProject.translationMode === 'ai'
                  ? `Model: ${resolvedModel || 'Chưa có model khả dụng'} · ${reviewCount} cần xem lại`
                  : `Bạn tự dịch trực tiếp · ${reviewCount} dòng cần xem lại`}
              </small>
            </Card>
          </div>

          {fixableLanguageEntries.length > 0 && (
            <div
              className="workspace-notice"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <span>
                Phát hiện <strong>{fixableLanguageEntries.length}</strong> tên ngôn ngữ (vd:{' '}
                {fixableLanguageEntries
                  .slice(0, 3)
                  .map((x) => x.source)
                  .join(', ')}
                ) vẫn còn ở tiếng nước ngoài.
              </span>
              <Button variant="primary" size="sm" onClick={handleApplyVietnameseLanguageNames}>
                Dịch hết tên ngôn ngữ sang Tiếng Việt ({fixableLanguageEntries.length})
              </Button>
            </div>
          )}

          <div className="workspace-toolbar">
            <input
              type="search"
              className="workspace-input"
              style={{ width: 'min(100%, 360px)' }}
              placeholder="Tìm câu gốc, bản dịch, ngữ cảnh hoặc tên file..."
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />

            <div className="workspace-filter-group">
              {(
                [
                  { value: 'all', label: `Tất cả (${projectEntries.length})` },
                  {
                    value: 'untranslated',
                    label: `Chưa dịch (${untranslatedEntries.length})`,
                  },
                  { value: 'translated', label: `Đã dịch (${translatedCount})` },
                  ...(sameAsSourceEntries.length > 0
                    ? [
                        {
                          value: 'same-as-source' as const,
                          label: `Còn nguyên gốc (${sameAsSourceEntries.length})`,
                        },
                      ]
                    : []),
                  { value: 'needs-review', label: `Cần xem lại (${reviewCount})` },
                  { value: 'skipped', label: `Bỏ qua (${skippedCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.value}
                  type="button"
                  className={`workspace-filter-pill ${filter === tab.value ? 'active' : ''}`}
                  onClick={() => {
                    setFilter(tab.value);
                    setPage(1);
                  }}
                >
                  {tab.label}
                </button>
              ))}
              {activeProject.translationMode === 'ai' &&
                filter === 'same-as-source' &&
                sameAsSourceEntries.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={isTranslatingBatch}
                    disabled={!resolvedModel || isTranslatingAll}
                    onClick={() => void handleRetranslateSameAsSource()}
                  >
                    AI dịch lại ({Math.min(sameAsSourceEntries.length, 25)} dòng)
                  </Button>
                )}
            </div>
          </div>

          {filteredEntries.length > 0 ? (
            <>
              {totalPages > 1 && (
                <div className="workspace-toolbar" style={{ padding: '4px 0' }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Trang {safePage}/{totalPages} · Hiển thị {(safePage - 1) * PAGE_SIZE + 1}–
                    {Math.min(safePage * PAGE_SIZE, filteredEntries.length)} trong{' '}
                    {filteredEntries.length} dòng
                  </span>
                  <div className="workspace-actions-row">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      ← Trang trước
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      Trang sau →
                    </Button>
                  </div>
                </div>
              )}

              <div className="editor-entry-list">
                {pagedEntries.map((entry) => {
                const badge = statusLabel[entry.status];
                const validationIssues = validateTranslationEntry(entry);
                const matchedGlossary = glossaryTerms.filter(
                  (term) =>
                    (term.scope === 'shared' || term.scope === activeProject.id) &&
                    entry.source.toLowerCase().includes(term.source.toLowerCase()),
                );

                return (
                  <div key={entry.id} className="editor-entry-card">
                    <div className="editor-entry-meta">
                      <div className="editor-entry-context">
                        <span className="workspace-code">{entry.file}</span>
                        <span>•</span>
                        <span>{entry.context}</span>
                      </div>

                      <Badge variant={badge.variant} dot>
                        {badge.label}
                      </Badge>
                    </div>

                    <div className="editor-columns">
                      <div className="workspace-field">
                        <label>Văn bản gốc ({activeProject.sourceLanguage})</label>
                        <div className="editor-source-box">{entry.source}</div>
                      </div>

                      <div className="workspace-field">
                        <label>
                          Bản dịch ({activeProject.targetLanguage} · Phong cách{' '}
                          {activeProject.profile})
                        </label>
                        <textarea
                          className="workspace-textarea"
                          placeholder="Nhập bản dịch tiếng Việt tại đây..."
                          value={entry.target}
                          onChange={(event) => {
                            const nextTarget = event.target.value;
                            const nextStatus: TranslationLineStatus = nextTarget.trim()
                              ? entry.status === 'untranslated'
                                ? 'translated'
                                : entry.status
                              : 'untranslated';
                            onUpdateEntry(entry.id, nextTarget, nextStatus);
                          }}
                        />
                      </div>
                    </div>

                    {matchedGlossary.length > 0 && (
                      <div className="workspace-notice">
                        Gợi ý từ Bảng thuật ngữ:{' '}
                        {matchedGlossary
                          .map((term) => `"${term.source}" → "${term.target}"`)
                          .join(' · ')}
                      </div>
                    )}

                    {validationIssues.length > 0 && (
                      <div className="workspace-notice warning">
                        Cảnh báo cấu trúc ({validationIssues.length}):{' '}
                        {validationIssues.map((issue) => issue.detail).join(' · ')}
                      </div>
                    )}

                    <div className="editor-entry-actions">
                      <div className="workspace-actions-row">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onUpdateEntry(entry.id, entry.source, 'needs-review')}
                        >
                          Chép câu gốc sang
                        </Button>

                        {activeProject.translationMode === 'ai' && (
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={translatingEntryId === entry.id}
                            disabled={!resolvedModel || isTranslatingBatch || isTranslatingAll}
                            onClick={() => void handleTranslateSingle(entry)}
                          >
                            AI dịch câu này
                          </Button>
                        )}
                      </div>

                      <div className="workspace-actions-row">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            entry.status === 'skipped'
                              ? onUpdateEntry(entry.id, '', 'untranslated')
                              : onUpdateEntry(entry.id, '', 'skipped')
                          }
                        >
                          {entry.status === 'skipped' ? 'Khôi phục cần dịch' : 'Bỏ qua câu này'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onUpdateEntry(entry.id, entry.target, 'needs-review')}
                        >
                          Đánh dấu xem lại
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!entry.target.trim()}
                          onClick={() => onUpdateEntry(entry.id, entry.target, 'translated')}
                        >
                          Xác nhận đã dịch
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
              </div>

              {totalPages > 1 && (
                <div className="workspace-toolbar" style={{ paddingTop: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Trang {safePage}/{totalPages} · Tổng {filteredEntries.length} dòng
                  </span>
                  <div className="workspace-actions-row">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      ← Trang trước
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      Trang sau →
                    </Button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <Card>
              <div className="workspace-empty">
                <div className="workspace-empty-icon">✎</div>
                <h3>
                  {projectEntries.length === 0
                    ? 'Chưa có câu thoại nào được trích xuất'
                    : 'Không tìm thấy dòng khớp bộ lọc'}
                </h3>
                <p>
                  {projectEntries.length === 0
                    ? 'Hãy chạy bước Trích xuất dữ liệu trước, hoặc tạo nhanh vài dòng mẫu để thử nghiệm trình biên tập.'
                    : 'Hãy xóa từ khóa tìm kiếm hoặc chọn lại tab trạng thái khác.'}
                </p>

                {projectEntries.length === 0 && (
                  <div className="workspace-actions-row">
                    <Button variant="primary" onClick={onGoToExtraction}>
                      Đi tới Trích xuất dữ liệu
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => onAddSampleEntries(activeProject.id)}
                    >
                      Nạp dữ liệu mẫu để thử
                    </Button>
                  </div>
                )}
              </div>
            </Card>
          )}
        </>
      ) : (
        <Card>
          <div className="workspace-empty">
            <div className="workspace-empty-icon">✎</div>
            <h3>Chưa chọn dự án Việt hóa</h3>
            <p>
              Hãy tạo một dự án Việt hóa trước để bắt đầu dịch lời thoại và giao diện game theo phong
              cách bạn muốn.
            </p>
            <Button variant="primary" onClick={onGoToProjects}>
              Đi tới Dự án Việt hóa
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
