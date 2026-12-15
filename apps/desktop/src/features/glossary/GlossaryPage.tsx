import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Badge, Button, Card, PageHeader, Select } from '../../components/ui';
import type { GlossaryCategory, GlossaryTerm, LocalizationProject } from '../../types/workspace';

type GlossaryPageProps = {
  terms: GlossaryTerm[];
  projects: LocalizationProject[];
  onAddTerm: (term: Omit<GlossaryTerm, 'id'>) => void;
  onDeleteTerm: (id: string) => void;
};

const CATEGORIES: GlossaryCategory[] = [
  'Nhân vật',
  'Địa danh',
  'Kỹ năng & Vật phẩm',
  'Xưng hô',
  'Khác',
];

export default function GlossaryPage({
  terms,
  projects,
  onAddTerm,
  onDeleteTerm,
}: GlossaryPageProps) {
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [category, setCategory] = useState<GlossaryCategory>('Nhân vật');
  const [scope, setScope] = useState('shared');
  const [notes, setNotes] = useState('');
  const [search, setSearch] = useState('');
  const [filterCategory, setFilterCategory] = useState<'all' | GlossaryCategory>('all');

  const filteredTerms = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return terms.filter((term) => {
      const matchesCat = filterCategory === 'all' || term.category === filterCategory;
      const matchesKeyword =
        !keyword ||
        term.source.toLowerCase().includes(keyword) ||
        term.target.toLowerCase().includes(keyword) ||
        term.notes.toLowerCase().includes(keyword);
      return matchesCat && matchesKeyword;
    });
  }, [terms, search, filterCategory]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!source.trim() || !target.trim()) return;

    onAddTerm({
      source: source.trim(),
      target: target.trim(),
      category,
      scope,
      notes: notes.trim(),
    });

    setSource('');
    setTarget('');
    setNotes('');
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(terms, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'hokavh-bang-thuat-ngu.json';
    link.click();
    URL.revokeObjectURL(url);
  };

  const resolveScopeName = (termScope: string) => {
    if (termScope === 'shared') return 'Dùng chung mọi game';
    return projects.find((project) => project.id === termScope)?.name ?? 'Dự án riêng';
  };

  return (
    <div className="workspace-page">
      <PageHeader
        eyebrow="BƯỚC 5 · NHẤT QUÁN TỪ NGỮ"
        title="Bảng thuật ngữ"
        description="Cố định tên nhân vật, địa danh, kỹ năng và cách xưng hô để toàn bộ bản dịch thống nhất từ đầu đến cuối."
        actions={
          terms.length > 0 && (
            <Button variant="secondary" onClick={handleExportJson}>
              Xuất file JSON
            </Button>
          )
        }
      />

      <div className="workspace-grid-sidebar">
        <Card padding="none">
          <div style={{ padding: 20, borderBottom: '1px solid var(--border)' }}>
            <div className="workspace-section-head" style={{ marginBottom: 14 }}>
              <div>
                <h3>Danh sách thuật ngữ ({filteredTerms.length})</h3>
                <p>Các thuật ngữ này sẽ tự động gợi ý khi bạn dịch trong Trình biên tập.</p>
              </div>
            </div>

            <div className="workspace-toolbar">
              <input
                type="search"
                className="workspace-input"
                style={{ width: 'min(100%, 280px)' }}
                placeholder="Tìm từ gốc, nghĩa tiếng Việt..."
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />

              <div className="workspace-filter-group">
                <button
                  type="button"
                  className={`workspace-filter-pill ${filterCategory === 'all' ? 'active' : ''}`}
                  onClick={() => setFilterCategory('all')}
                >
                  Tất cả
                </button>
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`workspace-filter-pill ${filterCategory === cat ? 'active' : ''}`}
                    onClick={() => setFilterCategory(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {filteredTerms.length > 0 ? (
            <div className="workspace-table-wrap">
              <table className="workspace-table">
                <thead>
                  <tr>
                    <th>Từ gốc</th>
                    <th>Cách dịch cố định</th>
                    <th>Nhóm</th>
                    <th>Phạm vi</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTerms.map((term) => (
                    <tr key={term.id}>
                      <td>
                        <strong>{term.source}</strong>
                        {term.notes && <div style={{ fontSize: 11, marginTop: 3 }}>{term.notes}</div>}
                      </td>
                      <td>
                        <strong style={{ color: '#6bd6a0' }}>{term.target}</strong>
                      </td>
                      <td>
                        <Badge variant="default">{term.category}</Badge>
                      </td>
                      <td>{resolveScopeName(term.scope)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <Button variant="ghost" size="sm" onClick={() => onDeleteTerm(term.id)}>
                          Xóa
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="workspace-empty">
              <div className="workspace-empty-icon">≡</div>
              <h3>{terms.length === 0 ? 'Chưa có thuật ngữ nào' : 'Không tìm thấy thuật ngữ'}</h3>
              <p>
                {terms.length === 0
                  ? 'Hãy thêm các từ khóa quan trọng ở khung bên phải (ví dụ: HP → Máu, Guild → Hội mạo hiểm giả).'
                  : 'Thử thay đổi bộ lọc hoặc từ khóa tìm kiếm.'}
              </p>
            </div>
          )}
        </Card>

        <Card>
          <div className="workspace-section-head">
            <div>
              <h3>Thêm thuật ngữ mới</h3>
              <p>Áp dụng chung cho mọi game hoặc riêng một dự án.</p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="workspace-form-grid">
            <div className="workspace-field full">
              <label htmlFor="glossary-source">Từ gốc trong game *</label>
              <input
                id="glossary-source"
                className="workspace-input"
                placeholder="Ví dụ: Healing Potion, Guild Master..."
                value={source}
                onChange={(event) => setSource(event.target.value)}
                required
              />
            </div>

            <div className="workspace-field full">
              <label htmlFor="glossary-target">Cách dịch tiếng Việt *</label>
              <input
                id="glossary-target"
                className="workspace-input"
                placeholder="Ví dụ: Bình hồi máu, Hội trưởng..."
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                required
              />
            </div>

            <div className="workspace-field">
              <label htmlFor="glossary-category">Phân loại</label>
              <Select
                id="glossary-category"
                value={category}
                onChange={(value) => setCategory(value as GlossaryCategory)}
                options={CATEGORIES.map((cat) => ({
                  value: cat,
                  label: cat,
                }))}
              />
            </div>

            <div className="workspace-field">
              <label htmlFor="glossary-scope">Phạm vi áp dụng</label>
              <Select
                id="glossary-scope"
                value={scope}
                onChange={setScope}
                options={[
                  { value: 'shared', label: 'Dùng chung mọi game' },
                  ...projects.map((project) => ({
                    value: project.id,
                    label: project.name,
                  })),
                ]}
              />
            </div>

            <div className="workspace-field full">
              <label htmlFor="glossary-notes">Ghi chú ngữ cảnh / xưng hô</label>
              <textarea
                id="glossary-notes"
                className="workspace-textarea"
                placeholder="Ví dụ: Nhân vật này xưng 'tôi' với người lạ, 'anh/em' với bạn thân..."
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </div>

            <div className="workspace-field full">
              <Button type="submit" variant="primary" disabled={!source.trim() || !target.trim()}>
                + Lưu thuật ngữ
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
