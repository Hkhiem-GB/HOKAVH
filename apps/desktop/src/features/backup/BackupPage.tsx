import { useState } from 'react';
import { Badge, Button, Card, ConfirmDialog, PageHeader, Select } from '../../components/ui';
import type { BackupRecord, Game } from '../../types/workspace';

type BackupPageProps = {
  games: Game[];
  backups: BackupRecord[];
  onCreateBackup: (gameId: string, note: string) => Promise<string>;
  onRestoreBackup: (backupId: string) => Promise<string>;
  onDeleteBackup: (backupId: string) => void;
  onGoToLibrary: () => void;
};

function formatBackupTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  const dd = pad2(date.getDate());
  const mo = pad2(date.getMonth() + 1);
  const yyyy = date.getFullYear();
  return `${hh}:${mm} - ${dd}/${mo}/${yyyy}`;
}

export default function BackupPage({
  games,
  backups,
  onCreateBackup,
  onRestoreBackup,
  onDeleteBackup,
  onGoToLibrary,
}: BackupPageProps) {
  const [selectedGameId, setSelectedGameId] = useState(games[0]?.id ?? '');
  const [note, setNote] = useState('Sao lưu tệp gốc trước khi cài bản Việt hóa');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<BackupRecord | null>(null);

  const targetGame = games.find((game) => game.id === selectedGameId) ?? games[0];

  const handleCreate = async () => {
    if (!targetGame) return;
    setErrorMessage('');
    setStatusMessage('');
    setIsCreating(true);
    try {
      const msg = await onCreateBackup(targetGame.id, note.trim() || 'Sao lưu thủ công');
      setStatusMessage(msg);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Không thể tạo bản sao lưu tệp game.',
      );
    } finally {
      setIsCreating(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    const record = pendingRestore;
    setPendingRestore(null);
    setErrorMessage('');
    setStatusMessage('');
    setRestoringId(record.id);
    try {
      const msg = await onRestoreBackup(record.id);
      setStatusMessage(msg);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Không thể khôi phục bản sao lưu.');
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="workspace-page">
      <PageHeader
        eyebrow="CÔNG CỤ · AN TOÀN DỮ LIỆU"
        title="Quản lý sao lưu"
        description="Lưu trữ tệp gốc của game vào thư mục sao lưu để dễ dàng khôi phục khi game Steam/Epic/Xbox cập nhật hoặc khi cần chơi nguyên bản."
      />

      <Card>
        <div className="workspace-section-head">
          <div>
            <h3>Tạo bản sao lưu mới</h3>
            <p>Sao chép các tệp ngôn ngữ, cấu hình và phông chữ gốc từ thư mục game.</p>
          </div>
        </div>

        {targetGame ? (
          <div className="workspace-toolbar">
            <div className="workspace-actions-row" style={{ flex: 1 }}>
              <div style={{ minWidth: 240 }}>
                <Select
                  ariaLabel="Chọn game để sao lưu"
                  value={targetGame.id}
                  onChange={setSelectedGameId}
                  options={games.map((game) => ({
                    value: game.id,
                    label: `${game.name} (${game.platform ?? 'Bản rời'})`,
                  }))}
                />
              </div>

              <input
                className="workspace-input"
                style={{ flex: 1, minWidth: 220 }}
                placeholder="Ghi chú bản sao lưu (ví dụ: Trước bản patch v1.2)..."
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </div>

            <Button variant="primary" loading={isCreating} onClick={() => void handleCreate()}>
              {isCreating ? 'Đang sao lưu...' : '+ Tạo bản sao lưu'}
            </Button>
          </div>
        ) : (
          <div className="workspace-actions-row">
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Chưa có game nào trong Thư viện game để tạo sao lưu.
            </span>
            <Button variant="secondary" size="sm" onClick={onGoToLibrary}>
              Mở thư viện game
            </Button>
          </div>
        )}
      </Card>

      {errorMessage && <div className="workspace-notice warning">{errorMessage}</div>}
      {statusMessage && <div className="workspace-notice success">{statusMessage}</div>}

      <Card padding="none">
        <div style={{ padding: 20, borderBottom: '1px solid var(--border)' }}>
          <div className="workspace-section-head" style={{ marginBottom: 0 }}>
            <div>
              <h3>Danh sách bản sao lưu ({backups.length})</h3>
              <p>Các điểm khôi phục an toàn đã tạo trên máy.</p>
            </div>
          </div>
        </div>

        {backups.length > 0 ? (
          <div className="workspace-table-wrap">
            <table className="workspace-table backup-table">
              <thead>
                <tr>
                  <th>Trò chơi</th>
                  <th style={{ width: 120 }}>Trạng thái</th>
                  <th>Ghi chú</th>
                  <th style={{ width: 190, textAlign: 'right' }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((record) => (
                  <tr key={record.id}>
                    <td className="backup-game-cell">
                      <div className="backup-game-header">
                        <strong>{record.gameName}</strong>
                        <Badge variant="info">{record.platform}</Badge>
                      </div>
                      <div className="backup-game-path">{record.gamePath}</div>
                      <div className="backup-created-time">
                        {formatBackupTimestamp(record.createdAt)}
                      </div>
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <Badge variant={record.status === 'restored' ? 'success' : 'default'}>
                        {record.status === 'restored' ? 'Đã khôi phục' : 'Sẵn sàng'}
                      </Badge>
                    </td>
                    <td className="backup-note-cell">
                      {record.note} <span className="backup-size-tag">({record.sizeLabel})</span>
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div
                        className="workspace-actions-row"
                        style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}
                      >
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={restoringId === record.id}
                          onClick={() => setPendingRestore(record)}
                        >
                          Khôi phục gốc
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onDeleteBackup(record.id)}
                        >
                          Xóa
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="workspace-empty">
            <div className="workspace-empty-icon">◷</div>
            <h3>Chưa có bản sao lưu nào</h3>
            <p>
              Khi bạn bấm Cài đặt bản Việt hóa (có bật tự động sao lưu) hoặc tạo thủ công ở trên,
              bản sao lưu tệp gốc sẽ hiển thị tại đây.
            </p>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={Boolean(pendingRestore)}
        title="Khôi phục tệp gốc"
        description={`Bạn muốn khôi phục "${pendingRestore?.gameName ?? ''}" về trạng thái tệp gốc lúc ${pendingRestore ? new Date(pendingRestore.createdAt).toLocaleString('vi-VN') : ''}?`}
        confirmLabel="Khôi phục gốc"
        variant="primary"
        onConfirm={() => void handleConfirmRestore()}
        onCancel={() => setPendingRestore(null)}
      />
    </div>
  );
}
