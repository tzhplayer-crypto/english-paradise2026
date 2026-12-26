export type StartupMilestoneId =
  | 'app_shell'
  | 'version_check'
  | 'firebase_init'
  | 'auth_restored'
  | 'config_loaded'
  | 'catalog_loaded'
  | 'ready';

export interface StartupMilestoneConfig {
  id: StartupMilestoneId;
  weight: number;
  label: string;
}

/**
 * Real weighted startup milestones totaling 100%.
 * No fake timers: progress advances only as each initialization phase completes.
 */
export const STARTUP_MILESTONES: readonly StartupMilestoneConfig[] = [
  { id: 'app_shell', weight: 15, label: 'Starting English Paradise...' },
  { id: 'version_check', weight: 15, label: 'Checking for latest version...' },
  { id: 'firebase_init', weight: 10, label: 'Initializing learning services...' },
  { id: 'auth_restored', weight: 20, label: 'Restoring your session...' },
  { id: 'config_loaded', weight: 10, label: 'Loading platform settings...' },
  { id: 'catalog_loaded', weight: 20, label: 'Loading courses & lessons...' },
  { id: 'ready', weight: 10, label: 'Ready' },
] as const;

export interface StartupProgressState {
  completed: Record<StartupMilestoneId, boolean>;
  percent: number;
  statusLabel: string;
  error: string | null;
  offline: boolean;
  isReady: boolean;
}

export function createInitialStartupState(offline = false): StartupProgressState {
  return {
    completed: {
      app_shell: false,
      version_check: false,
      firebase_init: false,
      auth_restored: false,
      config_loaded: false,
      catalog_loaded: false,
      ready: false,
    },
    percent: 0,
    statusLabel: STARTUP_MILESTONES[0].label,
    error: null,
    offline,
    isReady: false,
  };
}

export function calculateMilestonePercent(completed: Record<StartupMilestoneId, boolean>): number {
  let total = 0;
  for (const milestone of STARTUP_MILESTONES) {
    if (completed[milestone.id]) {
      total += milestone.weight;
    }
  }
  return Math.max(0, Math.min(100, Math.round(total)));
}

export function getNextMilestoneLabel(
  completed: Record<StartupMilestoneId, boolean>,
  offline: boolean
): string {
  for (const milestone of STARTUP_MILESTONES) {
    if (!completed[milestone.id]) {
      if (offline && milestone.id === 'version_check') {
        return 'Offline mode — preparing local app...';
      }
      if (offline && (milestone.id === 'config_loaded' || milestone.id === 'catalog_loaded')) {
        return 'Offline mode — loading saved content...';
      }
      return milestone.label;
    }
  }
  return offline ? 'Offline mode — ready' : 'Ready';
}

/**
 * Marks one or more startup milestones complete.
 * Progress is strictly monotonic and never moves backwards,
 * and never reports 100% while an unresolved error is present.
 */
export function advanceStartupState(
  prev: StartupProgressState,
  milestones: StartupMilestoneId | StartupMilestoneId[],
  options?: { offline?: boolean; clearError?: boolean }
): StartupProgressState {
  const list = Array.isArray(milestones) ? milestones : [milestones];
  const nextCompleted = { ...prev.completed };
  let changed = false;

  for (const id of list) {
    if (!nextCompleted[id]) {
      nextCompleted[id] = true;
      changed = true;
    }
  }

  const nextOffline = options?.offline ?? prev.offline;
  const nextError = options?.clearError ? null : prev.error;
  if (!changed && nextOffline === prev.offline && nextError === prev.error) {
    return prev;
  }

  const rawPercent = calculateMilestonePercent(nextCompleted);
  const cappedRaw = nextError ? Math.min(rawPercent, 95) : rawPercent;
  const nextPercent = Math.max(prev.percent, cappedRaw);
  const isReady = nextPercent === 100 && !nextError;

  return {
    completed: nextCompleted,
    percent: nextPercent,
    statusLabel: isReady
      ? nextOffline
        ? 'Offline mode — ready'
        : 'Ready'
      : getNextMilestoneLabel(nextCompleted, nextOffline),
    error: nextError,
    offline: nextOffline,
    isReady,
  };
}

export function setStartupError(
  prev: StartupProgressState,
  message: string,
  offline = prev.offline
): StartupProgressState {
  return {
    ...prev,
    error: message,
    offline,
    isReady: false,
    percent: Math.min(prev.percent, 95),
    statusLabel: message,
  };
}
