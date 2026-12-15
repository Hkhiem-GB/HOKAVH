import { Badge, Button, Select } from './index';
import { AI_PROVIDERS } from '../../data/translation-styles';
import type { LocalizationProject } from '../../types/workspace';

type ProjectBannerProps = {
  projects: LocalizationProject[];
  activeProjectId: string;
  onSelectProject: (id: string) => void;
  onGoToProjects: () => void;
  emptyTitle?: string;
  emptyDescription?: string;
};

export function ProjectBanner({
  projects,
  activeProjectId,
  onSelectProject,
  onGoToProjects,
  emptyTitle = 'Chưa có dự án nào được chọn',
  emptyDescription = 'Hãy thêm game vào Thư viện rồi tạo một Dự án Việt hóa để bắt đầu làm việc tại đây.',
}: ProjectBannerProps) {
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? projects[0];

  if (!activeProject) {
    return (
      <div className="workspace-banner">
        <div className="workspace-banner-info">
          <strong>{emptyTitle}</strong>
          <p>{emptyDescription}</p>
        </div>

        <Button variant="primary" size="sm" onClick={onGoToProjects}>
          Đi tới Dự án Việt hóa
        </Button>
      </div>
    );
  }

  const providerName =
    AI_PROVIDERS.find((provider) => provider.id === activeProject.aiProvider)?.name ??
    activeProject.aiProvider;
  const methodBadge =
    activeProject.translationMode === 'ai'
      ? `AI: ${providerName || 'ChatGPT / Gemini'}`
      : 'Dịch thủ công';

  return (
    <div className="workspace-banner">
      <div className="workspace-banner-info">
        <strong>Đang làm việc với: {activeProject.name}</strong>
        <p>
          Game: {activeProject.game.name} · Engine: {activeProject.game.engine} · Nền tảng:{' '}
          {activeProject.game.platform ?? 'Bản rời (DRM-Free)'} · Phong cách:{' '}
          <b>{activeProject.profile}</b>
        </p>
      </div>

      <div className="workspace-project-picker">
        <Badge variant="info">{methodBadge}</Badge>
        <Badge variant="accent">{activeProject.profile}</Badge>
        <div style={{ minWidth: 230 }}>
          <Select
            ariaLabel="Chọn dự án đang làm việc"
            size="sm"
            value={activeProject.id}
            onChange={onSelectProject}
            options={projects.map((project) => ({
              value: project.id,
              label: `${project.name} (${project.game.engine})`,
            }))}
          />
        </div>
      </div>
    </div>
  );
}
