import { useEffect, useState } from 'react';
import { Badge, Button, Card, PageHeader, Select } from '../../components/ui';
import { ProjectBanner } from '../../components/ui/ProjectBanner';
import type { FontApplyMode, FontConfig, LocalizationProject } from '../../types/workspace';

type FontManagerPageProps = {
  projects: LocalizationProject[];
  activeProjectId: string;
  fontConfig: FontConfig;
  onSelectProject: (id: string) => void;
  onChangeFontConfig: (next: FontConfig) => void;
  onGoToProjects: () => void;
};

const BUILTIN_FONTS = [
  { name: 'Segoe UI', label: 'Segoe UI (Rõ nét, hợp UI hiện đại)' },
  { name: 'Tahoma', label: 'Tahoma (Gọn chữ, hợp hộp thoại nhỏ)' },
  { name: 'Georgia', label: 'Georgia (Cổ điển, hợp game kỳ ảo / tiểu thuyết)' },
  { name: 'Consolas', label: 'Consolas (Đều chữ, hợp game giả lập / máy tính)' },
];

const VIETNAMESE_TEST_CHARS = [
  'Á', 'À', 'Ả', 'Ã', 'Ạ',
  'Ă', 'Ắ', 'Ằ', 'Ẳ', 'Ẵ', 'Ặ',
  'Â', 'Ấ', 'Ầ', 'Ẩ', 'Ẫ', 'Ậ',
  'Đ', 'đ',
  'Ê', 'Ế', 'Ề', 'Ể', 'Ễ', 'Ệ',
  'Ô', 'Ố', 'Ồ', 'Ổ', 'Ỗ', 'Ộ',
  'Ơ', 'Ớ', 'Ờ', 'Ở', 'Ỡ', 'Ợ',
  'Ư', 'Ứ', 'Ừ', 'Ử', 'Ữ', 'Ự',
];

const STYLE_HINT_LABEL: Record<'pixel' | 'mono' | 'serif' | 'sans', string> = {
  pixel: 'Pixel / Retro',
  mono: 'Monospace',
  serif: 'Serif / Cổ điển',
  sans: 'Sans-serif / Hiện đại',
};

export default function FontManagerPage({
  projects,
  activeProjectId,
  fontConfig,
  onSelectProject,
  onChangeFontConfig,
  onGoToProjects,
}: FontManagerPageProps) {
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? projects[0];
  const [savedToast, setSavedToast] = useState(false);
  const [fontScan, setFontScan] = useState<{
    path: string;
    result: FontInspectionResult;
  } | null>(null);
  const [gameFontAudit, setGameFontAudit] = useState<{
    key: string;
    result: GameFontAuditResult;
  } | null>(null);
  const [settledAuditKey, setSettledAuditKey] = useState('');

  const activeAuditKey = activeProject
    ? `${activeProject.game.path}::${activeProject.game.engine}`
    : '';

  useEffect(() => {
    if (!activeProject?.game.path || !window.hokavh?.auditGameFonts) return;
    let active = true;
    const key = `${activeProject.game.path}::${activeProject.game.engine}`;
    window.hokavh
      .auditGameFonts({
        gamePath: activeProject.game.path,
        engine: activeProject.game.engine,
      })
      .then((res) => {
        if (active) setGameFontAudit({ key, result: res });
      })
      .catch(() => {
        // Bỏ qua khi không quét được qua IPC
      })
      .finally(() => {
        if (active) setSettledAuditKey(key);
      });
    return () => {
      active = false;
    };
  }, [activeProject]);

  const liveGameAudit =
    activeAuditKey && gameFontAudit?.key === activeAuditKey ? gameFontAudit.result : null;
  const isAuditingGame = Boolean(
    activeAuditKey &&
      typeof window !== 'undefined' &&
      window.hokavh &&
      !liveGameAudit &&
      settledAuditKey !== activeAuditKey,
  );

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

  const fontInspection =
    fontConfig.fontFilePath && fontScan?.path === fontConfig.fontFilePath ? fontScan.result : null;

  const handleApplyRecommendedFont = () => {
    if (!liveGameAudit?.recommendedFontPath) return;
    const fileName =
      liveGameAudit.recommendedFontPath.split(/[\\/]/).pop() ||
      `${liveGameAudit.recommendedFontName}.ttf`;
    const matchedBuiltin = BUILTIN_FONTS.find(
      (b) => b.name.toLowerCase() === liveGameAudit.recommendedFontName.toLowerCase(),
    );
    onChangeFontConfig({
      ...fontConfig,
      fontName: matchedBuiltin ? matchedBuiltin.name : fontConfig.fontName,
      fontFileName: fileName,
      fontFilePath: liveGameAudit.recommendedFontPath,
      includeFullVietnamese: true,
    });
    setSavedToast(false);
  };

  const handleFontFilePick = async () => {
    const picked = await window.hokavh?.selectFontFile();
    if (!picked) return;
    onChangeFontConfig({
      ...fontConfig,
      fontFileName: picked.fileName,
      fontFilePath: picked.filePath,
    });
    setSavedToast(false);
  };

  const handleClearFontFile = () => {
    setFontScan(null);
    onChangeFontConfig({
      ...fontConfig,
      fontFileName: '',
      fontFilePath: undefined,
    });
  };

  const handleSave = () => {
    setSavedToast(true);
    window.setTimeout(() => setSavedToast(false), 2500);
  };

  const isFullVietnamese = Boolean(fontInspection?.valid && fontInspection.missingChars.length === 0);

  const fontBadgeVariant = fontInspection
    ? isFullVietnamese
      ? 'success'
      : 'warning'
    : 'success';

  const fontBadgeLabel = fontInspection
    ? fontInspection.valid
      ? `Tiếng Việt: ${fontInspection.vietnameseSupported}/${fontInspection.vietnameseTotal} (${fontInspection.coveragePercent}%)`
      : 'Tệp font lỗi'
    : 'Đủ dấu UTF-8';

  return (
    <div className="workspace-page">
      <PageHeader
        eyebrow="BƯỚC 6 · HIỂN THỊ TIẾNG VIỆT"
        title="Quản lý phông chữ"
        description="Kiểm tra và chọn tệp phông chữ (.ttf / .otf) có đủ dấu tiếng Việt để đóng gói kèm vào game, tránh lỗi ô vuông (□□□)."
        actions={
          <Button variant="primary" onClick={handleSave}>
            Lưu cấu hình phông chữ
          </Button>
        }
      />

      <ProjectBanner
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={onSelectProject}
        onGoToProjects={onGoToProjects}
      />

      {savedToast && (
        <div className="workspace-notice success">
          Đã lưu cấu hình phông chữ. Khi chạy Đóng gói & Kiểm tra, tệp phông chữ sẽ được đóng gói
          kèm bản Việt hóa.
        </div>
      )}

      {activeProject && (
        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>Phân tích & Tự chọn phông chữ cho {activeProject.game.name}</h3>
              <p>
                HOKAVH tự kiểm tra các font gốc trong thư mục/gói game (bao gồm Construct SpriteFont) và
                tự động vá hoặc vẽ bổ sung dấu tiếng Việt khi đóng gói.
              </p>
            </div>
            <div className="workspace-actions-row">
              {liveGameAudit && (
                <Badge variant={liveGameAudit.needsFontPatch ? 'warning' : 'success'}>
                  {STYLE_HINT_LABEL[liveGameAudit.styleHint]}
                </Badge>
              )}
              {liveGameAudit?.recommendedFontPath && (
                <Button type="button" variant="secondary" size="sm" onClick={handleApplyRecommendedFont}>
                  Dùng font đề xuất ({liveGameAudit.recommendedFontName})
                </Button>
              )}
            </div>
          </div>

          {isAuditingGame && !liveGameAudit ? (
            <div className="workspace-notice">Đang quét font gốc và SpriteFont trong thư mục game...</div>
          ) : liveGameAudit ? (
            <>
              <div
                className={`workspace-notice ${
                  liveGameAudit.needsFontPatch ? 'warning' : 'success'
                }`}
              >
                <div>{liveGameAudit.summary}</div>
                {liveGameAudit.recommendedFontPath && (
                  <div style={{ marginTop: 4, fontSize: 12 }}>
                    Font dự phòng tự động:{' '}
                    <strong>{liveGameAudit.recommendedFontName}</strong> ({liveGameAudit.recommendedCoverage}%
                    ký tự tiếng Việt) —{' '}
                    <span className="workspace-code">{liveGameAudit.recommendedFontPath}</span>
                  </div>
                )}
              </div>

              {liveGameAudit.discoveredFonts.length > 0 && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
                    gap: 8,
                    marginTop: 10,
                  }}
                >
                  {liveGameAudit.discoveredFonts.slice(0, 8).map((fontItem) => (
                    <div
                      key={`${fontItem.location}::${fontItem.name}`}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 10,
                        border: '1px solid var(--border-subtle)',
                        background: 'rgba(255,255,255,0.02)',
                        fontSize: 12,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {fontItem.name}
                        </strong>
                        <Badge
                          variant={
                            fontItem.coveragePercent === 100
                              ? 'success'
                              : fontItem.coveragePercent === null
                                ? 'default'
                                : 'warning'
                          }
                        >
                          {fontItem.coveragePercent === null
                            ? fontItem.kind.toUpperCase()
                            : `${fontItem.coveragePercent}%`}
                        </Badge>
                      </div>
                      <div style={{ color: 'var(--text-muted)', marginTop: 4, fontSize: 11 }}>
                        {fontItem.note}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : null}
        </Card>
      )}

      <div className="workspace-grid-2">
        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>1. Chọn phông chữ & Cách đưa vào game</h3>
              <p>Hỗ trợ tệp .ttf / .otf có dấu tiếng Việt (ví dụ Roboto, Noto Sans, Be Vietnam Pro).</p>
            </div>
            <Badge variant={fontBadgeVariant}>{fontBadgeLabel}</Badge>
          </div>

          <div className="workspace-form-grid">
            <div className="workspace-field full">
              <label htmlFor="font-family-select">Phông chữ xem trước trên màn hình</label>
              <Select
                id="font-family-select"
                value={fontConfig.fontName}
                onChange={(value) => onChangeFontConfig({ ...fontConfig, fontName: value })}
                options={BUILTIN_FONTS.map((font) => ({
                  value: font.name,
                  label: font.label,
                }))}
              />
            </div>

            <div className="workspace-field full">
              <label>Tệp phông chữ đóng gói vào game (.ttf / .otf)</label>
              <div className="workspace-dir-picker">
                <div
                  className="workspace-dir-path"
                  title={fontConfig.fontFilePath || fontConfig.fontFileName || ''}
                >
                  {fontConfig.fontFilePath ||
                    fontConfig.fontFileName ||
                    'Chưa chọn tệp .ttf / .otf (sẽ dùng font mặc định của game)'}
                </div>
                <Button type="button" variant="secondary" size="sm" onClick={() => void handleFontFilePick()}>
                  Chọn tệp font...
                </Button>
                {fontConfig.fontFileName && (
                  <Button type="button" variant="ghost" size="sm" onClick={handleClearFontFile}>
                    Bỏ chọn
                  </Button>
                )}
              </div>
              {fontInspection && (
                <div
                  className={`workspace-notice ${isFullVietnamese ? 'success' : 'warning'}`}
                  style={{ marginTop: 10 }}
                >
                  <div>
                    <strong>{fontConfig.fontFileName || 'Tệp phông chữ'}</strong> (
                    {fontInspection.format.toUpperCase()}):{' '}
                    {fontInspection.valid
                      ? `Hỗ trợ ${fontInspection.vietnameseSupported}/${fontInspection.vietnameseTotal} glyph tiếng Việt có dấu (${fontInspection.coveragePercent}%).`
                      : fontInspection.error || 'Tệp font không hợp lệ.'}
                  </div>
                  {fontInspection.missingChars.length > 0 && (
                    <div style={{ marginTop: 6, fontSize: 12 }}>
                      Ký tự còn thiếu ({fontInspection.missingChars.length}):{' '}
                      <span className="workspace-code">
                        {fontInspection.missingChars.slice(0, 24).join(' ')}
                        {fontInspection.missingChars.length > 24 ? ' …' : ''}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="workspace-field full">
              <label htmlFor="font-apply-mode">Cách áp dụng vào game</label>
              <Select
                id="font-apply-mode"
                value={fontConfig.applyMode}
                onChange={(value) =>
                  onChangeFontConfig({
                    ...fontConfig,
                    applyMode: value as FontApplyMode,
                  })
                }
                options={[
                  {
                    value: 'mod-override',
                    label: 'Gói kèm dạng mod/override',
                    description: 'An toàn nhất cho game Steam/Epic',
                  },
                  {
                    value: 'atlas-rebuild',
                    label: 'Tạo lại bảng ký tự Bitmap / Font Atlas',
                    description: 'Cho Unity / Unreal cũ',
                  },
                  {
                    value: 'replace-original',
                    label: 'Thay thế trực tiếp tệp font gốc',
                    description: 'Cần tạo bản sao lưu trước',
                  },
                ]}
              />
            </div>

            <div className="workspace-field full">
              <label className="workspace-check-item">
                <input
                  type="checkbox"
                  checked={fontConfig.includeFullVietnamese}
                  onChange={(event) =>
                    onChangeFontConfig({
                      ...fontConfig,
                      includeFullVietnamese: event.target.checked,
                    })
                  }
                />
                <div>
                  <strong>Nạp đủ bộ 134 ký tự tiếng Việt có dấu</strong>
                  <p>
                    Bắt buộc bật khi đóng gói cho Unity TextMeshPro hoặc RPG Maker để tránh chữ bị
                    rỗng.
                  </p>
                </div>
              </label>
            </div>
          </div>
        </Card>

        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>2. Xem trước hiển thị tiếng Việt</h3>
              <p>
                {activeProject
                  ? `Kiểm tra nhanh cho game ${activeProject.game.name} (${activeProject.game.engine})`
                  : 'Thử gõ câu thoại tiếng Việt để xem độ dễ đọc.'}
              </p>
            </div>
            <div className="workspace-actions-row">
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Cỡ chữ: {fontConfig.previewSize}px
              </span>
              <input
                type="range"
                min={13}
                max={26}
                value={fontConfig.previewSize}
                onChange={(event) =>
                  onChangeFontConfig({
                    ...fontConfig,
                    previewSize: Number(event.target.value),
                  })
                }
              />
            </div>
          </div>

          <div
            className="font-preview-box"
            style={{
              fontFamily: `"${fontConfig.fontName}", "Segoe UI", sans-serif`,
              fontSize: `${fontConfig.previewSize}px`,
            }}
          >
            {fontConfig.previewText}
          </div>

          <div className="workspace-field" style={{ marginTop: 14 }}>
            <label htmlFor="font-preview-input">Sửa câu thử nghiệm</label>
            <input
              id="font-preview-input"
              className="workspace-input"
              value={fontConfig.previewText}
              onChange={(event) =>
                onChangeFontConfig({ ...fontConfig, previewText: event.target.value })
              }
            />
          </div>

          <div style={{ marginTop: 16 }}>
            <div className="workspace-section-head" style={{ marginBottom: 10 }}>
              <div>
                <h3>Bảng kiểm tra ký tự dấu tiếng Việt</h3>
              </div>
            </div>
            <div
              className="font-glyph-grid"
              style={{ fontFamily: `"${fontConfig.fontName}", "Segoe UI", sans-serif` }}
            >
              {VIETNAMESE_TEST_CHARS.map((char) => (
                <span key={char} className="font-glyph-chip">
                  {char}
                </span>
              ))}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
