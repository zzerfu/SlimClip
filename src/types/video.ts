export type ThemeMode = "system" | "light" | "dark";

export interface AppErrorPayload {
  code: string;
  message: string;
}

export interface SidecarTargetEntry {
  targetTriple: string;
  fileName: string;
  relativePath: string;
  present: boolean;
  executable: boolean;
  sizeBytes: number | null;
  isActiveTarget: boolean;
}

export interface SidecarStatus {
  ready: boolean;
  platform: string;
  arch: string;
  targetTriple: string;
  resolvedPath: string | null;
  targets: SidecarTargetEntry[];
  message: string;
}

export interface VideoMetadata {
  path: string;
  fileName: string;
  fileSizeBytes: number;
  durationSeconds: number;
  durationUs: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  audioStreamCount: number;
  audioChannels: number | null;
  bitrateKbps: number | null;
  pixelFormat?: string | null;
  bitDepth?: number | null;
  colorSpace?: string | null;
  colorPrimaries?: string | null;
  colorTransfer?: string | null;
  colorRange?: string | null;
  hdrFormat?: string | null;
  subtitleStreamCount?: number;
  textSubtitleStreamIndices?: number[];
  bitmapSubtitleStreamCount?: number;
  chapterCount?: number;
  attachmentStreamCount?: number;
  dataStreamCount?: number;
}

export type EncoderKind =
  | "h264_videotoolbox"
  | "hevc_videotoolbox"
  | "h264_nvenc"
  | "h264_qsv"
  | "h264_amf"
  | "libx264"
  | "libx265";

export interface HardwareCapability {
  preferredH264: EncoderKind | null;
  preferredHevc: EncoderKind | null;
  availableEncoders: EncoderKind[];
  disabledEncoders: EncoderKind[];
  usingSoftwareFallback: boolean;
  probeSummary: string;
  supportsHdrTonemap?: boolean;
}

export type CompressionPresetId =
  "social" | "balanced" | "archive" | "target_size";

export type VideoCodecChoice = "h264" | "hevc";

export type HdrMode = "auto" | "preserve_hdr" | "tonemap_sdr";

export interface CompressionOptions {
  preset: CompressionPresetId;
  codec: VideoCodecChoice;
  targetSizeMb: number | null;
  maxWidth: number | null;
  preferHardware: boolean;
  outputDir: string | null;
  stripAudio: boolean;
  keepAllAudioTracks: boolean;
  downmixStereo: boolean;
  hdrMode: HdrMode;
  preserveSubtitlesAndChapters: boolean;
}

export interface CompressionProgressEvent {
  taskId: string;
  percent: number;
  outTimeUs: number;
  totalDurationUs: number;
  speed: string | null;
  fps: number | null;
  bitrate: string | null;
  encoderUsed: EncoderKind;
  usedFallback: boolean;
}

export interface CompressionFallbackEvent {
  taskId: string;
  failedEncoder: EncoderKind;
  fallbackEncoder: EncoderKind;
  reason: string;
  sessionDemoted?: boolean;
}

export interface TaskLifecycleEvent {
  taskId: string;
  status: string;
  message: string | null;
}

export interface EncodingPlanPreview {
  encoder: EncoderKind;
  targetVideoBitrateKbps: number | null;
  audioBitrateKbps: number | null;
  outputWidth: number;
  outputHeight: number;
  estimatedSizeMb: number | null;
  summary: string;
  audioNote: string | null;
  colorNote?: string | null;
  extraTracksNote?: string | null;
  budgetWarning?: string | null;
  blockingError?: string | null;
}

export interface CompressionResult {
  taskId: string;
  inputPath: string;
  outputPath: string;
  inputSizeBytes: number;
  outputSizeBytes: number;
  compressionRatio: number;
  encoderUsed: EncoderKind;
  usedFallback: boolean;
  elapsedMs: number;
}

export type TaskStatus =
  | "probing"
  | "queued"
  | "running"
  | "paused"
  | "completed"
  | "cancelled"
  | "failed";

export interface CompressionTask {
  id: string;
  inputPath: string;
  outputPath: string | null;
  status: TaskStatus;
  progress: number;
  speed: string | null;
  fps: number | null;
  bitrate: string | null;
  encoderUsed: EncoderKind | null;
  usedFallback: boolean;
  fallbackNotice: string | null;
  recoveredFromInterrupt?: boolean;
  metadata: VideoMetadata | null;
  result: CompressionResult | null;
  error: string | null;
  options: CompressionOptions;
}

export interface PresetDescriptor {
  id: CompressionPresetId;
  title: string;
  badge: string;
  description: string;
  defaultMaxWidth: number | null;
}

export const PRESET_DESCRIPTIONS: PresetDescriptor[] = [
  {
    id: "social",
    title: "社交分享（高压缩比）",
    badge: "体积优先",
    description:
      "适合微信、小红书、网页与聊天软件快速分享，自动限制最大分辨率至 1080P 并优先小体积输出。",
    defaultMaxWidth: 1920,
  },
  {
    id: "balanced",
    title: "均衡推荐",
    badge: "日常首选",
    description:
      "在画质清晰度与文件体积之间取得最佳平衡，保留原始分辨率与流畅动态细节。",
    defaultMaxWidth: null,
  },
  {
    id: "archive",
    title: "高清存档",
    badge: "高保真",
    description:
      "面向高码率母版与长期保存，保留高动态与锐度细节，尽可能减少压缩损伤。",
    defaultMaxWidth: null,
  },
  {
    id: "target_size",
    title: "指定目标文件大小",
    badge: "精准体积",
    description:
      "输入期望大小（MB），结合视频时长自动反推目标码率与必要时的分辨率缩放。",
    defaultMaxWidth: null,
  },
];
