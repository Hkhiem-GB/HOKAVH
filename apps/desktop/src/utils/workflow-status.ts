import type { BuiltPackageRecord, Game, LocalizationProject } from '../types/workspace';

export type WorkflowBadgeVariant = 'default' | 'info' | 'success' | 'warning';

export type WorkflowStepItem = {
  key: 'extract' | 'translate' | 'package' | 'install' | 'done';
  title: string;
  state: 'done' | 'current' | 'waiting';
  statusText: string;
};

export type ProjectWorkflowState = {
  currentStepIndex: 0 | 1 | 2 | 3 | 4;
  badgeLabel: string;
  badgeVariant: WorkflowBadgeVariant;
  steps: WorkflowStepItem[];
  hasExtracted: boolean;
  isFullyTranslated: boolean;
  hasBuiltPackage: boolean;
  isInstalled: boolean;
};

const STEP_TITLES: Array<{ key: WorkflowStepItem['key']; title: string }> = [
  { key: 'extract', title: 'Trích xuất' },
  { key: 'translate', title: 'Dịch thuật' },
  { key: 'package', title: 'Đóng gói' },
  { key: 'install', title: 'Cài Việt hóa' },
  { key: 'done', title: 'Hoàn thành' },
];

function buildStepList(
  currentStepIndex: 0 | 1 | 2 | 3 | 4,
  currentLabel: string,
  waitingLabel: string,
  isInstalled: boolean,
): WorkflowStepItem[] {
  return STEP_TITLES.map((step, idx) => {
    if (isInstalled) {
      return {
        ...step,
        state: 'done',
        statusText: idx === 4 ? 'Đã cài Việt hóa' : 'Đã xong',
      };
    }
    if (idx < currentStepIndex) {
      return { ...step, state: 'done', statusText: 'Đã xong' };
    }
    if (idx === currentStepIndex) {
      return { ...step, state: 'current', statusText: currentLabel };
    }
    return { ...step, state: 'waiting', statusText: waitingLabel };
  });
}

export function resolveProjectWorkflowState(
  project: LocalizationProject,
  games: Game[],
  builtPackages: BuiltPackageRecord[],
): ProjectWorkflowState {
  const matchedGame = games.find((g) => g.id === project.game.id) ?? project.game;
  const hasExtracted = project.totalLines > 0;
  const isFullyTranslated =
    project.totalLines > 0 && project.translatedLines >= project.totalLines;
  const hasBuiltPackage = builtPackages.some(
    (pkg) => pkg.projectId === project.id || pkg.gameId === project.game.id,
  );
  const isInstalled = matchedGame.status === 'translated';

  if (project.pipelineStage === 'extracting') {
    return {
      currentStepIndex: 0,
      badgeLabel: 'Đang trích xuất...',
      badgeVariant: 'info',
      steps: buildStepList(0, 'Đang trích xuất...', 'Đang chờ trích xuất', false),
      hasExtracted,
      isFullyTranslated,
      hasBuiltPackage,
      isInstalled,
    };
  }

  if (project.pipelineStage === 'translating') {
    return {
      currentStepIndex: 1,
      badgeLabel: 'Đang tự động dịch AI...',
      badgeVariant: 'info',
      steps: buildStepList(1, 'Đang dịch AI...', 'Đang chờ dịch xong', false),
      hasExtracted,
      isFullyTranslated,
      hasBuiltPackage,
      isInstalled,
    };
  }

  if (project.pipelineStage === 'packaging') {
    return {
      currentStepIndex: 2,
      badgeLabel: 'Đang đóng gói...',
      badgeVariant: 'info',
      steps: buildStepList(2, 'Đang đóng gói...', 'Đang chờ đóng gói', false),
      hasExtracted,
      isFullyTranslated,
      hasBuiltPackage,
      isInstalled,
    };
  }

  if (project.pipelineStage === 'installing') {
    return {
      currentStepIndex: 3,
      badgeLabel: 'Đang cài Việt hóa...',
      badgeVariant: 'info',
      steps: buildStepList(3, 'Đang cài Việt hóa...', 'Đang chờ cài Việt hóa', false),
      hasExtracted,
      isFullyTranslated,
      hasBuiltPackage,
      isInstalled,
    };
  }

  if (project.pipelineStage === 'error') {
    if (!hasExtracted) {
      return {
        currentStepIndex: 0,
        badgeLabel: 'Chưa trích xuất được',
        badgeVariant: 'warning',
        steps: buildStepList(0, 'Không trích xuất được', 'Đang chờ trích xuất', false),
        hasExtracted,
        isFullyTranslated,
        hasBuiltPackage,
        isInstalled,
      };
    }

    const errStepIndex: 0 | 1 | 2 | 3 = hasBuiltPackage ? 3 : isFullyTranslated ? 2 : 1;
    return {
      currentStepIndex: errStepIndex,
      badgeLabel: 'Gặp lỗi xử lý',
      badgeVariant: 'warning',
      steps: buildStepList(errStepIndex, 'Gặp lỗi xử lý', 'Đang chờ', false),
      hasExtracted,
      isFullyTranslated,
      hasBuiltPackage,
      isInstalled,
    };
  }

  if (isInstalled) {
    return {
      currentStepIndex: 4,
      badgeLabel: 'Đã cài Việt hóa',
      badgeVariant: 'success',
      steps: buildStepList(4, 'Đã cài Việt hóa', 'Đã xong', true),
      hasExtracted,
      isFullyTranslated,
      hasBuiltPackage,
      isInstalled,
    };
  }

  if (hasBuiltPackage) {
    return {
      currentStepIndex: 3,
      badgeLabel: 'Đang chờ cài Việt hóa',
      badgeVariant: 'warning',
      steps: buildStepList(3, 'Đang chờ cài Việt hóa', 'Đang chờ cài Việt hóa', false),
      hasExtracted,
      isFullyTranslated,
      hasBuiltPackage,
      isInstalled,
    };
  }

  if (isFullyTranslated) {
    return {
      currentStepIndex: 2,
      badgeLabel: 'Đang chờ đóng gói',
      badgeVariant: 'warning',
      steps: buildStepList(2, 'Đang chờ đóng gói', 'Đang chờ đóng gói', false),
      hasExtracted,
      isFullyTranslated,
      hasBuiltPackage,
      isInstalled,
    };
  }

  if (hasExtracted) {
    const label =
      project.status === 'paused' ? 'Tạm dừng · Đang chờ dịch tiếp' : 'Đang chờ dịch thuật';
    return {
      currentStepIndex: 1,
      badgeLabel: label,
      badgeVariant: project.status === 'paused' ? 'warning' : 'info',
      steps: buildStepList(1, label, 'Đang chờ dịch xong', false),
      hasExtracted,
      isFullyTranslated,
      hasBuiltPackage,
      isInstalled,
    };
  }

  return {
    currentStepIndex: 0,
    badgeLabel: 'Đang chờ trích xuất',
    badgeVariant: 'default',
    steps: buildStepList(0, 'Đang chờ trích xuất', 'Đang chờ trích xuất', false),
    hasExtracted,
    isFullyTranslated,
    hasBuiltPackage,
    isInstalled,
  };
}

export function resolveGameWorkflowState(
  game: Game,
  projects: LocalizationProject[],
  builtPackages: BuiltPackageRecord[],
): { label: string; variant: WorkflowBadgeVariant } {
  if (game.status === 'translated') {
    return { label: 'Đã cài Việt hóa', variant: 'success' };
  }

  const linkedPackages = builtPackages.filter((pkg) => pkg.gameId === game.id);
  if (linkedPackages.length > 0) {
    return { label: 'Đang chờ cài Việt hóa', variant: 'warning' };
  }

  const linkedProjects = projects.filter((project) => project.game.id === game.id);
  if (linkedProjects.length > 0) {
    const sorted = linkedProjects
      .map((project) => resolveProjectWorkflowState(project, [game], builtPackages))
      .sort((a, b) => b.currentStepIndex - a.currentStepIndex);
    const best = sorted[0];
    if (best) {
      return { label: best.badgeLabel, variant: best.badgeVariant };
    }
  }

  if (game.status === 'in-progress') {
    return { label: 'Đang chờ trích xuất', variant: 'info' };
  }

  return { label: 'Chưa Việt hóa', variant: 'default' };
}
