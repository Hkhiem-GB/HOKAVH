import { useMemo, useState } from 'react';
import { Button, ConfirmDialog, PageHeader } from '../../components/ui';
import type { BuiltPackageRecord, Game, LocalizationProject } from '../../types/workspace';
import GameCard from './components/GameCard';
import GameFilters, { type GameFilter } from './components/GameFilters';
import AddGameDialog from './components/AddGameDialog';
import GameDetailDialog from './components/GameDetailDialog';
import './GameLibraryPage.css';

type GameLibraryPageProps = {
  games?: Game[];
  projects?: LocalizationProject[];
  builtPackages?: BuiltPackageRecord[];
  onAddGame?: (gameData: Omit<Game, 'id'>) => void;
  onAddMultipleGames?: (gamesData: Array<Omit<Game, 'id'>>) => number;
  onRemoveGame?: (id: string) => void;
  onCreateProjectForGame?: (game: Game) => void;
};

export default function GameLibraryPage({
  games: controlledGames,
  projects = [],
  builtPackages = [],
  onAddGame: onControlledAddGame,
  onAddMultipleGames,
  onRemoveGame: onControlledRemoveGame,
  onCreateProjectForGame,
}: GameLibraryPageProps) {
  const [localGames, setLocalGames] = useState<Game[]>([]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<GameFilter>('all');
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [selectedGame, setSelectedGame] = useState<Game | null>(null);
  const [gamePendingDelete, setGamePendingDelete] = useState<Game | null>(null);
  const [isScanningInstalled, setIsScanningInstalled] = useState(false);
  const [scanSummary, setScanSummary] = useState('');

  const games = controlledGames ?? localGames;

  const filteredGames = useMemo(() => {
    const keyword = search.trim().toLowerCase();

    return games.filter((game) => {
      const matchesSearch =
        game.name.toLowerCase().includes(keyword) ||
        game.engine.toLowerCase().includes(keyword) ||
        (game.platform ?? '').toLowerCase().includes(keyword);

      const matchesFilter = filter === 'all' || game.status === filter;

      return matchesSearch && matchesFilter;
    });
  }, [games, search, filter]);

  const handleAddGame = (gameData: Omit<Game, 'id'>) => {
    if (onControlledAddGame) {
      onControlledAddGame(gameData);
      return;
    }

    const newGame: Game = {
      ...gameData,
      id: crypto.randomUUID(),
    };

    setLocalGames((current) => [newGame, ...current]);
  };

  const handleScanInstalledGames = async () => {
    if (!window.hokavh?.scanInstalledGames) return;
    setIsScanningInstalled(true);
    setScanSummary('');

    try {
      const found = await window.hokavh.scanInstalledGames();
      const existingNormalized = new Set(
        games.map((g) => g.path.replace(/[\\/]+$/, '').toLowerCase()),
      );

      const newItems: Array<Omit<Game, 'id'>> = found
        .filter((item) => !existingNormalized.has(item.path.replace(/[\\/]+$/, '').toLowerCase()))
        .map((item) => ({
          name: item.name,
          engine: item.engine,
          version: item.version,
          path: item.path,
          platform: item.platform,
          imageDataUrl: item.imageDataUrl,
          antiCheat: item.antiCheat,
          status: 'not-started',
        }));

      if (onAddMultipleGames) {
        const addedCount = onAddMultipleGames(newItems);
        setScanSummary(
          found.length === 0
            ? 'Không tìm thấy thư mục game Steam, Epic Games hoặc Xbox mặc định trên máy. Bạn có thể bấm "+ Thêm game" để chọn thư mục thủ công.'
            : `Đã quét thấy ${found.length} game trên máy và thêm mới ${addedCount} game vào thư viện.`,
        );
      } else {
        newItems.forEach(handleAddGame);
        setScanSummary(`Đã quét thấy ${found.length} game và thêm mới ${newItems.length} game.`);
      }
    } catch (error) {
      setScanSummary(
        error instanceof Error ? error.message : 'Không thể quét thư viện game trên máy.',
      );
    } finally {
      setIsScanningInstalled(false);
    }
  };

  const handleRemoveGame = (id: string) => {
    const game = games.find((item) => item.id === id);
    if (!game) return;
    setGamePendingDelete(game);
  };

  const confirmRemoveGame = () => {
    if (!gamePendingDelete) return;
    const id = gamePendingDelete.id;
    setGamePendingDelete(null);

    if (onControlledRemoveGame) {
      onControlledRemoveGame(id);
      return;
    }

    setLocalGames((current) => current.filter((item) => item.id !== id));
  };

  const handleRemoveFromDetail = (id: string) => {
    if (onControlledRemoveGame) {
      onControlledRemoveGame(id);
    } else {
      setLocalGames((current) => current.filter((game) => game.id !== id));
    }
    setSelectedGame(null);
  };

  const clearFilters = () => {
    setSearch('');
    setFilter('all');
  };

  const linkedProjects = selectedGame
    ? projects.filter((project) => project.game.id === selectedGame.id)
    : [];

  return (
    <div className="game-library-page">
      <PageHeader
        eyebrow="BƯỚC 1 · THƯ VIỆN"
        title="Thư viện game"
        description="Thêm game từ Steam, Epic, Xbox hoặc bản rời trên máy để HOKAVH nhận diện engine và chuẩn bị Việt hóa."
        actions={
          <>
            <Button
              variant="secondary"
              loading={isScanningInstalled}
              onClick={() => void handleScanInstalledGames()}
            >
              {isScanningInstalled ? 'Đang quét...' : 'Quét Steam / Epic / Xbox'}
            </Button>
            <Button variant="primary" onClick={() => setIsAddDialogOpen(true)}>
              + Thêm game
            </Button>
          </>
        }
      />

      {scanSummary && <div className="workspace-notice">{scanSummary}</div>}

      <GameFilters
        search={search}
        filter={filter}
        onSearchChange={setSearch}
        onFilterChange={setFilter}
      />

      {filteredGames.length > 0 ? (
        <div className="game-library-grid">
          {filteredGames.map((game) => (
            <GameCard
              key={game.id}
              game={game}
              projects={projects}
              builtPackages={builtPackages}
              onView={setSelectedGame}
              onRemove={handleRemoveGame}
            />
          ))}
        </div>
      ) : (
        <div className="game-library-empty">
          <div className="game-library-empty-icon">▣</div>

          <h3>{games.length === 0 ? 'Thư viện game đang trống' : 'Không tìm thấy game phù hợp'}</h3>

          <p>
            {games.length === 0
              ? 'Bấm "Quét Steam / Epic / Xbox" để tự động tìm game bản quyền trên máy, hoặc bấm "+ Thêm game" để chọn thư mục bất kỳ.'
              : 'Thử thay đổi từ khóa tìm kiếm hoặc bộ lọc.'}
          </p>

          {games.length === 0 ? (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
              <Button
                variant="secondary"
                loading={isScanningInstalled}
                onClick={() => void handleScanInstalledGames()}
              >
                Quét Steam / Epic / Xbox
              </Button>
              <Button variant="primary" onClick={() => setIsAddDialogOpen(true)}>
                + Thêm game
              </Button>
            </div>
          ) : (
            <Button variant="secondary" onClick={clearFilters}>
              Xóa bộ lọc
            </Button>
          )}
        </div>
      )}

      <div className="game-library-footer">
        <span>{games.length} trò chơi trong thư viện</span>
        <span>Hỗ trợ nhận diện Ren’Py, RPG Maker, Godot, Unity, Unreal Engine</span>
      </div>

      <AddGameDialog
        open={isAddDialogOpen}
        onClose={() => setIsAddDialogOpen(false)}
        onAdd={handleAddGame}
        existingPaths={games.map((game) => game.path)}
      />

      <GameDetailDialog
        game={selectedGame}
        linkedProjects={linkedProjects}
        builtPackages={builtPackages}
        onClose={() => setSelectedGame(null)}
        onRemove={handleRemoveFromDetail}
        onCreateProject={onCreateProjectForGame}
      />

      <ConfirmDialog
        open={Boolean(gamePendingDelete)}
        title="Xóa game khỏi thư viện"
        description={`Bạn có chắc chắn muốn xóa "${gamePendingDelete?.name ?? ''}" khỏi thư viện? Các tệp gốc của game trên ổ đĩa sẽ không bị ảnh hưởng.`}
        confirmLabel="Xóa khỏi thư viện"
        variant="danger"
        onConfirm={confirmRemoveGame}
        onCancel={() => setGamePendingDelete(null)}
      />
    </div>
  );
}
