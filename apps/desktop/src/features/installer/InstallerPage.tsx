import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, PageHeader, Select } from '../../components/ui';
import { PLATFORM_GUIDES } from '../../data/translation-styles';
import type { BuiltPackageRecord, Game, LocalizationProject } from '../../types/workspace';
import { resolveGameWorkflowState } from '../../utils/workflow-status';

type ImportShareResult = {
  record?: BuiltPackageRecord;
  needsPassword?: boolean;
  wrongPassword?: boolean;
  sourceFilePath?: string;
};

type InstallerPageProps = {
  games: Game[];
  projects: LocalizationProject[];
  builtPackages: BuiltPackageRecord[];
  autoBackupEnabled: boolean;
  onInstallBuiltPackage: (
    gameId: string,
    packageDir: string,
    backupBeforeInstall: boolean,
  ) => Promise<string>;
  onUninstallPatch: (gameId: string) => Promise<string>;
  onImportPackage: (options?: {
    sourceFilePath?: string;
    password?: string;
  }) => Promise<ImportShareResult | null>;
  onGoToLibrary: () => void;
  onGoToPackaging: () => void;
};

function normalizeGameTitle(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/gi, '').trim();
}

export default function InstallerPage({
  games,
  projects,
  builtPackages,
  autoBackupEnabled,
  onInstallBuiltPackage,
  onUninstallPatch,
  onImportPackage,
  onGoToLibrary,
  onGoToPackaging,
}: InstallerPageProps) {
  const [selectedGameId, setSelectedGameId] = useState(games[0]?.id ?? '');
  const [selectedPackageId, setSelectedPackageId] = useState('');
  const [backupBeforeInstall, setBackupBeforeInstall] = useState(autoBackupEnabled);
  const [isInstalling, setIsInstalling] = useState(false);
  const [isUninstalling, setIsUninstalling] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [pendingZipPath, setPendingZipPath] = useState('');
  const [zipPasswordInput, setZipPasswordInput] = useState('');
  const [feedback, setFeedback] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [antiCheatScan, setAntiCheatScan] = useState<{
    path: string;
    result: AntiCheatScanResult;
  } | null>(null);

  const selectedGame = games.find((game) => game.id === selectedGameId) ?? games[0];
  const selectedGamePath = selectedGame?.path ?? '';
  const platform = selectedGame?.platform ?? 'Bản rời (DRM-Free)';
  const guide = PLATFORM_GUIDES[platform];

  useEffect(() => {
    if (!selectedGamePath || !window.hokavh?.scanAntiCheat) return;
    let active = true;
    window.hokavh
      .scanAntiCheat(selectedGamePath)
      .then((res) => {
        if (active) setAntiCheatScan({ path: selectedGamePath, result: res });
      })
      .catch(() => {
        // Bỏ qua khi không có IPC
      });
    return () => {
      active = false;
    };
  }, [selectedGamePath]);

  const liveAntiCheat =
    antiCheatScan?.path === selectedGamePath ? antiCheatScan.result : selectedGame?.antiCheat;

  const matchingProjects = selectedGame
    ? projects.filter((project) => project.game.id === selectedGame.id)
    : [];

  const matchingPackages = useMemo(() => {
    if (!selectedGame) return [];
    const targetName = normalizeGameTitle(selectedGame.name);
    const exactOrImported = builtPackages.filter(
      (pkg) =>
        pkg.gameId === selectedGame.id ||
        normalizeGameTitle(pkg.gameName) === targetName ||
        Boolean(pkg.imported),
    );
    return exactOrImported.sort((a, b) => {
      const aExact =
        a.gameId === selectedGame.id || normalizeGameTitle(a.gameName) === targetName ? 1 : 0;
      const bExact =
        b.gameId === selectedGame.id || normalizeGameTitle(b.gameName) === targetName ? 1 : 0;
      return bExact - aExact;
    });
  }, [builtPackages, selectedGame]);

  const chosenPackage =
    matchingPackages.find((pkg) => pkg.packageId === selectedPackageId) ?? matchingPackages[0];
  const proxyBlockedByAntiCheat = Boolean(
    liveAntiCheat?.detected && chosenPackage?.containsProxyDll,
  );

  const handleImport = async (override?: { sourceFilePath?: string; password?: string }) => {
    setErrorMessage('');
    setFeedback('');
    setIsImporting(true);
    try {
      const result = await onImportPackage(override);
      if (result?.needsPassword && result.sourceFilePath) {
        setPendingZipPath(result.sourceFilePath);
        if (result.wrongPassword) {
          setErrorMessage('Mật khẩu giải nén tệp .zip không đúng. Vui lòng thử lại.');
        }
        return;
      }
      const imported = result?.record;
      if (imported) {
        setPendingZipPath('');
        setZipPasswordInput('');
        setSelectedPackageId(imported.packageId);
        const matchingGame = games.find(
          (g) => normalizeGameTitle(g.name) === normalizeGameTitle(imported.gameName),
        );
        if (matchingGame) {
          setSelectedGameId(matchingGame.id);
        }
        setFeedback(
          `Đã nhập gói "${imported.packageName}" (Game: ${imported.gameName} · ${imported.translatedCount} câu). Hãy chọn trò chơi đích và bấm Cài bản Việt hóa.`,
        );
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Không thể nhập gói chia sẻ từ tệp đã chọn.',
      );
    } finally {
      setIsImporting(false);
    }
  };

  const handleInstall = async () => {
    if (!selectedGame || !chosenPackage || isInstalling) return;
    setErrorMessage('');
    setFeedback('');
    setIsInstalling(true);
    try {
      const msg = await onInstallBuiltPackage(
        selectedGame.id,
        chosenPackage.packageDir,
        backupBeforeInstall,
      );
      setFeedback(msg);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Không thể cài bản Việt hóa vào thư mục game.',
      );
    } finally {
      setIsInstalling(false);
    }
  };

  const handleUninstall = async () => {
    if (!selectedGame || isUninstalling) return;
    setErrorMessage('');
    setFeedback('');
    setIsUninstalling(true);
    try {
      const msg = await onUninstallPatch(selectedGame.id);
      setFeedback(msg);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Không thể gỡ bản Việt hóa.');
    } finally {
      setIsUninstalling(false);
    }
  };

  return (
    <div className="workspace-page">
      <PageHeader
        eyebrow="CÔNG CỤ · CÀI VÀO GAME"
        title="Cài đặt bản Việt hóa"
        description="Cài trực tiếp gói bản Việt hóa đã đóng gói hoặc nhập gói chia sẻ (.zip) từ bạn bè, kèm sao lưu tự động."
        actions={
          <Button
            variant="secondary"
            loading={isImporting}
            onClick={() => void handleImport()}
          >
            {isImporting ? 'Đang nhập...' : 'Nhập gói chia sẻ (.zip)'}
          </Button>
        }
      />

      {errorMessage && <div className="workspace-notice warning">{errorMessage}</div>}
      {feedback && <div className="workspace-notice success">{feedback}</div>}

      {pendingZipPath && (
        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>Nhập mật khẩu tệp .zip</h3>
              <p>
                Gói <span className="workspace-code">{pendingZipPath}</span> đang được bảo vệ bằng mật
                khẩu.
              </p>
            </div>
          </div>
          <div className="workspace-actions-row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <input
              type="password"
              className="workspace-input"
              style={{ width: 'min(100%, 300px)' }}
              placeholder="Nhập mật khẩu giải nén .zip..."
              value={zipPasswordInput}
              onChange={(event) => setZipPasswordInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && zipPasswordInput) {
                  void handleImport({ sourceFilePath: pendingZipPath, password: zipPasswordInput });
                }
              }}
            />
            <Button
              variant="primary"
              loading={isImporting}
              disabled={!zipPasswordInput}
              onClick={() =>
                void handleImport({ sourceFilePath: pendingZipPath, password: zipPasswordInput })
              }
            >
              Mở khóa & Nhập gói
            </Button>
            <Button
              variant="ghost"
              disabled={isImporting}
              onClick={() => {
                setPendingZipPath('');
                setZipPasswordInput('');
                setErrorMessage('');
              }}
            >
              Huỷ
            </Button>
          </div>
        </Card>
      )}

      {selectedGame ? (
        <div className="workspace-grid-2">
          <Card>
            <div className="workspace-section-head">
              <div>
                <h3>1. Chọn game & gói bản Việt hóa</h3>
                <p>Chọn trò chơi và gói `.hokapack` đã đóng gói ở bước trước.</p>
              </div>
            </div>

            <div className="workspace-form-grid">
              <div className="workspace-field full">
                <label htmlFor="installer-game-select">Trò chơi đích</label>
                <Select
                  id="installer-game-select"
                  value={selectedGame.id}
                  onChange={(value) => {
                    setSelectedGameId(value);
                    setSelectedPackageId('');
                    setFeedback('');
                    setErrorMessage('');
                  }}
                  options={games.map((game) => ({
                    value: game.id,
                    label: `${game.name} · ${game.engine} (${game.platform ?? 'Bản rời'})`,
                  }))}
                />
              </div>

              <div className="workspace-field full">
                <label htmlFor="installer-package-select">Gói Việt hóa đã đóng gói</label>
                {matchingPackages.length > 0 ? (
                  <Select
                    id="installer-package-select"
                    value={chosenPackage?.packageId ?? ''}
                    onChange={setSelectedPackageId}
                    options={matchingPackages.map((pkg) => ({
                      value: pkg.packageId,
                      label: `${pkg.imported ? '[Đã nhập] ' : ''}${pkg.packageName}`,
                      description: `${pkg.gameName} · ${pkg.translatedCount} câu · ${new Date(pkg.builtAt).toLocaleDateString('vi-VN')}${pkg.containsProxyDll ? ' · Có Proxy DLL' : ''}`,
                    }))}
                  />
                ) : (
                  <div className="workspace-notice warning">
                    <div>
                      Chưa có gói Việt hóa nào cho game này. Bạn có thể đóng gói từ dự án hoặc nhập
                      file <span className="workspace-code">.zip</span> bạn bè gửi.
                    </div>
                    <div className="workspace-actions-row" style={{ marginTop: 8 }}>
                      <Button
                        variant="primary"
                        size="sm"
                        loading={isImporting}
                        onClick={() => void handleImport()}
                      >
                        Nhập gói chia sẻ (.zip)
                      </Button>
                      <Button variant="secondary" size="sm" onClick={onGoToPackaging}>
                        Đi tới Đóng gói & Kiểm tra
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <div className="workspace-field full">
                <label>Thư mục cài đặt</label>
                <div className="editor-source-box">{selectedGame.path}</div>
              </div>

              <div className="workspace-field">
                <label>Nền tảng</label>
                <Badge variant="info">{platform}</Badge>
              </div>

              <div className="workspace-field">
                <label>Trạng thái hiện tại</label>
                {(() => {
                  const gameState = resolveGameWorkflowState(selectedGame, projects, builtPackages);
                  return <Badge variant={gameState.variant}>{gameState.label}</Badge>;
                })()}
              </div>

              <div className="workspace-field full">
                <label className="workspace-check-item">
                  <input
                    type="checkbox"
                    checked={backupBeforeInstall}
                    onChange={(event) => setBackupBeforeInstall(event.target.checked)}
                  />
                  <div>
                    <strong>Tự động sao lưu tệp gốc trước khi cài</strong>
                    <p>
                      Khuyên bật để bạn luôn gỡ sạch bản dịch hoặc quay về nguyên bản chỉ với 1 lần
                      bấm.
                    </p>
                  </div>
                </label>
              </div>
            </div>

            <div className="workspace-actions-row" style={{ marginTop: 16, gap: 12 }}>
              <div style={{ display: 'inline-flex' }}>
                <Button
                  key="installer-install-btn"
                  type="button"
                  variant="primary"
                  loading={isInstalling}
                  disabled={!chosenPackage || proxyBlockedByAntiCheat}
                  onClick={() => void handleInstall()}
                >
                  {isInstalling ? 'Đang cài đặt...' : 'Cài bản Việt hóa vào game'}
                </Button>
              </div>
              {selectedGame.status === 'translated' && (
                <div style={{ display: 'inline-flex' }}>
                  <Button
                    key="installer-uninstall-btn"
                    type="button"
                    variant="danger"
                    loading={isUninstalling}
                    onClick={() => void handleUninstall()}
                  >
                    {isUninstalling
                      ? 'Đang gỡ bản Việt hóa...'
                      : 'Gỡ bản Việt hóa (về nguyên bản)'}
                  </Button>
                </div>
              )}
            </div>
            {proxyBlockedByAntiCheat && (
              <div className="workspace-notice warning" style={{ marginTop: 12 }}>
                <strong>Đã chặn cài đặt vì Anti-Cheat:</strong> Gói này chứa Proxy DLL DirectX nhưng
                thư mục game có {liveAntiCheat?.systems.join(', ')}. Hãy đóng gói lại và tắt tùy
                chọn Overlay DirectX để bảo vệ tài khoản.
              </div>
            )}
          </Card>

          <Card>
            <div className="workspace-section-head">
              <div>
                <h3>2. Hướng dẫn & An toàn Multiplayer ({guide.label})</h3>
                <p>Đảm bảo game bản quyền hoạt động ổn định, không mất save hay bị Anti-Cheat chặn.</p>
              </div>
              <Badge variant="accent">{selectedGame.engine}</Badge>
            </div>

            <div className="workspace-checklist">
              <div className={`workspace-notice ${liveAntiCheat?.detected ? 'warning' : 'success'}`}>
                <strong>
                  {liveAntiCheat?.detected
                    ? `Phát hiện Anti-Cheat: ${liveAntiCheat.systems.join(', ')}`
                    : 'Kiểm tra Anti-Cheat: Không thấy tệp Anti-Cheat phổ biến'}
                </strong>
                <div style={{ marginTop: 4 }}>
                  {liveAntiCheat?.summary ??
                    'Hãy luôn bấm "Gỡ bản Việt hóa" để khôi phục tệp gốc trước khi vào chế độ Multiplayer nếu game có kiểm tra toàn vẹn tệp.'}
                </div>
              </div>
              <div className="workspace-notice">
                <strong>Cách cài đặt khuyến nghị:</strong>
                <div style={{ marginTop: 4 }}>{guide.installHint}</div>
              </div>

              <div className="workspace-notice warning">
                <strong>Lưu ý an toàn ({guide.label}):</strong>
                <div style={{ marginTop: 4 }}>{guide.safetyNote}</div>
              </div>

              <div className="workspace-check-item" style={{ cursor: 'default' }}>
                <div>
                  <strong>Dự án Việt hóa liên kết ({matchingProjects.length})</strong>
                  <p>
                    {matchingProjects.length > 0
                      ? matchingProjects
                          .map((p) => `${p.name} (Phong cách: ${p.profile})`)
                          .join(' · ')
                      : 'Chưa có dự án liên kết cho game này.'}
                  </p>
                </div>
              </div>
            </div>
          </Card>
        </div>
      ) : (
        <Card>
          <div className="workspace-empty">
            <div className="workspace-empty-icon">⇧</div>
            <h3>Chưa có game nào trong Thư viện</h3>
            <p>
              Hãy thêm hoặc quét game từ Steam, Epic Games, Xbox hoặc bản rời vào Thư viện game
              trước khi cài đặt bản Việt hóa.
            </p>
            <Button variant="primary" onClick={onGoToLibrary}>
              Mở thư viện game
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
