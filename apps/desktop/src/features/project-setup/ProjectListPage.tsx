import { useMemo, useState } from 'react';
import { Button, Card, ConfirmDialog, PageHeader } from '../../components/ui';
import type {
  BuiltPackageRecord,
  Game,
  LocalizationProject,
  ProjectStatus,
} from '../../types/workspace';
import { resolveProjectWorkflowState } from '../../utils/workflow-status';
import ProjectCard from './components/ProjectCard';
import ProjectFilters from './components/ProjectFilters';
import CreateProjectDialog from './components/CreateProjectDialog';
import './ProjectListPage.css';

export type { LocalizationProject, ProjectStatus };
export type ProjectFilter = 'all' | ProjectStatus;

type ProjectListPageProps = {
  games?: Game[];
  projects?: LocalizationProject[];
  builtPackages?: BuiltPackageRecord[];
  preselectedGameId?: string;
  defaultProfile?: string;
  aiDiscovery?: AllAIModelsDiscovery | null;
  googleAccount?: PublicGoogleAccount | null;
  nowMs?: number;
  onRefreshAIModels?: () => Promise<void>;
  onSignInGoogle?: () => Promise<void>;
  onOpenSettings?: () => void;
  onCreateProject?: (
    projectData: Omit<LocalizationProject, 'id' | 'createdAt' | 'updatedAt'>,
  ) => void;
  onEditProject?: (
    projectId: string,
    updates: Partial<
      Pick<
        LocalizationProject,
        | 'name'
        | 'sourceLanguage'
        | 'targetLanguage'
        | 'profile'
        | 'customStyleNote'
        | 'translationMode'
        | 'aiProvider'
        | 'aiModel'
      >
    >,
  ) => void;
  onDeleteProject?: (id: string) => void;
  onStartAutoPipeline?: (projectId: string) => void;
  onStopAutoPipeline?: (projectId: string) => void;
  onOpenEditor?: (projectId: string) => void;
  onGoToPackaging?: (projectId: string) => void;
  onGoToInstaller?: (projectId: string) => void;
  onGoToGameLibrary?: () => void;
};

export default function ProjectListPage({
  games = [],
  projects: controlledProjects,
  builtPackages = [],
  preselectedGameId = '',
  defaultProfile = 'Tự nhiên',
  aiDiscovery = null,
  googleAccount = null,
  nowMs,
  onRefreshAIModels,
  onSignInGoogle,
  onOpenSettings,
  onCreateProject: onControlledCreate,
  onEditProject: onControlledEdit,
  onDeleteProject: onControlledDelete,
  onStartAutoPipeline,
  onStopAutoPipeline,
  onOpenEditor,
  onGoToPackaging,
  onGoToInstaller,
  onGoToGameLibrary,
}: ProjectListPageProps) {
  const [localProjects, setLocalProjects] = useState<LocalizationProject[]>([]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<ProjectFilter>('all');
  const [isCreateOpen, setIsCreateOpen] = useState(Boolean(preselectedGameId));
  const [editingProject, setEditingProject] = useState<LocalizationProject | null>(null);
  const [pendingDeleteProject, setPendingDeleteProject] = useState<LocalizationProject | null>(null);

  const projects = controlledProjects ?? localProjects;

  const filteredProjects = useMemo(() => {
    const keyword = search.trim().toLowerCase();

    return projects.filter((project) => {
      const matchesSearch =
        !keyword ||
        project.name.toLowerCase().includes(keyword) ||
        project.game.name.toLowerCase().includes(keyword) ||
        project.game.engine.toLowerCase().includes(keyword) ||
        project.profile.toLowerCase().includes(keyword) ||
        (project.aiProvider ?? '').toLowerCase().includes(keyword) ||
        (project.aiModel ?? '').toLowerCase().includes(keyword);

      if (!matchesSearch) return false;
      if (filter === 'all') return true;
      const wf = resolveProjectWorkflowState(project, games, builtPackages);
      if (filter === 'not-started') return wf.currentStepIndex === 0 && project.status !== 'paused';
      if (filter === 'in-progress') {
        return (
          (wf.currentStepIndex === 1 || wf.currentStepIndex === 2 || wf.currentStepIndex === 3) &&
          project.status !== 'paused'
        );
      }
      if (filter === 'completed') return wf.isInstalled;
      if (filter === 'paused') return project.status === 'paused';
      return project.status === filter;
    });
  }, [projects, games, builtPackages, search, filter]);

  const stats = useMemo(
    () => ({
      total: projects.length,
      inProgress: projects.filter((project) => {
        const wf = resolveProjectWorkflowState(project, games, builtPackages);
        return !wf.isInstalled && wf.currentStepIndex >= 1;
      }).length,
      completed: projects.filter(
        (project) => resolveProjectWorkflowState(project, games, builtPackages).isInstalled,
      ).length,
    }),
    [projects, games, builtPackages],
  );

  const handleCreateProject = (
    projectData: Omit<LocalizationProject, 'id' | 'createdAt' | 'updatedAt'>,
  ) => {
    if (onControlledCreate) {
      onControlledCreate(projectData);
      setIsCreateOpen(false);
      return;
    }

    const now = new Date().toISOString();

    const newProject: LocalizationProject = {
      ...projectData,
      id: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    };

    setLocalProjects((current) => [newProject, ...current]);
    setIsCreateOpen(false);
  };

  const handleDeleteProject = (id: string) => {
    const project = projects.find((item) => item.id === id) ?? null;
    setPendingDeleteProject(project);
  };

  const confirmDeleteProject = () => {
    if (!pendingDeleteProject) return;
    const id = pendingDeleteProject.id;
    setPendingDeleteProject(null);

    if (onControlledDelete) {
      onControlledDelete(id);
      return;
    }

    setLocalProjects((current) => current.filter((project) => project.id !== id));
  };

  const handleSaveEdit = (
    projectId: string,
    updates: Partial<
      Pick<
        LocalizationProject,
        | 'name'
        | 'sourceLanguage'
        | 'targetLanguage'
        | 'profile'
        | 'customStyleNote'
        | 'translationMode'
        | 'aiProvider'
        | 'aiModel'
      >
    >,
  ) => {
    if (onControlledEdit) {
      onControlledEdit(projectId, updates);
      setEditingProject(null);
      return;
    }

    setLocalProjects((current) =>
      current.map((project) =>
        project.id === projectId
          ? { ...project, ...updates, updatedAt: new Date().toISOString() }
          : project,
      ),
    );
    setEditingProject(null);
  };

  return (
    <div className="project-list-page">
      <PageHeader
        eyebrow="BƯỚC 2 · TRUNG TÂM TỰ ĐỘNG HÓA"
        title="Dự án Việt hóa"
        description="Tạo dự án rồi bấm Bắt đầu — HOKAVH sẽ tự động trích xuất văn bản và gọi AI dịch toàn bộ; sau đó bạn chuyển sang Trình biên tập hoặc Đóng gói để tự cài đặt vào game."
        actions={
          <Button onClick={() => setIsCreateOpen(true)}>
            <span>＋</span> Tạo dự án mới
          </Button>
        }
      />

      <div className="project-stats-grid">
        <Card className="project-stat-card" padding="sm">
          <div className="project-stat-row">
            <span className="project-stat-icon">▤</span>
            <div className="project-stat-copy">
              <div className="project-stat-value-line">
                <strong>{stats.total}</strong>
                <span>Tổng số dự án</span>
              </div>
              <p>Tất cả dự án Việt hóa</p>
            </div>
          </div>
        </Card>

        <Card className="project-stat-card" padding="sm">
          <div className="project-stat-row">
            <span className="project-stat-icon active">◷</span>
            <div className="project-stat-copy">
              <div className="project-stat-value-line">
                <strong>{stats.inProgress}</strong>
                <span>Đang thực hiện</span>
              </div>
              <p>Dự án đang được xử lý</p>
            </div>
          </div>
        </Card>

        <Card className="project-stat-card" padding="sm">
          <div className="project-stat-row">
            <span className="project-stat-icon completed">✓</span>
            <div className="project-stat-copy">
              <div className="project-stat-value-line">
                <strong>{stats.completed}</strong>
                <span>Đã hoàn thành</span>
              </div>
              <p>Dự án đã cài Việt hóa</p>
            </div>
          </div>
        </Card>
      </div>

      <Card className="project-list-panel" padding="none">
        <div className="project-list-toolbar">
          <div className="project-list-heading">
            <div>
              <h3>Danh sách dự án</h3>
              <p>Các dự án Việt hóa được quản lý trong HOKAVH.</p>
            </div>

            <span className="project-count">{filteredProjects.length} dự án</span>
          </div>

          <ProjectFilters
            search={search}
            filter={filter}
            onSearchChange={setSearch}
            onFilterChange={setFilter}
          />
        </div>

        {filteredProjects.length > 0 ? (
          <div className="project-card-list">
            {filteredProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                games={games}
                builtPackages={builtPackages}
                nowMs={nowMs}
                onStartAuto={onStartAutoPipeline}
                onStopAuto={onStopAutoPipeline}
                onEditProject={(proj) => setEditingProject(proj)}
                onOpenEditor={onOpenEditor}
                onGoToPackaging={onGoToPackaging}
                onGoToInstaller={onGoToInstaller}
                onDelete={handleDeleteProject}
              />
            ))}
          </div>
        ) : (
          <div className="project-empty-state">
            <div className="project-empty-icon">{projects.length === 0 ? '▤' : '⌕'}</div>

            <h3>{projects.length === 0 ? 'Chưa có dự án Việt hóa' : 'Không tìm thấy dự án'}</h3>

            <p>
              {projects.length === 0
                ? games.length === 0
                  ? 'Thư viện game chưa có trò chơi nào. Hãy thêm game trước rồi quay lại tạo dự án nhé.'
                  : 'Tạo dự án đầu tiên từ một trò chơi trong thư viện của bạn.'
                : 'Thử thay đổi từ khóa tìm kiếm hoặc bộ lọc trạng thái.'}
            </p>

            {projects.length === 0 ? (
              games.length === 0 && onGoToGameLibrary ? (
                <Button variant="secondary" onClick={onGoToGameLibrary}>
                  Mở thư viện game
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => setIsCreateOpen(true)}>
                  ＋ Tạo dự án đầu tiên
                </Button>
              )
            ) : (
              <Button
                variant="ghost"
                onClick={() => {
                  setSearch('');
                  setFilter('all');
                }}
              >
                Xóa bộ lọc
              </Button>
            )}
          </div>
        )}
      </Card>

      <div className="project-page-footer">
        <span>HOKAVH · Quản lý dự án</span>
        <span>{projects.length} dự án đã lưu trên máy</span>
      </div>

      <CreateProjectDialog
        open={isCreateOpen}
        games={games}
        initialGameId={preselectedGameId}
        editingProject={editingProject}
        defaultProfile={defaultProfile}
        aiDiscovery={aiDiscovery}
        googleAccount={googleAccount}
        onRefreshAIModels={onRefreshAIModels}
        onSignInGoogle={onSignInGoogle}
        onOpenSettings={onOpenSettings}
        onClose={() => {
          setIsCreateOpen(false);
          setEditingProject(null);
        }}
        onCreate={handleCreateProject}
        onSaveEdit={handleSaveEdit}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteProject)}
        title="Xóa dự án Việt hóa"
        description={`Bạn có chắc chắn muốn xóa dự án "${pendingDeleteProject?.name ?? ''}" khỏi danh sách?`}
        confirmLabel="Xóa dự án"
        variant="danger"
        onConfirm={confirmDeleteProject}
        onCancel={() => setPendingDeleteProject(null)}
      />
    </div>
  );
}
