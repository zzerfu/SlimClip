import { useCallback, useEffect, useState } from "react";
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
  const completedCount = tasks.filter((t) => t.status === "completed").length;

  const compareTask =
    tasks.find(
      (t) => t.id === selectedCompareTaskId && t.status === "completed",
    ) ?? null;

  const inspectedTaskId =
    tasks.find((t) => t.id === selectedTaskId && t.metadata)?.id ??
    tasks.find((t) => t.status === "queued" && t.metadata)?.id ??
    tasks.find((t) => t.metadata)?.id ??
    null;

  return (
    <div className="flex min-h-screen flex-col border border-zinc-200/80 bg-zinc-100 text-zinc-900 transition-colors dark:border-zinc-800/90 dark:bg-zinc-950 dark:text-zinc-100 md:h-screen md:overflow-hidden">
      <HeaderBar
        sidecarStatus={sidecarStatus}
        hardware={hardware}
        probingHardware={probingHardware}
        themeMode={themeMode}
        onChangeThemeMode={setThemeMode}
        onRefreshHardware={() => void refreshEnvironment(true)}
        onOpenDiagnostics={() => setDiagnosticsOpen(true)}
      />

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 px-6 py-5 md:min-h-0 md:overflow-hidden">
        {!inTauri && (
          <div className="flex shrink-0 items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:border-amber-500/30 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              当前处于浏览器预览模式；请在终端运行{" "}
              <code className="rounded bg-amber-950/10 px-1.5 py-0.5 font-mono dark:bg-amber-950/70">
                npm run tauri dev
              </code>{" "}
              启动桌面窗口以启用本地视频压缩与原生文件拖拽。
            </div>
          </div>
        )}

        {inTauri && sidecarStatus && !sidecarStatus.ready && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{sidecarStatus.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setDiagnosticsOpen(true)}
              className="rounded-lg border border-amber-500/40 bg-white/80 px-3 py-1 font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-400/40 dark:bg-amber-950/50 dark:text-amber-200 dark:hover:bg-amber-900/50"
            >
              查看引擎诊断与配置指引
            </button>
          </div>
        )}

        {recoveredSessionCount > 0 && (
          <div className="flex shrink-0 items-center justify-between gap-3 rounded-xl border border-sky-500/35 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-800 dark:text-sky-200">
            <div className="flex items-center gap-2">
              <RotateCcw className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
              <span>
                已从上次会话自动恢复队列与偏好设置，其中 {recoveredSessionCount}{" "}
                个中断任务已重置为「等待队列」，点击「开始批量压缩」即可继续。
              </span>
            </div>
            <button
              type="button"
              onClick={dismissRecoveredNotice}
              className="rounded p-1 hover:bg-sky-500/20"
              aria-label="关闭恢复提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {(envError || notice) && (
          <div className="flex shrink-0 items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-200">
            <span>{envError ?? notice}</span>
            <button
              type="button"
              onClick={() => {
                setEnvError(null);
                clearNotice();
              }}
              className="rounded p-1 hover:bg-rose-500/20"
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="grid flex-1 grid-cols-1 gap-6 md:min-h-0 md:grid-cols-[minmax(0,1fr)_360px] lg:grid-cols-[minmax(0,1fr)_400px]">
          <section
            aria-label="视频导入与任务队列"
            className="flex flex-col gap-4 pb-2 md:min-h-0 md:overflow-y-auto md:overscroll-contain md:pr-2"
          >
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
