import {
  AlertTriangle,
  CheckCircle2,
  Columns2,
  FolderSearch,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  formatAudioSummary,
  formatBitrate,
  formatBytes,
  formatDuration,
  formatEncoderLabel,
  formatFps,
  revealInFolder,
} from "../lib/tauri";
import type { CompressionTask, TaskStatus } from "../types/video";

interface TaskQueueListProps {
  tasks: CompressionTask[];
  inspectedTaskId: string | null;
  sidecarReady: boolean;
  onSelectTask: (taskId: string) => void;
  onStartTask: (taskId: string) => void;
  onPauseTask: (taskId: string) => void;
  onResumeTask: (taskId: string) => void;
  onCancelTask: (taskId: string) => void;
  onRemoveTask: (taskId: string) => void;
  onCompareTask: (taskId: string) => void;
}

function getBasename(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || filePath;
}

function renderStatusBadge(status: TaskStatus) {
  switch (status) {
    case "probing":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          <Loader2 className="h-3 w-3 animate-spin" />
          解析中
        </span>
      );
    case "queued":
      return (
        <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          未运行
        </span>
      );
    case "running":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
          <Loader2 className="h-3 w-3 animate-spin" />
          压缩中
        </span>
      );
    case "paused":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          <Pause className="h-3 w-3" />
          已暂停
        </span>
      );
    case "completed":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">
          <CheckCircle2 className="h-3 w-3" />
          已完成
        </span>
      );
    case "cancelled":
      return (
        <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          已取消
        </span>
      );
    case "failed":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-0.5 text-[11px] font-medium text-red-600 dark:bg-red-500/15 dark:text-red-400">
          <XCircle className="h-3 w-3" />
          失败
        </span>
      );
  }
}

export function TaskQueueList({
  tasks,
  inspectedTaskId,
  sidecarReady,
  onSelectTask,
  onStartTask,
  onPauseTask,
  onResumeTask,
  onCancelTask,
  onRemoveTask,
  onCompareTask,
}: TaskQueueListProps) {
  if (tasks.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3.5">
      {tasks.map((task) => {
        const displayName =
          task.metadata?.fileName ?? getBasename(task.inputPath);
        const result = task.result;
        const savedPercent = result
          ? (1 - result.compressionRatio) * 100
          : null;
        const savedBytes = result
          ? result.inputSizeBytes - result.outputSizeBytes
          : null;
        const audioTracks =
          task.metadata?.audioStreamCount ??
          (task.metadata?.audioCodec ? 1 : 0);
        const isInspected = task.id === inspectedTaskId;

        return (
          <div
            key={task.id}
            onClick={(event) => {
              if (
                (event.target as HTMLElement).closest(
                  "button, a, input, select, textarea",
                )
              ) {
                return;
              }
              onSelectTask(task.id);
            }}
            className={`cursor-pointer rounded-[22px] border bg-white p-5 transition dark:bg-[#161a22] ${
              isInspected
                ? "border-blue-500/65 ring-2 ring-blue-500/12 dark:border-blue-400/60 dark:ring-blue-500/15"
                : "border-slate-200/75 hover:border-slate-300 dark:border-slate-800/80 dark:hover:border-slate-700"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    className="truncate text-[15px] font-semibold tracking-tight text-slate-900 dark:text-slate-100"
                    title={task.inputPath}
                  >
                    {displayName}
                  </h3>
                  {renderStatusBadge(task.status)}
                  {task.recoveredFromInterrupt && task.status === "queued" && (
                    <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                      上次中断已恢复
                    </span>
                  )}
                  {task.encoderUsed && (
                    <span className="rounded-lg bg-[#f5f6f8] px-2 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-[#1e232d] dark:text-slate-400">
                      {formatEncoderLabel(task.encoderUsed)}
                    </span>
                  )}
                </div>

                {task.metadata ? (
                  <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400 dark:text-slate-500">
                    <span className="font-mono font-medium text-slate-700 dark:text-slate-300">
                      {task.metadata.width}×{task.metadata.height}
                    </span>
                    <span className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                    <span>{formatFps(task.metadata.fps)}</span>
                    <span className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                    <span className="font-mono uppercase text-slate-600 dark:text-slate-300">
                      {task.metadata.videoCodec}
                    </span>
                    {(task.metadata.hdrFormat ||
                      (task.metadata.bitDepth ?? 8) >= 10) && (
                      <span className="rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                        {task.metadata.hdrFormat ??
                          `${task.metadata.bitDepth}-bit`}
                      </span>
                    )}
                    <span className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                    <span>{formatAudioSummary(task.metadata)}</span>
                    {(task.metadata.subtitleStreamCount ?? 0) > 0 && (
                      <span>· {task.metadata.subtitleStreamCount} 字幕</span>
                    )}
                    {(task.metadata.chapterCount ?? 0) > 0 && (
                      <span>· {task.metadata.chapterCount} 章节</span>
                    )}
                    <span className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                    <span className="tabular-nums">
                      {formatDuration(task.metadata.durationSeconds)}
                    </span>
                    <span className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                    <span className="tabular-nums">
                      {formatBitrate(task.metadata.bitrateKbps)}
                    </span>
                    <span className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                      {formatBytes(task.metadata.fileSizeBytes)}
                    </span>
                  </div>
                ) : (
                  <p className="mt-1.5 truncate font-mono text-[11px] text-slate-400 dark:text-slate-500">
                    {task.inputPath}
                  </p>
                )}

                {task.status === "queued" &&
                  audioTracks > 1 &&
                  !task.options.stripAudio &&
                  !task.options.keepAllAudioTracks && (
                    <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                      提示：源视频包含 {audioTracks}{" "}
                      条音轨，默认仅保留首条主音轨；如需保留多音轨请在右侧开启。
                    </p>
                  )}

                {task.status === "queued" &&
                  task.metadata &&
                  ((task.metadata.bitmapSubtitleStreamCount ?? 0) > 0 ||
                    (task.metadata.attachmentStreamCount ?? 0) > 0 ||
                    (task.metadata.dataStreamCount ?? 0) > 0 ||
                    (!task.options.preserveSubtitlesAndChapters &&
                      ((task.metadata.subtitleStreamCount ?? 0) > 0 ||
                        (task.metadata.chapterCount ?? 0) > 0))) && (
                    <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      提示：
                      {[
                        !task.options.preserveSubtitlesAndChapters &&
                        (task.metadata.subtitleStreamCount ?? 0) > 0
                          ? `未勾选保留选项，将忽略 ${task.metadata.subtitleStreamCount} 条字幕`
                          : null,
                        !task.options.preserveSubtitlesAndChapters &&
                        (task.metadata.chapterCount ?? 0) > 0
                          ? `将忽略 ${task.metadata.chapterCount} 个章节`
                          : null,
                        task.options.preserveSubtitlesAndChapters &&
                        (task.metadata.bitmapSubtitleStreamCount ?? 0) > 0
                          ? `${task.metadata.bitmapSubtitleStreamCount} 条图形字幕 (PGS/DVD) 无法封入 MP4 将自动跳过`
                          : null,
                        (task.metadata.attachmentStreamCount ?? 0) > 0
                          ? `MP4 不支持内封 ${task.metadata.attachmentStreamCount} 个字体附件`
                          : null,
                        (task.metadata.dataStreamCount ?? 0) > 0
                          ? `MP4 将忽略 ${task.metadata.dataStreamCount} 条附加数据轨`
                          : null,
                      ]
                        .filter(Boolean)
                        .join("；")}
                      。
                    </p>
                  )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {task.status === "probing" && (
                  <button
                    type="button"
                    onClick={() => onCancelTask(task.id)}
                    className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50/70 px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-100/70 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-400"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    取消解析
                  </button>
                )}

                {task.status === "queued" && (
                  <button
                    type="button"
                    disabled={!sidecarReady || !task.metadata}
                    onClick={() => onStartTask(task.id)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 dark:bg-blue-500 dark:hover:bg-blue-400 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    开始
                  </button>
                )}

                {task.status === "running" && (
                  <>
                    <button
                      type="button"
                      onClick={() => onPauseTask(task.id)}
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-[#1e232d] dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <Pause className="h-3 w-3" />
                      暂停
                    </button>
                    <button
                      type="button"
                      onClick={() => onCancelTask(task.id)}
                      className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50/70 px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-100/70 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-400"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      取消
                    </button>
                  </>
                )}

                {task.status === "paused" && (
                  <>
                    <button
                      type="button"
                      onClick={() => onResumeTask(task.id)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-400"
                    >
                      <Play className="h-3 w-3 fill-current" />
                      继续
                    </button>
                    <button
                      type="button"
                      onClick={() => onCancelTask(task.id)}
                      className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50/70 px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-100/70 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-400"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      取消
                    </button>
                  </>
                )}

                {task.status === "completed" && result && (
                  <>
                    <button
                      type="button"
                      onClick={() => onCompareTask(task.id)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-400"
                    >
                      <Columns2 className="h-3.5 w-3.5" />
                      画质对比
                    </button>
                    <button
                      type="button"
                      onClick={() => void revealInFolder(result.outputPath)}
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-[#1e232d] dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      <FolderSearch className="h-3.5 w-3.5" />
                      定位
                    </button>
                  </>
                )}

                {(task.status === "completed" ||
                  task.status === "failed" ||
                  task.status === "cancelled") && (
                  <button
                    type="button"
                    disabled={!sidecarReady}
                    onClick={() => onStartTask(task.id)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-[#1e232d] dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {task.status === "completed" ? "重压" : "重试"}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onRemoveTask(task.id)}
                  className="rounded-xl p-2 text-slate-400 transition hover:bg-red-50 hover:text-red-600 dark:text-slate-500 dark:hover:bg-red-500/15 dark:hover:text-red-400"
                  title="从队列移除"
                  aria-label="从队列移除"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {(task.status === "running" || task.status === "paused") && (
              <div className="mt-4 rounded-2xl bg-[#f7f8fa] px-4 py-3.5 dark:bg-[#1e232d]">
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xl font-bold tracking-tight tabular-nums text-blue-600 dark:text-blue-400">
                      {task.progress.toFixed(1)}%
                    </span>
                    <span className="text-[11px] text-slate-400 dark:text-slate-500">
                      {task.status === "paused" ? "已暂停" : "转码进度"}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                    {task.speed && <span>速度 {task.speed}</span>}
                    {task.fps !== null && (
                      <span>{task.fps.toFixed(1)} 帧/秒</span>
                    )}
                    {task.bitrate && <span>{task.bitrate}</span>}
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-700/80">
                  <div
                    className={`h-full rounded-full transition-all duration-150 ${
                      task.status === "paused"
                        ? "bg-slate-400 dark:bg-slate-500"
                        : "bg-blue-600 dark:bg-blue-500"
                    }`}
                    style={{ width: `${Math.min(100, task.progress)}%` }}
                  />
                </div>
              </div>
            )}

            {(task.fallbackNotice || task.usedFallback) && (
              <div className="mt-3 flex items-center gap-2 rounded-xl bg-slate-100/90 px-3.5 py-2 text-[11px] text-slate-600 dark:bg-slate-800/80 dark:text-slate-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                <span>
                  {task.fallbackNotice ??
                    "硬件编码不可用，已自动无缝回退至 CPU 软件编码完成任务"}
                </span>
              </div>
            )}

            {task.status === "completed" &&
              result &&
              savedPercent !== null &&
              savedBytes !== null && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#f7f8fa] px-4 py-3 dark:bg-[#1e232d]">
                  <div className="flex flex-wrap items-baseline gap-3">
                    <div>
                      <div className="text-[10px] text-slate-400 dark:text-slate-500">
                        压缩后体积
                      </div>
                      <div className="mt-0.5 text-lg font-bold tracking-tight tabular-nums text-slate-900 dark:text-slate-50">
                        {formatBytes(result.outputSizeBytes)}
                      </div>
                    </div>

                    <span
                      className={`self-center rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums ${
                        savedPercent >= 0
                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400"
                          : "bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400"
                      }`}
                    >
                      {savedPercent >= 0
                        ? `节省 ${savedPercent.toFixed(1)}% · -${formatBytes(savedBytes)}`
                        : `增大 ${Math.abs(savedPercent).toFixed(1)}% · +${formatBytes(Math.abs(savedBytes))}`}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                    <span>原片 {formatBytes(result.inputSizeBytes)}</span>
                    <span>·</span>
                    <span>耗时 {(result.elapsedMs / 1000).toFixed(1)} 秒</span>
                  </div>
                </div>
              )}

            {task.status === "failed" && task.error && (
              <div className="mt-3 rounded-xl border border-red-200/80 bg-red-50/80 px-3.5 py-2.5 text-xs text-red-600 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-300">
                {task.error}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
