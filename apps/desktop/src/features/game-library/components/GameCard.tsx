import { Badge, Button, Card } from '../../../components/ui';
import type { Game, GamePlatform, GameStatus } from '../../../types/workspace';

export type { Game, GamePlatform, GameStatus };

type GameCardProps = {
  game: Game;
  onView: (game: Game) => void;
  onRemove?: (id: string) => void;
};

const statusConfig: Record<
  GameStatus,
  { label: string; variant: 'success' | 'warning' | 'default' }
> = {
  translated: {
    label: 'Đã hoàn thành',
    variant: 'success',
  },
  'in-progress': {
    label: 'Đang thực hiện',
    variant: 'warning',
  },
  'not-started': {
    label: 'Chưa Việt hóa',
    variant: 'default',
  },
};

export default function GameCard({ game, onView, onRemove }: GameCardProps) {
  const status = statusConfig[game.status];

  return (
    <Card padding="none" className="game-card">
      <div className="game-card-cover">
        {game.imageDataUrl ? (
          <img className="game-card-cover-img" src={game.imageDataUrl} alt={game.name} />
        ) : (
          <div className="game-card-cover-empty" aria-hidden="true">
            <svg
              width="34"
              height="34"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <circle cx="8.5" cy="9.5" r="1.5" />
              <path d="m21 16-4.8-4.8a1.5 1.5 0 0 0-2.1 0L7 18" />
            </svg>
          </div>
        )}

        <div className="game-card-cover-status">
          {game.antiCheat?.detected && <Badge variant="warning">Anti-Cheat</Badge>}
          <Badge variant={status.variant}>{status.label}</Badge>
        </div>
      </div>

      <div className="game-card-content">
        <div className="game-card-heading">
          <h3 title={game.name}>{game.name}</h3>
          <span className="game-card-version" title={game.version || 'Chưa xác định'}>
            Phiên bản: <strong>{game.version || 'Chưa xác định'}</strong>
          </span>
        </div>

        <div className="game-card-details">
          <div className="game-card-detail">
            <span>Engine</span>
            <strong title={game.engine}>{game.engine}</strong>
          </div>

          <div className="game-card-detail">
            <span>Nền tảng</span>
            <strong title={game.platform ?? 'Bản rời (DRM-Free)'}>
              {game.platform ?? 'Bản rời (DRM-Free)'}
            </strong>
          </div>
        </div>

        <div className="game-card-path" title={game.path}>
          <span className="game-card-path-icon">⌁</span>
          <span>{game.path}</span>
        </div>

        <div className="game-card-actions">
          <Button variant="secondary" size="sm" onClick={() => onView(game)}>
            Xem chi tiết
          </Button>

          {onRemove && (
            <Button
              variant="ghost"
              size="sm"
              className="game-card-delete-btn"
              onClick={() => onRemove(game.id)}
            >
              Xóa khỏi thư viện
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
