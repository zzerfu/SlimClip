import { formatBitrate } from "./tauri";
import type {
  CompressionOptions,
  CompressionPresetId,
  HardwareCapability,
  HdrMode,
  VideoCodecChoice,
  VideoMetadata,
} from "../types/video";

export interface VideoRecommendation {
  /** Short headline describing the recommended strategy. */
  headline: string;
  /** Concise rationale tailored to the inspected source video. */
  reasons: string[];
  /** Optional proactive warning when current settings risk quality loss or size inflation. */
  warning: string | null;
  /** Recommended option fields that can be applied in one click. */
  options: {
    preset: CompressionPresetId;
    codec: VideoCodecChoice;
    maxWidth: number | null;
    hdrMode: HdrMode;
    preferHardware: boolean;
    targetSizeMb: number | null;
    preserveSubtitlesAndChapters: boolean;
    keepAllAudioTracks: boolean;
  };
}

export interface VideoDisplaySpecs {
  resolutionTier: string;
  orientationLabel: string;
  codecLabel: string;
  colorBadge: string;
  colorDetail: string;
  effectiveBitrateKbps: number | null;
  isHdr: boolean;
  is10Bit: boolean;
}

const HIGH_EFFICIENCY_CODECS = new Set([
  "hevc",
  "h265",
  "h.265",
  "av1",
  "av01",
  "vp9",
]);

export function formatVideoCodecName(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "h264" || normalized === "avc" || normalized === "avc1") {
    return "H.264";
  }
  if (
    normalized === "hevc" ||
    normalized === "h265" ||
    normalized === "hvc1" ||
    normalized === "hev1"
  ) {
    return "HEVC (H.265)";
  }
  if (normalized === "av1" || normalized === "av01") {
    return "AV1";
  }
  if (normalized === "vp9") {
    return "VP9";
  }
  if (normalized === "vp8") {
    return "VP8";
  }
  if (normalized === "prores") {
    return "Apple ProRes";
  }
  if (normalized === "mpeg4") {
    return "MPEG-4";
  }
  return raw.toUpperCase();
}

function formatColorSpaceLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.startsWith("bt2020")) return "BT.2020";
  if (lower === "bt709") return "BT.709";
  if (lower === "smpte170m" || lower === "bt470bg") return "BT.601";
  if (lower === "smpte432") return "Display P3";
  return raw.toUpperCase();
}

function formatTransferLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === "smpte2084") return "PQ";
  if (lower === "arib-std-b67") return "HLG";
  if (lower === "bt709") return "BT.709";
  return raw.toUpperCase();
}

function resolveEffectiveBitrateKbps(metadata: VideoMetadata): number | null {
  if (
    typeof metadata.bitrateKbps === "number" &&
    Number.isFinite(metadata.bitrateKbps) &&
    metadata.bitrateKbps > 0
  ) {
    return metadata.bitrateKbps;
  }
  if (metadata.durationSeconds > 0 && metadata.fileSizeBytes > 0) {
    const est = Math.round(
      (metadata.fileSizeBytes * 8) / metadata.durationSeconds / 1000,
    );
    return Number.isFinite(est) && est > 0 ? est : null;
  }
  return null;
}

export function describeVideoSpecs(metadata: VideoMetadata): VideoDisplaySpecs {
  const longEdge = Math.max(metadata.width, metadata.height);
  const resolutionTier =
    longEdge >= 7680
      ? "8K"
      : longEdge >= 3840
        ? "4K"
        : longEdge >= 2560
          ? "2K"
          : longEdge >= 1920
            ? "1080P"
            : longEdge >= 1280
              ? "720P"
              : `${longEdge}p`;

  const orientationLabel =
    metadata.width > metadata.height
      ? "横屏"
      : metadata.height > metadata.width
        ? "竖屏"
        : "方形";

  const isHdr =
    Boolean(metadata.hdrFormat) ||
    metadata.colorTransfer === "smpte2084" ||
    metadata.colorTransfer === "arib-std-b67";
  const bitDepth = metadata.bitDepth ?? (isHdr ? 10 : 8);
  const is10Bit = bitDepth >= 10;

  const gamut =
    formatColorSpaceLabel(metadata.colorPrimaries) ??
    formatColorSpaceLabel(metadata.colorSpace) ??
    (isHdr ? "BT.2020" : "BT.709");
  const transfer = formatTransferLabel(metadata.colorTransfer);

  let colorBadge: string;
  if (isHdr) {
    colorBadge = `${metadata.hdrFormat ?? "HDR"} · ${bitDepth}-bit`;
  } else if (is10Bit) {
    colorBadge = `SDR · ${bitDepth}-bit`;
  } else {
    colorBadge = `SDR · ${bitDepth}-bit`;
  }

  const detailParts: string[] = [gamut];
  if (isHdr && transfer && !colorBadge.includes(transfer)) {
    detailParts.push(transfer);
  }
  if (metadata.pixelFormat) {
    detailParts.push(metadata.pixelFormat);
  }
  if (metadata.colorRange === "pc" || metadata.colorRange === "full") {
    detailParts.push("Full");
  }

  return {
    resolutionTier,
    orientationLabel,
    codecLabel: formatVideoCodecName(metadata.videoCodec),
    colorBadge,
    colorDetail: detailParts.join(" · "),
    effectiveBitrateKbps: resolveEffectiveBitrateKbps(metadata),
    isHdr,
    is10Bit,
  };
}

function getLowBitrateThresholdKbps(longEdge: number, fps: number): number {
  const fpsFactor = Math.max(0.8, Math.min(1.8, (fps || 30) / 30));
  const base =
    longEdge >= 3840
      ? 12_000
      : longEdge >= 2560
        ? 6_500
        : longEdge >= 1920
          ? 3_500
          : longEdge >= 1280
            ? 1_800
            : 1_000;
  return Math.round(base * fpsFactor);
}

function getHighBitrateThresholdKbps(longEdge: number, fps: number): number {
  const fpsFactor = Math.max(0.8, Math.min(1.8, (fps || 30) / 30));
  const base =
    longEdge >= 3840
      ? 24_000
      : longEdge >= 2560
        ? 14_000
        : longEdge >= 1920
          ? 8_000
          : longEdge >= 1280
            ? 4_000
            : 2_200;
  return Math.round(base * fpsFactor);
}

function canUseHevc(hardware: HardwareCapability | null): boolean {
  if (!hardware) {
    return true;
  }
  return (
    hardware.preferredHevc !== null ||
    hardware.availableEncoders.includes("hevc_videotoolbox") ||
    hardware.availableEncoders.includes("libx265")
  );
}

function hasHevcHardware(hardware: HardwareCapability | null): boolean {
  return hardware?.preferredHevc === "hevc_videotoolbox";
}

function hasAnyHardware(hardware: HardwareCapability | null): boolean {
  return Boolean(hardware && !hardware.usingSoftwareFallback);
}

/**
 * Computes tailored default compression settings and human-readable rationale
 * based on the inspected video's codec, resolution, color space, and bitrate.
 */
export function computeVideoRecommendation(
  metadata: VideoMetadata,
  hardware: HardwareCapability | null,
  currentOptions?: CompressionOptions,
): VideoRecommendation {
  const specs = describeVideoSpecs(metadata);
  const longEdge = Math.max(metadata.width, metadata.height);
  const rawCodec = metadata.videoCodec.trim().toLowerCase();
  const isHighEfficiencySource = HIGH_EFFICIENCY_CODECS.has(rawCodec);
  const hevcSupported = canUseHevc(hardware);
  const hevcHw = hasHevcHardware(hardware);
  const anyHw = hasAnyHardware(hardware);

  const bitrateKbps = specs.effectiveBitrateKbps;
  const lowThreshold = getLowBitrateThresholdKbps(longEdge, metadata.fps);
  const highThreshold = getHighBitrateThresholdKbps(longEdge, metadata.fps);
  const isLowBitrate = bitrateKbps !== null && bitrateKbps < lowThreshold;
  const isHighBitrate = bitrateKbps !== null && bitrateKbps >= highThreshold;
  const hasSubtitlesOrChapters =
    (metadata.subtitleStreamCount ?? 0) > 0 || (metadata.chapterCount ?? 0) > 0;
  const hasMultiAudio =
    (metadata.audioStreamCount ?? (metadata.audioCodec ? 1 : 0)) > 1;

  let preset: CompressionPresetId;
  let codec: VideoCodecChoice;
  let maxWidth: number | null = null;
  let hdrMode: HdrMode = "auto";
  let preferHardware: boolean;
  let targetSizeMb: number | null = currentOptions?.targetSizeMb ?? 25;

  let headline: string;
  const reasons: string[] = [];

  if (specs.isHdr) {
    preset = isLowBitrate ? "target_size" : "balanced";
    codec = hevcSupported ? "hevc" : "h264";
    hdrMode = hevcSupported ? "preserve_hdr" : "tonemap_sdr";
    preferHardware = hevcHw || (!hevcSupported && anyHw);
    if (isLowBitrate) {
      const sourceMb = metadata.fileSizeBytes / (1024 * 1024);
      targetSizeMb = Math.min(4096, Math.max(1, Math.round(sourceMb * 0.7)));
      preferHardware = false;
      headline = "HDR 10-bit 控体积压缩";
      reasons.push(
        `检测到 ${specs.colorBadge}（${specs.colorDetail}），推荐 HEVC Main10 完整保留 HDR 色彩`,
      );
      reasons.push(
        `源片码率偏低（${formatBitrate(bitrateKbps)}），采用软编 + 指定目标体积约 ${targetSizeMb} MB 可避免体积反向增大`,
      );
    } else {
      headline = hevcSupported
        ? "HEVC 10-bit 保留 HDR 均衡压缩"
        : "HDR→SDR 色调映射均衡压缩";
      reasons.push(
        hevcSupported
          ? `检测到 ${specs.colorBadge}（${specs.colorDetail}），推荐 HEVC Main10 原分辨率保留完整高动态范围`
          : `检测到 ${specs.colorBadge}，当前环境仅支持 H.264，建议自动执行 Hable 色调映射转为 BT.709`,
      );
    }
  } else if (isHighEfficiencySource && isLowBitrate) {
    const sourceMb = metadata.fileSizeBytes / (1024 * 1024);
    codec = hevcSupported ? "hevc" : "h264";
    preferHardware = false;
    if (longEdge > 1920) {
      preset = "social";
      maxWidth = 1920;
      headline = "已高压缩源片 · 降分辨率软编减容";
      reasons.push(
        `源片已是高压缩率的 ${specs.codecLabel} 且码率较低（${formatBitrate(bitrateKbps)}），原分辨率直接重压极易变大`,
      );
      reasons.push("推荐缩放至 1080P 并使用 CPU 软编以获得明显体积缩减");
    } else {
      preset = "target_size";
      targetSizeMb = Math.min(4096, Math.max(1, Math.round(sourceMb * 0.65)));
      headline = "低码率高压缩源片 · 目标体积控制";
      reasons.push(
        `源片已是低码率 ${specs.codecLabel}（${formatBitrate(bitrateKbps)}），推荐指定目标体积（约 ${targetSizeMb} MB）+ CPU 软编，防止体积倒挂`,
      );
    }
  } else if (isLowBitrate) {
    const sourceMb = metadata.fileSizeBytes / (1024 * 1024);
    codec = hevcSupported ? "hevc" : "h264";
    preferHardware = false;
    if (sourceMb >= 5) {
      preset = "target_size";
      targetSizeMb = Math.min(4096, Math.max(1, Math.round(sourceMb * 0.65)));
      headline = "低码率源片 · 防膨胀精准控体积";
      reasons.push(
        `源片码率仅 ${formatBitrate(bitrateKbps)}（已做过压缩），常规硬编均衡档容易越压越大`,
      );
      reasons.push(
        `推荐切换 ${codec === "hevc" ? "HEVC" : "H.264"} CPU 软编并设定目标约 ${targetSizeMb} MB，兼顾清晰度与体积缩减`,
      );
    } else {
      preset = "social";
      maxWidth = longEdge > 1920 ? 1920 : null;
      headline = "低码率小视频 · 软编高压缩比";
      reasons.push(
        `源片码率较低（${formatBitrate(bitrateKbps)}），推荐 CPU 软编高压缩比档位，避免硬编体积膨胀`,
      );
    }
  } else if (longEdge >= 2560) {
    preset = "balanced";
    codec = hevcSupported ? "hevc" : "h264";
    maxWidth = null;
    preferHardware = hevcSupported ? hevcHw : anyHw;
    headline = `${specs.resolutionTier} 原画均衡瘦身`;
    reasons.push(
      `检测到 ${specs.resolutionTier} ${specs.orientationLabel} ${specs.codecLabel}（${formatBitrate(bitrateKbps)}），推荐保持原分辨率并采用 ${codec === "hevc" ? "HEVC" : "H.264"} 均衡压缩`,
    );
    if (codec === "hevc") {
      reasons.push(
        hevcHw
          ? "已匹配苹果 VideoToolbox HEVC 硬编，高分辨率下兼顾极速与小体积"
          : "HEVC 在 2K/4K 分辨率下压缩效率显著高于 H.264",
      );
    }
  } else if (isHighBitrate) {
    preset = "balanced";
    codec = hevcHw ? "hevc" : "h264";
    maxWidth = null;
    preferHardware = anyHw;
    headline = `${specs.resolutionTier} 高码率极速均衡压缩`;
    reasons.push(
      `源片码率较高（${formatBitrate(bitrateKbps)}），压缩空间充足，直接采用均衡推荐即可显著瘦身且画质无明显损失`,
    );
  } else {
    preset = "balanced";
    codec = hevcSupported ? "hevc" : "h264";
    maxWidth = null;
    preferHardware = hevcSupported ? hevcHw : false;
    headline = `${specs.resolutionTier} 日常均衡压缩`;
    reasons.push(
      codec === "hevc"
        ? `中等码率 ${specs.resolutionTier} 视频（${formatBitrate(bitrateKbps)}），推荐 HEVC 均衡压缩，比 H.264 硬编更能稳定减小体积`
        : `中等码率 ${specs.resolutionTier} 视频（${formatBitrate(bitrateKbps)}），推荐 CPU 软编均衡档以获得更高压缩率`,
    );
  }

  if (specs.is10Bit && !specs.isHdr && codec === "hevc") {
    reasons.push("检测到 10-bit 色深，HEVC Main10 可减少暗部色带断层");
  }
  if (hasMultiAudio) {
    reasons.push(
      `检测到 ${metadata.audioStreamCount} 条音轨，建议保留全部音轨`,
    );
  }
  if (hasSubtitlesOrChapters) {
    reasons.push("检测到内封字幕/章节，建议开启保留文本字幕与章节");
  }

  // Proactive risk warning based on the user's CURRENTLY selected options.
  let warning: string | null = null;
  if (currentOptions) {
    if (
      currentOptions.preset === "balanced" &&
      currentOptions.codec === "h264" &&
      currentOptions.preferHardware &&
      (isLowBitrate || isHighEfficiencySource)
    ) {
      warning =
        "当前为 H.264 硬编 + 均衡推荐，该源片码率偏低或已是高压缩格式，直接压缩可能反而变大；建议点击上方「一键应用推荐」。";
    } else if (
      specs.isHdr &&
      currentOptions.codec === "h264" &&
      currentOptions.hdrMode === "preserve_hdr"
    ) {
      warning =
        "H.264 仅支持 8-bit 输出，无法保留 HDR；如需保留 HDR 请应用推荐切换为 HEVC / H.265。";
    }
  }

  return {
    headline,
    reasons,
    warning,
    options: {
      preset,
      codec,
      maxWidth,
      hdrMode,
      preferHardware,
      targetSizeMb,
      preserveSubtitlesAndChapters: hasSubtitlesOrChapters
        ? true
        : (currentOptions?.preserveSubtitlesAndChapters ?? true),
      keepAllAudioTracks: hasMultiAudio,
    },
  };
}

export function isRecommendationApplied(
  recommendation: VideoRecommendation,
  current: CompressionOptions,
): boolean {
  const rec = recommendation.options;
  if (
    current.preset !== rec.preset ||
    current.codec !== rec.codec ||
    current.maxWidth !== rec.maxWidth ||
    current.hdrMode !== rec.hdrMode ||
    current.preferHardware !== rec.preferHardware ||
    current.keepAllAudioTracks !== rec.keepAllAudioTracks ||
    current.preserveSubtitlesAndChapters !== rec.preserveSubtitlesAndChapters
  ) {
    return false;
  }
  if (rec.preset === "target_size" && rec.targetSizeMb !== null) {
    return current.targetSizeMb === rec.targetSizeMb;
  }
  return true;
}

export function formatPresetShortLabel(preset: CompressionPresetId): string {
  switch (preset) {
    case "social":
      return "社交分享";
    case "balanced":
      return "均衡推荐";
    case "archive":
      return "高清存档";
    case "target_size":
      return "目标体积";
  }
}

export function formatResolutionCapLabel(maxWidth: number | null): string {
  if (maxWidth === null) return "原分辨率";
  if (maxWidth === 1920) return "≤ 1080P";
  if (maxWidth === 1280) return "≤ 720P";
  if (maxWidth === 854) return "≤ 480P";
  return `≤ ${maxWidth}px`;
}

export function formatHdrModeShortLabel(mode: HdrMode): string {
  switch (mode) {
    case "auto":
      return "色彩智能";
    case "preserve_hdr":
      return "保留 HDR";
    case "tonemap_sdr":
      return "映射 SDR";
  }
}
