import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, PageHeader, Select } from '../../components/ui';
import { ProjectBanner } from '../../components/ui/ProjectBanner';
import { validateProjectEntries } from '../../utils/translation-validator';
import type {
  AppSettings,
  BuiltPackageRecord,
  FontConfig,
  LocalizationProject,
  TranslationEntry,
} from '../../types/workspace';

type PackagingPageProps = {
  projects: LocalizationProject[];
  activeProjectId: string;
  entries: TranslationEntry[];
  fontConfig: FontConfig;
  settings: AppSettings;
  builtPackages: BuiltPackageRecord[];
  checkedProjectIds?: string[];
  onMarkProjectChecked?: (projectId: string) => void;
  onSelectProject: (id: string) => void;
  onPackageBuilt: (pkg: BuiltPackageRecord) => void;
  onGoToProjects: () => void;
  onGoToInstaller: () => void;
};

type CheckStatus = 'pending' | 'passed' | 'warning';

export default function PackagingPage({
  projects,
  activeProjectId,
  entries,
  fontConfig,
  settings,
  builtPackages,
  checkedProjectIds = [],
  onMarkProjectChecked,
  onSelectProject,
  onPackageBuilt,
  onGoToProjects,
  onGoToInstaller,
}: PackagingPageProps) {
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? projects[0];
  const [packageVersion, setPackageVersion] = useState('1.0.0');
  const [preferSafeMod, setPreferSafeMod] = useState(settings.preferModPatchMode);
  const [addAndSelectVietnamese, setAddAndSelectVietnamese] = useState(true);
  const [showCreditsBanner, setShowCreditsBanner] = useState(true);
  const [appendTitleCredit, setAppendTitleCredit] = useState(false);
  const [useDirectXOverlay, setUseDirectXOverlay] = useState(true);
  const [overlayProxyName, setOverlayProxyName] = useState<'version.dll' | 'dxgi.dll'>(
    'version.dll',
  );
  const [overlayDllStatus, setOverlayDllStatus] = useState<OverlayDllStatus | null>(null);
  const [antiCheatScan, setAntiCheatScan] = useState<{
    path: string;
    result: AntiCheatScanResult;
  } | null>(null);
  const [creditsText, setCreditsText] = useState('Việt hóa bởi HOKAVH');
  const [releaseNotes, setReleaseNotes] = useState(
    'Bản Việt hóa hỗ trợ đầy đủ dấu tiếng Việt, giữ nguyên tệp gốc của game.',
  );
  const [localCheckedIds, setLocalCheckedIds] = useState<string[]>([]);
  const [isBuilding, setIsBuilding] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [zipPassword, setZipPassword] = useState('');
  const [showZipPassword, setShowZipPassword] = useState(false);
  const [exportedZipResult, setExportedZipResult] = useState<ShareZipExportResult | null>(null);
  const [buildError, setBuildError] = useState('');
  const [latestBuilt, setLatestBuilt] = useState<BuiltPackageRecord | null>(null);
  const [fontScan, setFontScan] = useState<{
    path: string;
    result: FontInspectionResult;
  } | null>(null);
  const [gameFontAudit, setGameFontAudit] = useState<{
    key: string;
    result: GameFontAuditResult;
  } | null>(null);

  const activeGamePath = activeProject?.game.path ?? '';
  const activeGameEngine = activeProject?.game.engine ?? '';
  const activeFontAuditKey = activeGamePath ? `${activeGamePath}::${activeGameEngine}` : '';
  const liveAntiCheat =
    antiCheatScan?.path === activeGamePath ? antiCheatScan.result : activeProject?.game.antiCheat;
  const antiCheatBlocked = Boolean(liveAntiCheat?.detected);
  const fontInspection =
    fontConfig.fontFilePath && fontScan?.path === fontConfig.fontFilePath ? fontScan.result : null;
  const liveFontAudit =
    activeFontAuditKey && gameFontAudit?.key === activeFontAuditKey ? gameFontAudit.result : null;

  useEffect(() => {
    const filePath = fontConfig.fontFilePath;
    if (!filePath || !window.hokavh?.inspectFontFile) return;
    let active = true;
    window.hokavh
      .inspectFontFile(filePath)
      .then((res) => {
        if (active) setFontScan({ path: filePath, result: res });
      })
      .catch(() => {
        // Bỏ qua khi không đọc được qua IPC
      });
    return () => {
      active = false;
    };
  }, [fontConfig.fontFilePath]);

  useEffect(() => {
    let active = true;
    window.hokavh
      ?.getOverlayDllStatus()
      .then((status) => {
        if (active) setOverlayDllStatus(status);
      })
      .catch(() => {
        // Bỏ qua khi không có IPC
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!activeGamePath || !window.hokavh?.scanAntiCheat) return;
    let active = true;
    window.hokavh
      .scanAntiCheat(activeGamePath)
      .then((res) => {
        if (!active) return;
        setAntiCheatScan({ path: activeGamePath, result: res });
        if (res.detected) {
          setUseDirectXOverlay(false);
        }
      })
      .catch(() => {
        // Bỏ qua khi không có IPC
      });
    return () => {
      active = false;
    };
  }, [activeGamePath]);

  useEffect(() => {
    if (!activeGamePath || !window.hokavh?.auditGameFonts) return;
    let active = true;
    const key = `${activeGamePath}::${activeGameEngine}`;
    window.hokavh
      .auditGameFonts({ gamePath: activeGamePath, engine: activeGameEngine })
      .then((res) => {
        if (active) setGameFontAudit({ key, result: res });
      })
      .catch(() => {
        // Bỏ qua khi không có IPC
      });
    return () => {
      active = false;
    };
  }, [activeGamePath, activeGameEngine]);

  const projectEntries = useMemo(
    () => (activeProject ? entries.filter((item) => item.projectId === activeProject.id) : []),
    [entries, activeProject],
  );

  const validationSummary = useMemo(
    () => validateProjectEntries(projectEntries),
    [projectEntries],
  );

  const translatedCount = projectEntries.filter(
    (entry) => entry.status !== 'skipped' && entry.target.trim().length > 0,
  ).length;
  const untranslatedCount = projectEntries.filter(
    (entry) => entry.status !== 'skipped' && entry.target.trim().length === 0,
  ).length;

  const projectPackages = activeProject
    ? builtPackages.filter((pkg) => pkg.projectId === activeProject.id)
    : [];

  const hasChecked = Boolean(
    activeProject &&
      (localCheckedIds.includes(activeProject.id) ||
        checkedProjectIds.includes(activeProject.id) ||
        projectPackages.length > 0 ||
        activeProject.status === 'completed'),
  );

  const markupAndEncodingErrors =
    validationSummary.markupIssues.length +
    validationSummary.escapeIssues.length +
    validationSummary.bracketIssues.length +
    validationSummary.encodingIssues.length;

  const checkItems: Array<{
    title: string;
    detail: string;
    status: CheckStatus;
  }> = [
    {
      title: 'Kiểm tra mã biến & Placeholder ({name}, %s, [0])',
      detail:
        validationSummary.placeholderIssues.length === 0
          ? `Đã rà soát ${validationSummary.totalChecked} câu dịch — giữ nguyên toàn bộ placeholder.`
          : `Phát hiện ${validationSummary.placeholderIssues.length} lỗi placeholder so với câu gốc.`,
      status: !hasChecked
        ? 'pending'
        : validationSummary.placeholderIssues.length === 0
          ? 'passed'
          : 'warning',
    },
    {
      title: 'Kiểm tra Markup (<color>, [b]), Escape (\\n) & Encoding',
      detail:
        markupAndEncodingErrors === 0
          ? 'Thẻ định dạng, ký tự xuống dòng, đóng mở ngoặc và mã hóa UTF-8 đều hợp lệ.'
          : `Phát hiện ${markupAndEncodingErrors} vấn đề (Markup: ${validationSummary.markupIssues.length}, Escape: ${validationSummary.escapeIssues.length}, Ngoặc: ${validationSummary.bracketIssues.length}, Lỗi ký tự: ${validationSummary.encodingIssues.length}).`,
      status: !hasChecked ? 'pending' : markupAndEncodingErrors === 0 ? 'passed' : 'warning',
    },
    {
      title: 'Kiểm tra tiến độ câu đã dịch',
      detail:
        projectEntries.length === 0
          ? 'Chưa có dữ liệu câu thoại nào trong dự án.'
          : untranslatedCount === 0
            ? `Đã dịch đủ ${projectEntries.length}/${projectEntries.length} dòng.`
            : `Đã dịch ${translatedCount}/${projectEntries.length} dòng (còn ${untranslatedCount} dòng chưa dịch).`,
      status: !hasChecked
        ? 'pending'
        : projectEntries.length > 0 && untranslatedCount === 0
          ? 'passed'
          : 'warning',
    },
    {
      title: 'Kiểm tra & tự cân chỉnh phông chữ tiếng Việt',
      detail: fontInspection
        ? fontInspection.valid
          ? `Font "${fontConfig.fontFileName}" (${fontInspection.format.toUpperCase()}) hỗ trợ ${fontInspection.vietnameseSupported}/${fontInspection.vietnameseTotal} ký tự tiếng Việt (${fontInspection.coveragePercent}%).`
          : `Font "${fontConfig.fontFileName}" không hợp lệ: ${fontInspection.error ?? 'lỗi đọc bảng cmap'}.`
        : liveFontAudit
          ? `${liveFontAudit.summary}${
              liveFontAudit.recommendedFontPath
                ? ` Sẽ tự áp dụng "${liveFontAudit.recommendedFontName}" (${liveFontAudit.recommendedCoverage}%) khi đóng gói.`
                : ''
            }`
          : fontConfig.fontFilePath
            ? `Sẽ đóng gói kèm tệp font "${fontConfig.fontFileName}".`
            : fontConfig.includeFullVietnamese
              ? `Đang bật tự động chọn font tiếng Việt 100% & mở rộng SpriteFont khi đóng gói.`
              : 'Chưa bật nạp đủ 134 ký tự tiếng Việt trong Quản lý phông chữ.',
      status: !hasChecked
        ? 'pending'
        : fontInspection
          ? fontInspection.valid && fontInspection.missingChars.length === 0
            ? 'passed'
            : 'warning'
          : liveFontAudit?.recommendedCoverage === 100 ||
              fontConfig.fontFilePath ||
              fontConfig.includeFullVietnamese
            ? 'passed'
            : 'warning',
    },
    {
      title: 'Quét Anti-Cheat & An toàn Multiplayer',
      detail: liveAntiCheat?.detected
        ? `Phát hiện ${liveAntiCheat.systems.join(', ')} (${liveAntiCheat.evidence.join(', ')}). Đã tự động khóa Proxy DLL DirectX; hãy gỡ Việt hóa khi vào Multiplayer.`
        : 'Không phát hiện tệp Anti-Cheat phổ biến trong thư mục game.',
      status: liveAntiCheat?.detected ? 'warning' : liveAntiCheat ? 'passed' : 'pending',
    },
  ];

  const markCurrentProjectChecked = () => {
    if (!activeProject) return;
    setLocalCheckedIds((prev) =>
      prev.includes(activeProject.id) ? prev : [...prev, activeProject.id],
    );
    onMarkProjectChecked?.(activeProject.id);
  };

  const handleRunChecks = () => {
    markCurrentProjectChecked();
    if (activeGamePath && window.hokavh?.scanAntiCheat) {
      void window.hokavh
        .scanAntiCheat(activeGamePath)
        .then((res) => {
          setAntiCheatScan({ path: activeGamePath, result: res });
          if (res.detected) {
            setUseDirectXOverlay(false);
          }
        })
        .catch(() => {
          // Bỏ qua khi không có IPC
        });
    }
    if (activeGamePath && window.hokavh?.auditGameFonts) {
      const key = `${activeGamePath}::${activeGameEngine}`;
      void window.hokavh
        .auditGameFonts({ gamePath: activeGamePath, engine: activeGameEngine })
        .then((res) => {
          setGameFontAudit({ key, result: res });
        })
        .catch(() => {
          // Bỏ qua khi không có IPC
        });
    }
  };

  const handleBuildPackage = async () => {
    if (!activeProject) return;
    markCurrentProjectChecked();
    setBuildError('');
    setIsBuilding(true);

    try {
      const built = await window.hokavh.buildLocalizationPackage({
        projectId: activeProject.id,
        projectName: activeProject.name,
        gameName: activeProject.game.name,
        gamePath: activeProject.game.path,
        engine: activeProject.game.engine,
        platform: activeProject.game.platform ?? 'Bản rời (DRM-Free)',
        version: packageVersion.trim() || '1.0.0',
        releaseNotes: releaseNotes.trim(),
        preferSafeMod,
        addAndSelectVietnamese,
        showCreditsBanner,
        appendTitleCredit,
        creditsText: creditsText.trim() || 'Việt hóa bởi HOKAVH',
        useDirectXOverlay: antiCheatBlocked ? false : useDirectXOverlay,
        overlayProxyName,
        overlaySplashSeconds: 4.5,
        projectsDir: settings.projectsDir,
        fontName: fontConfig.fontName,
        fontFilePath: fontConfig.fontFilePath,
        entries: projectEntries
          .filter((entry) => entry.status !== 'skipped')
          .map((entry) => ({
            id: entry.id,
            file: entry.file,
            context: entry.context,
            source: entry.source,
            target: entry.target,
          })),
      });

      const record: BuiltPackageRecord = {
        packageId: built.packageId,
        packageName: built.packageName,
        packageDir: built.packageDir,
        projectId: activeProject.id,
        gameId: activeProject.game.id,
        gameName: activeProject.game.name,
        engine: activeProject.game.engine,
        version: packageVersion.trim() || '1.0.0',
        filesWritten: built.filesWritten,
        translatedCount: built.translatedCount,
        builtAt: built.builtAt,
        containsProxyDll: built.containsProxyDll,
      };

      onPackageBuilt(record);
      setLatestBuilt(record);
      setExportedZipResult(null);
    } catch (error) {
      setBuildError(
        error instanceof Error ? error.message : 'Không thể đóng gói bản Việt hóa ra đĩa.',
      );
    } finally {
      setIsBuilding(false);
    }
  };

  const activeBuiltPackage = latestBuilt ?? projectPackages[0];

  const handleExportShareZip = async () => {
    if (!activeBuiltPackage || !window.hokavh?.exportShareableZip) return;
    setBuildError('');
    setIsExportingZip(true);
    try {
      const exported = await window.hokavh.exportShareableZip({
        packageDir: activeBuiltPackage.packageDir,
        defaultFileName: `${activeBuiltPackage.packageId}-share.zip`,
        ...(zipPassword.trim() ? { password: zipPassword.trim() } : {}),
      });
      if (exported) {
        setExportedZipResult(exported);
      }
    } catch (error) {
      setBuildError(
        error instanceof Error ? error.message : 'Không thể nén và xuất gói chia sẻ .zip.',
      );
    } finally {
      setIsExportingZip(false);
    }
  };

  return (
    <div className="workspace-page">
      <PageHeader
        eyebrow="CÔNG CỤ · KIỂM TRA & ĐÓNG GÓI"
        title="Đóng gói & Kiểm tra"
        description="Rà soát lỗi kỹ thuật và xuất bản dịch + phông chữ thành gói patch sẵn sàng cài vào game."
        actions={
          activeProject && (
            <div className="workspace-actions-row">
              <Button variant="secondary" onClick={handleRunChecks}>
                Chạy kiểm tra lỗi
              </Button>
              <Button
                variant="primary"
                loading={isBuilding}
                disabled={translatedCount === 0}
                onClick={() => void handleBuildPackage()}
              >
                {isBuilding ? 'Đang đóng gói...' : 'Đóng gói bản Việt hóa'}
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

      {buildError && <div className="workspace-notice warning">{buildError}</div>}

      {activeProject ? (
        <>
          <div className="workspace-grid-2">
            <Card>
              <div className="workspace-section-head">
                <div>
                  <h3>1. Kiểm tra an toàn trước khi đóng gói</h3>
                  <p>Giúp tránh lỗi văng game, mất chữ hoặc lỗi ô vuông khi chơi.</p>
                </div>
                <Badge variant={hasChecked ? 'info' : 'default'}>
                  {hasChecked ? 'Đã kiểm tra' : 'Chưa chạy'}
                </Badge>
              </div>

              <div className="workspace-checklist">
                {checkItems.map((item) => (
                  <div
                    key={item.title}
                    className="workspace-check-item"
                    style={{ cursor: 'default' }}
                  >
                    <div style={{ flex: 1 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <strong>{item.title}</strong>
                        <Badge
                          variant={
                            item.status === 'passed'
                              ? 'success'
                              : item.status === 'warning'
                                ? 'warning'
                                : 'default'
                          }
                        >
                          {item.status === 'passed'
                            ? 'Đạt'
                            : item.status === 'warning'
                              ? 'Lưu ý'
                              : 'Chờ kiểm tra'}
                        </Badge>
                      </div>
                      <p>{item.detail}</p>
                    </div>
                  </div>
                ))}
              </div>
            </Card>

            <Card>
              <div className="workspace-section-head">
                <div>
                  <h3>2. Thiết lập gói Việt hóa</h3>
                  <p>
                    Đích xuất: chuẩn tương thích <strong>{activeProject.game.engine}</strong> (
                    {activeProject.game.platform ?? 'Bản rời'})
                  </p>
                </div>
              </div>

              <div className="workspace-form-grid">
                <div className="workspace-field">
                  <label htmlFor="pkg-version">Phiên bản bản dịch</label>
                  <input
                    id="pkg-version"
                    className="workspace-input"
                    value={packageVersion}
                    onChange={(event) => setPackageVersion(event.target.value)}
                  />
                </div>

                <div className="workspace-field">
                  <label>Phong cách đi kèm</label>
                  <input className="workspace-input" value={activeProject.profile} readOnly />
                </div>

                <div className="workspace-field full">
                  <label className="workspace-check-item">
                    <input
                      type="checkbox"
                      checked={preferSafeMod}
                      onChange={(event) => setPreferSafeMod(event.target.checked)}
                    />
                    <div>
                      <strong>Ưu tiên đóng gói dạng Mod / Patch tách rời</strong>
                      <p>
                        Khuyên dùng cho game Steam, Epic, Xbox để không làm hỏng tệp gốc và dễ gỡ
                        khi cần chơi online hoặc cập nhật game.
                      </p>
                    </div>
                  </label>
                </div>

                <div className="workspace-field full">
                  <label className="workspace-check-item">
                    <input
                      type="checkbox"
                      checked={addAndSelectVietnamese}
                      onChange={(event) => setAddAndSelectVietnamese(event.target.checked)}
                    />
                    <div>
                      <strong>
                        Thêm tùy chọn “Tiếng Việt” vào menu & tự chọn Tiếng Việt khi vào game
                      </strong>
                      <p>
                        Tự động nhận diện giao diện chọn ngôn ngữ: chèn nút Tiếng Việt nếu engine hỗ
                        trợ, hoặc giữ nguyên Tiếng Anh và thay thế ngôn ngữ cuối cùng thành Tiếng
                        Việt rồi đặt làm ngôn ngữ mở game.
                      </p>
                    </div>
                  </label>
                </div>

                <div className="workspace-field full">
                  <label className="workspace-check-item">
                    <input
                      type="checkbox"
                      checked={showCreditsBanner}
                      onChange={(event) => setShowCreditsBanner(event.target.checked)}
                    />
                    <div>
                      <strong>
                        Hiển thị dòng giới thiệu trên Overlay (màn hình khởi động & góc màn hình chính)
                      </strong>
                      <p>
                        Hiện nhẹ trên Overlay DirectX / lớp phủ Ren’Py · RPG Maker, không làm bẩn
                        chuỗi cài đặt hay lời thoại của game.
                      </p>
                    </div>
                  </label>
                </div>

                <div className="workspace-field full">
                  <label className="workspace-check-item">
                    <input
                      type="checkbox"
                      checked={appendTitleCredit}
                      onChange={(event) => setAppendTitleCredit(event.target.checked)}
                    />
                    <div>
                      <strong>Chèn thêm vào chuỗi tiêu đề màn hình chính (Tắt mặc định)</strong>
                      <p>
                        Chỉ bật nếu game không dùng được Overlay — giới hạn tối đa 1 dòng ở màn hình
                        chính, không gắn vào menu Cài đặt hay các văn bản khác.
                      </p>
                    </div>
                  </label>
                </div>

                <div className="workspace-field full">
                  <label className="workspace-check-item">
                    <input
                      type="checkbox"
                      checked={antiCheatBlocked ? false : useDirectXOverlay}
                      disabled={antiCheatBlocked}
                      onChange={(event) => setUseDirectXOverlay(event.target.checked)}
                    />
                    <div style={{ flex: 1 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <strong>Chèn Overlay DirectX toàn cục (Mặc định luôn bật · DLL Rust)</strong>
                        {antiCheatBlocked ? (
                          <Badge variant="warning">Đã khóa (Có Anti-Cheat)</Badge>
                        ) : (
                          <Badge variant={overlayDllStatus?.available ? 'success' : 'warning'}>
                            {overlayDllStatus?.available ? 'DLL đã sẵn sàng' : 'Chưa có DLL'}
                          </Badge>
                        )}
                      </div>
                      <p>
                        {antiCheatBlocked
                          ? `Phát hiện ${liveAntiCheat?.systems.join(', ')} trong thư mục game. HOKAVH đã tự động khóa Proxy DLL để bảo vệ tài khoản Multiplayer.`
                          : 'Tự động tích sẵn để mọi bản Việt hóa đều có overlay đẹp (Shift+V để bật/tắt).'}
                      </p>
                    </div>
                  </label>
                </div>

                {!antiCheatBlocked && useDirectXOverlay && (
                  <div className="workspace-field full">
                    <label htmlFor="pkg-proxy-dll">Tên tệp Proxy DLL trong thư mục game</label>
                    <Select
                      id="pkg-proxy-dll"
                      value={overlayProxyName}
                      onChange={(value) =>
                        setOverlayProxyName(value as 'version.dll' | 'dxgi.dll')
                      }
                      options={[
                        {
                          value: 'version.dll',
                          label: 'version.dll',
                          description: 'Khuyên dùng — tương thích tốt DX11/DX12/OpenGL',
                        },
                        {
                          value: 'dxgi.dll',
                          label: 'dxgi.dll',
                          description: 'Dành riêng cho game DirectX 11/12',
                        },
                      ]}
                    />
                    {!overlayDllStatus?.available && (
                      <small style={{ color: '#eabf70' }}>
                        Chưa thấy tệp DLL tại {overlayDllStatus?.expectedPath ?? 'resources/overlay/hokavh_overlay.dll'}.
                      </small>
                    )}
                  </div>
                )}

                {(showCreditsBanner || appendTitleCredit || useDirectXOverlay) && (
                  <div className="workspace-field full">
                    <label htmlFor="pkg-credits-text">Nội dung hiển thị trong game</label>
                    <input
                      id="pkg-credits-text"
                      className="workspace-input"
                      value={creditsText}
                      onChange={(event) => setCreditsText(event.target.value)}
                      placeholder="Việt hóa bởi HOKAVH"
                    />
                  </div>
                )}

                <div className="workspace-field full">
                  <label htmlFor="pkg-notes">Ghi chú phát hành</label>
                  <textarea
                    id="pkg-notes"
                    className="workspace-textarea"
                    value={releaseNotes}
                    onChange={(event) => setReleaseNotes(event.target.value)}
                  />
                </div>
              </div>
            </Card>
          </div>

          {activeBuiltPackage && (
            <div className="workspace-notice success">
              <div>
                <strong>
                  Đã đóng gói thành công {activeBuiltPackage.packageName}
                </strong>{' '}
                ({activeBuiltPackage.translatedCount} câu đã dịch) tại{' '}
                <span className="workspace-code">{activeBuiltPackage.packageDir}</span>
              </div>
              <div style={{ marginTop: 6, fontSize: 11 }}>
                Tệp đã tạo:{' '}
                {activeBuiltPackage.filesWritten.join(', ') || 'hokapack-manifest.json'}
              </div>
              {activeBuiltPackage.engine === 'Unreal Engine' && (
                <div style={{ marginTop: 6, fontSize: 11, color: '#9ed6ff' }}>
                  Lưu ý Unreal Engine: Bản Việt hóa thay thế gói ngôn ngữ English (en) qua tệp{' '}
                  <span className="workspace-code">Content/Paks/HOKAVH_Vi_999_P.pak</span> — hãy
                  chọn ngôn ngữ English trong cài đặt game để hiển thị Tiếng Việt.
                </div>
              )}
              {exportedZipResult && (
                <div style={{ marginTop: 8, fontSize: 12 }}>
                  <strong>Đã xuất gói chia sẻ cho bạn bè:</strong>{' '}
                  <span className="workspace-code">{exportedZipResult.zipPath}</span>{' '}
                  {exportedZipResult.isPasswordProtected && (
                    <Badge variant="warning">Có mật khẩu</Badge>
                  )}{' '}
                  (gồm <span className="workspace-code">Cai_Viet_Hoa.bat</span>,{' '}
                  <span className="workspace-code">Go_Viet_Hoa.bat</span>,{' '}
                  <span className="workspace-code">HUONG_DAN_CAI_DAT.txt</span> và{' '}
                  <span className="workspace-code">payload/</span>)
                </div>
              )}
              <div
                style={{
                  marginTop: 10,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <input
                  type={showZipPassword ? 'text' : 'password'}
                  className="workspace-input"
                  style={{ width: 'min(100%, 260px)', padding: '6px 10px', fontSize: 12 }}
                  placeholder="Mật khẩu bảo vệ .zip (tùy chọn)"
                  value={zipPassword}
                  onChange={(event) => setZipPassword(event.target.value)}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowZipPassword((prev) => !prev)}
                >
                  {showZipPassword ? 'Ẩn MK' : 'Hiện MK'}
                </Button>
                {zipPassword.trim() && (
                  <small style={{ color: '#eabf70' }}>
                    Tệp .zip sẽ được mã hóa PKZIP (tương thích WinRAR, 7-Zip, Windows & HOKAVH).
                  </small>
                )}
              </div>
              <div className="workspace-actions-row" style={{ marginTop: 10 }}>
                <Button
                  variant="primary"
                  size="sm"
                  loading={isExportingZip}
                  onClick={() => void handleExportShareZip()}
                >
                  {isExportingZip ? 'Đang nén .zip...' : 'Xuất gói chia sẻ cho bạn bè (.zip)'}
                </Button>
                {exportedZipResult && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void window.hokavh?.showItemInFolder(exportedZipResult.zipPath)}
                  >
                    Mở thư mục chứa .zip
                  </Button>
                )}
                <Button variant="secondary" size="sm" onClick={onGoToInstaller}>
                  Chuyển sang Cài đặt bản Việt hóa →
                </Button>
              </div>
            </div>
          )}
        </>
      ) : (
        <Card>
          <div className="workspace-empty">
            <div className="workspace-empty-icon">⌘</div>
            <h3>Chưa có dự án để kiểm tra & đóng gói</h3>
            <p>
              Hãy tạo một Dự án Việt hóa và dịch nội dung trước khi đóng gói thành bản cài đặt.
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
