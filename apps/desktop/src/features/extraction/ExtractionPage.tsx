import { useState } from 'react';
import { Badge, Button, Card, PageHeader } from '../../components/ui';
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
  'Ren’Py': ['game/script.rpy', 'game/screens.rpy', 'game/options.rpy'],
  'RPG Maker': ['www/data/System.json', 'www/data/Map001.json', 'www/data/Items.json'],
  Godot: ['locales/en.po', 'scenes/dialogue.json', 'project.godot'],
  Unity: ['resources.assets (TextAsset)', 'StreamingAssets/Localization/en.json'],
  'Unreal Engine': ['Content/Localization/Game/en/Game.locres', 'Content/Paks/pakchunk0-Windows.pak'],
  Khác: ['strings/en.json', 'dialogue/main.txt'],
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
  const [isExtracting, setIsExtracting] = useState(false);
  const [scannedFiles, setScannedFiles] = useState<string[]>([]);
  const [lastResultMessage, setLastResultMessage] = useState('');
  const [extractError, setExtractError] = useState('');

  const engineFiles = activeProject
    ? scannedFiles.length > 0
      ? scannedFiles
      : (ENGINE_FILE_HINTS[activeProject.game.engine] ?? ENGINE_FILE_HINTS['Khác'])
    : [];

  const handleToggleScope = (key: keyof ExtractScope) => {
    setScope((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleRunExtract = async () => {
    if (!activeProject) return;
    setIsExtracting(true);
    setLastResultMessage('');
    setExtractError('');

    try {
      const result = await window.hokavh.extractGameText({
        gamePath: activeProject.game.path,
        engine: activeProject.game.engine,
        scope,
        skipEmptyOrNumeric,
      });

      setScannedFiles(result.scannedFiles);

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
        description="Quét trực tiếp thư mục cài đặt game để tách lời thoại, menu và mô tả ra thành danh sách câu cần dịch."
        actions={
          activeProject && (
            <Button variant="primary" onClick={() => void handleRunExtract()} loading={isExtracting}>
              {isExtracting ? 'Đang quét thư mục...' : 'Bắt đầu trích xuất'}
            </Button>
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

          {extractError && <div className="workspace-notice warning">{extractError}</div>}

          {lastResultMessage && (
            <div className="workspace-notice success">
              <div>{lastResultMessage}</div>
              <div style={{ marginTop: 10 }}>
                <Button variant="secondary" size="sm" onClick={onOpenEditor}>
                  Chuyển sang Trình biên tập bản dịch →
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
