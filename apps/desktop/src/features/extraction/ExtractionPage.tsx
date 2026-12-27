import { useState } from 'react';
import { Badge, Button, Card, PageHeader, Select } from '../../components/ui';
import { ProjectBanner } from '../../components/ui/ProjectBanner';
import type { LocalizationProject, TranslationEntry } from '../../types/workspace';

type ExtractionPageProps = {
  projects: LocalizationProject[];
  activeProjectId: string;
  onSelectProject: (id: string) => void;
  onGoToProjects: () => void;
  onExtractComplete: (projectId: string, entries: TranslationEntry[]) => void;
  onOpenEditor: () => void;
};

type ExtractScope = {
  dialogue: boolean;
  uiAndMenu: boolean;
  itemsAndSkills: boolean;
  systemNotes: boolean;
};

const ENGINE_FILE_HINTS: Record<string, string[]> = {
  'Ren’Py': ['game/script.rpy', 'game/screens.rpy', 'game/archive.rpa'],
  'RPG Maker': ['www/data/System.json', 'www/data/Map001.json', 'www/js/plugins.js'],
  Godot: ['locales/en.po', 'scenes/dialogue.tscn', 'game.pck'],
  Unity: ['resources.assets (TextAsset)', 'data.unity3d (UnityFS)', 'StreamingAssets/Localization/en.json'],
  'Unreal Engine': ['Content/Localization/Game/en/Game.locres', 'Content/Paks/pakchunk0-Windows.pak'],
  'NW.js / Construct': ['package.nw::data.json', 'package.nw::strings/en.json'],
  'Electron / HTML5': ['resources/app.asar', 'locales/en.json'],
  LÖVE2D: ['game.love::locale/en.json', 'assets/dialogue.csv'],
  TyranoBuilder: ['data/scenario/scene1.ks', 'tyrano/lang.js'],
  Khác: ['strings/en.json', 'dialogue/main.txt', 'subtitles/intro.srt'],
};

export default function ExtractionPage({
  projects,
  activeProjectId,
  onSelectProject,
  onGoToProjects,
  onExtractComplete,
  onOpenEditor,
}: ExtractionPageProps) {
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? projects[0];

  const [scope, setScope] = useState<ExtractScope>({
    dialogue: true,
    uiAndMenu: true,
    itemsAndSkills: true,
    systemNotes: false,
  });
  const [preservePlaceholders, setPreservePlaceholders] = useState(true);
  const [skipEmptyOrNumeric, setSkipEmptyOrNumeric] = useState(true);
  const [encodingOverride, setEncodingOverride] =
    useState<NonNullable<ExtractParserConfig['encodingOverride']>>('auto');
  const [customExtensionsInput, setCustomExtensionsInput] = useState('');
  const [customJsonKeysInput, setCustomJsonKeysInput] = useState('');
  const [customRegexInput, setCustomRegexInput] = useState('');
  const [includeSubtitles, setIncludeSubtitles] = useState(true);
  const [includeImagesWithText, setIncludeImagesWithText] = useState(false);
  const [showParserConfig, setShowParserConfig] = useState(false);
  const [showFileReports, setShowFileReports] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);
  const [scannedFiles, setScannedFiles] = useState<string[]>([]);
  const [fileReports, setFileReports] = useState<ExtractionFileReport[]>([]);
  const [analysisSummary, setAnalysisSummary] = useState<ExtractGameTextResponse['analysis'] | null>(
    null,
  );
  const [lastResultMessage, setLastResultMessage] = useState('');
  const [lastResultHasEntries, setLastResultHasEntries] = useState(false);
  const [extractError, setExtractError] = useState('');

  const engineFiles = activeProject
    ? scannedFiles.length > 0
      ? scannedFiles
      : (ENGINE_FILE_HINTS[activeProject.game.engine] ?? ENGINE_FILE_HINTS['Khác'])
    : [];

  const handleToggleScope = (key: keyof ExtractScope) => {
    setScope((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCancelExtract = async () => {
    try {
      await window.hokavh?.cancelGameExtraction('extract-main');
    } catch {
      // Bỏ qua nếu không có tiến trình đang chạy
    }
  };

  const handleRunExtract = async () => {
    if (!activeProject) return;
    setIsExtracting(true);
    setLastResultMessage('');
    setLastResultHasEntries(false);
    setExtractError('');
    setFileReports([]);

    const parserConfig: ExtractParserConfig = {
      encodingOverride,
      customExtensions: customExtensionsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      customJsonKeys: customJsonKeysInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      customRegex: customRegexInput.trim() || undefined,
      includeSubtitles,
      includeImagesWithText,
    };

    try {
      const result = await window.hokavh.extractGameText({
        gamePath: activeProject.game.path,
        engine: activeProject.game.engine,
        scope,
        skipEmptyOrNumeric,
        parserConfig,
        requestId: 'extract-main',
      });

      setScannedFiles(result.scannedFiles);
      setFileReports(result.fileReports ?? []);
      setAnalysisSummary(result.analysis ?? null);

      if (result.entries.length > 0) {
        const mapped: TranslationEntry[] = result.entries.map((item) => ({
          id: item.id,
          projectId: activeProject.id,
          file: item.file,
          context: item.context,
          source: item.source,
          target: '',
          status: 'untranslated',
        }));
        onExtractComplete(activeProject.id, mapped);
      }

      setLastResultHasEntries(result.entries.length > 0);
      setLastResultMessage(result.note);
    } catch (error) {
      setExtractError(
        error instanceof Error ? error.message : 'Không thể trích xuất dữ liệu từ thư mục game.',
      );
    } finally {
      setIsExtracting(false);
    }
  };

  return (
    <div className="workspace-page">
      <PageHeader
        eyebrow="BƯỚC 3 · TRÍCH XUẤT DỮ LIỆU"
        title="Trích xuất dữ liệu"
        description="Quét toàn bộ thư mục theo chữ ký tệp (Magic Bytes), phân loại dữ liệu và tách lời thoại, phụ đề, nhiệm vụ, vật phẩm ra dịch."
        actions={
          activeProject && (
            <div className="workspace-actions-row">
              {isExtracting && (
                <Button variant="secondary" onClick={() => void handleCancelExtract()}>
                  Hủy quét giữa chừng
                </Button>
              )}
              <Button variant="primary" onClick={() => void handleRunExtract()} loading={isExtracting}>
                {isExtracting ? 'Đang phân tích & trích xuất...' : 'Bắt đầu trích xuất'}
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

      {activeProject ? (
        <>
          <div className="workspace-grid-2">
            <Card>
              <div className="workspace-section-head">
                <div>
                  <h3>1. Chọn loại nội dung cần lấy ra để dịch</h3>
                  <p>Bạn có thể giữ nguyên mặc định hoặc tắt bớt phần chưa cần Việt hóa.</p>
                </div>
              </div>

              <div className="workspace-checklist">
                <label className="workspace-check-item">
                  <input
                    type="checkbox"
                    checked={scope.dialogue}
                    onChange={() => handleToggleScope('dialogue')}
                  />
                  <div>
                    <strong>Lời thoại nhân vật & Cốt truyện</strong>
                    <p>Hội thoại chính, phụ đề cắt cảnh, lựa chọn trả lời của người chơi.</p>
                  </div>
                </label>

                <label className="workspace-check-item">
                  <input
                    type="checkbox"
                    checked={scope.uiAndMenu}
                    onChange={() => handleToggleScope('uiAndMenu')}
                  />
                  <div>
                    <strong>Menu, Nút bấm & Giao diện</strong>
                    <p>Màn hình chính, cài đặt, hướng dẫn chơi và thông báo hệ thống.</p>
                  </div>
                </label>

                <label className="workspace-check-item">
                  <input
                    type="checkbox"
                    checked={scope.itemsAndSkills}
                    onChange={() => handleToggleScope('itemsAndSkills')}
                  />
                  <div>
                    <strong>Vật phẩm, Kỹ năng & Nhiệm vụ</strong>
                    <p>Tên trang bị, mô tả kỹ năng, nhật ký nhiệm vụ và bản đồ.</p>
                  </div>
                </label>

                <label className="workspace-check-item">
                  <input
                    type="checkbox"
                    checked={scope.systemNotes}
                    onChange={() => handleToggleScope('systemNotes')}
                  />
                  <div>
                    <strong>Ghi chú kỹ thuật & Tên biến nội bộ</strong>
                    <p>Thường nên tắt để tránh dịch nhầm mã lệnh khiến game bị lỗi.</p>
                  </div>
                </label>
              </div>
            </Card>

            <Card>
              <div className="workspace-section-head">
                <div>
                  <h3>2. Quy tắc bảo vệ mã game & Tệp dữ liệu</h3>
                  <p>
                    Engine hiện tại: <strong>{activeProject.game.engine}</strong>
                  </p>
                </div>
                <Badge variant="info">{activeProject.game.engine}</Badge>
              </div>

              <div className="workspace-checklist">
                <label className="workspace-check-item">
                  <input
                    type="checkbox"
                    checked={preservePlaceholders}
                    onChange={(event) => setPreservePlaceholders(event.target.checked)}
                  />
                  <div>
                    <strong>Khóa an toàn mã biến & định dạng</strong>
                    <p>
                      Tự động cảnh báo nếu dịch thiếu{' '}
                      <span className="workspace-code">{'{player}'}</span>,{' '}
                      <span className="workspace-code">%s</span>,{' '}
                      <span className="workspace-code">\n</span>.
                    </p>
                  </div>
                </label>

                <label className="workspace-check-item">
                  <input
                    type="checkbox"
                    checked={skipEmptyOrNumeric}
                    onChange={(event) => setSkipEmptyOrNumeric(event.target.checked)}
                  />
                  <div>
                    <strong>Bỏ qua dòng trống hoặc chỉ có số/ký hiệu</strong>
                    <p>Giúp danh sách cần dịch gọn gàng hơn, đỡ tốn thời gian lọc tay.</p>
                  </div>
                </label>

                <label className="workspace-check-item">
                  <input
                    type="checkbox"
                    checked={includeSubtitles}
                    onChange={(event) => setIncludeSubtitles(event.target.checked)}
                  />
                  <div>
                    <strong>Quét thêm phụ đề cắt cảnh (.srt, .vtt, .ass)</strong>
                    <p>Tách và đóng gói lại phụ đề video / cutscene nếu game có kèm tệp phụ đề.</p>
                  </div>
                </label>

                <label className="workspace-check-item">
                  <input
                    type="checkbox"
                    checked={includeImagesWithText}
                    onChange={(event) => setIncludeImagesWithText(event.target.checked)}
                  />
                  <div>
                    <strong>Quét chữ trong hình ảnh giao diện (Windows OCR ngoại tuyến)</strong>
                    <p>
                      Phát hiện chữ trong ảnh UI/menu/banner (.png/.jpg/.bmp) bằng Windows OCR
                      nhưng sẽ làm bước quét chậm hơn một chút.
                    </p>
                  </div>
                </label>
              </div>

              <div style={{ marginTop: 14 }}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowParserConfig((prev) => !prev)}
                >
                  {showParserConfig
                    ? 'Ẩn cấu hình parser nâng cao ▲'
                    : 'Cấu hình Parser nâng cao (Encoding, Extension, JSON Key, Regex) ▼'}
                </Button>

                {showParserConfig && (
                  <div className="workspace-form-grid" style={{ marginTop: 10 }}>
                    <div className="workspace-field full">
                      <label htmlFor="parser-encoding-select">Bảng mã văn bản (Encoding)</label>
                      <Select
                        id="parser-encoding-select"
                        value={encodingOverride}
                        onChange={(val) =>
                          setEncodingOverride(
                            val as NonNullable<ExtractParserConfig['encodingOverride']>,
                          )
                        }
                        options={[
                          { value: 'auto', label: 'Tự động nhận diện (UTF-8 / UTF-16 / Shift-JIS)' },
                          { value: 'utf-8', label: 'UTF-8' },
                          { value: 'utf-8-bom', label: 'UTF-8 BOM' },
                          { value: 'utf-16le', label: 'UTF-16 LE' },
                          { value: 'utf-16be', label: 'UTF-16 BE' },
                          { value: 'shift-jis', label: 'Shift-JIS (Game Nhật)' },
                          { value: 'windows-1252', label: 'Windows-1252 / Latin-1' },
                        ]}
                      />
                    </div>

                    <div className="workspace-field">
                      <label htmlFor="parser-custom-exts">Đuôi tệp tùy chỉnh (cách nhau dấu phẩy)</label>
                      <input
                        id="parser-custom-exts"
                        className="workspace-input"
                        placeholder="Ví dụ: .lang, .loc, .dlg"
                        value={customExtensionsInput}
                        onChange={(e) => setCustomExtensionsInput(e.target.value)}
                      />
                    </div>

                    <div className="workspace-field">
                      <label htmlFor="parser-custom-keys">JSON key ưu tiên (cách nhau dấu phẩy)</label>
                      <input
                        id="parser-custom-keys"
                        className="workspace-input"
                        placeholder="Ví dụ: subtitle, caption, lore"
                        value={customJsonKeysInput}
                        onChange={(e) => setCustomJsonKeysInput(e.target.value)}
                      />
                    </div>

                    <div className="workspace-field full">
                      <label htmlFor="parser-custom-regex">Biểu thức Regex tùy chỉnh (nhóm bắt 1)</label>
                      <input
                        id="parser-custom-regex"
                        className="workspace-input"
                        placeholder='Ví dụ: text\s*=\s*"([^"]+)"'
                        value={customRegexInput}
                        onChange={(e) => setCustomRegexInput(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div style={{ marginTop: 16 }}>
                <div className="workspace-section-head" style={{ marginBottom: 8 }}>
                  <div>
                    <h3>
                      {scannedFiles.length > 0
                        ? `Tệp đã quét (${scannedFiles.length})`
                        : 'Tệp dữ liệu dự kiến sẽ quét'}
                    </h3>
                    <p>Thư mục: {activeProject.game.path}</p>
                  </div>
                </div>
                <div className="workspace-checklist">
                  {engineFiles.slice(0, 20).map((filePath) => (
                    <div
                      key={filePath}
                      className="workspace-check-item"
                      style={{ cursor: 'default' }}
                    >
                      <span className="workspace-code">{filePath}</span>
                    </div>
                  ))}
                  {engineFiles.length > 20 && (
                    <div className="workspace-notice">
                      ...và {engineFiles.length - 20} tệp dữ liệu khác đã được đưa vào danh sách quét.
                    </div>
                  )}
                </div>
              </div>
            </Card>
          </div>

          {analysisSummary && (
            <Card>
              <div className="workspace-section-head">
                <div>
                  <h3>Phân loại tệp toàn thư mục (File Signature & Incremental Cache)</h3>
                  <p>
                    Đã quét {analysisSummary.totalFiles} tệp trong {analysisSummary.durationMs}ms ·
                    Tái sử dụng cache {analysisSummary.cacheHits} tệp không đổi.
                  </p>
                </div>
                <Badge variant="info">
                  {(analysisSummary.totalBytes / (1024 * 1024)).toFixed(1)} MB
                </Badge>
              </div>
              <div className="capability-badges">
                <span className="capability-chip">Văn bản: {analysisSummary.categoryCounts.text}</span>
                <span className="capability-chip">Hình ảnh: {analysisSummary.categoryCounts.image}</span>
                <span className="capability-chip">Âm thanh: {analysisSummary.categoryCounts.audio}</span>
                <span className="capability-chip">Phông chữ: {analysisSummary.categoryCounts.font}</span>
                <span className="capability-chip">Archive: {analysisSummary.categoryCounts.archive}</span>
                <span className="capability-chip">Binary: {analysisSummary.categoryCounts.binary}</span>
              </div>
            </Card>
          )}

          {fileReports.length > 0 && (
            <Card>
              <div className="workspace-section-head">
                <div>
                  <h3>Báo cáo trích xuất từng tệp ({fileReports.length} tệp)</h3>
                  <p>
                    Thành công: {fileReports.filter((r) => r.status === 'ok').length} · Bỏ qua:{' '}
                    {fileReports.filter((r) => r.status === 'skipped').length} · Lỗi:{' '}
                    {fileReports.filter((r) => r.status === 'error').length}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowFileReports((prev) => !prev)}
                >
                  {showFileReports ? 'Thu gọn ▲' : 'Xem chi tiết ▼'}
                </Button>
              </div>
              {showFileReports && (
                <div className="workspace-checklist" style={{ marginTop: 10 }}>
                  {fileReports.slice(0, 80).map((rep, idx) => (
                    <div
                      key={`${rep.file}-${idx}`}
                      className="workspace-check-item"
                      style={{ cursor: 'default', justifyContent: 'space-between' }}
                    >
                      <div>
                        <span className="workspace-code">{rep.file}</span>
                        <p style={{ marginTop: 4 }}>
                          {rep.format} · Trích xuất {rep.extractedCount} dòng
                          {rep.message ? ` — ${rep.message}` : ''}
                        </p>
                      </div>
                      <Badge
                        variant={
                          rep.status === 'ok'
                            ? 'success'
                            : rep.status === 'error'
                              ? 'warning'
                              : 'default'
                        }
                      >
                        {rep.status === 'ok' ? 'OK' : rep.status === 'error' ? 'Lỗi' : 'Bỏ qua'}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}

          {extractError && <div className="workspace-notice warning">{extractError}</div>}

          {lastResultMessage && (
            <div className={`workspace-notice ${lastResultHasEntries ? 'success' : 'warning'}`}>
              <div>{lastResultMessage}</div>
              <div style={{ marginTop: 10 }}>
                <Button variant="secondary" size="sm" onClick={onOpenEditor}>
                  {lastResultHasEntries
                    ? 'Chuyển sang Trình biên tập bản dịch →'
                    : 'Mở Trình biên tập (nạp dữ liệu mẫu) →'}
                </Button>
              </div>
            </div>
          )}

          <div className="workspace-footer">
            <span>
              Mẹo: Sau khi trích xuất xong, bạn có thể sang Bảng thuật ngữ để cố định tên nhân vật
              trước khi bấm AI dịch.
            </span>
            <span>Engine: {activeProject.game.engine}</span>
          </div>
        </>
      ) : (
        <Card>
          <div className="workspace-empty">
            <div className="workspace-empty-icon">⇩</div>
            <h3>Chưa có dự án nào để trích xuất</h3>
            <p>
              Hãy thêm game ở mục Thư viện game và tạo một Dự án Việt hóa trước, sau đó quay lại đây
              để tách lời thoại và giao diện game ra dịch.
            </p>
            <Button variant="primary" onClick={onGoToProjects}>
              Tạo dự án ngay
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
