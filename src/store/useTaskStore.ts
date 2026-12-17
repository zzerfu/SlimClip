import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type {
  CompressionOptions,
  CompressionProgressEvent,
  CompressionResult,
  CompressionTask,
  HardwareCapability,
  SidecarStatus,
  TaskStatus,
  ThemeMode,
  VideoMetadata,
} from "../types/video";

interface TaskStoreState {
  tasks: CompressionTask[];
  globalOptions: CompressionOptions;
  hardware: HardwareCapability | null;
  sidecarStatus: SidecarStatus | null;
  selectedTaskId: string | null;
  selectedCompareTaskId: string | null;
  queueRunning: boolean;
  concurrency: number;
  themeMode: ThemeMode;
  recoveredSessionCount: number;
}

interface TaskStoreActions {
  addTasks: (items: CompressionTask[]) => void;
  removeTask: (taskId: string) => void;
  clearCompleted: () => void;
  updateTaskStatus: (taskId: string, status: TaskStatus) => void;
  applyTaskLifecycleStatus: (taskId: string, status: string) => void;
  updateTaskMetadata: (taskId: string, metadata: VideoMetadata) => void;
  updateTaskProgress: (event: CompressionProgressEvent) => void;
  setTaskFallbackNotice: (taskId: string, notice: string) => void;
  markTaskCompleted: (result: CompressionResult) => void;
  markTaskCancelled: (taskId: string) => void;
  markTaskFailed: (taskId: string, error: string) => void;
  markMissingFilesFailed: (missingTaskIds: string[]) => void;
  markMissingOutputsFailed: (
    entries: Array<{ taskId: string; error: string }>,
  ) => void;
  resetTaskForRetry: (taskId: string, options: CompressionOptions) => void;
  setGlobalOptions: (patch: Partial<CompressionOptions>) => void;
  applyGlobalOptionsToQueuedTasks: () => void;
  setHardware: (hardware: HardwareCapability | null) => void;
  setSidecarStatus: (status: SidecarStatus | null) => void;
  setSelectedTaskId: (taskId: string | null) => void;
  setSelectedCompareTaskId: (taskId: string | null) => void;
  setQueueRunning: (running: boolean) => void;
  setConcurrency: (concurrency: number) => void;
  setThemeMode: (mode: ThemeMode) => void;
  dismissRecoveredNotice: () => void;
}

export type TaskStore = TaskStoreState & TaskStoreActions;

const DEFAULT_OPTIONS: CompressionOptions = {
  preset: "balanced",
  codec: "h264",
  targetSizeMb: 25,
  maxWidth: null,
  preferHardware: true,
  outputDir: null,
  stripAudio: false,
  keepAllAudioTracks: false,
  downmixStereo: true,
  hdrMode: "auto",
  preserveSubtitlesAndChapters: true,
};

function updateSingleTask(
  tasks: CompressionTask[],
  taskId: string,
  updater: (task: CompressionTask) => CompressionTask,
): CompressionTask[] {
  return tasks.map((task) => (task.id === taskId ? updater(task) : task));
}

function clampTargetSizeMb(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 25;
  }
  return Math.min(4096, Math.max(1, value));
}

function normalizeThemeMode(value: unknown): ThemeMode {
  return value === "light" || value === "dark" || value === "system"
    ? value
    : "system";
}

function isTerminalStatus(status: TaskStatus): boolean {
  return (
    status === "completed" || status === "cancelled" || status === "failed"
  );
}

function normalizeRestoredTasks(rawTasks: CompressionTask[]): {
  tasks: CompressionTask[];
  recoveredCount: number;
} {
  let recoveredCount = 0;

  const tasks = rawTasks.map((task) => {
    const rawOpts = {
      ...DEFAULT_OPTIONS,
      ...(task.options ?? {}),
    };
    const mergedOptions: CompressionOptions = {
      ...rawOpts,
      targetSizeMb: clampTargetSizeMb(rawOpts.targetSizeMb),
    };

    if (
      task.status === "running" ||
      task.status === "paused" ||
      task.status === "probing"
    ) {
      recoveredCount += 1;
      return {
        ...task,
        status: "queued" as const,
        progress: 0,
        speed: null,
        fps: null,
        bitrate: null,
        recoveredFromInterrupt: true,
        options: mergedOptions,
      };
    }

    return {
      ...task,
      recoveredFromInterrupt: false,
      options: mergedOptions,
    };
  });

  return { tasks, recoveredCount };
}

export const useTaskStore = create<TaskStore>()(
  persist(
    (set) => ({
      tasks: [],
      globalOptions: DEFAULT_OPTIONS,
      hardware: null,
      sidecarStatus: null,
      selectedTaskId: null,
      selectedCompareTaskId: null,
      queueRunning: false,
      concurrency: 1,
      themeMode: "system",
      recoveredSessionCount: 0,

      addTasks: (items) =>
        set((state) => {
          const existingIds = new Set(state.tasks.map((task) => task.id));
          const uniqueItems = items.filter((item) => !existingIds.has(item.id));
          const nextTasks = [...state.tasks, ...uniqueItems];
          const nextSelected =
            state.selectedTaskId &&
            nextTasks.some((task) => task.id === state.selectedTaskId)
              ? state.selectedTaskId
              : (uniqueItems[0]?.id ?? state.selectedTaskId);
          return {
            tasks: nextTasks,
            selectedTaskId: nextSelected,
          };
        }),

      removeTask: (taskId) =>
        set((state) => ({
          tasks: state.tasks.filter((task) => task.id !== taskId),
          selectedTaskId:
            state.selectedTaskId === taskId ? null : state.selectedTaskId,
          selectedCompareTaskId:
            state.selectedCompareTaskId === taskId
              ? null
              : state.selectedCompareTaskId,
        })),

      clearCompleted: () =>
        set((state) => {
          const remaining = state.tasks.filter(
            (task) => task.status !== "completed",
          );
          const selectedStillExists = remaining.some(
            (task) => task.id === state.selectedTaskId,
          );
          const compareStillExists = remaining.some(
            (task) => task.id === state.selectedCompareTaskId,
          );
          return {
            tasks: remaining,
            selectedTaskId: selectedStillExists ? state.selectedTaskId : null,
            selectedCompareTaskId: compareStillExists
              ? state.selectedCompareTaskId
              : null,
          };
        }),

      updateTaskStatus: (taskId, status) =>
        set((state) => ({
          tasks: updateSingleTask(state.tasks, taskId, (task) => {
            if (
              isTerminalStatus(task.status) &&
              (status === "running" || status === "paused")
            ) {
              return task;
            }
            return {
              ...task,
              status,
              recoveredFromInterrupt:
                status === "running" ? false : task.recoveredFromInterrupt,
              error:
                status === "running" || status === "queued" ? null : task.error,
            };
          }),
        })),

      applyTaskLifecycleStatus: (taskId, status) =>
        set((state) => ({
          tasks: updateSingleTask(state.tasks, taskId, (task) => {
            if (status === "running" || status === "paused") {
              if (isTerminalStatus(task.status)) {
                return task;
              }
              return {
                ...task,
                status,
                recoveredFromInterrupt:
                  status === "running" ? false : task.recoveredFromInterrupt,
                error: status === "running" ? null : task.error,
              };
            }
            if (status === "completed") {
              if (task.status !== "running" && task.status !== "paused") {
                return task;
              }
              return {
                ...task,
                status: "completed",
                progress: 100,
                speed: null,
                fps: null,
                bitrate: null,
                recoveredFromInterrupt: false,
                error: null,
              };
            }
            if (status === "cancelled") {
              if (task.status === "completed") {
                return task;
              }
              return {
                ...task,
                status: "cancelled",
                progress: 0,
                speed: null,
                fps: null,
                bitrate: null,
                recoveredFromInterrupt: false,
                error: null,
              };
            }
            return task;
          }),
        })),

      updateTaskMetadata: (taskId, metadata) =>
        set((state) => ({
          tasks: updateSingleTask(state.tasks, taskId, (task) => ({
            ...task,
            metadata,
            status: task.status === "probing" ? "queued" : task.status,
          })),
        })),

      updateTaskProgress: (event) =>
        set((state) => ({
          tasks: updateSingleTask(state.tasks, event.taskId, (task) => {
            if (task.status !== "running" && task.status !== "paused") {
              return task;
            }
            return {
              ...task,
              status: task.status === "paused" ? "paused" : "running",
              progress: Math.min(100, Math.max(0, event.percent)),
              speed: event.speed ?? task.speed,
              fps: event.fps ?? task.fps,
              bitrate: event.bitrate ?? task.bitrate,
              encoderUsed: event.encoderUsed,
              usedFallback: event.usedFallback || task.usedFallback,
              recoveredFromInterrupt: false,
            };
          }),
        })),

      setTaskFallbackNotice: (taskId, notice) =>
        set((state) => ({
          tasks: updateSingleTask(state.tasks, taskId, (task) => ({
            ...task,
            usedFallback: true,
            fallbackNotice: notice,
          })),
        })),

      markTaskCompleted: (result) =>
        set((state) => ({
          tasks: updateSingleTask(state.tasks, result.taskId, (task) => ({
            ...task,
            status: "completed",
            progress: 100,
            speed: null,
            fps: null,
            bitrate: null,
            outputPath: result.outputPath,
            encoderUsed: result.encoderUsed,
            usedFallback: result.usedFallback || task.usedFallback,
            recoveredFromInterrupt: false,
            result,
            error: null,
          })),
        })),

      markTaskCancelled: (taskId) =>
        set((state) => ({
          tasks: updateSingleTask(state.tasks, taskId, (task) => {
            if (task.status === "completed") {
              return task;
            }
            return {
              ...task,
              status: "cancelled",
              progress: 0,
              speed: null,
              fps: null,
              bitrate: null,
              recoveredFromInterrupt: false,
              error: null,
            };
          }),
        })),

      markTaskFailed: (taskId, error) =>
        set((state) => ({
          tasks: updateSingleTask(state.tasks, taskId, (task) => ({
            ...task,
            status: "failed",
            speed: null,
            fps: null,
            bitrate: null,
            recoveredFromInterrupt: false,
            error,
          })),
        })),

      markMissingFilesFailed: (missingTaskIds) =>
        set((state) => {
          if (missingTaskIds.length === 0) {
            return state;
          }
          const missingSet = new Set(missingTaskIds);
          return {
            tasks: state.tasks.map((task) =>
              missingSet.has(task.id)
                ? {
                    ...task,
                    status: "failed" as const,
                    recoveredFromInterrupt: false,
                    error: "源视频文件已不存在或被移动（请确认路径或重新添加）",
                  }
                : task,
            ),
          };
        }),

      markMissingOutputsFailed: (entries) =>
        set((state) => {
          if (entries.length === 0) {
            return state;
          }
          const errorById = new Map(entries.map((e) => [e.taskId, e.error]));
          const selectedMissing =
            state.selectedCompareTaskId !== null &&
            errorById.has(state.selectedCompareTaskId);
          return {
            tasks: state.tasks.map((task) => {
              const err = errorById.get(task.id);
              if (!err) {
                return task;
              }
              return {
                ...task,
                status: "failed" as const,
                progress: 0,
                outputPath: null,
                result: null,
                speed: null,
                fps: null,
                bitrate: null,
                recoveredFromInterrupt: false,
                error: err,
              };
            }),
            selectedCompareTaskId: selectedMissing
              ? null
              : state.selectedCompareTaskId,
          };
        }),

      resetTaskForRetry: (taskId, options) =>
        set((state) => ({
          tasks: updateSingleTask(state.tasks, taskId, (task) => ({
            ...task,
            status: task.metadata ? "queued" : "probing",
            progress: 0,
            speed: null,
            fps: null,
            bitrate: null,
            encoderUsed: null,
            usedFallback: false,
            fallbackNotice: null,
            recoveredFromInterrupt: false,
            result: null,
            outputPath: null,
            error: null,
            options: { ...options },
          })),
        })),

      setGlobalOptions: (patch) =>
        set((state) => {
          const mergedGlobal = {
            ...state.globalOptions,
            ...patch,
          };
          const nextGlobal: CompressionOptions = {
            ...mergedGlobal,
            targetSizeMb:
              patch.targetSizeMb !== undefined
                ? clampTargetSizeMb(patch.targetSizeMb)
                : clampTargetSizeMb(mergedGlobal.targetSizeMb),
          };
          return {
            globalOptions: nextGlobal,
            tasks: state.tasks.map((task) =>
              task.status === "queued" || task.status === "probing"
                ? { ...task, options: { ...nextGlobal } }
                : task,
            ),
          };
        }),

      applyGlobalOptionsToQueuedTasks: () =>
        set((state) => ({
          tasks: state.tasks.map((task) =>
            task.status === "queued" || task.status === "probing"
              ? { ...task, options: { ...state.globalOptions } }
              : task,
          ),
        })),

      setHardware: (hardware) => set({ hardware }),

      setSidecarStatus: (sidecarStatus) => set({ sidecarStatus }),

      setSelectedTaskId: (selectedTaskId) => set({ selectedTaskId }),

      setSelectedCompareTaskId: (selectedCompareTaskId) =>
        set({ selectedCompareTaskId }),

      setQueueRunning: (queueRunning) => set({ queueRunning }),

      setConcurrency: (concurrency) =>
        set({ concurrency: Math.min(2, Math.max(1, Math.round(concurrency))) }),

      setThemeMode: (themeMode) => set({ themeMode }),

      dismissRecoveredNotice: () => set({ recoveredSessionCount: 0 }),
    }),
    {
      name: "slimclip-state-v1",
      version: 1,
      storage: createJSONStorage(() => {
        if (typeof window !== "undefined") {
          try {
            if (!window.localStorage.getItem("slimclip-state-v1")) {
              const legacy = window.localStorage.getItem(
                "videocompressor-state-v1",
              );
              if (legacy) {
                window.localStorage.setItem("slimclip-state-v1", legacy);
                window.localStorage.removeItem("videocompressor-state-v1");
              }
            }
          } catch {
            // Ignore storage access errors in restricted contexts.
          }
        }
        return localStorage;
      }),
      partialize: (state) => ({
        tasks: state.tasks,
        globalOptions: state.globalOptions,
        concurrency: state.concurrency,
        themeMode: state.themeMode,
      }),
      merge: (persistedState, currentState) => {
        const saved = (persistedState ?? {}) as Partial<
          Pick<
            TaskStoreState,
            "tasks" | "globalOptions" | "concurrency" | "themeMode"
          >
        >;
        const rawTasks = Array.isArray(saved.tasks) ? saved.tasks : [];
        const { tasks, recoveredCount } = normalizeRestoredTasks(rawTasks);
        const concurrency =
          typeof saved.concurrency === "number"
            ? Math.min(2, Math.max(1, Math.round(saved.concurrency)))
            : currentState.concurrency;

        const mergedGlobal = {
          ...DEFAULT_OPTIONS,
          ...(saved.globalOptions ?? {}),
        };

        return {
          ...currentState,
          tasks,
          globalOptions: {
            ...mergedGlobal,
            targetSizeMb: clampTargetSizeMb(mergedGlobal.targetSizeMb),
          },
          concurrency,
          themeMode: normalizeThemeMode(saved.themeMode),
          recoveredSessionCount: recoveredCount,
        };
      },
    },
  ),
);
