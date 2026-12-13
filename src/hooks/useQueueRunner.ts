import { useCallback, useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  cancelCompression,
  cancelProbe,
  checkFilesExist,
  formatEncoderLabel,
  formatTauriError,
  isSupportedVideoPath,
  isTauriRuntime,
  pauseCompression,
  probeVideo,
  resumeCompression,
  startCompression,
} from "../lib/tauri";
import { useTaskStore } from "../store/useTaskStore";
import type {
  AppErrorPayload,
  CompressionFallbackEvent,
  CompressionProgressEvent,
  CompressionTask,
  HardwareCapability,
  TaskLifecycleEvent,
} from "../types/video";

function hasErrorCode(err: unknown, code: string): boolean {
  if (err && typeof err === "object") {
    const payload = err as Partial<AppErrorPayload>;
    if (payload.code === code) {
      return true;
    }
  }
  return false;
}

function isCancelledError(err: unknown): boolean {
  return hasErrorCode(err, "TASK_CANCELLED");
}

function isTaskNotFoundError(err: unknown): boolean {
  return hasErrorCode(err, "TASK_NOT_FOUND");
}

function isTaskAlreadyRunningError(err: unknown): boolean {
  return hasErrorCode(err, "TASK_ALREADY_RUNNING");
}

export function useQueueRunner() {
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const loopActiveRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const inFlightTasksRef = useRef<Set<string>>(new Set());

  const probeTaskList = useCallback(async (targets: CompressionTask[]) => {
    if (!isTauriRuntime() || targets.length === 0) {
      return;
    }

    const probeQueue = [...targets];
    const probeWorker = async () => {
      while (probeQueue.length > 0) {
        const nextTask = probeQueue.shift();
        if (!nextTask) {
          break;
        }
        const live = useTaskStore
          .getState()
          .tasks.find((t) => t.id === nextTask.id);
        if (!live || live.status !== "probing") {
          continue;
        }

        try {
          const metadata = await probeVideo(nextTask.inputPath, nextTask.id);
          const after = useTaskStore
            .getState()
            .tasks.find((t) => t.id === nextTask.id);
          if (after && after.status === "probing") {
            useTaskStore.getState().updateTaskMetadata(nextTask.id, metadata);
          }
        } catch (err) {
          const latest = useTaskStore
            .getState()
            .tasks.find((t) => t.id === nextTask.id);
          if (
            isCancelledError(err) ||
            !latest ||
            latest.status === "cancelled"
          ) {
            if (latest && latest.status !== "cancelled") {
              useTaskStore.getState().markTaskCancelled(nextTask.id);
            }
          } else {
            useTaskStore
              .getState()
              .markTaskFailed(nextTask.id, formatTauriError(err));
          }
        }
      }
    };

    const workerCount = Math.min(2, probeQueue.length);
    await Promise.all(Array.from({ length: workerCount }, () => probeWorker()));
  }, []);

  const enqueuePaths = useCallback(
    async (rawPaths: string[]) => {
      if (rawPaths.length === 0) {
        return;
      }

      const store = useTaskStore.getState();
      const uniqueSupported: string[] = [];
      const batchSeen = new Set<string>();

      for (const rawPath of rawPaths) {
        if (!isSupportedVideoPath(rawPath)) {
          continue;
        }
        if (batchSeen.has(rawPath)) {
          continue;
        }
        batchSeen.add(rawPath);
        uniqueSupported.push(rawPath);
      }

      if (uniqueSupported.length === 0) {
        setNotice(
          "未检测到支持的视频文件（支持 MP4 / MOV / MKV / AVI / WEBM 等常见格式）",
        );
        return;
      }

      setNotice(null);
      const snapshotOptions = { ...store.globalOptions };
      const newTasks: CompressionTask[] = uniqueSupported.map((inputPath) => ({
        id: crypto.randomUUID(),
        inputPath,
        outputPath: null,
        status: "probing",
        progress: 0,
        speed: null,
        fps: null,
        bitrate: null,
        encoderUsed: null,
        usedFallback: false,
        fallbackNotice: null,
        recoveredFromInterrupt: false,
        metadata: null,
        result: null,
        error: null,
        options: { ...snapshotOptions },
      }));

      store.addTasks(newTasks);

      if (!isTauriRuntime()) {
        for (const task of newTasks) {
          useTaskStore
            .getState()
            .markTaskFailed(task.id, "请在 Tauri 桌面窗口中执行本地视频解析");
        }
        return;
      }

      await probeTaskList(newTasks);
    },
    [probeTaskList],
  );

  const executeTask = useCallback(async (taskId: string) => {
    if (inFlightTasksRef.current.has(taskId)) {
      return;
    }

    const store = useTaskStore.getState();
    const current = store.tasks.find((t) => t.id === taskId);
    if (!current) {
      return;
    }

    if (!isTauriRuntime()) {
      store.markTaskFailed(taskId, "请在 Tauri 桌面应用中执行视频压缩");
      return;
    }

    inFlightTasksRef.current.add(taskId);
    try {
      let metadata = current.metadata;
      if (!metadata) {
        store.updateTaskStatus(taskId, "probing");
        try {
          metadata = await probeVideo(current.inputPath, taskId);
          const afterProbe = useTaskStore
            .getState()
            .tasks.find((t) => t.id === taskId);
          if (!afterProbe || afterProbe.status === "cancelled") {
            return;
          }
          useTaskStore.getState().updateTaskMetadata(taskId, metadata);
        } catch (err) {
          const latest = useTaskStore
            .getState()
            .tasks.find((t) => t.id === taskId);
          if (isCancelledError(err) || latest?.status === "cancelled") {
            if (latest && latest.status !== "cancelled") {
              useTaskStore.getState().markTaskCancelled(taskId);
            }
          } else {
            useTaskStore
              .getState()
              .markTaskFailed(taskId, formatTauriError(err));
          }
          return;
        }
      }

      const freshTask = useTaskStore
        .getState()
        .tasks.find((t) => t.id === taskId);
      if (!freshTask || freshTask.status === "cancelled") {
        return;
      }

      useTaskStore.getState().updateTaskStatus(taskId, "running");

      try {
        const result = await startCompression({
          taskId,
          inputPath: freshTask.inputPath,
          metadata,
          options: freshTask.options,
        });
        useTaskStore.getState().markTaskCompleted(result);
      } catch (err) {
        if (isTaskAlreadyRunningError(err)) {
          return;
        }
        const latest = useTaskStore
          .getState()
          .tasks.find((t) => t.id === taskId);
        if (isCancelledError(err) || latest?.status === "cancelled") {
          useTaskStore.getState().markTaskCancelled(taskId);
        } else {
          useTaskStore.getState().markTaskFailed(taskId, formatTauriError(err));
        }
      }
    } finally {
      inFlightTasksRef.current.delete(taskId);
    }
  }, []);

  const startAllQueued = useCallback(async () => {
    if (loopActiveRef.current) {
      return;
    }

    loopActiveRef.current = true;
    cancelRequestedRef.current = false;
    useTaskStore.getState().applyGlobalOptionsToQueuedTasks();
    useTaskStore.getState().setQueueRunning(true);

    const claimNextTask = (): string | null => {
      if (cancelRequestedRef.current) {
        return null;
      }
      const state = useTaskStore.getState();
      const candidate = state.tasks.find(
        (t) =>
          t.status === "queued" &&
          t.metadata !== null &&
          !inFlightTasksRef.current.has(t.id),
      );
      if (!candidate) {
        return null;
      }
      state.updateTaskStatus(candidate.id, "running");
      return candidate.id;
    };

    const runWorker = async () => {
      while (!cancelRequestedRef.current) {
        const nextId = claimNextTask();
        if (nextId) {
          await executeTask(nextId);
          continue;
        }

        if (cancelRequestedRef.current) {
          break;
        }

        const stillProbing = useTaskStore
          .getState()
          .tasks.some((t) => t.status === "probing");
        if (stillProbing) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          continue;
        }
        break;
      }
    };

    try {
      const concurrency = useTaskStore.getState().concurrency;
      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
    } finally {
      loopActiveRef.current = false;
      cancelRequestedRef.current = false;
      useTaskStore.getState().setQueueRunning(false);
    }
  }, [executeTask]);

  const startSingleTask = useCallback(
    async (taskId: string) => {
      if (inFlightTasksRef.current.has(taskId)) {
        return;
      }
      const store = useTaskStore.getState();
      const task = store.tasks.find((t) => t.id === taskId);
      if (
        !task ||
        task.status === "running" ||
        task.status === "paused" ||
        task.status === "probing"
      ) {
        return;
      }
      if (
        task.status === "completed" ||
        task.status === "failed" ||
        task.status === "cancelled"
      ) {
        store.resetTaskForRetry(taskId, store.globalOptions);
      } else {
        store.applyGlobalOptionsToQueuedTasks();
      }
      await executeTask(taskId);
    },
    [executeTask],
  );

  const pauseTask = useCallback(async (taskId: string) => {
    try {
      await pauseCompression(taskId);
      useTaskStore.getState().updateTaskStatus(taskId, "paused");
    } catch (err) {
      if (!isTaskNotFoundError(err)) {
        setNotice(formatTauriError(err));
      }
    }
  }, []);

  const resumeTask = useCallback(async (taskId: string) => {
    try {
      await resumeCompression(taskId);
      useTaskStore.getState().updateTaskStatus(taskId, "running");
    } catch (err) {
      if (!isTaskNotFoundError(err)) {
        setNotice(formatTauriError(err));
      }
    }
  }, []);

  const cancelTask = useCallback(async (taskId: string) => {
    const task = useTaskStore.getState().tasks.find((t) => t.id === taskId);
    if (
      !task ||
      task.status === "completed" ||
      task.status === "cancelled" ||
      task.status === "failed"
    ) {
      return;
    }

    const previousStatus = task.status;

    if (previousStatus === "queued") {
      useTaskStore.getState().markTaskCancelled(taskId);
      return;
    }

    if (previousStatus === "probing") {
      useTaskStore.getState().markTaskCancelled(taskId);
      try {
        await cancelProbe(taskId);
      } catch (err) {
        if (!isTaskNotFoundError(err)) {
          setNotice(formatTauriError(err));
        }
      }
      return;
    }

    if (previousStatus === "running" || previousStatus === "paused") {
      try {
        const cancelled = await cancelCompression(taskId);
        const live = useTaskStore.getState().tasks.find((t) => t.id === taskId);
        if (!live || live.status === "completed") {
          return;
        }
        if (cancelled) {
          useTaskStore.getState().markTaskCancelled(taskId);
        } else if (
          !inFlightTasksRef.current.has(taskId) &&
          (live.status === "running" || live.status === "paused")
        ) {
          useTaskStore.getState().markTaskCancelled(taskId);
        }
      } catch (err) {
        if (!isTaskNotFoundError(err)) {
          setNotice(formatTauriError(err));
        }
      }
    }
  }, []);

  const cancelAllActive = useCallback(async () => {
    cancelRequestedRef.current = true;
    const cancellable = useTaskStore
      .getState()
      .tasks.filter(
        (t) =>
          t.status === "probing" ||
          t.status === "running" ||
          t.status === "paused" ||
          t.status === "queued",
      );
    await Promise.all(cancellable.map((task) => cancelTask(task.id)));
  }, [cancelTask]);

  const removeTaskSafe = useCallback(
    async (taskId: string) => {
      const task = useTaskStore.getState().tasks.find((t) => t.id === taskId);
      if (
        task &&
        (task.status === "probing" ||
          task.status === "running" ||
          task.status === "paused")
      ) {
        await cancelTask(task.id);
      }
      useTaskStore.getState().removeTask(taskId);
    },
    [cancelTask],
  );

  // Reconcile persisted tasks from localStorage on startup: verify files exist, re-authorize asset URLs,
  // and re-probe any queued tasks missing metadata.
  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }

    let cancelled = false;
    const validateRestoredTasks = async () => {
      const restored = useTaskStore.getState().tasks;
      if (restored.length === 0) {
        return;
      }

      const inputPaths = restored.map((t) => t.inputPath);
      const outputCheckTasks = restored.filter((t) => t.status === "completed");
      const outputPaths = outputCheckTasks.map(
        (t) => t.outputPath ?? t.result?.outputPath ?? "",
      );

      try {
        const inputExists = await checkFilesExist(inputPaths);
        const outputExists =
          outputPaths.length > 0 ? await checkFilesExist(outputPaths) : [];
        if (cancelled) {
          return;
        }

        const inputExistsById = new Map<string, boolean>();
        restored.forEach((task, idx) => {
          inputExistsById.set(task.id, inputExists[idx] ?? false);
        });

        const missingIds: string[] = [];
        const missingOutputs: Array<{ taskId: string; error: string }> = [];
        const needReprobe: CompressionTask[] = [];

        restored.forEach((task) => {
          const exists = inputExistsById.get(task.id) ?? false;
          if (!exists && task.status !== "completed") {
            missingIds.push(task.id);
          } else if (
            exists &&
            task.status === "queued" &&
            task.metadata === null
          ) {
            needReprobe.push(task);
          }
        });

        outputCheckTasks.forEach((task, idx) => {
          const outPath = outputPaths[idx];
          const exists = Boolean(outPath) && (outputExists[idx] ?? false);
          if (!exists) {
            const inExists = inputExistsById.get(task.id) ?? false;
            missingOutputs.push({
              taskId: task.id,
              error: inExists
                ? "压缩成品文件已丢失或被移动（点击「重试」可重新压缩）"
                : "源视频与压缩成品文件均已不存在或被移动（请确认路径或重新添加）",
            });
          }
        });

        if (missingIds.length > 0) {
          useTaskStore.getState().markMissingFilesFailed(missingIds);
        }
        if (missingOutputs.length > 0) {
          useTaskStore.getState().markMissingOutputsFailed(missingOutputs);
        }

        if (needReprobe.length > 0) {
          for (const task of needReprobe) {
            useTaskStore.getState().updateTaskStatus(task.id, "probing");
          }
          await probeTaskList(needReprobe);
        }
      } catch (err) {
        if (!cancelled) {
          setNotice(formatTauriError(err));
        }
      }
    };

    void validateRestoredTasks();
    return () => {
      cancelled = true;
    };
  }, [probeTaskList]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }

    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    const setupListeners = async () => {
      const progressUnlisten = await listen<CompressionProgressEvent>(
        "compression:progress",
        (event) => {
          useTaskStore.getState().updateTaskProgress(event.payload);
        },
      );
      if (disposed) {
        progressUnlisten();
        return;
      }
      unlisteners.push(progressUnlisten);

      const fallbackUnlisten = await listen<CompressionFallbackEvent>(
        "compression:fallback",
        (event) => {
          const { taskId, failedEncoder, fallbackEncoder, sessionDemoted } =
            event.payload;
          const message =
            sessionDemoted === false
              ? `${formatEncoderLabel(failedEncoder)} 不兼容当前视频参数，仅本任务已切换至 ${formatEncoderLabel(fallbackEncoder)}（后续任务仍优先硬件加速）`
              : `${formatEncoderLabel(failedEncoder)} 不可用或驱动异常，已无感切换至 ${formatEncoderLabel(fallbackEncoder)}（本会话后续任务将直接使用回退方案）`;
          useTaskStore.getState().setTaskFallbackNotice(taskId, message);
        },
      );
      if (disposed) {
        fallbackUnlisten();
        return;
      }
      unlisteners.push(fallbackUnlisten);

      const hwUpdatedUnlisten = await listen<HardwareCapability>(
        "hardware:updated",
        (event) => {
          useTaskStore.getState().setHardware(event.payload);
        },
      );
      if (disposed) {
        hwUpdatedUnlisten();
        return;
      }
      unlisteners.push(hwUpdatedUnlisten);

      const statusUnlisten = await listen<TaskLifecycleEvent>(
        "compression:status",
        (event) => {
          const { taskId, status } = event.payload;
          useTaskStore.getState().applyTaskLifecycleStatus(taskId, status);
        },
      );
      if (disposed) {
        statusUnlisten();
        return;
      }
      unlisteners.push(statusUnlisten);

      const dropUnlisten = await getCurrentWebview().onDragDropEvent(
        (event) => {
          if (event.payload.type === "enter" || event.payload.type === "over") {
            setIsDraggingOver(true);
          } else if (event.payload.type === "leave") {
            setIsDraggingOver(false);
          } else if (event.payload.type === "drop") {
            setIsDraggingOver(false);
            void enqueuePaths(event.payload.paths);
          }
        },
      );
      if (disposed) {
        dropUnlisten();
        return;
      }
      unlisteners.push(dropUnlisten);
    };

    void setupListeners();

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [enqueuePaths]);

  return {
    isDraggingOver,
    notice,
    clearNotice: () => setNotice(null),
    enqueuePaths,
    startAllQueued,
    startSingleTask,
    pauseTask,
    resumeTask,
    cancelTask,
    cancelAllActive,
    removeTaskSafe,
  };
}
