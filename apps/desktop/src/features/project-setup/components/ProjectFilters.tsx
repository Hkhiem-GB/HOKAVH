import type { ProjectFilter } from '../ProjectListPage';

type ProjectFiltersProps = {
  search: string;
  filter: ProjectFilter;
  onSearchChange: (value: string) => void;
  onFilterChange: (value: ProjectFilter) => void;
};

const filters: { label: string; value: ProjectFilter }[] = [
  { label: 'Tất cả', value: 'all' },
  { label: 'Đang chờ trích xuất', value: 'not-started' },
  { label: 'Đang dịch thuật', value: 'in-progress' },
  { label: 'Đang chờ đóng gói', value: 'waiting-package' },
  { label: 'Đang chờ cài Việt hóa', value: 'waiting-install' },
  { label: 'Đã cài Việt hóa', value: 'completed' },
  { label: 'Tạm dừng', value: 'paused' },
];

export default function ProjectFilters({
  search,
  filter,
  onSearchChange,
  onFilterChange,
}: ProjectFiltersProps) {
  return (
    <div className="project-filters">
      <div className="project-search">
        <span>⌕</span>
        <input
          type="search"
          placeholder="Tìm tên dự án, game, phong cách hoặc AI..."
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
        />
        {search && (
          <button type="button" onClick={() => onSearchChange('')} aria-label="Xóa tìm kiếm">
            ×
          </button>
        )}
      </div>

      <div className="project-filter-tabs">
        {filters.map((item) => (
          <button
            key={item.value}
            type="button"
            className={filter === item.value ? 'active' : ''}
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
