import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Film,
  FolderOpen,
  Info,
  Play,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Wand2,
} from "lucide-react";
import {
  computeVideoRecommendation,
  describeVideoSpecs,
  formatHdrModeShortLabel,
  formatPresetShortLabel,
  formatResolutionCapLabel,
  isRecommendationApplied,
} from "../lib/recommendation";
import {
  formatAudioSummary,
  formatBitrate,
  formatBytes,
  formatDuration,
  formatEncoderLabel,
  formatFps,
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

const COMPACT_PRESET_COPY: Record<
  CompressionPresetId,
  { title: string; subtitle: string }
> = {
  social: { title: "社交分享", subtitle: "上限 1080P · 体积优先" },
  balanced: { title: "均衡推荐", subtitle: "原分辨率 · 画质体积平衡" },
  archive: { title: "高清存档", subtitle: "原分辨率 · 高保真细节" },
  target_size: { title: "指定大小", subtitle: "按目标 MB 反推码率" },
};

function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-0.5">
      <span className="text-xs text-slate-600 dark:text-slate-300">
        {label}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
          checked
            ? "bg-blue-600 dark:bg-blue-500"
            : "bg-slate-200 dark:bg-slate-700"
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
            checked ? "translate-x-[18px]" : "translate-x-[3px]"
          }`}
        />
      </button>
    </div>
  );
}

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
  const selectedTaskId = useTaskStore((state) => state.selectedTaskId);
  const hardware = useTaskStore((state) => state.hardware);
  const globalOptions = useTaskStore((state) => state.globalOptions);
  const setGlobalOptions = useTaskStore((state) => state.setGlobalOptions);
  const concurrency = useTaskStore((state) => state.concurrency);
  const setConcurrency = useTaskStore((state) => state.setConcurrency);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [previewState, setPreviewState] = useState<{
    key: string;
    preview: EncodingPlanPreview | null;
    error: string | null;
  } | null>(null);

  const inspectedTask =
    tasks.find((t) => t.id === selectedTaskId && t.metadata) ??
    tasks.find((t) => t.status === "queued" && t.metadata) ??
    tasks.find((t) => t.metadata) ??
    null;

  const sampleMetadata = inspectedTask?.metadata ?? null;
  const specs = sampleMetadata ? describeVideoSpecs(sampleMetadata) : null;
  const recommendation = sampleMetadata
    ? computeVideoRecommendation(sampleMetadata, hardware, globalOptions)
    : null;
  const recommendationApplied = recommendation
    ? isRecommendationApplied(recommendation, globalOptions)
    : false;

  const canPreview = Boolean(
    sampleMetadata && isTauriRuntime() && sidecarReady,
  );
  const previewKey = sampleMetadata
    ? `${inspectedTask?.id ?? sampleMetadata.path}:${JSON.stringify(globalOptions)}`
    : null;

  useEffect(() => {
    if (!canPreview || !sampleMetadata || !previewKey) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void previewCompressionPlan(sampleMetadata, globalOptions)
        .then((preview) => {
          if (!cancelled) {
            setPreviewState({ key: previewKey, preview, error: null });
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setPreviewState({
              key: previewKey,
              preview: null,
              error: formatTauriError(err),
            });
          }
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [canPreview, sampleMetadata, globalOptions, previewKey]);

  const planPreview =
    canPreview && previewState?.key === previewKey
      ? previewState.preview
      : null;
  const previewError =
    canPreview && previewState?.key === previewKey ? previewState.error : null;

  const handleSelectPreset = (presetId: CompressionPresetId) => {
    const descriptor = PRESET_DESCRIPTIONS.find((p) => p.id === presetId);
    setGlobalOptions({
      preset: presetId,
      maxWidth: descriptor?.defaultMaxWidth ?? null,
    });
  };

  const handleApplyRecommendation = () => {
    if (!recommendation) {
      return;
    }
    const rec = recommendation.options;
    setGlobalOptions({
      preset: rec.preset,
      codec: rec.codec,
      maxWidth: rec.maxWidth,
      hdrMode: rec.hdrMode,
      preferHardware: rec.preferHardware,
      targetSizeMb:
        rec.preset === "target_size" && rec.targetSizeMb !== null
          ? rec.targetSizeMb
          : globalOptions.targetSizeMb,
      preserveSubtitlesAndChapters: rec.preserveSubtitlesAndChapters,
      keepAllAudioTracks: rec.keepAllAudioTracks,
    });
  };

  const handlePickOutputDir = async () => {
    const dir = await pickOutputDirectory();
    if (dir) {
      setGlobalOptions({ outputDir: dir });
    }
  };

  const extraTrackParts: string[] = [];
  if (sampleMetadata) {
    if ((sampleMetadata.subtitleStreamCount ?? 0) > 0) {
      extraTrackParts.push(`${sampleMetadata.subtitleStreamCount} 字幕`);
    }
    if ((sampleMetadata.chapterCount ?? 0) > 0) {
      extraTrackParts.push(`${sampleMetadata.chapterCount} 章节`);
    }
  }

  const advancedSummary = [
    globalOptions.preferHardware ? "硬件优先" : "CPU 软编",
    globalOptions.stripAudio
      ? "静音"
      : globalOptions.keepAllAudioTracks
        ? "全音轨"
        : globalOptions.downmixStereo
          ? "立体声"
          : "原声道",
    `${concurrency} 路并发`,
  ].join(" · ");

  return (
    <aside className="flex flex-col rounded-[24px] border border-slate-200/75 bg-white dark:border-slate-800/80 dark:bg-[#161a22] md:max-h-full md:min-h-0 md:overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800/80">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            视频分析与压缩设置
          </h2>
        </div>
        <span className="text-[11px] text-slate-400 dark:text-slate-500">
          自动记忆
        </span>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4 md:min-h-0 md:overflow-y-auto md:overscroll-contain">
        {/* 1. Source Video Info Card */}
        {sampleMetadata && specs ? (
          <section
            aria-label="当前视频信息"
            className="rounded-2xl bg-[#f7f8fa] p-3.5 dark:bg-[#1e232d]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Film className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                <span
                  className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100"
                  title={sampleMetadata.fileName}
                >
                  {sampleMetadata.fileName}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                {formatBytes(sampleMetadata.fileSizeBytes)} ·{" "}
                {formatDuration(sampleMetadata.durationSeconds)}
              </span>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2">
              <div className="rounded-xl bg-white px-3 py-2.5 dark:bg-[#161a22]">
                <div className="text-[10px] font-medium text-slate-400 dark:text-slate-500">
                  编码与码率
                </div>
                <div className="mt-1 truncate text-[15px] font-bold tracking-tight text-slate-900 dark:text-slate-50">
                  {specs.codecLabel}
                </div>
                <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                  {formatBitrate(specs.effectiveBitrateKbps)}
                </div>
              </div>

              <div className="rounded-xl bg-white px-3 py-2.5 dark:bg-[#161a22]">
                <div className="text-[10px] font-medium text-slate-400 dark:text-slate-500">
                  分辨率与帧率
                </div>
                <div className="mt-1 truncate font-mono text-[15px] font-bold tracking-tight tabular-nums text-slate-900 dark:text-slate-50">
                  {sampleMetadata.width}×{sampleMetadata.height}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-slate-400 dark:text-slate-500">
                  {specs.resolutionTier} {specs.orientationLabel} ·{" "}
                  {formatFps(sampleMetadata.fps)}
                </div>
              </div>

              <div className="rounded-xl bg-white px-3 py-2.5 dark:bg-[#161a22]">
                <div className="text-[10px] font-medium text-slate-400 dark:text-slate-500">
                  色彩与位深
                </div>
                <div
                  className={`mt-1 truncate text-[15px] font-bold tracking-tight ${
                    specs.isHdr
                      ? "text-blue-600 dark:text-blue-400"
                      : "text-slate-900 dark:text-slate-50"
                  }`}
                >
                  {specs.colorBadge}
                </div>
                <div
                  className="mt-0.5 truncate font-mono text-[11px] text-slate-400 dark:text-slate-500"
                  title={specs.colorDetail}
                >
                  {specs.colorDetail}
                </div>
              </div>

              <div className="rounded-xl bg-white px-3 py-2.5 dark:bg-[#161a22]">
                <div className="text-[10px] font-medium text-slate-400 dark:text-slate-500">
                  音频与附加轨
                </div>
                <div
                  className="mt-1 truncate text-[14px] font-bold tracking-tight text-slate-900 dark:text-slate-50"
                  title={formatAudioSummary(sampleMetadata)}
                >
                  {formatAudioSummary(sampleMetadata)}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-slate-400 dark:text-slate-500">
                  {extraTrackParts.length > 0
                    ? extraTrackParts.join(" · ")
                    : "无字幕 / 章节"}
                </div>
              </div>
            </div>

            {tasks.filter((t) => t.metadata).length > 1 && (
              <p className="mt-2.5 text-[11px] text-slate-400 dark:text-slate-500">
                点击左侧任意视频卡片，可切换查看该视频规格与推荐设置
              </p>
            )}
          </section>
        ) : (
          <section
            aria-label="当前视频信息"
            className="rounded-2xl border border-dashed border-slate-200 bg-[#f7f8fa] px-4 py-4 text-center text-xs text-slate-400 dark:border-slate-800 dark:bg-[#1e232d]/60 dark:text-slate-500"
          >
            导入视频后，将自动分析编码、分辨率与色彩并生成默认推荐配置
          </section>
        )}

        {/* 2. Smart Default Recommendation Card */}
        {recommendation && (
          <section
            aria-label="智能默认推荐设置"
            className="rounded-2xl border border-blue-200/70 bg-blue-50/55 p-3.5 dark:border-blue-500/25 dark:bg-blue-500/10"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Wand2 className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                  推荐 · {recommendation.headline}
                </span>
              </div>
              {recommendationApplied ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">
                  <Check className="h-3 w-3" />
                  已应用
                </span>
              ) : (
                <button
                  type="button"
                  onClick={handleApplyRecommendation}
                  className="shrink-0 rounded-xl bg-blue-600 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-400"
                >
                  应用推荐
                </button>
              )}
            </div>

            <div className="mt-2.5 flex flex-wrap gap-1.5 text-[10px]">
              <span className="rounded-lg bg-white px-2 py-0.5 font-medium text-blue-600 dark:bg-[#161a22] dark:text-blue-400">
                {formatPresetShortLabel(recommendation.options.preset)}
                {recommendation.options.preset === "target_size" &&
                recommendation.options.targetSizeMb !== null
                  ? ` ≈ ${recommendation.options.targetSizeMb} MB`
                  : ""}
              </span>
              <span className="rounded-lg bg-white px-2 py-0.5 font-medium text-blue-600 dark:bg-[#161a22] dark:text-blue-400">
                {recommendation.options.codec === "hevc"
                  ? "HEVC / H.265"
                  : "H.264"}
              </span>
              <span className="rounded-lg bg-white px-2 py-0.5 text-slate-600 dark:bg-[#161a22] dark:text-slate-300">
                {formatResolutionCapLabel(recommendation.options.maxWidth)}
              </span>
              <span className="rounded-lg bg-white px-2 py-0.5 text-slate-600 dark:bg-[#161a22] dark:text-slate-300">
                {formatHdrModeShortLabel(recommendation.options.hdrMode)}
              </span>
              <span className="rounded-lg bg-white px-2 py-0.5 text-slate-600 dark:bg-[#161a22] dark:text-slate-300">
                {recommendation.options.preferHardware
                  ? "硬件加速"
                  : "CPU 软编高压缩"}
              </span>
            </div>

            <ul className="mt-2.5 space-y-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              {recommendation.reasons.slice(0, 2).map((reason) => (
                <li key={reason} className="flex items-start gap-1.5">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-blue-500" />
                  <span>{reason}</span>
                </li>
              ))}
            </ul>

            {recommendation.warning && (
              <div className="mt-2.5 flex items-start gap-1.5 rounded-xl bg-red-50/90 p-2.5 text-[11px] text-red-600 dark:bg-red-500/15 dark:text-red-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{recommendation.warning}</span>
              </div>
            )}
          </section>
        )}

        {/* 3. Compact 2x2 Preset Selector */}
        <section aria-label="压缩预设" className="space-y-2.5">
          <div className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
            压缩预设
          </div>

          <div className="grid grid-cols-2 gap-2">
            {PRESET_DESCRIPTIONS.map((preset) => {
              const selected = globalOptions.preset === preset.id;
              const isRecommended =
                recommendation?.options.preset === preset.id;
              const copy = COMPACT_PRESET_COPY[preset.id];
              return (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.description}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={`rounded-2xl border p-3 text-left transition ${
                    selected
                      ? "border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/15 dark:border-blue-400 dark:bg-blue-500/12"
                      : "border-slate-200/80 bg-[#f7f8fa] hover:border-slate-300 hover:bg-slate-100/70 dark:border-slate-800 dark:bg-[#1e232d]/70 dark:hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`truncate text-xs font-semibold ${
                        selected
                          ? "text-blue-700 dark:text-blue-300"
                          : "text-slate-800 dark:text-slate-100"
                      }`}
                    >
                      {copy.title}
                    </span>
                    {isRecommended ? (
                      <span className="shrink-0 rounded-full bg-blue-100/90 px-1.5 py-0.5 text-[9px] font-semibold text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                        推荐
                      </span>
                    ) : (
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                          selected
                            ? "bg-blue-100/80 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300"
                            : "bg-slate-200/70 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                        }`}
                      >
                        {preset.badge}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 truncate text-[10px] text-slate-400 dark:text-slate-500">
                    {copy.subtitle}
                  </p>
                </button>
              );
            })}
          </div>

          {globalOptions.preset === "target_size" && (
            <div className="rounded-2xl border border-blue-200/70 bg-blue-50/45 p-3.5 dark:border-blue-500/25 dark:bg-blue-500/10">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  目标体积上限
                  <span className="ml-1 font-normal text-slate-400 dark:text-slate-500">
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
                      setGlobalOptions({ targetSizeMb: clamped });
                    }}
                    className="w-20 rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-[#161a22] dark:text-slate-100"
                  />
                  <span className="text-slate-400 dark:text-slate-500">MB</span>
                </label>
              </div>

              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {TARGET_MB_QUICK_PICKS.map((mb) => (
                  <button
                    key={mb}
                    type="button"
                    onClick={() => setGlobalOptions({ targetSizeMb: mb })}
                    className={`rounded-lg px-2.5 py-1 font-mono text-[11px] tabular-nums transition ${
                      globalOptions.targetSizeMb === mb
                        ? "bg-blue-600 font-semibold text-white dark:bg-blue-500"
                        : "bg-white text-slate-600 hover:bg-blue-50 hover:text-blue-600 dark:bg-[#161a22] dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    {mb} MB
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* 4. Core Output Parameters */}
        <section
          aria-label="核心输出参数"
          className="space-y-3.5 border-t border-slate-100 pt-3.5 text-xs dark:border-slate-800/80"
        >
          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-slate-400 dark:text-slate-500">
              输出编码格式
            </span>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: "h264", label: "H.264 通用" },
                  { id: "hevc", label: "HEVC / H.265" },
                ] as Array<{ id: VideoCodecChoice; label: string }>
              ).map((item) => {
                const isRec = recommendation?.options.codec === item.id;
                const active = globalOptions.codec === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setGlobalOptions({ codec: item.id })}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[11px] font-medium transition ${
                      active
                        ? "border-blue-500 bg-blue-50/80 font-semibold text-blue-700 dark:border-blue-400 dark:bg-blue-500/15 dark:text-blue-300"
                        : "border-slate-200/80 bg-[#f7f8fa] text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-800 dark:bg-[#1e232d]/70 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    <span>{item.label}</span>
                    {isRec && (
                      <span className="rounded-md bg-blue-100/90 px-1 py-0.2 text-[9px] font-semibold text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">
                        推荐
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-slate-400 dark:text-slate-500">
              输出分辨率限制（按长边，兼容横竖屏）
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {RESOLUTION_CAPS.map((cap) => {
                const active = globalOptions.maxWidth === cap.value;
                return (
                  <button
                    key={cap.label}
                    type="button"
                    onClick={() => setGlobalOptions({ maxWidth: cap.value })}
                    className={`rounded-xl border px-1.5 py-1.5 text-[11px] transition ${
                      active
                        ? "border-blue-500 bg-blue-50/80 font-semibold text-blue-700 dark:border-blue-400 dark:bg-blue-500/15 dark:text-blue-300"
                        : "border-slate-200/80 bg-[#f7f8fa] text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-800 dark:bg-[#1e232d]/70 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    {cap.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-slate-400 dark:text-slate-500">
              HDR / 10-bit 色彩处理
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {HDR_MODE_OPTIONS.map((mode) => {
                const active = globalOptions.hdrMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setGlobalOptions({ hdrMode: mode.id })}
                    className={`rounded-xl border px-2 py-1.5 text-[11px] transition ${
                      active
                        ? "border-blue-500 bg-blue-50/80 font-semibold text-blue-700 dark:border-blue-400 dark:bg-blue-500/15 dark:text-blue-300"
                        : "border-slate-200/80 bg-[#f7f8fa] text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-800 dark:bg-[#1e232d]/70 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* 5. Live Output Plan Preview */}
        {canPreview && planPreview && sampleMetadata && (
          <section
            aria-label="当前设置输出预估"
            className="rounded-2xl bg-[#f7f8fa] p-3.5 text-[11px] dark:bg-[#1e232d]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                <span>输出预估</span>
              </div>
              {planPreview.estimatedSizeMb !== null && (
                <span className="font-mono text-sm font-bold tabular-nums text-blue-600 dark:text-blue-400">
                  ≈ {planPreview.estimatedSizeMb.toFixed(1)} MB
                </span>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-slate-600 dark:text-slate-300">
              <span className="rounded-lg bg-white px-2 py-0.5 font-medium dark:bg-[#161a22]">
                {planPreview.outputWidth}×{planPreview.outputHeight}
              </span>
              <span className="rounded-lg bg-white px-2 py-0.5 text-blue-600 dark:bg-[#161a22] dark:text-blue-400">
                {formatEncoderLabel(planPreview.encoder)}
              </span>
              {planPreview.targetVideoBitrateKbps !== null && (
                <span className="rounded-lg bg-white px-2 py-0.5 dark:bg-[#161a22]">
                  视频 {formatBitrate(planPreview.targetVideoBitrateKbps)}
                </span>
              )}
              {planPreview.audioBitrateKbps !== null && (
                <span className="rounded-lg bg-white px-2 py-0.5 dark:bg-[#161a22]">
                  音频 {planPreview.audioBitrateKbps} kbps
                </span>
              )}
            </div>
            <p className="mt-2 leading-relaxed text-slate-500 dark:text-slate-400">
              {planPreview.summary}
            </p>
            {planPreview.audioNote && (
              <p className="mt-1.5 flex items-start gap-1.5 text-slate-500 dark:text-slate-400">
                <Info className="mt-0.5 h-3 w-3 shrink-0 text-blue-500" />
                <span>{planPreview.audioNote}</span>
              </p>
            )}
            {planPreview.colorNote && !planPreview.blockingError && (
              <p className="mt-1.5 flex items-start gap-1.5 text-blue-600 dark:text-blue-400">
                <Info className="mt-0.5 h-3 w-3 shrink-0" />
                <span>{planPreview.colorNote}</span>
              </p>
            )}
            {planPreview.extraTracksNote && (
              <p className="mt-1.5 flex items-start gap-1.5 text-slate-500 dark:text-slate-400">
                <Info className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                <span>{planPreview.extraTracksNote}</span>
              </p>
            )}
            {planPreview.budgetWarning && (
              <p className="mt-2 flex items-start gap-1.5 rounded-xl bg-red-50 p-2.5 text-red-600 dark:bg-red-500/15 dark:text-red-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{planPreview.budgetWarning}</span>
              </p>
            )}
            {planPreview.blockingError && (
              <p className="mt-2 flex items-start gap-1.5 rounded-xl bg-red-50 p-2.5 font-medium text-red-600 dark:bg-red-500/15 dark:text-red-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{planPreview.blockingError}</span>
              </p>
            )}
          </section>
        )}

        {canPreview && previewError && (
          <p className="text-[11px] text-red-600 dark:text-red-400">
            {previewError}
          </p>
        )}

        {/* 6. Collapsible Advanced Options & Output Directory */}
        <section
          aria-label="高级选项与输出目录"
          className="space-y-3 border-t border-slate-100 pt-3.5 text-xs dark:border-slate-800/80"
        >
          <div className="overflow-hidden rounded-2xl bg-[#f7f8fa] dark:bg-[#1e232d]">
            <button
              type="button"
              onClick={() => setAdvancedOpen((open) => !open)}
              aria-expanded={advancedOpen}
              className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition hover:bg-slate-100/80 dark:hover:bg-slate-800/60"
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                  高级选项
                </div>
                <div className="truncate text-[11px] text-slate-400 dark:text-slate-500">
                  {advancedSummary}
                </div>
              </div>
              {advancedOpen ? (
                <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
              )}
            </button>

            {advancedOpen && (
              <div className="space-y-2.5 border-t border-slate-200/70 px-3.5 py-3 dark:border-slate-700/70">
                <SwitchRow
                  label="优先硬件加速（失败自动软编回退）"
                  checked={globalOptions.preferHardware}
                  onChange={(preferHardware) =>
                    setGlobalOptions({ preferHardware })
                  }
                />

                <SwitchRow
                  label="保留文本字幕与章节标记（MP4 兼容）"
                  checked={globalOptions.preserveSubtitlesAndChapters}
                  onChange={(preserveSubtitlesAndChapters) =>
                    setGlobalOptions({ preserveSubtitlesAndChapters })
                  }
                />

                <SwitchRow
                  label="移除音轨（纯静音画面）"
                  checked={globalOptions.stripAudio}
                  onChange={(stripAudio) => setGlobalOptions({ stripAudio })}
                />

                {!globalOptions.stripAudio && (
                  <>
                    <SwitchRow
                      label="保留全部音轨（多音轨视频）"
                      checked={globalOptions.keepAllAudioTracks}
                      onChange={(keepAllAudioTracks) =>
                        setGlobalOptions({ keepAllAudioTracks })
                      }
                    />

                    <SwitchRow
                      label="下混为立体声（双声道）"
                      checked={globalOptions.downmixStereo}
                      onChange={(downmixStereo) =>
                        setGlobalOptions({ downmixStereo })
                      }
                    />
                  </>
                )}

                <div className="flex items-center justify-between gap-2 pt-1 text-slate-600 dark:text-slate-300">
                  <span>队列并发数</span>
                  <div className="flex items-center gap-1 rounded-xl bg-white p-0.5 dark:bg-[#161a22]">
                    {[1, 2].map((num) => (
                      <button
                        key={num}
                        type="button"
                        onClick={() => setConcurrency(num)}
                        className={`rounded-lg px-2.5 py-1 font-mono text-[11px] transition ${
                          concurrency === num
                            ? "bg-blue-600 font-semibold text-white dark:bg-blue-500"
                            : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                        }`}
                      >
                        {num} 路
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                输出目录
              </span>
              {globalOptions.outputDir && (
                <button
                  type="button"
                  onClick={() => setGlobalOptions({ outputDir: null })}
                  className="text-[11px] font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
                >
                  恢复源目录
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handlePickOutputDir()}
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-[#f7f8fa] px-3 py-2 text-left text-[11px] text-slate-600 transition hover:border-blue-300 hover:bg-white dark:border-slate-800 dark:bg-[#1e232d] dark:text-slate-300 dark:hover:border-blue-500/40"
            >
              <span className="truncate font-mono">
                {globalOptions.outputDir ?? "默认：保存在原视频同级目录"}
              </span>
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            </button>
          </div>
        </section>
      </div>

      <div className="flex shrink-0 flex-col gap-2 border-t border-slate-100 bg-white px-5 py-3.5 dark:border-slate-800/80 dark:bg-[#161a22]">
        <button
          type="button"
          onClick={onStartAll}
          disabled={!sidecarReady || queuedCount === 0 || queueRunning}
          className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 dark:bg-blue-500 dark:hover:bg-blue-400 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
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
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50/70 px-3 py-2 text-xs font-medium text-red-600 transition hover:bg-red-100/70 disabled:cursor-not-allowed disabled:opacity-40 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-400"
            >
              <Square className="h-3 w-3 fill-current" />
              全部取消 ({cancelTargetCount})
            </button>
            <button
              type="button"
              onClick={onClearCompleted}
              disabled={completedCount === 0}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-[#1e232d] dark:text-slate-300 dark:hover:bg-slate-800"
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
