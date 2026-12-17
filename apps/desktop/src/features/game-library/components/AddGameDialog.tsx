import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Badge, Select } from '../../../components/ui';
import { inferPlatformFromPath } from '../../../data/translation-styles';
import type { Game, GamePlatform, GameStatus } from '../../../types/workspace';

type AddGameDialogProps = {
  open: boolean;
  onClose: () => void;
  onAdd: (game: Omit<Game, 'id'>) => void;
  existingPaths: string[];
};

type FormData = {
  name: string;
  engine: string;
  version: string;
  path: string;
  platform: GamePlatform;
  status: GameStatus;
};

const initialForm: FormData = {
  name: '',
  engine: 'Khác',
  version: '',
  path: '',
  platform: 'Bản rời (DRM-Free)',
  status: 'not-started',
};

const engineOptions = [
  'Ren’Py',
  'RPG Maker',
  'Godot',
  'Unity',
  'Unreal Engine',
  'NW.js / Construct',
  'Electron / HTML5',
  'LÖVE2D',
  'TyranoBuilder',
  'Khác',
];
const platformOptions: GamePlatform[] = [
  'Steam',
  'Epic Games',
  'Xbox / PC Game Pass',
  'Bản rời (DRM-Free)',
];

function normalizePath(path: string): string {
  return path.replace(/[\\/]+$/, '').toLowerCase();
}

export default function AddGameDialog({ open, onClose, onAdd, existingPaths }: AddGameDialogProps) {
  if (!open) return null;

  return <AddGameDialogContent onClose={onClose} onAdd={onAdd} existingPaths={existingPaths} />;
}

function AddGameDialogContent({
  onClose,
  onAdd,
  existingPaths,
}: Omit<AddGameDialogProps, 'open'>) {
  const [form, setForm] = useState<FormData>(initialForm);
  const [isScanning, setIsScanning] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);
  const [confidence, setConfidence] = useState<GameDetectionResult['confidence']>('low');
  const [detectionNotes, setDetectionNotes] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [imageSource, setImageSource] = useState<'auto' | 'manual'>('auto');
  const [isPickingImage, setIsPickingImage] = useState(false);
  const [antiCheat, setAntiCheat] = useState<AntiCheatScanResult | undefined>(undefined);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isScanning) {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, isScanning]);

  const updateField = <K extends keyof FormData>(key: K, value: FormData[K]) => {
    setForm((current) => ({
      ...current,
      [key]: value,
    }));
  };

  const isDuplicate = existingPaths.some(
    (path) => normalizePath(path) === normalizePath(form.path),
  );

  const handleSelectDirectory = async () => {
    setError('');
    setIsScanning(true);

    try {
      const result = await window.hokavh.selectGameDirectory();

      if (!result) return;

      setForm({
        name: result.name,
        engine: result.engine,
        version: result.version,
        path: result.path,
        platform: inferPlatformFromPath(result.path),
        status: 'not-started',
      });

      setImageDataUrl(result.imageDataUrl);
      setImageSource('auto');
      setAntiCheat(result.antiCheat);
      setConfidence(result.confidence);
      setDetectionNotes(result.notes);
      setHasScanned(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể phân tích thư mục game.');
    } finally {
      setIsScanning(false);
    }
  };

  const handleSelectManualImage = async () => {
    setError('');
    setIsPickingImage(true);
    try {
      const selected = await window.hokavh.selectImageFile();
      if (!selected) return;
      setImageDataUrl(selected.dataUrl);
      setImageSource('manual');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể đọc tệp ảnh đã chọn.');
    } finally {
      setIsPickingImage(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const name = form.name.trim();
    const path = form.path.trim();

    if (!hasScanned || !name || !path || isDuplicate || isScanning) {
      return;
    }

    onAdd({
      name,
      engine: form.engine,
      version: form.version.trim() || 'Chưa xác định',
      path,
      platform: form.platform,
      imageDataUrl,
      antiCheat,
      status: form.status,
    });

    onClose();
  };

  const confidenceLabel = {
    high: 'Độ tin cậy cao',
    medium: 'Độ tin cậy trung bình',
    low: 'Chưa nhận diện rõ',
  };

  const confidenceVariant = {
    high: 'success',
    medium: 'warning',
    low: 'default',
  } as const;

  return (
    <div
      className="game-dialog-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isScanning) {
          onClose();
        }
      }}
    >
      <section
        className="game-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-game-title"
      >
        <div className="game-dialog-header">
          <div>
            <span className="game-dialog-eyebrow">THƯ VIỆN GAME</span>
            <h2 id="add-game-title">Thêm game mới</h2>
            <p>
              Chọn thư mục cài đặt game (Steam, Epic, Xbox hoặc bản rời) để HOKAVH tự động nhận
              diện.
            </p>
          </div>

          <button
            type="button"
            className="game-dialog-close"
            onClick={onClose}
            disabled={isScanning}
            aria-label="Đóng hộp thoại"
          >
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="game-dialog-body">
            <div className="game-dialog-layout">
              {/* CỘT TRÁI */}
              <div className="game-dialog-left">
                <div className="game-folder-picker">
                  <div className="game-folder-picker-icon">⌘</div>

                  <h3>Thư mục game</h3>

                  <p>Chọn thư mục cài đặt game để HOKAVH phân tích cấu trúc và thông tin.</p>

                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleSelectDirectory}
                    loading={isScanning}
                    disabled={isScanning}
                  >
                    {isScanning ? 'Đang phân tích...' : 'Chọn thư mục...'}
                  </Button>
                </div>

                <div className="game-image-preview">
                  <div className="game-image-preview-heading">
                    <span>ẢNH ĐẠI DIỆN GAME</span>

                    <div className="game-image-preview-actions">
                      {imageDataUrl && (
                        <Badge variant="success">
                          {imageSource === 'manual' ? 'Đã chọn thủ công' : 'Đã tìm thấy'}
                        </Badge>
                      )}
                      {imageDataUrl && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setImageDataUrl(null);
                            setImageSource('auto');
                          }}
                          disabled={isScanning || isPickingImage}
                        >
                          Xóa
                        </Button>
                      )}
                    </div>
                  </div>

                  {imageDataUrl ? (
                    <div className="game-image-frame">
                      <img src={imageDataUrl} alt={`Ảnh đại diện ${form.name || 'game'}`} />
                      <div className="game-image-frame-bar">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleSelectManualImage()}
                          loading={isPickingImage}
                          disabled={isScanning || isPickingImage}
                        >
                          Đổi ảnh thủ công...
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="game-image-placeholder">
                      <div className="game-image-placeholder-icon" aria-hidden="true">
                        <svg
                          width="38"
                          height="38"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <rect x="3" y="4" width="18" height="16" rx="3" />
                          <circle cx="8.5" cy="9.5" r="1.5" />
                          <path d="m21 16-4.8-4.8a1.5 1.5 0 0 0-2.1 0L7 18" />
                        </svg>
                      </div>
                      <p>
                        {hasScanned
                          ? 'Không tìm thấy ảnh game tự động.'
                          : 'Ảnh game sẽ hiển thị tại đây.'}
                      </p>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleSelectManualImage()}
                        loading={isPickingImage}
                        disabled={isScanning || isPickingImage}
                      >
                        {isPickingImage ? 'Đang mở ảnh...' : 'Thêm ảnh thủ công...'}
                      </Button>
                    </div>
                  )}
                </div>

                {form.path && (
                  <div className="game-selected-path">
                    <span>ĐƯỜNG DẪN THƯ MỤC</span>
                    <strong title={form.path}>{form.path}</strong>
                  </div>
                )}
              </div>

              {/* CỘT PHẢI */}
              <div className="game-dialog-right">
                <div className="game-detection-heading">
                  <div>
                    <h3>Thông tin game</h3>
                    <p>Kiểm tra và chỉnh sửa thông tin nhận diện.</p>
                  </div>

                  {hasScanned && (
                    <Badge variant={confidenceVariant[confidence]}>
                      {confidenceLabel[confidence]}
                    </Badge>
                  )}
                </div>

                {isScanning && (
                  <div className="game-detection-loading">
                    <span className="game-detection-spinner" />
                    <div>
                      <strong>Đang phân tích game...</strong>
                      <p>Đang kiểm tra cấu trúc và thông tin trò chơi...</p>
                    </div>
                  </div>
                )}

                {error && (
                  <div className="game-detection-error" role="alert">
                    {error}
                  </div>
                )}

                {!hasScanned && !isScanning && !error && (
                  <div className="game-detection-empty">
                    Chọn thư mục game để bắt đầu nhận diện.
                  </div>
                )}

                {hasScanned && (
                  <>
                    <div className="game-detection-fields">
                      <label className="game-form-field">
                        <span>
                          Tên game <b>*</b>
                        </span>

                        <input
                          required
                          maxLength={120}
                          value={form.name}
                          onChange={(event) => updateField('name', event.target.value)}
                        />
                      </label>

                      <div className="game-form-field">
                        <span>Game engine</span>

                        <Select
                          ariaLabel="Game engine"
                          value={form.engine}
                          onChange={(value) => updateField('engine', value)}
                          options={engineOptions.map((engine) => ({
                            value: engine,
                            label: engine,
                          }))}
                        />
                      </div>

                      <div className="game-form-field">
                        <span>Nền tảng phát hành</span>

                        <Select
                          ariaLabel="Nền tảng phát hành"
                          value={form.platform}
                          onChange={(value) => updateField('platform', value as GamePlatform)}
                          options={platformOptions.map((platform) => ({
                            value: platform,
                            label: platform,
                          }))}
                        />
                      </div>

                      <label className="game-form-field">
                        <span>Phiên bản</span>

                        <input
                          maxLength={50}
                          placeholder="Chưa xác định"
                          value={form.version}
                          onChange={(event) => updateField('version', event.target.value)}
                        />
                      </label>

                      <div className="game-form-field">
                        <span>Trạng thái Việt hóa</span>

                        <Select
                          ariaLabel="Trạng thái Việt hóa"
                          value={form.status}
                          onChange={(value) => updateField('status', value as GameStatus)}
                          options={[
                            { value: 'not-started', label: 'Chưa Việt hóa' },
                            { value: 'in-progress', label: 'Đang thực hiện' },
                            { value: 'translated', label: 'Đã hoàn thành' },
                          ]}
                        />
                      </div>
                    </div>

                    <div className="game-detection-notes">
                      <strong>Chi tiết phân tích</strong>

                      {detectionNotes.length > 0 ? (
                        detectionNotes.map((note, index) => (
                          <p key={`${index}-${note}`}>• {note}</p>
                        ))
                      ) : (
                        <p>Không có thông tin phân tích bổ sung.</p>
                      )}
                    </div>

                    {isDuplicate && (
                      <div className="game-detection-error" role="alert">
                        Game ở đường dẫn này đã có trong thư viện.
                      </div>
                    )}

                    {!form.name.trim() && (
                      <div className="game-detection-error" role="alert">
                        Vui lòng nhập tên game trước khi xác nhận.
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="game-dialog-footer">
            <Button type="button" variant="ghost" onClick={onClose} disabled={isScanning}>
              Hủy
            </Button>

            <Button
              type="submit"
              disabled={!hasScanned || !form.name.trim() || isDuplicate || isScanning}
            >
              Xác nhận
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
