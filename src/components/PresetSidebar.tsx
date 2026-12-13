import { useEffect, useState } from "react";
import {
  AlertTriangle,
  FolderOpen,
  Info,
  Play,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import {
  formatBitrate,
  formatEncoderLabel,
  formatTauriError,
  isTauriRuntime,
  pickOutputDirectory,
  previewCompressionPlan,
} from "../lib/tauri";
import { useTaskStore } from "../store/useTaskStore";
import {
  PRESET_DESCRIPTIONS,
  type CompressionPresetId,
  type EncodingPlanPreview,
  type HdrMode,
  type VideoCodecChoice,
} from "../types/video";

interface PresetSidebarProps {
  queuedCount: number;
  cancelTargetCount: number;
  completedCount: number;
  sidecarReady: boolean;
  queueRunning: boolean;
  onStartAll: () => void;
  onCancelAll: () => void;
  onClearCompleted: () => void;
}

const TARGET_MB_QUICK_PICKS = [10, 25, 50, 100];

const RESOLUTION_CAPS: Array<{ label: string; value: number | null }> = [
  { label: "原分辨率", value: null },
  { label: "1080P", value: 1920 },
  { label: "720P", value: 1280 },
  { label: "480P", value: 854 },
];

const HDR_MODE_OPTIONS: Array<{ id: HdrMode; label: string }> = [
  { id: "auto", label: "智能处理" },
  { id: "preserve_hdr", label: "保留 HDR" },
  { id: "tonemap_sdr", label: "映射 SDR" },
];

export function PresetSidebar({
  queuedCount,
  cancelTargetCount,
  completedCount,
  sidecarReady,
  queueRunning,
  onStartAll,
  onCancelAll,
  onClearCompleted,
}: PresetSidebarProps) {
  const tasks = useTaskStore((state) => state.tasks);
  const globalOptions = useTaskStore((state) => state.globalOptions);
  const setGlobalOptions = useTaskStore((state) => state.setGlobalOptions);
  const concurrency = useTaskStore((state) => state.concurrency);
  const setConcurrency = useTaskStore((state) => state.setConcurrency);

  const [planPreview, setPlanPreview] = useState<EncodingPlanPreview | null>(
    null,
  );
  const [previewError, setPreviewError] = useState<string | null>(null);

  const sampleMetadata =
    tasks.find((t) => t.status === "queued" && t.metadata)?.metadata ??
    tasks.find((t) => t.metadata)?.metadata ??
    null;

  const canPreview = Boolean(
    sampleMetadata && isTauriRuntime() && sidecarReady,
  );

  useEffect(() => {
    if (!canPreview || !sampleMetadata) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void previewCompressionPlan(sampleMetadata, globalOptions)
        .then((preview) => {
          if (!cancelled) {
            setPlanPreview(preview);
            setPreviewError(null);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setPlanPreview(null);
            setPreviewError(formatTauriError(err));
          }
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [canPreview, sampleMetadata, globalOptions]);

  const handleSelectPreset = (presetId: CompressionPresetId) => {
    const descriptor = PRESET_DESCRIPTIONS.find((p) => p.id === presetId);
    setGlobalOptions({
      preset: presetId,
      maxWidth: descriptor?.defaultMaxWidth ?? null,
    });
  };

  const handlePickOutputDir = async () => {
    const dir = await pickOutputDirectory();
    if (dir) {
      setGlobalOptions({ outputDir: dir });
    }
  };

  return (
    <aside className="flex flex-col rounded-2xl border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900/60 dark:shadow-none md:max-h-full md:min-h-0 md:overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800/80">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            压缩预设与输出参数
          </h2>
        </div>
        <span className="text-[11px] text-zinc-500">自动记忆配置</span>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4 md:min-h-0 md:overflow-y-auto md:overscroll-contain">
        <div className="flex flex-col gap-2">
          {PRESET_DESCRIPTIONS.map((preset) => {
            const selected = globalOptions.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.id)}
                className={`rounded-xl border p-3 text-left transition ${
                  selected
                    ? "border-emerald-500/60 bg-emerald-500/10 ring-1 ring-emerald-500/25"
                    : "border-zinc-200 bg-zinc-50/80 hover:border-zinc-300 hover:bg-zinc-100/80 dark:border-zinc-800 dark:bg-zinc-950/60 dark:hover:border-zinc-700 dark:hover:bg-zinc-900"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    {preset.title}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      selected
                        ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                        : "bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
                    }`}
                  >
                    {preset.badge}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {preset.description}
                </p>
              </button>
            );
          })}
        </div>

        {globalOptions.preset === "target_size" && (
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/5 p-3.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-emerald-800 dark:text-emerald-200">
                目标文件体积上限
                <span className="ml-1 font-normal text-zinc-500 dark:text-zinc-400">
                  (1–4096)
                </span>
              </span>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={4096}
                  step={1}
                  value={globalOptions.targetSizeMb ?? 25}
                  onChange={(event) => {
                    const val = Number(event.target.value);
                    const clamped =
                      Number.isFinite(val) && val > 0
                        ? Math.min(4096, Math.max(1, val))
                        : 1;
                    setGlobalOptions({
                      targetSizeMb: clamped,
                    });
                  }}
                  className="w-20 rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-right font-mono text-xs text-zinc-900 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                <span className="text-zinc-500 dark:text-zinc-400">MB</span>
              </label>
            </div>

            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {TARGET_MB_QUICK_PICKS.map((mb) => (
                <button
                  key={mb}
                  type="button"
                  onClick={() => setGlobalOptions({ targetSizeMb: mb })}
                  className={`rounded-md px-2 py-1 text-[11px] font-mono transition ${
                    globalOptions.targetSizeMb === mb
                      ? "bg-emerald-600 font-semibold text-white dark:bg-emerald-500 dark:text-zinc-950"
                      : "border border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-600"
                  }`}
                >
                  {mb} MB
                </button>
              ))}
            </div>
          </div>
        )}

        {canPreview && planPreview && sampleMetadata && (
          <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/80">
            <div className="flex items-center gap-1.5 font-medium text-sky-700 dark:text-sky-300">
              <Sparkles className="h-3.5 w-3.5" />
              <span>参考推算（基于 {sampleMetadata.fileName}）</span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-zinc-700 dark:text-zinc-300">
              <span className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 dark:border-zinc-800 dark:bg-zinc-900">
                {planPreview.outputWidth}×{planPreview.outputHeight}
              </span>
              <span className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-sky-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-sky-300">
                {formatEncoderLabel(planPreview.encoder)}
              </span>
              {planPreview.targetVideoBitrateKbps !== null && (
                <span className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 dark:border-zinc-800 dark:bg-zinc-900">
                  视频 {formatBitrate(planPreview.targetVideoBitrateKbps)}
                </span>
              )}
              {planPreview.audioBitrateKbps !== null && (
                <span className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 dark:border-zinc-800 dark:bg-zinc-900">
                  音频 {planPreview.audioBitrateKbps} kbps
                </span>
              )}
              {planPreview.estimatedSizeMb !== null && (
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-300">
                  预估 ≈ {planPreview.estimatedSizeMb.toFixed(1)} MB
                </span>
              )}
            </div>
            <p className="mt-1.5 leading-relaxed text-zinc-600 dark:text-zinc-300">
              {planPreview.summary}
            </p>
            {planPreview.audioNote && (
              <p className="mt-1.5 flex items-start gap-1.5 text-amber-700 dark:text-amber-300/90">
                <Info className="mt-0.5 h-3 w-3 shrink-0" />
                <span>{planPreview.audioNote}</span>
              </p>
            )}
            {planPreview.colorNote && !planPreview.blockingError && (
              <p className="mt-1.5 flex items-start gap-1.5 text-sky-700 dark:text-sky-300/95">
                <Info className="mt-0.5 h-3 w-3 shrink-0" />
                <span>{planPreview.colorNote}</span>
              </p>
            )}
            {planPreview.extraTracksNote && (
              <p className="mt-1.5 flex items-start gap-1.5 text-zinc-600 dark:text-zinc-300">
                <Info className="mt-0.5 h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>{planPreview.extraTracksNote}</span>
              </p>
            )}
            {planPreview.budgetWarning && (
              <p className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 p-2 text-rose-700 dark:text-rose-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{planPreview.budgetWarning}</span>
              </p>
            )}
            {planPreview.blockingError && (
              <p className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-rose-500/45 bg-rose-500/15 p-2 font-medium text-rose-700 dark:text-rose-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{planPreview.blockingError}</span>
              </p>
            )}
          </div>
        )}

        {canPreview && previewError && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400">
            {previewError}
          </p>
        )}

        <div className="space-y-3 border-t border-zinc-200 pt-3.5 text-xs dark:border-zinc-800/80">
          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              视频编码格式
            </span>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: "h264", label: "H.264（通用兼容）" },
                  { id: "hevc", label: "HEVC / H.265（体积更小）" },
                ] as Array<{ id: VideoCodecChoice; label: string }>
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setGlobalOptions({ codec: item.id })}
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                    globalOptions.codec === item.id
                      ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200"
                      : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-200"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              最大输出分辨率限制（按长边，兼容横竖屏）
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {RESOLUTION_CAPS.map((cap) => (
                <button
                  key={cap.label}
                  type="button"
                  onClick={() => setGlobalOptions({ maxWidth: cap.value })}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] transition ${
                    globalOptions.maxWidth === cap.value
                      ? "border-emerald-500/60 bg-emerald-500/15 font-medium text-emerald-800 dark:text-emerald-200"
                      : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-200"
                  }`}
                >
                  {cap.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              HDR / 10-bit 色彩处理
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {HDR_MODE_OPTIONS.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => setGlobalOptions({ hdrMode: mode.id })}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] transition ${
                    globalOptions.hdrMode === mode.id
                      ? "border-emerald-500/60 bg-emerald-500/15 font-medium text-emerald-800 dark:text-emerald-200"
                      : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-200"
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex cursor-pointer items-center justify-between gap-2 text-zinc-700 dark:text-zinc-300">
              <span>保留文本字幕与章节标记（MP4 兼容）</span>
              <input
                type="checkbox"
                checked={globalOptions.preserveSubtitlesAndChapters}
                onChange={(event) =>
                  setGlobalOptions({
                    preserveSubtitlesAndChapters: event.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-zinc-300 bg-white accent-emerald-600 dark:border-zinc-700 dark:bg-zinc-950 dark:accent-emerald-500"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-2 text-zinc-700 dark:text-zinc-300">
              <span>优先硬件加速（失败自动软编回退）</span>
              <input
                type="checkbox"
                checked={globalOptions.preferHardware}
                onChange={(event) =>
                  setGlobalOptions({ preferHardware: event.target.checked })
                }
                className="h-4 w-4 rounded border-zinc-300 bg-white accent-emerald-600 dark:border-zinc-700 dark:bg-zinc-950 dark:accent-emerald-500"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-2 text-zinc-700 dark:text-zinc-300">
              <span>移除音轨（纯静音画面）</span>
              <input
                type="checkbox"
                checked={globalOptions.stripAudio}
                onChange={(event) =>
                  setGlobalOptions({ stripAudio: event.target.checked })
                }
                className="h-4 w-4 rounded border-zinc-300 bg-white accent-emerald-600 dark:border-zinc-700 dark:bg-zinc-950 dark:accent-emerald-500"
              />
            </label>

            {!globalOptions.stripAudio && (
              <>
                <label className="flex cursor-pointer items-center justify-between gap-2 text-zinc-700 dark:text-zinc-300">
                  <span>保留全部音轨（多音轨视频）</span>
                  <input
                    type="checkbox"
                    checked={globalOptions.keepAllAudioTracks}
                    onChange={(event) =>
                      setGlobalOptions({
                        keepAllAudioTracks: event.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded border-zinc-300 bg-white accent-emerald-600 dark:border-zinc-700 dark:bg-zinc-950 dark:accent-emerald-500"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-2 text-zinc-700 dark:text-zinc-300">
                  <span>下混为立体声（双声道）</span>
                  <input
                    type="checkbox"
                    checked={globalOptions.downmixStereo}
                    onChange={(event) =>
                      setGlobalOptions({ downmixStereo: event.target.checked })
                    }
                    className="h-4 w-4 rounded border-zinc-300 bg-white accent-emerald-600 dark:border-zinc-700 dark:bg-zinc-950 dark:accent-emerald-500"
                  />
                </label>
              </>
            )}

            <div className="flex items-center justify-between gap-2 text-zinc-700 dark:text-zinc-300">
              <span>队列并发数</span>
              <div className="flex items-center gap-1">
                {[1, 2].map((num) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => setConcurrency(num)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-mono transition ${
                      concurrency === num
                        ? "bg-zinc-900 font-semibold text-white dark:bg-zinc-200 dark:text-zinc-950"
                        : "border border-zinc-200 bg-zinc-50 text-zinc-600 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-200"
                    }`}
                  >
                    {num} 路
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="pt-1">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                输出目录
              </span>
              {globalOptions.outputDir && (
                <button
                  type="button"
                  onClick={() => setGlobalOptions({ outputDir: null })}
                  className="text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                >
                  恢复源目录
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handlePickOutputDir()}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-left text-[11px] text-zinc-700 transition hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-700"
            >
              <span className="truncate font-mono">
                {globalOptions.outputDir ?? "默认：保存在原视频同级目录"}
              </span>
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
            </button>
          </div>
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-2 border-t border-zinc-200 bg-zinc-50/70 px-5 py-3.5 dark:border-zinc-800/80 dark:bg-zinc-900/80">
        <button
          type="button"
          onClick={onStartAll}
          disabled={!sidecarReady || queuedCount === 0 || queueRunning}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500"
        >
          <Play className="h-3.5 w-3.5 fill-current" />
          {queueRunning
            ? "批量队列压缩中..."
            : queuedCount > 0
              ? `开始批量压缩（${queuedCount} 个待处理）`
              : "暂无待压缩任务"}
        </button>

        {(cancelTargetCount > 0 || completedCount > 0) && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onCancelAll}
              disabled={cancelTargetCount === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40 dark:border-rose-500/30 dark:text-rose-300"
            >
              <Square className="h-3 w-3 fill-current" />
              全部取消 ({cancelTargetCount})
            </button>
            <button
              type="button"
              onClick={onClearCompleted}
              disabled={completedCount === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs font-medium text-zinc-700 transition hover:border-zinc-400 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-500"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清空已完成 ({completedCount})
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
