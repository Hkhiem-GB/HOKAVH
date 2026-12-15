import { Badge, Button, Card } from '../../../components/ui';
import { AI_PROVIDERS } from '../../../data/translation-styles';
import type { AutoPipelineStage, LocalizationProject, ProjectStatus } from '../../../types/workspace';

type ProjectCardProps = {
  project: LocalizationProject;
  nowMs?: number;
  onStartAuto?: (projectId: string) => void;
  onStopAuto?: (projectId: string) => void;
  onEditProject?: (project: LocalizationProject) => void;
  onOpenEditor?: (projectId: string) => void;
  onGoToPackaging?: (projectId: string) => void;
  onDelete: (id: string) => void;
};

const statusConfig: Record<
  ProjectStatus,
  { label: string; variant: 'default' | 'info' | 'success' | 'warning' }
> = {
  'not-started': {
    label: 'Chưa Việt hóa',
    variant: 'default',
  },
  'in-progress': {
    label: 'Đang thực hiện',
    variant: 'info',
  },
  completed: {
    label: 'Hoàn thành',
    variant: 'success',
  },
  paused: {
    label: 'Tạm dừng',
    variant: 'warning',
  },
};

const stageLabelMap: Partial<Record<AutoPipelineStage, string>> = {
  extracting: 'Đang trích xuất dữ liệu...',
  translating: 'Đang tự động dịch AI...',
  packaging: 'Đang đóng gói bản Việt hóa...',
  installing: 'Đang cài vào game...',
};

function formatDateTime24(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const seconds = String(d.getSeconds()).padStart(2, '0');
  return `${day}/${month}/${year} - ${hours}:${minutes}:${seconds}`;
}

function formatRemainingEta(estimatedIso?: string, nowMs?: number): string {
  if (!estimatedIso || !nowMs) return '';
  const target = new Date(estimatedIso).getTime();
  if (Number.isNaN(target)) return '';
  const diffSec = Math.max(0, Math.round((target - nowMs) / 1000));
  if (diffSec === 0) return 'sắp xong';
  if (diffSec < 60) return `còn ~${diffSec} giây`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return secs > 0 ? `còn ~${mins}p ${secs}s` : `còn ~${mins} phút`;
}

export default function ProjectCard({
  project,
  nowMs,
  onStartAuto,
  onStopAuto,
  onEditProject,
  onOpenEditor,
  onGoToPackaging,
  onDelete,
}: ProjectCardProps) {
  const progress =
    project.totalLines > 0
      ? Math.min(100, Math.round((project.translatedLines / project.totalLines) * 100))
      : 0;

  const isRunningPipeline =
    project.pipelineStage === 'extracting' ||
    project.pipelineStage === 'translating' ||
    project.pipelineStage === 'packaging' ||
    project.pipelineStage === 'installing';

  const isFullyTranslated =
    project.totalLines > 0 && project.translatedLines >= project.totalLines;

  const status = statusConfig[project.status];
  const stageBadgeLabel =
    isRunningPipeline && project.pipelineStage
      ? stageLabelMap[project.pipelineStage] ?? status.label
      : status.label;

  const providerName =
    AI_PROVIDERS.find((p) => p.id === project.aiProvider)?.name ?? project.aiProvider;
  const translationMethodLabel =
    project.translationMode === 'ai'
      ? `AI: ${providerName || 'ChatGPT / Gemini'}${project.aiModel ? ` (${project.aiModel})` : ''}`
      : 'Dịch thủ công';

  const startLabel = project.startedAt ? formatDateTime24(project.startedAt) : 'Chưa bắt đầu';
  const remainingLines = Math.max(0, project.totalLines - project.translatedLines);

  let etaLabel: string;
  if (project.status === 'completed' && project.completedAt) {
    etaLabel = formatDateTime24(project.completedAt);
  } else if (project.estimatedFinishAt) {
    const remainingText = formatRemainingEta(project.estimatedFinishAt, nowMs);
    etaLabel = `${formatDateTime24(project.estimatedFinishAt)}${remainingText ? ` (${remainingText})` : ''}`;
  } else if (project.translationMode === 'ai') {
    if (isFullyTranslated) {
      etaLabel = 'Sẵn sàng đóng gói (~5 giây)';
    } else if (remainingLines > 0) {
      const approxSec = Math.max(5, Math.round(remainingLines * 0.2));
      const approxMins = Math.floor(approxSec / 60);
      etaLabel =
        approxMins > 0
          ? `~${approxMins}p ${approxSec % 60}s (${remainingLines.toLocaleString('vi-VN')} dòng)`
          : `~${approxSec} giây (${remainingLines.toLocaleString('vi-VN')} dòng)`;
    } else {
      etaLabel = 'Tự tính khi bắt đầu';
    }
  } else {
    etaLabel = 'Theo tốc độ dịch tay';
  }

  const startButtonLabel =
    project.status === 'not-started'
      ? 'Bắt đầu'
      : isFullyTranslated && project.status !== 'completed'
        ? 'Đóng gói & Cài ngay'
        : project.status === 'completed'
          ? 'Chạy lại tự động'
          : 'Tiếp tục';

  return (
    <Card className="project-card" padding="none">
      <div className="project-card-cover">
        {project.game.imageDataUrl ? (
          <img
            className="project-cover-image"
            src={project.game.imageDataUrl}
            alt={project.game.name}
          />
        ) : (
          <div className="project-cover-placeholder" aria-hidden="true">
            <svg
              width="34"
              height="34"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ color: 'var(--accent)', opacity: 0.78 }}
            >
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <circle cx="8.5" cy="9.5" r="1.5" />
              <path d="m21 16-4.8-4.8a1.5 1.5 0 0 0-2.1 0L7 18" />
            </svg>
          </div>
        )}
      </div>

      <div className="project-card-main">
        <div className="project-card-heading">
          <div className="project-card-title">
            <div className="project-card-title-row">
              <h3 title={project.name}>{project.name}</h3>
              <Badge variant={isRunningPipeline ? 'info' : status.variant} dot>
                {stageBadgeLabel}
              </Badge>
            </div>
            <p>
              {project.game.name}
              {project.game.platform ? ` · ${project.game.platform}` : ''}
            </p>
          </div>

          <div className="project-card-actions">
            {isRunningPipeline ? (
              <Button variant="danger" size="sm" onClick={() => onStopAuto?.(project.id)}>
                Dừng lại
              </Button>
            ) : (
              onStartAuto && (
                <Button variant="primary" size="sm" onClick={() => onStartAuto(project.id)}>
                  {startButtonLabel}
                </Button>
              )
            )}

            {project.status === 'completed' && onGoToPackaging && (
              <Button variant="secondary" size="sm" onClick={() => onGoToPackaging(project.id)}>
                Xuất chia sẻ (.zip)
              </Button>
            )}

            {onEditProject && (
              <Button
                variant="secondary"
                size="sm"
                disabled={isRunningPipeline}
                onClick={() => onEditProject(project)}
              >
                Chỉnh sửa
              </Button>
            )}

            {onOpenEditor && (
              <Button variant="ghost" size="sm" onClick={() => onOpenEditor(project.id)}>
                Xem / Sửa chữ
              </Button>
            )}

            <Button
              variant="ghost"
              size="sm"
              className="project-delete-btn"
              disabled={isRunningPipeline}
              onClick={() => onDelete(project.id)}
            >
              Xóa
            </Button>
          </div>
        </div>

        <div className="project-card-meta">
          <span>{project.game.engine}</span>
          <span className="project-meta-divider" />
          <span>
            {project.sourceLanguage} → {project.targetLanguage}
          </span>
          <span className="project-meta-divider" />
          <span>Phong cách: {project.profile}</span>
          <span className="project-meta-divider" />
          <span>{translationMethodLabel}</span>
        </div>

        <div className="project-progress-section">
          <div className="project-progress-heading">
            <span>Tiến độ Việt hóa</span>
            <strong>{progress}%</strong>
          </div>

          <div
            className="project-progress-track"
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Tiến độ Việt hóa"
          >
            <div className="project-progress-fill" style={{ width: `${progress}%` }} />
          </div>

          <div className="project-progress-details">
            <span>
              <strong>{project.translatedLines.toLocaleString('vi-VN')}</strong> dòng đã dịch
            </span>
            <span>{project.totalLines.toLocaleString('vi-VN')} dòng tổng cộng</span>
          </div>
        </div>

        {project.pipelineNote && (
          <div
            className={`project-pipeline-note ${
              project.pipelineStage === 'error'
                ? 'is-warning'
                : project.pipelineStage === 'done'
                  ? 'is-success'
                  : ''
            }`}
            title={project.pipelineNote}
          >
            {project.pipelineNote}
          </div>
        )}

        <div className="project-timing-bar">
          <div className="project-timing-pill">
            <span>Bắt đầu:</span>
            <strong>{startLabel}</strong>
          </div>
          <div className="project-timing-pill">
            <span>{project.status === 'completed' ? 'Hoàn thành:' : 'Dự kiến xong:'}</span>
            <strong>{etaLabel}</strong>
          </div>
          <div className="project-timing-pill project-timing-updated">
            <span>Cập nhật:</span>
            <strong>{new Date(project.updatedAt).toLocaleDateString('vi-VN')}</strong>
          </div>
        </div>
      </div>
    </Card>
  );
}
