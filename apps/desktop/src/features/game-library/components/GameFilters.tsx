import type { GameStatus } from './GameCard';

export type GameFilter = 'all' | GameStatus;

type GameFiltersProps = {
  search: string;
  filter: GameFilter;
  onSearchChange: (value: string) => void;
  onFilterChange: (value: GameFilter) => void;
};

const filters: { value: GameFilter; label: string }[] = [
  { value: 'all', label: 'Tất cả' },
  { value: 'not-started', label: 'Chưa Việt hóa' },
  { value: 'in-progress', label: 'Đang thực hiện' },
  { value: 'translated', label: 'Đã hoàn thành' },
];

export default function GameFilters({
  search,
  filter,
  onSearchChange,
  onFilterChange,
}: GameFiltersProps) {
  return (
    <div className="game-library-toolbar">
      <div className="game-library-search">
        <span className="game-search-icon">⌕</span>

        <input
          type="search"
          placeholder="Tìm kiếm tên game hoặc engine..."
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          aria-label="Tìm kiếm game"
        />
      </div>

      <div className="game-library-filters" aria-label="Lọc game theo trạng thái">
        {filters.map((item) => (
          <button
            key={item.value}
            type="button"
            className={`game-filter ${filter === item.value ? 'active' : ''}`}
            onClick={() => onFilterChange(item.value)}
            aria-pressed={filter === item.value}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}
