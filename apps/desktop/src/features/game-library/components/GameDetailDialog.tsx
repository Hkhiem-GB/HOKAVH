import { useEffect, useState } from 'react';
import { Badge, Button, ConfirmDialog } from '../../../components/ui';
import { PLATFORM_GUIDES } from '../../../data/translation-styles';
import type { BuiltPackageRecord, Game, LocalizationProject } from '../../../types/workspace';
import { resolveGameWorkflowState } from '../../../utils/workflow-status';

type GameDetailDialogProps = {
  game: Game | null;
  linkedProjects?: LocalizationProject[];
  builtPackages?: BuiltPackageRecord[];
  onClose: () => void;
  onRemove: (id: string) => void;
  onCreateProject?: (game: Game) => void;
};

const statusDescriptionMap = {
  translated: 'Bản Việt hóa đã cài đặt vào game.',
  'in-progress': 'Game đang trong quy trình trích xuất, dịch hoặc đóng gói.',
  'not-started': 'Chưa có tiến trình Việt hóa cho game này.',
};

export default function GameDetailDialog({
  game,
  linkedProjects = [],
  builtPackages = [],
  onClose,
  onRemove,
  onCreateProject,
}: GameDetailDialogProps) {
  const [scannedAntiCheat, setScannedAntiCheat] = useState<{
    path: string;
    result: AntiCheatScanResult;
  } | null>(null);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);

  useEffect(() => {
    if (!game) return;
    const gamePath = game.path;
    let active = true;
    window.hokavh
      ?.scanAntiCheat?.(gamePath)
      .then((res) => {
        if (active) setScannedAntiCheat({ path: gamePath, result: res });
      })
      .catch(() => {
        // Bỏ qua khi không có IPC
      });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      active = false;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [game, onClose]);

  if (!game) return null;

  const liveAntiCheat =
    scannedAntiCheat?.path === game.path ? scannedAntiCheat.result : game.antiCheat;

  const liveState = resolveGameWorkflowState(game, linkedProjects, builtPackages);
  const status = {
    label: liveState.label,
    variant: liveState.variant,
    description: statusDescriptionMap[game.status],
  };
  const platform = game.platform ?? 'Bản rời (DRM-Free)';
  const platformGuide = PLATFORM_GUIDES[platform];

  const handleConfirmRemove = () => {
    setConfirmRemoveOpen(false);
    onRemove(game.id);
    onClose();
  };

  return (
    <div
      className="game-detail-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="game-detail-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="game-detail-title"
      >
        <div className="game-detail-header">
          <div>
            <span className="game-detail-eyebrow">THÔNG TIN TRÒ CHƠI</span>
            <h2 id="game-detail-title">{game.name}</h2>
          </div>

          <button type="button" className="game-detail-close" onClick={onClose} aria-label="Đóng">
            ×
          </button>
        </div>

        <div className="game-detail-banner">
          {game.imageDataUrl && (
            <img className="game-detail-banner-img" src={game.imageDataUrl} alt={game.name} />
          )}
          <div className="game-detail-banner-content">
            <span>{platform.toUpperCase()}</span>
            <strong>{game.engine}</strong>
          </div>
        </div>

        <section className="game-detail-section">
          <h3>Thông tin cơ bản</h3>

          <div className="game-detail-grid">
            <div className="game-detail-field">
              <span>Tên game</span>
              <strong>{game.name}</strong>
            </div>

            <div className="game-detail-field">
              <span>Game engine</span>
              <strong>{game.engine}</strong>
            </div>

            <div className="game-detail-field">
              <span>Nền tảng phát hành</span>
              <strong>{platform}</strong>
            </div>

            <div className="game-detail-field">
              <span>Phiên bản</span>
              <strong>{game.version || 'Chưa xác định'}</strong>
            </div>
          </div>
        </section>

        <section className="game-detail-section">
          <h3>Đường dẫn cài đặt & Lưu ý nền tảng</h3>

          <div className="game-detail-path">{game.path}</div>
          <p className="game-detail-platform-note">{platformGuide.safetyNote}</p>
        </section>

        <section className="game-detail-section">
          <h3>Kiểm tra Anti-Cheat & Multiplayer</h3>
          <div className="game-detail-status">
            <Badge variant={liveAntiCheat?.detected ? 'warning' : 'success'}>
              {liveAntiCheat?.detected
                ? `Có Anti-Cheat: ${liveAntiCheat.systems.join(', ')}`
                : 'Không thấy Anti-Cheat phổ biến'}
            </Badge>
            <p>
              {liveAntiCheat?.summary ??
                'Đang kiểm tra thư mục game để phát hiện EasyAntiCheat, BattlEye, Vanguard...'}
            </p>
            {liveAntiCheat?.detected && liveAntiCheat.evidence.length > 0 && (
              <p style={{ fontSize: 11, opacity: 0.85, marginTop: 4 }}>
                Tệp nhận diện: {liveAntiCheat.evidence.join(', ')}
              </p>
            )}
          </div>
        </section>

        <section className="game-detail-section">
          <h3>Trạng thái Việt hóa</h3>

          <div className="game-detail-status">
            <Badge variant={status.variant}>{status.label}</Badge>
            <p>{status.description}</p>
          </div>
        </section>

        <section className="game-detail-section">
          <h3>Dự án Việt hóa liên kết ({linkedProjects.length})</h3>

          {linkedProjects.length > 0 ? (
            <div className="game-detail-project-list">
              {linkedProjects.map((project) => (
                <div key={project.id} className="game-detail-linked-item">
                  <div>
                    <strong>{project.name}</strong>
                    <p>
                      {project.sourceLanguage} → {project.targetLanguage} · Phong cách:{' '}
                      {project.profile}
                    </p>
                  </div>
                  <Badge variant="info">{project.profile}</Badge>
                </div>
              ))}
            </div>
          ) : (
            <div className="game-detail-empty-project">
              <span className="game-detail-project-icon">◇</span>
              <div>
                <strong>Chưa có dự án liên kết</strong>
                <p>Hãy tạo một dự án Việt hóa mới cho trò chơi này để bắt đầu dịch.</p>
              </div>
            </div>
          )}
        </section>

        <div className="game-detail-footer">
          <Button
            variant="ghost"
            className="game-card-delete-btn"
            onClick={() => setConfirmRemoveOpen(true)}
          >
            Xóa khỏi thư viện
          </Button>

          <div className="game-detail-footer-right">
            {onCreateProject && (
              <Button
                variant="primary"
                onClick={() => {
                  onClose();
                  onCreateProject(game);
                }}
              >
                + Tạo dự án Việt hóa
              </Button>
            )}
            <Button variant="secondary" onClick={onClose}>
              Đóng
            </Button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmRemoveOpen}
        title="Xóa game khỏi thư viện"
        description={`Bạn có chắc chắn muốn xóa "${game.name}" khỏi thư viện? Các tệp gốc của game sẽ không bị thay đổi.`}
        confirmLabel="Xóa khỏi thư viện"
        variant="danger"
        onConfirm={handleConfirmRemove}
        onCancel={() => setConfirmRemoveOpen(false)}
      />
    </div>
  );
}
