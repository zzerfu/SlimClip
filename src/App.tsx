import { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AlertTriangle, RotateCcw, X } from "lucide-react";
import { DropZone } from "./components/DropZone";
import { HeaderBar } from "./components/HeaderBar";
import { PresetSidebar } from "./components/PresetSidebar";
import { SidecarDiagnosticsModal } from "./components/SidecarDiagnosticsModal";
import { SplitCompareModal } from "./components/SplitCompareModal";
import { TaskQueueList } from "./components/TaskQueueList";
import { useQueueRunner } from "./hooks/useQueueRunner";
import { useThemeSync } from "./hooks/useThemeSync";
import {
  detectHardwareEncoders,
  formatBytes,
  formatTauriError,
  getSidecarStatus,
  isTauriRuntime,
  pickVideoFiles,
} from "./lib/tauri";
import { useTaskStore } from "./store/useTaskStore";

function App() {
  const tasks = useTaskStore((state) => state.tasks);
  const sidecarStatus = useTaskStore((state) => state.sidecarStatus);
  const setSidecarStatus = useTaskStore((state) => state.setSidecarStatus);
  const hardware = useTaskStore((state) => state.hardware);
  const setHardware = useTaskStore((state) => state.setHardware);
  const themeMode = useTaskStore((state) => state.themeMode);
  const setThemeMode = useTaskStore((state) => state.setThemeMode);
  const queueRunning = useTaskStore((state) => state.queueRunning);

  useThemeSync(themeMode);
  const clearCompleted = useTaskStore((state) => state.clearCompleted);
  const selectedTaskId = useTaskStore((state) => state.selectedTaskId);
  const setSelectedTaskId = useTaskStore((state) => state.setSelectedTaskId);
  const selectedCompareTaskId = useTaskStore(
    (state) => state.selectedCompareTaskId,
  );
  const setSelectedCompareTaskId = useTaskStore(
    (state) => state.setSelectedCompareTaskId,
  );
  const recoveredSessionCount = useTaskStore(
    (state) => state.recoveredSessionCount,
  );
  const dismissRecoveredNotice = useTaskStore(
    (state) => state.dismissRecoveredNotice,
  );

  const [checkingSidecar, setCheckingSidecar] = useState(false);
  const [probingHardware, setProbingHardware] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [envError, setEnvError] = useState<string | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);

  const {
    isDraggingOver,
    notice,
    clearNotice,
    enqueuePaths,
    startAllQueued,
    startSingleTask,
    pauseTask,
    resumeTask,
    cancelTask,
    cancelAllActive,
    removeTaskSafe,
  } = useQueueRunner();

  const inTauri = isTauriRuntime();

  const refreshEnvironment = useCallback(
    async (forceHw = false) => {
      if (!inTauri) {
        return;
      }

      setCheckingSidecar(true);
      setEnvError(null);
      try {
        const status = await getSidecarStatus();
        setSidecarStatus(status);
        if (status.ready) {
          setProbingHardware(true);
          try {
            const cap = await detectHardwareEncoders(forceHw);
            setHardware(cap);
          } finally {
            setProbingHardware(false);
          }
        }
      } catch (err) {
        setEnvError(formatTauriError(err));
      } finally {
        setCheckingSidecar(false);
      }
    },
    [inTauri, setHardware, setSidecarStatus],
  );

  useEffect(() => {
    if (!inTauri) {
      return;
    }
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void refreshEnvironment(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [inTauri, refreshEnvironment]);

  useEffect(() => {
    if (!inTauri) {
      return;
    }
    let cancelled = false;
    let unlistenResize: (() => void) | null = null;
    const appWindow = getCurrentWindow();

    const syncMaximized = () => {
      void appWindow
        .isMaximized()
        .then((maximized) => {
          if (!cancelled) {
            setIsMaximized(maximized);
          }
        })
        .catch(() => {});
    };

    syncMaximized();
    void appWindow
      .onResized(() => {
        syncMaximized();
      })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
        } else {
          unlistenResize = unlisten;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlistenResize?.();
    };
  }, [inTauri]);

  const handlePickFiles = async () => {
    const picked = await pickVideoFiles();
    if (picked.length > 0) {
      await enqueuePaths(picked);
    }
  };

  const queuedCount = tasks.filter(
    (t) => t.status === "queued" && t.metadata !== null,
  ).length;
  const activeCount = tasks.filter(
    (t) =>
      t.status === "probing" || t.status === "running" || t.status === "paused",
  ).length;
  const cancelTargetCount =
    activeCount > 0 || queueRunning
      ? tasks.filter(
          (t) =>
            t.status === "probing" ||
            t.status === "running" ||
            t.status === "paused" ||
            t.status === "queued",
        ).length
      : 0;
  const completedTasks = tasks.filter(
    (t) => t.status === "completed" && t.result !== null,
  );
  const completedCount = completedTasks.length;
  const failedCount = tasks.filter((t) => t.status === "failed").length;
  const probedCount = tasks.filter((t) => t.metadata !== null).length;
  const totalInputBytes = tasks.reduce(
    (sum, t) => sum + (t.metadata?.fileSizeBytes ?? 0),
    0,
  );
  const completedInputBytes = completedTasks.reduce(
    (sum, t) => sum + (t.result?.inputSizeBytes ?? 0),
    0,
  );
  const completedOutputBytes = completedTasks.reduce(
    (sum, t) => sum + (t.result?.outputSizeBytes ?? 0),
    0,
  );
  const totalSavedBytes = completedInputBytes - completedOutputBytes;
  const totalSavedPercent =
    completedInputBytes > 0
      ? (totalSavedBytes / completedInputBytes) * 100
      : null;

  const compareTask =
    tasks.find(
      (t) => t.id === selectedCompareTaskId && t.status === "completed",
    ) ?? null;

  const inspectedTaskId =
    tasks.find((t) => t.id === selectedTaskId && t.metadata)?.id ??
    tasks.find((t) => t.status === "queued" && t.metadata)?.id ??
    tasks.find((t) => t.metadata)?.id ??
    null;

  const isMac = sidecarStatus
    ? sidecarStatus.platform === "macos"
    : typeof navigator !== "undefined" &&
      /mac/i.test(navigator.platform || navigator.userAgent);

  const windowShellShape = !inTauri
    ? ""
    : isMaximized
      ? "rounded-none border-0"
      : isMac
        ? "rounded-[16px] border border-slate-300/75 dark:border-slate-700/80"
        : "rounded-[8px] border border-slate-300/75 dark:border-slate-700/80";

  return (
    <div
      className={`relative flex min-h-screen flex-col overflow-hidden bg-[#f5f6f8] text-slate-900 transition-colors dark:bg-[#0e1116] dark:text-slate-100 md:h-screen ${windowShellShape}`}
    >
      <HeaderBar
        sidecarStatus={sidecarStatus}
        hardware={hardware}
        probingHardware={probingHardware}
        themeMode={themeMode}
        isMaximized={isMaximized}
        onMaximizedChange={setIsMaximized}
        onChangeThemeMode={setThemeMode}
        onOpenDiagnostics={() => setDiagnosticsOpen(true)}
      />

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 px-6 py-6 md:min-h-0 md:overflow-hidden">
        {!inTauri && (
          <div className="flex shrink-0 items-start gap-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-[#161a22] dark:text-slate-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <div>
              当前处于浏览器预览模式；请在终端运行{" "}
              <code className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                npm run tauri dev
              </code>{" "}
              启动桌面窗口以启用本地视频压缩与原生文件拖拽。
            </div>
          </div>
        )}

        {inTauri && sidecarStatus && !sidecarStatus.ready && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200/80 bg-red-50/80 px-4 py-3 text-xs text-red-700 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-300">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
              <span>{sidecarStatus.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setDiagnosticsOpen(true)}
              className="rounded-xl bg-white px-3 py-1.5 font-medium text-blue-600 transition hover:bg-blue-50 dark:bg-[#161a22] dark:text-blue-400 dark:hover:bg-slate-800"
            >
              查看引擎诊断与配置指引
            </button>
          </div>
        )}

        {recoveredSessionCount > 0 && (
          <div className="flex shrink-0 items-center justify-between gap-3 rounded-2xl border border-blue-200/80 bg-blue-50/70 px-4 py-3 text-xs text-slate-700 dark:border-blue-500/25 dark:bg-blue-500/10 dark:text-slate-200">
            <div className="flex items-center gap-2">
              <RotateCcw className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
              <span>
                已从上次会话自动恢复队列与偏好设置，其中{" "}
                <strong className="font-semibold text-blue-600 dark:text-blue-400">
                  {recoveredSessionCount}
                </strong>{" "}
                个中断任务已重置为「等待队列」，点击「开始批量压缩」即可继续。
              </span>
            </div>
            <button
              type="button"
              onClick={dismissRecoveredNotice}
              className="rounded-lg p-1 text-slate-400 transition hover:bg-blue-100/70 hover:text-slate-700 dark:hover:bg-blue-500/20 dark:hover:text-slate-200"
              aria-label="关闭恢复提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {(envError || notice) && (
          <div className="flex shrink-0 items-center justify-between gap-3 rounded-2xl border border-red-200/80 bg-red-50/80 px-4 py-3 text-xs text-red-700 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-300">
            <span>{envError ?? notice}</span>
            <button
              type="button"
              onClick={() => {
                setEnvError(null);
                clearNotice();
              }}
              className="rounded-lg p-1 text-red-500 transition hover:bg-red-100 dark:hover:bg-red-500/20"
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="grid flex-1 grid-cols-1 gap-6 md:min-h-0 md:grid-cols-[minmax(0,1fr)_368px] lg:grid-cols-[minmax(0,1fr)_408px]">
          <section
            aria-label="视频导入与任务队列"
            className="flex flex-col gap-5 pb-3 md:min-h-0 md:overflow-y-auto md:overscroll-contain md:pr-1.5"
          >
            {tasks.length > 0 && (
              <div
                aria-label="任务概览指标"
                className="grid grid-cols-3 divide-x divide-slate-100 rounded-[22px] border border-slate-200/75 bg-white px-2 py-4 dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-[#161a22]"
              >
                <div className="px-4">
                  <div className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                    队列任务
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="text-2xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-slate-50">
                      {tasks.length}
                    </span>
                    <span className="text-[11px] text-slate-400 dark:text-slate-500">
                      个视频
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {activeCount > 0 && (
                      <span className="font-medium text-blue-600 dark:text-blue-400">
                        {activeCount} 处理中
                      </span>
                    )}
                    <span>{queuedCount} 待压缩</span>
                    {completedCount > 0 && (
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {completedCount} 已完成
                      </span>
                    )}
                    {failedCount > 0 && (
                      <span className="text-red-600 dark:text-red-400">
                        {failedCount} 失败
                      </span>
                    )}
                  </div>
                </div>

                <div className="px-4">
                  <div className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                    原始总体积
                  </div>
                  <div className="mt-1 truncate text-2xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-slate-50">
                    {totalInputBytes > 0 ? formatBytes(totalInputBytes) : "—"}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
                    已解析 {probedCount} / {tasks.length}
                  </div>
                </div>

                <div className="px-4">
                  <div className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                    累计节省空间
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-2">
                    <span className="truncate text-2xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-slate-50">
                      {completedCount > 0
                        ? totalSavedBytes >= 0
                          ? formatBytes(totalSavedBytes)
                          : `+${formatBytes(Math.abs(totalSavedBytes))}`
                        : "—"}
                    </span>
                    {totalSavedPercent !== null && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                          totalSavedPercent >= 0
                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400"
                            : "bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400"
                        }`}
                      >
                        {totalSavedPercent >= 0
                          ? `↓ ${totalSavedPercent.toFixed(1)}%`
                          : `↑ ${Math.abs(totalSavedPercent).toFixed(1)}%`}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
                    {completedCount > 0
                      ? `成品共 ${formatBytes(completedOutputBytes)}`
                      : "未运行"}
                  </div>
                </div>
              </div>
            )}

            <DropZone
              hasTasks={tasks.length > 0}
              isDraggingOver={isDraggingOver}
              onPickFiles={() => void handlePickFiles()}
            />

            <TaskQueueList
              tasks={tasks}
              inspectedTaskId={inspectedTaskId}
              sidecarReady={Boolean(sidecarStatus?.ready)}
              onSelectTask={(id) => setSelectedTaskId(id)}
              onStartTask={(id) => void startSingleTask(id)}
              onPauseTask={(id) => void pauseTask(id)}
              onResumeTask={(id) => void resumeTask(id)}
              onCancelTask={(id) => void cancelTask(id)}
              onRemoveTask={(id) => void removeTaskSafe(id)}
              onCompareTask={(id) => setSelectedCompareTaskId(id)}
            />
          </section>

          <div className="flex flex-col md:min-h-0">
            <PresetSidebar
              queuedCount={queuedCount}
              cancelTargetCount={cancelTargetCount}
              completedCount={completedCount}
              sidecarReady={Boolean(sidecarStatus?.ready)}
              queueRunning={queueRunning}
              onStartAll={() => void startAllQueued()}
              onCancelAll={() => void cancelAllActive()}
              onClearCompleted={clearCompleted}
            />
          </div>
        </div>
      </main>

      <SplitCompareModal
        task={compareTask}
        onClose={() => setSelectedCompareTaskId(null)}
      />

      <SidecarDiagnosticsModal
        open={diagnosticsOpen}
        sidecarStatus={sidecarStatus}
        hardware={hardware}
        loading={checkingSidecar || probingHardware}
        onRefresh={() => void refreshEnvironment(true)}
        onClose={() => setDiagnosticsOpen(false)}
      />
    </div>
  );
}

export default App;
