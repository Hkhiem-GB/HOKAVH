import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import './styles/workspace-pages.css';
import { Badge, Button, Card, PageHeader } from './components/ui';
import { ENGINE_CAPABILITIES } from './data/engine-capabilities';
import { TRANSLATION_STYLES } from './data/translation-styles';
import {
  buildNeighborContextMap,
  buildSampleEntriesForBrief,
  buildTranslationPlan,
  chunkTranslationEntries,
} from './utils/translation-memory';
import { resolveProjectWorkflowState } from './utils/workflow-status';
import GameLibraryPage from './features/game-library/GameLibraryPage';
import ProjectListPage from './features/project-setup/ProjectListPage';
import ExtractionPage from './features/extraction/ExtractionPage';
import TranslationEditorPage from './features/translation-editor/TranslationEditorPage';
import GlossaryPage from './features/glossary/GlossaryPage';
import FontManagerPage from './features/font-manager/FontManagerPage';
import PackagingPage from './features/packaging/PackagingPage';
import InstallerPage from './features/installer/InstallerPage';
import BackupPage from './features/backup/BackupPage';
import SettingsPage from './features/settings/SettingsPage';
import AboutPage from './features/about/AboutPage';
import type {
  AIProvider,
  AppSettings,
  BackupRecord,
  BuiltPackageRecord,
  FontConfig,
  Game,
  GameLocalizationBrief,
  GlossaryTerm,
  LocalizationProject,
  TranslationEntry,
  TranslationLineStatus,
  TranslationMode,
} from './types/workspace';

type NavItem = {
  label: string;
  icon: string;
  section: string;
};

const navigation: NavItem[] = [
  { label: 'Tổng quan', icon: '◫', section: 'KHÔNG GIAN LÀM VIỆC' },
  { label: 'Thư viện game', icon: '▣', section: 'KHÔNG GIAN LÀM VIỆC' },
  { label: 'Dự án Việt hóa', icon: '▤', section: 'KHÔNG GIAN LÀM VIỆC' },
  { label: 'Trích xuất dữ liệu', icon: '⇩', section: 'KHÔNG GIAN LÀM VIỆC' },
  { label: 'Trình biên tập bản dịch', icon: '✎', section: 'KHÔNG GIAN LÀM VIỆC' },
  { label: 'Bảng thuật ngữ', icon: '≡', section: 'KHÔNG GIAN LÀM VIỆC' },
  { label: 'Quản lý phông chữ', icon: 'Aa', section: 'KHÔNG GIAN LÀM VIỆC' },
  { label: 'Đóng gói & Kiểm tra', icon: '⌘', section: 'CÔNG CỤ' },
  { label: 'Cài đặt bản Việt hóa', icon: '⇧', section: 'CÔNG CỤ' },
  { label: 'Quản lý sao lưu', icon: '◷', section: 'CÔNG CỤ' },
  { label: 'Cài đặt', icon: '⚙', section: 'HỆ THỐNG' },
  { label: 'Giới thiệu', icon: 'ⓘ', section: 'HỆ THỐNG' },
];

const sections = ['KHÔNG GIAN LÀM VIỆC', 'CÔNG CỤ', 'HỆ THỐNG'];

const STORAGE_KEY = 'hokavh.workspace.v1';

const defaultFontConfig: FontConfig = {
  fontName: 'Segoe UI',
  fontFileName: '',
  applyMode: 'mod-override',
  includeFullVietnamese: true,
  previewText:
    'Xin chào người chơi! Á Ă Â Đ Ê Ô Ơ Ư — Hãy kiểm tra dấu tiếng Việt thật rõ trước khi đóng gói.',
  previewSize: 16,
};

const defaultSettings: AppSettings = {
  projectsDir: 'Documents\\HOKAVH\\Projects',
  backupsDir: 'Documents\\HOKAVH\\Backups',
  autoBackupBeforeInstall: true,
  warnOnStoreUpdate: true,
  preferModPatchMode: true,
  defaultProfile: 'Tự nhiên',
  aiAssistMode: 'offline-manual',
  aiEndpointOrModel: '',
  chatgptApiKey: '',
  geminiApiKey: '',
};

type PersistedWorkspace = {
  games: Game[];
  projects: LocalizationProject[];
  activeProjectId: string;
  entries: TranslationEntry[];
  glossaryTerms: GlossaryTerm[];
  fontConfig: FontConfig;
  backups: BackupRecord[];
  builtPackages: BuiltPackageRecord[];
  settings: AppSettings;
};

function currentTimestampMs(): number {
  return Date.now();
}

function looksLikeNonTranslatableCode(source: string): boolean {
  const trimmed = source.trim();
  if (!trimmed) return true;

  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      JSON.parse(trimmed);
      return true;
    } catch {
      // Nếu là JSON dài bị cắt nửa chừng có dấu hiệu key: số
      if (trimmed.length > 200 && /"\w+"\s*:\s*[\d[\]{}]/.test(trimmed)) {
        return true;
      }
    }
  }

  return false;
}

function formatHeaderDateTime(now: Date): string {
  const day = String(now.getDate()).padStart(2, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const year = now.getFullYear();
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} - ${hours}:${minutes}`;
}

function loadPersistedWorkspace(): PersistedWorkspace {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        games: [],
        projects: [],
        activeProjectId: '',
        entries: [],
        glossaryTerms: [],
        fontConfig: defaultFontConfig,
        backups: [],
        builtPackages: [],
        settings: defaultSettings,
      };
    }

    const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
    return {
      games: Array.isArray(parsed.games) ? parsed.games : [],
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      activeProjectId: typeof parsed.activeProjectId === 'string' ? parsed.activeProjectId : '',
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      glossaryTerms: Array.isArray(parsed.glossaryTerms) ? parsed.glossaryTerms : [],
      fontConfig: parsed.fontConfig
        ? { ...defaultFontConfig, ...parsed.fontConfig }
        : defaultFontConfig,
      backups: Array.isArray(parsed.backups) ? parsed.backups : [],
      builtPackages: Array.isArray(parsed.builtPackages) ? parsed.builtPackages : [],
      settings: parsed.settings ? { ...defaultSettings, ...parsed.settings } : defaultSettings,
    };
  } catch {
    return {
      games: [],
      projects: [],
      activeProjectId: '',
      entries: [],
      glossaryTerms: [],
      fontConfig: defaultFontConfig,
      backups: [],
      builtPackages: [],
      settings: defaultSettings,
    };
  }
}

function App() {
  const [initialState] = useState<PersistedWorkspace>(loadPersistedWorkspace);
  const [activePage, setActivePage] = useState('Tổng quan');
  const [visitedPages, setVisitedPages] = useState<string[]>(['Tổng quan']);
  const [collapsed, setCollapsed] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => new Date());

  const [games, setGames] = useState<Game[]>(initialState.games);
  const [projects, setProjects] = useState<LocalizationProject[]>(initialState.projects);
  const [activeProjectId, setActiveProjectId] = useState<string>(initialState.activeProjectId);
  const [preselectedGameForProject, setPreselectedGameForProject] = useState('');
  const [entries, setEntries] = useState<TranslationEntry[]>(initialState.entries);
  const [glossaryTerms, setGlossaryTerms] = useState<GlossaryTerm[]>(initialState.glossaryTerms);
  const [fontConfig, setFontConfig] = useState<FontConfig>(initialState.fontConfig);
  const [backups, setBackups] = useState<BackupRecord[]>(initialState.backups);
  const [builtPackages, setBuiltPackages] = useState<BuiltPackageRecord[]>(
    initialState.builtPackages,
  );
  const [checkedProjectIds, setCheckedProjectIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('hokavh.checkedProjects.v1');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [settings, setSettings] = useState<AppSettings>(initialState.settings);

  const [appVersion, setAppVersion] = useState('1.3.3');
  const [updateCheck, setUpdateCheck] = useState<AppUpdateCheckResult | null>(null);
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [isDownloadingUpdate, setIsDownloadingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<AppUpdateProgress | null>(null);
  const [updateError, setUpdateError] = useState('');

  const [envSummary, setEnvSummary] = useState<EnvSummary | null>(null);
  const [dbStatus, setDbStatus] = useState<DatabaseStatus | null>(null);
  const [googleAccount, setGoogleAccount] = useState<PublicGoogleAccount | null>(null);
  const [aiDiscovery, setAiDiscovery] = useState<AllAIModelsDiscovery | null>(null);
  const [authError, setAuthError] = useState('');
  const [isSigningInGoogle, setIsSigningInGoogle] = useState(false);
  const [isCheckingModels, setIsCheckingModels] = useState(false);

  const dbHydratedRef = useRef(false);
  const cancelAutoProjectsRef = useRef<Set<string>>(new Set());
  const entriesRef = useRef<TranslationEntry[]>(entries);

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  // Đồng hồ thực ở header (cập nhật mỗi giây, hiển thị 24h)
  useEffect(() => {
    const timer = window.setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const handleMarkProjectChecked = useCallback((projectId: string) => {
    setCheckedProjectIds((prev) => {
      if (prev.includes(projectId)) return prev;
      const next = [...prev, projectId];
      try {
        window.localStorage.setItem('hokavh.checkedProjects.v1', JSON.stringify(next));
      } catch {
        // Bỏ qua lỗi lưu localStorage
      }
      return next;
    });
  }, []);

  const navigateTo = (page: string) => {
    if (page !== 'Dự án Việt hóa') {
      setPreselectedGameForProject('');
    }
    setActivePage(page);
    setVisitedPages((prev) => (prev.includes(page) ? prev : [...prev, page]));
  };

  const refreshAIModels = useCallback(
    async (keysOverride?: { openaiApiKey?: string; geminiApiKey?: string }) => {
      if (!window.hokavh?.discoverAIModels) return;
      setIsCheckingModels(true);
      try {
        const result = await window.hokavh.discoverAIModels({
          openaiApiKey: keysOverride?.openaiApiKey ?? settings.chatgptApiKey,
          geminiApiKey: keysOverride?.geminiApiKey ?? settings.geminiApiKey,
        });
        setAiDiscovery(result);
      } finally {
        setIsCheckingModels(false);
      }
    },
    [settings.chatgptApiKey, settings.geminiApiKey],
  );

  // Tải phiên bản app, MongoDB Atlas và phiên đăng nhập Google khi khởi động
  useEffect(() => {
    let mounted = true;

    async function bootstrapBackend() {
      if (!window.hokavh) return;

      try {
        const [version, session, dbResult, summary] = await Promise.all([
          window.hokavh.getAppVersion(),
          window.hokavh.getGoogleSession(),
          window.hokavh.loadWorkspace(),
          window.hokavh.getEnvSummary(),
        ]);

        if (!mounted) return;
        if (version) setAppVersion(version);
        setGoogleAccount(session);
        setDbStatus(dbResult.status);
        setEnvSummary(summary);

        void window.hokavh
          .checkAppUpdates()
          .then((result) => {
            if (mounted && !result.error) {
              setUpdateCheck(result);
            }
          })
          .catch(() => {
            // Bỏ qua lỗi kiểm tra cập nhật nền khi khởi động
          });

        if (dbResult.status.connected && dbResult.snapshot) {
          const snap = dbResult.snapshot;
          const dbHasData =
            snap.games.length > 0 ||
            snap.projects.length > 0 ||
            snap.entries.length > 0 ||
            snap.glossaryTerms.length > 0 ||
            snap.backups.length > 0 ||
            Boolean(snap.settings);

          if (dbHasData) {
            setGames(snap.games as Game[]);
            setProjects(snap.projects as LocalizationProject[]);
            setEntries(snap.entries as TranslationEntry[]);
            setGlossaryTerms(snap.glossaryTerms as GlossaryTerm[]);
            setBackups(snap.backups as BackupRecord[]);
            if (snap.settings) {
              const remoteSettings = snap.settings as Partial<AppSettings>;
              setSettings((prev) => ({
                ...prev,
                ...remoteSettings,
                chatgptApiKey: prev.chatgptApiKey,
                geminiApiKey: prev.geminiApiKey,
              }));
            }
          }
        }
      } finally {
        if (mounted) {
          dbHydratedRef.current = true;
        }
      }
    }

    void bootstrapBackend();

    const unsubscribeUpdateProgress = window.hokavh?.onUpdateProgress?.((progress) => {
      if (mounted) {
        setUpdateProgress(progress);
      }
    });

    return () => {
      mounted = false;
      unsubscribeUpdateProgress?.();
    };
  }, []);

  // Tự động lấy danh sách models thật khi có session Google hoặc API key
  useEffect(() => {
    let active = true;
    const discover = window.hokavh?.discoverAIModels;
    if (!discover) return;

    void discover({
      openaiApiKey: settings.chatgptApiKey,
      geminiApiKey: settings.geminiApiKey,
    }).then((result) => {
      if (active) {
        setAiDiscovery(result);
      }
    });

    return () => {
      active = false;
    };
  }, [settings.chatgptApiKey, settings.geminiApiKey, googleAccount?.signedIn]);

  // Lưu cache cục bộ + đồng bộ sang MongoDB Atlas (Mongoose)
  useEffect(() => {
    try {
      const payload: PersistedWorkspace = {
        games,
        projects,
        activeProjectId,
        entries,
        glossaryTerms,
        fontConfig,
        backups,
        builtPackages,
        settings,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Bỏ qua nếu vượt dung lượng localStorage
    }

    if (!dbHydratedRef.current || !dbStatus?.connected || !window.hokavh?.syncWorkspace) {
      return;
    }

    const timer = window.setTimeout(() => {
      const safeSettingsToSync = {
        ...settings,
        chatgptApiKey: '',
        geminiApiKey: '',
      };

      void window.hokavh
        .syncWorkspace({
          games,
          projects,
          entries,
          glossaryTerms,
          backups,
          settings: safeSettingsToSync,
        })
        .then((res) => {
          setDbStatus(res.status);
        })
        .catch(() => {
          // Giữ bản cục bộ nếu tạm mất mạng
        });
    }, 450);

    return () => window.clearTimeout(timer);
  }, [
    games,
    projects,
    activeProjectId,
    entries,
    glossaryTerms,
    fontConfig,
    backups,
    builtPackages,
    settings,
    dbStatus?.connected,
  ]);

  const handleSignInGoogle = async () => {
    if (!window.hokavh?.signInWithGoogle) return;
    setAuthError('');
    setIsSigningInGoogle(true);
    try {
      const account = await window.hokavh.signInWithGoogle();
      setGoogleAccount(account);
      await refreshAIModels();
    } catch (error) {
      const raw = error instanceof Error ? error.message : 'Không thể hoàn tất đăng nhập Google.';
      const clean = raw
        .replace(/^Error invoking remote method '[^']+':\s*/i, '')
        .replace(/^Error:\s*/i, '');
      setAuthError(clean);
    } finally {
      setIsSigningInGoogle(false);
    }
  };

  const handleSaveGoogleOAuthConfig = async (clientId: string, clientSecret: string) => {
    if (!window.hokavh?.saveGoogleOAuthConfig) return;
    setAuthError('');
    const nextSummary = await window.hokavh.saveGoogleOAuthConfig({ clientId, clientSecret });
    setEnvSummary(nextSummary);
  };

  const handleSignOutGoogle = async () => {
    if (!window.hokavh?.signOutGoogle) return;
    setAuthError('');
    const account = await window.hokavh.signOutGoogle();
    setGoogleAccount(account);
    await refreshAIModels();
  };

  const handleCheckUpdates = async () => {
    if (!window.hokavh?.checkAppUpdates) return;
    setUpdateError('');
    setIsCheckingUpdates(true);
    try {
      const result = await window.hokavh.checkAppUpdates();
      setUpdateCheck(result);
    } finally {
      setIsCheckingUpdates(false);
    }
  };

  const handleOpenUpdateDownload = async (url: string) => {
    if (!url || !window.hokavh) return;
    setUpdateError('');
    if (/\.(exe|hokavh-patch)(\?|$)/i.test(url) && window.hokavh.downloadAndInstallUpdate) {
      setIsDownloadingUpdate(true);
      setUpdateProgress({
        phase: 'downloading',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: 'Đang chuẩn bị tải bản cập nhật...',
      });
      try {
        await window.hokavh.downloadAndInstallUpdate({
          url,
          fallbackUrl: updateCheck?.fallbackDownloadUrl ?? null,
        });
        return;
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : 'Không thể tải tự động bản cập nhật.';
        setUpdateProgress(null);
        setUpdateError(
          `${msg.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '')} Vui lòng thử lại hoặc tải trực tiếp từ GitHub.`,
        );
        return;
      } finally {
        setIsDownloadingUpdate(false);
      }
    }
    await window.hokavh.openExternalUrl(url);
  };

  const handleAddGame = (gameData: Omit<Game, 'id'>) => {
    const newGame: Game = {
      ...gameData,
      id: crypto.randomUUID(),
    };
    setGames((current) => [newGame, ...current]);
  };

  const handleAddMultipleGames = (gamesData: Array<Omit<Game, 'id'>>): number => {
    if (gamesData.length === 0) return 0;
    const newGames: Game[] = gamesData.map((item) => ({
      ...item,
      id: crypto.randomUUID(),
    }));
    setGames((current) => [...newGames, ...current]);
    return newGames.length;
  };

  const handleRemoveGame = (id: string) => {
    setGames((current) => current.filter((item) => item.id !== id));
  };

  const handleCreateProject = (
    projectData: Omit<LocalizationProject, 'id' | 'createdAt' | 'updatedAt'>,
  ) => {
    const now = new Date().toISOString();
    const newProject: LocalizationProject = {
      ...projectData,
      id: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    };

    setProjects((current) => [newProject, ...current]);
    setActiveProjectId(newProject.id);
    setPreselectedGameForProject('');
    if (projectData.status === 'in-progress') {
      setGames((current) =>
        current.map((game) =>
          game.id === projectData.game.id && game.status === 'not-started'
            ? { ...game, status: 'in-progress' }
            : game,
        ),
      );
    }
  };

  const handleDeleteProject = (id: string) => {
    setProjects((current) => current.filter((project) => project.id !== id));
    setEntries((current) => current.filter((entry) => entry.projectId !== id));
    if (activeProjectId === id) {
      setActiveProjectId('');
    }
  };

  const patchProjectMeta = (
    id: string,
    patch: Partial<LocalizationProject>,
  ) => {
    setProjects((current) =>
      current.map((project) =>
        project.id === id
          ? { ...project, ...patch, updatedAt: new Date().toISOString() }
          : project,
      ),
    );
  };

  const handleEditProject = (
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
  ) => {
    patchProjectMeta(projectId, updates);
  };

  const handleStopAutoPipeline = (projectId: string) => {
    cancelAutoProjectsRef.current.add(projectId);
    patchProjectMeta(projectId, {
      pipelineNote: 'Đang tạm dừng sau lô hiện tại...',
    });
  };

  const handleStartAutoPipeline = async (projectId: string) => {
    const targetProject = projects.find((project) => project.id === projectId);
    if (!targetProject || !window.hokavh) return;

    cancelAutoProjectsRef.current.delete(projectId);
    const runStartMs = currentTimestampMs();
    const startedAtIso = targetProject.startedAt || new Date(runStartMs).toISOString();

    setActiveProjectId(projectId);
    setGames((current) =>
      current.map((game) =>
        game.id === targetProject.game.id && game.status === 'not-started'
          ? { ...game, status: 'in-progress' }
          : game,
      ),
    );

    patchProjectMeta(projectId, {
      status: 'in-progress',
      startedAt: startedAtIso,
      pipelineStage: 'extracting',
      pipelineNote: 'Bước 1/2: Đang quét thư mục game để trích xuất câu chữ...',
      estimatedFinishAt: new Date(runStartMs + 25_000).toISOString(),
    });

    try {
      // 1. Trích xuất dữ liệu trực tiếp nếu dự án chưa có danh sách câu
      let workingEntries = entriesRef.current.filter((item) => item.projectId === projectId);

      if (workingEntries.length === 0) {
        const extracted = await window.hokavh.extractGameText({
          gamePath: targetProject.game.path,
          engine: targetProject.game.engine,
          scope: {
            dialogue: true,
            uiAndMenu: true,
            itemsAndSkills: true,
            systemNotes: false,
          },
          skipEmptyOrNumeric: true,
        });

        if (extracted.entries.length === 0) {
          patchProjectMeta(projectId, {
            status: 'paused',
            pipelineStage: 'error',
            pipelineNote: extracted.note,
            estimatedFinishAt: undefined,
          });
          return;
        }

        const mapped: TranslationEntry[] = extracted.entries.map((item) => ({
          id: item.id,
          projectId,
          file: item.file,
          context: item.context,
          source: item.source,
          target: '',
          status: 'untranslated',
        }));

        workingEntries = mapped;
        handleExtractComplete(projectId, mapped);
      }

      if (cancelAutoProjectsRef.current.has(projectId)) {
        patchProjectMeta(projectId, {
          status: 'paused',
          pipelineStage: 'idle',
          pipelineNote: `Đã tạm dừng sau khi trích xuất ${workingEntries.length} dòng.`,
          estimatedFinishAt: undefined,
        });
        return;
      }

      // 2. Dịch toàn bộ bằng AI (nếu chọn chế độ AI)
      const pendingEntries = workingEntries.filter(
        (entry) =>
          entry.status !== 'skipped' &&
          (entry.status !== 'translated' || !entry.target.trim()),
      );

      // Tự động bỏ qua các mục thực chất là dữ liệu JSON/code số liệu để tránh kẹt
      const autoSkippedCodeIds: string[] = [];
      const untranslated: TranslationEntry[] = [];
      for (const item of pendingEntries) {
        if (looksLikeNonTranslatableCode(item.source)) {
          autoSkippedCodeIds.push(item.id);
        } else {
          untranslated.push(item);
        }
      }

      if (autoSkippedCodeIds.length > 0) {
        const skipSet = new Set(autoSkippedCodeIds);
        workingEntries = workingEntries.map((item) =>
          skipSet.has(item.id) ? { ...item, target: '', status: 'skipped' } : item,
        );
        handleMarkEntriesSkipped(autoSkippedCodeIds);
      }

      let runtimeSkippedCount = autoSkippedCodeIds.length;

      if (untranslated.length > 0) {
        if (targetProject.translationMode !== 'ai') {
          patchProjectMeta(projectId, {
            status: 'in-progress',
            pipelineStage: 'idle',
            pipelineNote: `Đã trích xuất xong ${workingEntries.length} dòng. Dự án đang ở chế độ Dịch thủ công — hãy bấm "Xem / Sửa chữ" để dịch hoặc bấm "Chỉnh sửa" để chuyển sang AI.`,
            estimatedFinishAt: undefined,
          });
          return;
        }

        const providerId: AIProvider = targetProject.aiProvider ?? 'gemini';
        const providerModels =
          providerId === 'chatgpt'
            ? (aiDiscovery?.chatgpt.models ?? [])
            : (aiDiscovery?.gemini.models ?? []);
        const resolvedModel =
          targetProject.aiModel && providerModels.some((m) => m.id === targetProject.aiModel)
            ? targetProject.aiModel
            : (providerModels[0]?.id ?? targetProject.aiModel ?? 'gemini-3.5-flash-lite');

        const activeStyle = TRANSLATION_STYLES.find((s) => s.name === targetProject.profile);
        const projectGlossary = glossaryTerms
          .filter((term) => term.scope === 'shared' || term.scope === projectId)
          .map((term) => ({
            source: term.source,
            target: term.target,
            notes: term.notes,
          }));

        let activeBrief: GameLocalizationBrief | undefined = targetProject.localizationBrief;
        if (!activeBrief) {
          const sampleEntries = buildSampleEntriesForBrief(workingEntries);
          if (sampleEntries.length > 0) {
            patchProjectMeta(projectId, {
              pipelineStage: 'translating',
              pipelineNote: `Bước 2/2: Đang tìm hiểu nội dung game "${targetProject.game.name}", cốt truyện & cảm xúc để dịch sát nghĩa...`,
            });
            try {
              activeBrief = await window.hokavh.analyzeGameLocalizationContext({
                provider: providerId,
                model: resolvedModel,
                sourceLanguage: targetProject.sourceLanguage,
                targetLanguage: targetProject.targetLanguage,
                styleName: targetProject.profile,
                styleSummary: activeStyle?.summary,
                customStyleNote: targetProject.customStyleNote,
                gameName: targetProject.game.name,
                engine: targetProject.game.engine,
                sampleEntries,
                openaiApiKey: settings.chatgptApiKey,
                geminiApiKey: settings.geminiApiKey,
              });
              patchProjectMeta(projectId, { localizationBrief: activeBrief });
            } catch {
              // Tiếp tục dịch bình thường nếu bước phân tích ngữ cảnh tạm thời lỗi
            }
          }
        }

        if (cancelAutoProjectsRef.current.has(projectId)) {
          patchProjectMeta(projectId, {
            status: 'paused',
            pipelineStage: 'idle',
            pipelineNote: `Đã tạm dừng ở 0/${workingEntries.length} dòng. Hồ sơ ngữ cảnh game đã được lưu.`,
            estimatedFinishAt: undefined,
          });
          return;
        }

        const neighborMap = buildNeighborContextMap(workingEntries);
        const plan = buildTranslationPlan(untranslated, workingEntries);
        const sourceDraftMap = new Map<string, string>();
        for (const item of workingEntries) {
          if (item.status === 'translated' && item.target.trim()) {
            if (!sourceDraftMap.has(item.source)) {
              sourceDraftMap.set(item.source, item.target);
            }
          }
        }

        const applyResultsToWorking = (
          items: Array<{ id: string; target: string }>,
        ): number => {
          if (items.length === 0) return 0;
          const expanded = new Map<string, string>();
          const entryById = new Map(workingEntries.map((e) => [e.id, e]));

          for (const res of items) {
            if (!res.target.trim()) continue;
            expanded.set(res.id, res.target);
            const origin = entryById.get(res.id);
            if (origin && !sourceDraftMap.has(origin.source)) {
              sourceDraftMap.set(origin.source, res.target);
            }
            const peers = plan.sameContextPeersByRepId.get(res.id) ?? [];
            for (const peer of peers) {
              expanded.set(peer.id, res.target);
            }
          }

          if (expanded.size === 0) return 0;
          workingEntries = workingEntries.map((item) => {
            const translatedTarget = expanded.get(item.id);
            return translatedTarget !== undefined
              ? {
                  ...item,
                  target: translatedTarget,
                  status: 'translated',
                }
              : item;
          });
          handleApplyBatchTranslations(
            Array.from(expanded.entries()).map(([id, target]) => ({ id, target })),
          );
          return expanded.size;
        };

        if (plan.instantMatches.length > 0) {
          applyResultsToWorking(plan.instantMatches);
        }

        const primaryChunks = chunkTranslationEntries(plan.primaryQueue, 20, 3200);
        const verifyChunks = chunkTranslationEntries(plan.crossContextPending, 30, 3400);
        const totalBatches = primaryChunks.length + verifyChunks.length;
        const aiStartMs = currentTimestampMs();
        let translatedSoFar = workingEntries.filter(
          (item) => item.status === 'skipped' || item.target.trim().length > 0,
        ).length;
        let completedBatches = 0;

        patchProjectMeta(projectId, {
          pipelineStage: 'translating',
          pipelineNote: `Bước 2/2: Đã tái sử dụng ${plan.instantMatches.length} câu trùng · Đang gọi AI (${resolvedModel}) dịch ${translatedSoFar}/${workingEntries.length} dòng...`,
          estimatedFinishAt: new Date(
            currentTimestampMs() + Math.max(1, totalBatches) * 2_200 + 4_000,
          ).toISOString(),
        });

        const translateChunkWithRecovery = async (
          subEntries: Array<TranslationEntry & { draftTarget?: string }>,
        ): Promise<{ model: string; results: Array<{ id: string; target: string }> }> => {
          const payload = {
            provider: providerId,
            model: resolvedModel,
            sourceLanguage: targetProject.sourceLanguage,
            targetLanguage: targetProject.targetLanguage,
            styleName: targetProject.profile,
            styleSummary: activeStyle?.summary,
            customStyleNote: targetProject.customStyleNote,
            gameName: targetProject.game.name,
            localizationBrief: activeBrief,
            entries: subEntries.map((item) => {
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
          };

          try {
            return await window.hokavh.translateEntriesWithAI(payload);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const isTransient =
              /429|503|timeout|abort|fetch failed|reset|json|syntax|unterminated|unexpected|cắt/i.test(
                msg,
              );
            if (!isTransient) throw err;

            await new Promise((resolve) => window.setTimeout(resolve, 2500));
            if (cancelAutoProjectsRef.current.has(projectId)) {
              return { model: resolvedModel, results: [] };
            }

            if (subEntries.length > 1) {
              const mid = Math.ceil(subEntries.length / 2);
              const firstHalf = await translateChunkWithRecovery(subEntries.slice(0, mid));
              const secondHalf = cancelAutoProjectsRef.current.has(projectId)
                ? { model: firstHalf.model, results: [] }
                : await translateChunkWithRecovery(subEntries.slice(mid));
              return {
                model: secondHalf.model || firstHalf.model,
                results: [...firstHalf.results, ...secondHalf.results],
              };
            }

            try {
              return await window.hokavh.translateEntriesWithAI(payload);
            } catch {
              const failedEntry = subEntries[0];
              if (failedEntry) {
                runtimeSkippedCount += 1;
                workingEntries = workingEntries.map((item) =>
                  item.id === failedEntry.id ? { ...item, target: '', status: 'skipped' } : item,
                );
                handleMarkEntriesSkipped([failedEntry.id]);
              }
              return { model: resolvedModel, results: [] };
            }
          }
        };

        const runBatches = async (
          batches: Array<Array<TranslationEntry & { draftTarget?: string }>>,
          stageLabel: string,
        ) => {
          for (const chunk of batches) {
            if (cancelAutoProjectsRef.current.has(projectId)) {
              patchProjectMeta(projectId, {
                status: 'paused',
                pipelineStage: 'idle',
                pipelineNote: `Đã tạm dừng ở ${translatedSoFar}/${workingEntries.length} dòng. Dữ liệu đã dịch được lưu an toàn.`,
                estimatedFinishAt: undefined,
              });
              return false;
            }

            const preparedChunk = chunk.map((item) => ({
              ...item,
              draftTarget: item.draftTarget ?? sourceDraftMap.get(item.source),
            }));

            const response = await translateChunkWithRecovery(preparedChunk);
            applyResultsToWorking(response.results);

            completedBatches += 1;
            translatedSoFar = workingEntries.filter(
              (item) => item.status === 'skipped' || item.target.trim().length > 0,
            ).length;

            const elapsedMs = Math.max(500, currentTimestampMs() - aiStartMs);
            const msPerBatch = elapsedMs / Math.max(1, completedBatches);
            const remainingBatches = Math.max(0, totalBatches - completedBatches);
            const etaIso = new Date(
              currentTimestampMs() + remainingBatches * msPerBatch + 2_000,
            ).toISOString();

            patchProjectMeta(projectId, {
              pipelineStage: 'translating',
              pipelineNote: `Bước 2/2 (${stageLabel}): Đã xử lý ${translatedSoFar}/${workingEntries.length} dòng (${response.model})${runtimeSkippedCount > 0 ? ` · bỏ qua ${runtimeSkippedCount} mục lỗi` : ''}...`,
              estimatedFinishAt: etaIso,
            });

            if (!cancelAutoProjectsRef.current.has(projectId) && remainingBatches > 0) {
              await new Promise((resolve) => window.setTimeout(resolve, 250));
            }
          }
          return true;
        };

        const primaryOk = await runBatches(primaryChunks, 'Dịch câu gốc');
        if (!primaryOk) return;

        if (verifyChunks.length > 0) {
          const verifyOk = await runBatches(verifyChunks, 'Kiểm tra ngữ cảnh lặp');
          if (!verifyOk) return;
        }

        // Lượt quét bù cuối cùng để đảm bảo không bỏ sót bất kỳ câu đơn giản nào
        const leftoverUntranslated = workingEntries.filter(
          (item) =>
            item.status !== 'skipped' &&
            (item.status !== 'translated' || !item.target.trim()),
        );
        if (leftoverUntranslated.length > 0 && !cancelAutoProjectsRef.current.has(projectId)) {
          const recoveryChunks = chunkTranslationEntries(leftoverUntranslated, 10, 2000);
          const recoveryOk = await runBatches(recoveryChunks, 'Dịch bù câu còn sót');
          if (!recoveryOk) return;
        }
      }

      if (cancelAutoProjectsRef.current.has(projectId)) {
        patchProjectMeta(projectId, {
          status: 'paused',
          pipelineStage: 'idle',
          pipelineNote: 'Đã tạm dừng quy trình dịch.',
          estimatedFinishAt: undefined,
        });
        return;
      }

      const finalTranslatedCount = workingEntries.filter(
        (item) => item.status === 'skipped' || item.target.trim().length > 0,
      ).length;
      const remainingAfterAll = Math.max(0, workingEntries.length - finalTranslatedCount);
      const finishedIso = new Date().toISOString();

      patchProjectMeta(projectId, {
        status: remainingAfterAll === 0 ? 'completed' : 'in-progress',
        pipelineStage: 'done',
        completedAt: remainingAfterAll === 0 ? finishedIso : undefined,
        estimatedFinishAt: remainingAfterAll === 0 ? finishedIso : undefined,
        pipelineNote:
          remainingAfterAll === 0
            ? `Đã trích xuất & dịch xong ${finalTranslatedCount}/${workingEntries.length} dòng! Trạng thái hiện tại: Đang chờ đóng gói — hãy chuyển sang "Xem / Sửa chữ" để rà soát hoặc bấm "Đóng gói ngay".`
            : `Đã dịch ${finalTranslatedCount}/${workingEntries.length} dòng (còn ${remainingAfterAll} dòng chưa dịch). Hãy bấm "Tiếp tục" hoặc mở "Xem / Sửa chữ" để hoàn tất trước khi đóng gói.`,
      });
    } catch (error) {
      const rawMsg =
        error instanceof Error ? error.message : 'Không thể hoàn tất quy trình tự động.';
      const friendlyMsg = rawMsg
        .replace(/^Error invoking remote method '[^']+':\s*/i, '')
        .replace(/^Error:\s*/i, '');
      patchProjectMeta(projectId, {
        status: 'paused',
        pipelineStage: 'error',
        pipelineNote: `Tạm dừng: ${friendlyMsg}. Bấm "Tiếp tục" để dịch nối từ phần chưa xong.`,
        estimatedFinishAt: undefined,
      });
    } finally {
      cancelAutoProjectsRef.current.delete(projectId);
    }
  };

  const handleChangeProjectProfile = (projectId: string, profile: string) => {
    setProjects((current) =>
      current.map((project) =>
        project.id === projectId
          ? { ...project, profile, updatedAt: new Date().toISOString() }
          : project,
      ),
    );
  };

  const handleChangeProjectTranslationMethod = (
    projectId: string,
    translationMode: TranslationMode,
    aiProvider?: AIProvider,
    aiModel?: string,
  ) => {
    setProjects((current) =>
      current.map((project) =>
        project.id === projectId
          ? {
              ...project,
              translationMode,
              aiProvider: translationMode === 'ai' ? aiProvider : undefined,
              aiModel: translationMode === 'ai' ? aiModel : undefined,
              updatedAt: new Date().toISOString(),
            }
          : project,
      ),
    );
  };

  const syncProjectCounts = (projectId: string, nextEntries: TranslationEntry[]) => {
    const projectLines = nextEntries.filter((entry) => entry.projectId === projectId);
    const translatedLines = projectLines.filter(
      (entry) => entry.status === 'translated' || entry.status === 'skipped',
    ).length;
    setProjects((current) =>
      current.map((project) =>
        project.id === projectId
          ? {
              ...project,
              translatedLines,
              totalLines: projectLines.length,
              updatedAt: new Date().toISOString(),
            }
          : project,
      ),
    );
  };

  const handleMarkEntriesSkipped = (entryIds: string[]) => {
    if (entryIds.length === 0) return;
    const idSet = new Set(entryIds);
    setEntries((current) => {
      const touchedProjects = new Set<string>();
      const next = current.map((entry) => {
        if (!idSet.has(entry.id)) return entry;
        touchedProjects.add(entry.projectId);
        return { ...entry, target: '', status: 'skipped' as const };
      });
      touchedProjects.forEach((pid) => syncProjectCounts(pid, next));
      return next;
    });
  };

  const handleExtractComplete = (projectId: string, extractedEntries: TranslationEntry[]) => {
    setEntries((current) => {
      const existingForProject = current.filter((item) => item.projectId === projectId);
      const preservedByKey = new Map<string, TranslationEntry>();
      for (const item of existingForProject) {
        const key = `${item.file}::${item.context}::${item.source}`;
        if (!preservedByKey.has(key) && item.target.trim().length > 0) {
          preservedByKey.set(key, item);
        }
      }

      const merged = extractedEntries.map((item) => {
        const key = `${item.file}::${item.context}::${item.source}`;
        const prev = preservedByKey.get(key);
        return prev
          ? {
              ...item,
              target: prev.target,
              status: prev.status,
            }
          : item;
      });

      const remaining = current.filter((item) => item.projectId !== projectId);
      const next = [...merged, ...remaining];
      syncProjectCounts(projectId, next);
      return next;
    });
  };

  const handleAddSampleEntries = (projectId: string) => {
    const project = projects.find((item) => item.id === projectId);
    if (!project) return;

    const sample: TranslationEntry[] = [
      {
        id: crypto.randomUUID(),
        projectId,
        file: 'dialogue/intro.json',
        context: 'Hội thoại mở đầu',
        source: 'Hey {player}, are you sure you want to enter the dark forest alone?',
        target: '',
        status: 'untranslated',
      },
      {
        id: crypto.randomUUID(),
        projectId,
        file: 'ui/menu.json',
        context: 'Menu tạm dừng',
        source: 'Resume Game',
        target: 'Tiếp tục chơi',
        status: 'translated',
      },
      {
        id: crypto.randomUUID(),
        projectId,
        file: 'items/consumables.json',
        context: 'Mô tả vật phẩm',
        source: 'Healing Potion: Restores %d HP.',
        target: '',
        status: 'needs-review',
      },
    ];

    handleExtractComplete(projectId, sample);
  };

  const handleUpdateEntry = (entryId: string, target: string, status: TranslationLineStatus) => {
    setEntries((current) => {
      let targetProjectId = '';
      const next = current.map((entry) => {
        if (entry.id !== entryId) return entry;
        targetProjectId = entry.projectId;
        return { ...entry, target, status };
      });
      if (targetProjectId) {
        syncProjectCounts(targetProjectId, next);
      }
      return next;
    });
  };

  const handleApplyBatchTranslations = (results: Array<{ id: string; target: string }>) => {
    const resultMap = new Map(results.map((item) => [item.id, item.target]));
    setEntries((current) => {
      const touchedProjects = new Set<string>();
      const next = current.map((entry) => {
        const translated = resultMap.get(entry.id);
        if (translated === undefined) return entry;
        touchedProjects.add(entry.projectId);
        return {
          ...entry,
          target: translated,
          status: translated.trim() ? ('translated' as const) : entry.status,
        };
      });
      touchedProjects.forEach((projectId) => syncProjectCounts(projectId, next));
      return next;
    });
  };

  const handleAddGlossaryTerm = (termData: Omit<GlossaryTerm, 'id'>) => {
    setGlossaryTerms((current) => [{ ...termData, id: crypto.randomUUID() }, ...current]);
  };

  const handleDeleteGlossaryTerm = (id: string) => {
    setGlossaryTerms((current) => current.filter((term) => term.id !== id));
  };

  const handleCreateBackup = async (gameId: string, note: string): Promise<string> => {
    const game = games.find((item) => item.id === gameId);
    if (!game) {
      throw new Error('Không tìm thấy game trong thư viện.');
    }

    const result = await window.hokavh.createGameBackup({
      gameName: game.name,
      gamePath: game.path,
      backupsDir: settings.backupsDir,
    });

    const record: BackupRecord = {
      id: crypto.randomUUID(),
      gameId: game.id,
      gameName: game.name,
      platform: game.platform ?? 'Bản rời (DRM-Free)',
      gamePath: game.path,
      backupFolderPath: result.backupFolderPath,
      createdAt: new Date().toISOString(),
      sizeLabel: result.sizeLabel,
      note,
      status: 'ready',
    };
    setBackups((current) => [record, ...current]);
    return `Đã sao lưu "${game.name}" (${result.sizeLabel}) vào ${result.backupFolderPath}.`;
  };

  const handlePackageBuilt = (pkg: BuiltPackageRecord) => {
    setBuiltPackages((current) => [
      pkg,
      ...current.filter((item) => item.packageId !== pkg.packageId),
    ]);
    setProjects((current) =>
      current.map((project) =>
        project.id === pkg.projectId
          ? {
              ...project,
              pipelineStage: 'idle',
              pipelineNote:
                'Đã đóng gói bản Việt hóa xong! Đang chờ chuyển sang mục "Cài đặt bản Việt hóa" để cài vào game.',
              updatedAt: new Date().toISOString(),
            }
          : project,
      ),
    );
  };

  const handleImportShareablePackage = async (options?: {
    sourceFilePath?: string;
    password?: string;
  }): Promise<{
    record?: BuiltPackageRecord;
    needsPassword?: boolean;
    wrongPassword?: boolean;
    sourceFilePath?: string;
  } | null> => {
    if (!window.hokavh?.importShareablePackage) return null;
    const imported = await window.hokavh.importShareablePackage({
      projectsDir: settings.projectsDir,
      ...(options?.sourceFilePath ? { sourceFilePath: options.sourceFilePath } : {}),
      ...(options?.password ? { password: options.password } : {}),
    });
    if (!imported) return null;
    if (imported.needsPassword) {
      return {
        needsPassword: true,
        wrongPassword: imported.wrongPassword,
        sourceFilePath: imported.importedFrom,
      };
    }

    const normalizeName = (value: string) =>
      value.toLowerCase().replace(/[^a-z0-9]+/gi, '').trim();
    const matchedGame = games.find(
      (game) => normalizeName(game.name) === normalizeName(imported.gameName),
    );

    const record: BuiltPackageRecord = {
      packageId: imported.packageId,
      packageName: imported.packageName,
      packageDir: imported.packageDir,
      projectId: imported.projectId,
      gameId: matchedGame?.id ?? 'imported',
      gameName: imported.gameName,
      engine: imported.engine,
      version: imported.version,
      filesWritten: imported.filesWritten,
      translatedCount: imported.translatedCount,
      builtAt: imported.builtAt,
      imported: true,
      containsProxyDll: imported.containsProxyDll,
    };

    handlePackageBuilt(record);
    return { record };
  };

  const handleInstallBuiltPackage = async (
    gameId: string,
    packageDir: string,
    shouldBackup: boolean,
  ): Promise<string> => {
    const game = games.find((item) => item.id === gameId);
    if (!game) {
      throw new Error('Không tìm thấy game trong thư viện.');
    }

    const res = await window.hokavh.installLocalizationPackage({
      packageDir,
      gamePath: game.path,
      gameName: game.name,
      backupsDir: settings.backupsDir,
      autoBackup: shouldBackup,
    });

    if (res.backupFolderPath) {
      const record: BackupRecord = {
        id: crypto.randomUUID(),
        gameId: game.id,
        gameName: game.name,
        platform: game.platform ?? 'Bản rời (DRM-Free)',
        gamePath: game.path,
        backupFolderPath: res.backupFolderPath,
        createdAt: new Date().toISOString(),
        sizeLabel: 'Tự động sao lưu trước khi cài',
        note: 'Sao lưu tự động trước khi cài bản Việt hóa',
        status: 'ready',
      };
      setBackups((current) => [record, ...current]);
    }

    setGames((current) =>
      current.map((item) => (item.id === gameId ? { ...item, status: 'translated' } : item)),
    );
    setProjects((current) =>
      current.map((project) =>
        project.game.id === gameId
          ? {
              ...project,
              status: 'completed',
              pipelineStage: 'done',
              completedAt: project.completedAt || new Date().toISOString(),
              pipelineNote: 'Đã cài bản Việt hóa vào game thành công!',
              game: { ...project.game, status: 'translated' },
              updatedAt: new Date().toISOString(),
            }
          : project,
      ),
    );

    return res.message;
  };

  const handleUninstallPatch = async (gameId: string): Promise<string> => {
    const game = games.find((item) => item.id === gameId);
    if (!game) {
      throw new Error('Không tìm thấy game trong thư viện.');
    }

    const res = await window.hokavh.uninstallLocalizationPackage({
      gamePath: game.path,
    });

    if (res.deletedBackup && res.backupFolderPath) {
      setBackups((current) =>
        current.filter((item) => item.backupFolderPath !== res.backupFolderPath),
      );
    }

    setGames((current) =>
      current.map((item) => (item.id === gameId ? { ...item, status: 'not-started' } : item)),
    );
    setProjects((current) =>
      current.map((project) =>
        project.game.id === gameId
          ? {
              ...project,
              pipelineStage: 'idle',
              pipelineNote:
                'Đã gỡ bản Việt hóa khỏi game. Gói đóng gói vẫn sẵn sàng — đang chờ cài lại nếu cần.',
              game: { ...project.game, status: 'not-started' },
              updatedAt: new Date().toISOString(),
            }
          : project,
      ),
    );

    return res.deletedBackup
      ? `Đã gỡ bản Việt hóa cho "${game.name}" (${res.removedFilesCount} tệp đã dọn/khôi phục & đã tự động xóa bản sao lưu gốc tạm).`
      : `Đã gỡ bản Việt hóa cho "${game.name}" (${res.removedFilesCount} tệp đã dọn/khôi phục).`;
  };

  const handleRestoreBackup = async (backupId: string): Promise<string> => {
    const record = backups.find((item) => item.id === backupId);
    if (!record) {
      throw new Error('Không tìm thấy bản sao lưu.');
    }

    let restoredCount = 0;
    if (record.backupFolderPath && window.hokavh?.restoreGameBackup) {
      const res = await window.hokavh.restoreGameBackup({
        backupFolderPath: record.backupFolderPath,
      });
      restoredCount = res.restoredFilesCount;
    }

    setBackups((current) =>
      current.map((item) => (item.id === backupId ? { ...item, status: 'restored' } : item)),
    );
    setGames((current) =>
      current.map((game) =>
        game.id === record.gameId ? { ...game, status: 'not-started' } : game,
      ),
    );
    return `Đã khôi phục ${restoredCount} tệp gốc cho "${record.gameName}".`;
  };

  const handleDeleteBackup = (backupId: string) => {
    setBackups((current) => current.filter((item) => item.id !== backupId));
  };

  const renderPageFor = (page: string) => {
    switch (page) {
      case 'Tổng quan':
        return (
          <DashboardPage
            games={games}
            projects={projects}
            builtPackages={builtPackages}
            onNavigate={navigateTo}
            onOpenProjectEditor={(projectId) => {
              setActiveProjectId(projectId);
              navigateTo('Trình biên tập bản dịch');
            }}
          />
        );
      case 'Thư viện game':
        return (
          <GameLibraryPage
            games={games}
            projects={projects}
            builtPackages={builtPackages}
            onAddGame={handleAddGame}
            onAddMultipleGames={handleAddMultipleGames}
            onRemoveGame={handleRemoveGame}
            onCreateProjectForGame={(game) => {
              setPreselectedGameForProject(game.id);
              navigateTo('Dự án Việt hóa');
            }}
          />
        );
      case 'Dự án Việt hóa':
        return (
          <ProjectListPage
            games={games}
            projects={projects}
            builtPackages={builtPackages}
            preselectedGameId={preselectedGameForProject}
            defaultProfile={settings.defaultProfile}
            aiDiscovery={aiDiscovery}
            googleAccount={googleAccount}
            nowMs={currentTime.getTime()}
            onRefreshAIModels={() => refreshAIModels()}
            onSignInGoogle={handleSignInGoogle}
            onOpenSettings={() => navigateTo('Cài đặt')}
            onCreateProject={handleCreateProject}
            onEditProject={handleEditProject}
            onDeleteProject={handleDeleteProject}
            onStartAutoPipeline={(projectId) => void handleStartAutoPipeline(projectId)}
            onStopAutoPipeline={handleStopAutoPipeline}
            onOpenEditor={(projectId) => {
              setActiveProjectId(projectId);
              navigateTo('Trình biên tập bản dịch');
            }}
            onGoToPackaging={(projectId) => {
              setActiveProjectId(projectId);
              navigateTo('Đóng gói & Kiểm tra');
            }}
            onGoToInstaller={() => navigateTo('Cài đặt bản Việt hóa')}
            onGoToGameLibrary={() => navigateTo('Thư viện game')}
          />
        );
      case 'Trích xuất dữ liệu':
        return (
          <ExtractionPage
            projects={projects}
            activeProjectId={activeProjectId}
            onSelectProject={setActiveProjectId}
            onGoToProjects={() => navigateTo('Dự án Việt hóa')}
            onExtractComplete={handleExtractComplete}
            onOpenEditor={() => navigateTo('Trình biên tập bản dịch')}
          />
        );
      case 'Trình biên tập bản dịch':
        return (
          <TranslationEditorPage
            projects={projects}
            activeProjectId={activeProjectId}
            entries={entries}
            glossaryTerms={glossaryTerms}
            settings={settings}
            aiDiscovery={aiDiscovery}
            onSelectProject={setActiveProjectId}
            onChangeProjectProfile={handleChangeProjectProfile}
            onChangeTranslationMethod={handleChangeProjectTranslationMethod}
            onUpdateEntry={handleUpdateEntry}
            onApplyBatchTranslations={handleApplyBatchTranslations}
            onUpdateProjectBrief={(projectId, brief) =>
              patchProjectMeta(projectId, { localizationBrief: brief })
            }
            onAddSampleEntries={handleAddSampleEntries}
            onGoToProjects={() => navigateTo('Dự án Việt hóa')}
            onGoToExtraction={() => navigateTo('Trích xuất dữ liệu')}
          />
        );
      case 'Bảng thuật ngữ':
        return (
          <GlossaryPage
            terms={glossaryTerms}
            projects={projects}
            onAddTerm={handleAddGlossaryTerm}
            onDeleteTerm={handleDeleteGlossaryTerm}
          />
        );
      case 'Quản lý phông chữ':
        return (
          <FontManagerPage
            projects={projects}
            activeProjectId={activeProjectId}
            fontConfig={fontConfig}
            onSelectProject={setActiveProjectId}
            onChangeFontConfig={setFontConfig}
            onGoToProjects={() => navigateTo('Dự án Việt hóa')}
          />
        );
      case 'Đóng gói & Kiểm tra':
        return (
          <PackagingPage
            projects={projects}
            activeProjectId={activeProjectId}
            entries={entries}
            fontConfig={fontConfig}
            settings={settings}
            builtPackages={builtPackages}
            checkedProjectIds={checkedProjectIds}
            onMarkProjectChecked={handleMarkProjectChecked}
            onSelectProject={setActiveProjectId}
            onPackageBuilt={handlePackageBuilt}
            onGoToProjects={() => navigateTo('Dự án Việt hóa')}
            onGoToInstaller={() => navigateTo('Cài đặt bản Việt hóa')}
          />
        );
      case 'Cài đặt bản Việt hóa':
        return (
          <InstallerPage
            games={games}
            projects={projects}
            builtPackages={builtPackages}
            autoBackupEnabled={settings.autoBackupBeforeInstall}
            onInstallBuiltPackage={handleInstallBuiltPackage}
            onUninstallPatch={handleUninstallPatch}
            onImportPackage={handleImportShareablePackage}
            onGoToLibrary={() => navigateTo('Thư viện game')}
            onGoToPackaging={() => navigateTo('Đóng gói & Kiểm tra')}
          />
        );
      case 'Quản lý sao lưu':
        return (
          <BackupPage
            games={games}
            backups={backups}
            onCreateBackup={handleCreateBackup}
            onRestoreBackup={handleRestoreBackup}
            onDeleteBackup={handleDeleteBackup}
            onGoToLibrary={() => navigateTo('Thư viện game')}
          />
        );
      case 'Cài đặt':
        return (
          <SettingsPage
            settings={settings}
            appVersion={appVersion}
            envSummary={envSummary}
            updateCheck={updateCheck}
            isCheckingUpdates={isCheckingUpdates}
            isDownloadingUpdate={isDownloadingUpdate}
            updateProgress={updateProgress}
            updateError={updateError}
            googleAccount={googleAccount}
            aiDiscovery={aiDiscovery}
            authError={authError}
            isSigningInGoogle={isSigningInGoogle}
            isCheckingModels={isCheckingModels}
            onUpdateSettings={setSettings}
            onSignInGoogle={handleSignInGoogle}
            onSignOutGoogle={handleSignOutGoogle}
            onSaveGoogleOAuthConfig={handleSaveGoogleOAuthConfig}
            onRefreshAIModels={() => refreshAIModels()}
            onCheckUpdates={handleCheckUpdates}
            onOpenUpdateDownload={handleOpenUpdateDownload}
          />
        );
      case 'Giới thiệu':
        return <AboutPage onNavigate={navigateTo} />;
      default:
        return null;
    }
  };

  return (
    <div className="app-shell">
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
        <button
          type="button"
          className="brand brand-toggle"
          onClick={() => setCollapsed((prev) => !prev)}
          title={collapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
          aria-label={collapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'}
          aria-expanded={!collapsed}
        >
          <img className="brand-logo" src="./images/hokavh-logo.png" alt="" />

          {!collapsed && (
            <div className="brand-name">
              <strong>HOKAVH</strong>
              <span>GAME LOCALIZATION TOOLKIT</span>
            </div>
          )}
        </button>

        <nav className="navigation">
          {sections.map((section) => (
            <div className="nav-section" key={section}>
              {!collapsed && <div className="nav-heading">{section}</div>}

              {navigation
                .filter((item) => item.section === section)
                .map((item) => (
                  <button
                    key={item.label}
                    className={`nav-item ${activePage === item.label ? 'active' : ''}`}
                    onClick={() => navigateTo(item.label)}
                    title={collapsed ? item.label : undefined}
                    aria-current={activePage === item.label ? 'page' : undefined}
                  >
                    <span className="nav-icon">{item.icon}</span>
                    {!collapsed && <span>{item.label}</span>}
                  </button>
                ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span className="version-label">Phiên bản {appVersion}</span>
        </div>
      </aside>

      <div className="workspace-shell">
        <header className="topbar">
          <div className="breadcrumb">
            <span>HOKAVH</span>
            <span className="breadcrumb-separator">/</span>
            <strong>{activePage}</strong>
          </div>

          <div className="topbar-actions">
            {updateCheck?.hasUpdate && (
              <button
                type="button"
                onClick={() => navigateTo('Cài đặt')}
                style={{
                  border: '1px solid rgba(229, 72, 77, 0.45)',
                  background: 'rgba(229, 72, 77, 0.14)',
                  color: '#ff9ca0',
                  borderRadius: 999,
                  padding: '4px 10px',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {isDownloadingUpdate
                  ? `Đang cập nhật (${updateProgress?.percent ?? 0}%)`
                  : `Có bản mới v${updateCheck.latestVersion}`}
              </button>
            )}

            <div className="topbar-datetime">{formatHeaderDateTime(currentTime)}</div>

            <div className="topbar-status-row">
              <div
                className="status-indicator"
                style={{
                  background: googleAccount?.signedIn ? '#50c58a' : '#eabf70',
                }}
              />
              <button
                type="button"
                onClick={() => navigateTo('Cài đặt')}
                style={{
                  border: 0,
                  background: 'transparent',
                  color: 'var(--text-secondary)',
                  padding: 0,
                }}
              >
                {googleAccount?.signedIn
                  ? `Đã đăng nhập: ${googleAccount.email}`
                  : 'Chưa đăng nhập Google'}
              </button>
            </div>
          </div>
        </header>

        <div className="tab-mains-host">
          {visitedPages.map((page) => (
            <main
              key={page}
              data-tab={page}
              className="main-area"
              hidden={activePage !== page}
            >
              <div className="page-content">{renderPageFor(page)}</div>
            </main>
          ))}
        </div>
      </div>
    </div>
  );
}

function DashboardPage({
  games,
  projects,
  builtPackages,
  onNavigate,
  onOpenProjectEditor,
}: {
  games: Game[];
  projects: LocalizationProject[];
  builtPackages: BuiltPackageRecord[];
  onNavigate: (page: string) => void;
  onOpenProjectEditor: (projectId: string) => void;
}) {
  const completedProjects = useMemo(
    () => projects.filter((project) => project.status === 'completed').length,
    [projects],
  );
  const installedGames = useMemo(
    () => games.filter((game) => game.status === 'translated').length,
    [games],
  );

  return (
    <div className="dashboard-page">
      <PageHeader
        eyebrow="TRUNG TÂM ĐIỀU KHIỂN"
        title="Tổng quan"
        description="Việt hóa các tựa game chưa có tiếng Việt (Steam, Epic, Xbox hoặc bản rời) với phong cách dịch bạn yêu thích."
        actions={<Button onClick={() => onNavigate('Thư viện game')}>+ Thêm game</Button>}
      />

      <div className="stats-grid">
        <StatCard
          label="Tổng số dự án"
          value={String(projects.length)}
          description="Dự án Việt hóa đã tạo"
          icon="▤"
        />

        <StatCard
          label="Thư viện game"
          value={String(games.length)}
          description="Trò chơi đã thêm trên máy"
          icon="▣"
        />

        <StatCard
          label="Dự án hoàn thành"
          value={String(completedProjects)}
          description="Dự án đã dịch xong"
          icon="✎"
        />

        <StatCard
          label="Bản Việt hóa đã cài"
          value={String(installedGames)}
          description="Trò chơi sẵn sàng vào chơi"
          icon="⇧"
        />
      </div>

      <div className="dashboard-grid">
        <Card className="panel">
          <div className="panel-heading">
            <div>
              <h2>Dự án gần đây</h2>
              <p>Các dự án Việt hóa bạn đang thực hiện</p>
            </div>

            <Button variant="ghost" size="sm" onClick={() => onNavigate('Dự án Việt hóa')}>
              Xem tất cả
            </Button>
          </div>

          {projects.length > 0 ? (
            <div className="quick-links">
              {projects.slice(0, 4).map((project) => {
                const progress =
                  project.totalLines > 0
                    ? Math.round((project.translatedLines / project.totalLines) * 100)
                    : 0;
                const wf = resolveProjectWorkflowState(project, games, builtPackages);
                return (
                  <button
                    key={project.id}
                    type="button"
                    className="quick-link"
                    onClick={() => onOpenProjectEditor(project.id)}
                  >
                    <span className="quick-link-icon">▤</span>
                    <span className="quick-link-text">
                      <strong>{project.name}</strong>
                      <small>
                        {project.game.name} · {project.game.engine} · Phong cách: {project.profile}{' '}
                        · {progress}%
                      </small>
                    </span>
                    <Badge variant={wf.badgeVariant}>{wf.badgeLabel}</Badge>
                    <span className="quick-link-arrow">→</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="empty-state">
              <div className="empty-icon">▤</div>
              <h3>Chưa có dự án nào</h3>
              <p>Thêm một trò chơi từ máy của bạn, sau đó tạo dự án Việt hóa đầu tiên để bắt đầu.</p>

              <Button variant="secondary" size="sm" onClick={() => onNavigate('Thư viện game')}>
                Mở thư viện game
              </Button>
            </div>
          )}
        </Card>

        <Card className="panel">
          <div className="panel-heading">
            <div>
              <h2>Năng lực & Giới hạn Engine</h2>
              <p>Phạm vi trích xuất, cách vá an toàn và giới hạn kỹ thuật của từng adapter</p>
            </div>
          </div>

          <div className="capability-list">
            {ENGINE_CAPABILITIES.map((cap) => (
              <div key={cap.id} className="capability-item">
                <div className="capability-item-head">
                  <strong>{cap.engine}</strong>
                  <Badge variant={cap.badgeVariant}>{cap.supportLabel}</Badge>
                </div>
                <div className="capability-item-formats">
                  <strong>Hỗ trợ:</strong> {cap.supportedFormats.join(' · ')}
                </div>
                <div className="capability-item-limit">
                  <strong>Cách vá:</strong> {cap.patchMode}
                </div>
                <div className="capability-item-limit">
                  <strong>Giới hạn:</strong> {cap.limitations}
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <div className="page-footer">
        <span>HOKAVH Game Localization Toolkit</span>
        <span>Hỗ trợ đa phong cách dịch · An toàn cho game bản quyền</span>
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  description,
  icon,
}: {
  label: string;
  value: string;
  description: string;
  icon: string;
}) {
  return (
    <Card className="stat-card">
      <div className="stat-card-top">
        <span>{label}</span>
        <span className="stat-icon">{icon}</span>
      </div>

      <strong>{value}</strong>
      <p>{description}</p>
    </Card>
  );
}

export default App;
