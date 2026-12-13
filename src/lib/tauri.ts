import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AppErrorPayload,
  CompressionOptions,
  CompressionResult,
  EncoderKind,
  EncodingPlanPreview,
  HardwareCapability,
  SidecarStatus,
  VideoMetadata,
} from "../types/video";

export const SUPPORTED_VIDEO_EXTENSIONS = [
  "mp4",
  "mov",
  "mkv",
  "avi",
  "webm",
  "m4v",
  "flv",
  "ts",
  "mts",
  "m2ts",
  "wmv",
  "mpg",
  "mpeg",
  "3gp",
] as const;

export function isTauriRuntime(): boolean {
  return isTauri();
}

export function isSupportedVideoPath(filePath: string): boolean {
  const normalized = filePath.trim().toLowerCase();
  const lastDot = normalized.lastIndexOf(".");
  if (lastDot < 0 || lastDot === normalized.length - 1) {
    return false;
  }
  const ext = normalized.slice(lastDot + 1);
  return (SUPPORTED_VIDEO_EXTENSIONS as readonly string[]).includes(ext);
}

export async function getSidecarStatus(): Promise<SidecarStatus> {
  return invoke<SidecarStatus>("get_sidecar_status");
}

export async function allowAssetFile(path: string): Promise<string> {
  return invoke<string>("allow_asset_file", { path });
}

export async function getMediaStreamUrl(path: string): Promise<string | null> {
  return invoke<string | null>("get_media_stream_url", { path });
}

export async function revealInFolder(path: string): Promise<void> {
  await invoke<void>("reveal_in_folder", { path });
}

export async function probeVideo(
  path: string,
  taskId?: string,
): Promise<VideoMetadata> {
  return invoke<VideoMetadata>("probe_video", {
    path,
    taskId: taskId ?? null,
  });
}

export async function cancelProbe(taskId: string): Promise<boolean> {
  return invoke<boolean>("cancel_probe", { taskId });
}

export async function detectHardwareEncoders(
  forceRefresh = false,
): Promise<HardwareCapability> {
  return invoke<HardwareCapability>("detect_hardware_encoders", {
    forceRefresh,
  });
}

export async function previewCompressionPlan(
  metadata: VideoMetadata,
  options: CompressionOptions,
): Promise<EncodingPlanPreview> {
  return invoke<EncodingPlanPreview>("preview_compression_plan", {
    metadata,
    options,
  });
}

export async function startCompression(params: {
  taskId: string;
  inputPath: string;
  metadata: VideoMetadata;
  options: CompressionOptions;
}): Promise<CompressionResult> {
  return invoke<CompressionResult>("start_compression", params);
}

export async function pauseCompression(taskId: string): Promise<void> {
  await invoke<void>("pause_compression", { taskId });
}

export async function resumeCompression(taskId: string): Promise<void> {
  await invoke<void>("resume_compression", { taskId });
}

export async function cancelCompression(taskId: string): Promise<boolean> {
  return invoke<boolean>("cancel_compression", { taskId });
}

export async function checkFilesExist(paths: string[]): Promise<boolean[]> {
  return invoke<boolean[]>("check_files_exist", { paths });
}

export async function getLogFilePath(): Promise<string | null> {
  return invoke<string | null>("get_log_file_path");
}

export async function openLogFolder(): Promise<void> {
  await invoke<void>("open_log_folder");
}

export async function pickVideoFiles(): Promise<string[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  const selected = await open({
    title: "选择要压缩的视频文件",
    multiple: true,
    filters: [
      {
        name: "视频文件",
        extensions: [...SUPPORTED_VIDEO_EXTENSIONS],
      },
    ],
  });

  if (!selected) {
    return [];
  }
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickOutputDirectory(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await open({
    title: "选择压缩文件输出目录",
    directory: true,
    multiple: false,
  });
  return typeof selected === "string" ? selected : null;
}

export function toSafeAssetUrl(path: string): string {
  return convertFileSrc(path);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) {
    return "—";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(2)} ${units[unitIndex]}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (
    seconds === null ||
    seconds === undefined ||
    !Number.isFinite(seconds) ||
    seconds < 0
  ) {
    return "00:00";
  }
  const totalSec = Math.floor(seconds);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatBitrate(kbps: number | null | undefined): string {
  if (kbps === null || kbps === undefined || !Number.isFinite(kbps)) {
    return "未知码率";
  }
  if (kbps >= 1000) {
    return `${(kbps / 1000).toFixed(2)} Mbps`;
  }
  return `${Math.round(kbps)} kbps`;
}

export function formatFps(fps: number | null | undefined): string {
  if (fps === null || fps === undefined || !Number.isFinite(fps)) {
    return "—";
  }
  return Number.isInteger(fps) ? `${fps} 帧/秒` : `${fps.toFixed(2)} 帧/秒`;
}

export function formatAudioSummary(metadata: VideoMetadata): string {
  const tracks = metadata.audioStreamCount ?? (metadata.audioCodec ? 1 : 0);
  if (tracks === 0 && !metadata.audioCodec) {
    return "未探测到音轨";
  }
  const parts: string[] = [];
  if (metadata.audioCodec) {
    parts.push(metadata.audioCodec.toUpperCase());
  }
  if (tracks > 1) {
    parts.push(`${tracks} 音轨`);
  }
  if (metadata.audioChannels) {
    if (metadata.audioChannels === 1) {
      parts.push("单声道");
    } else if (metadata.audioChannels === 2) {
      parts.push("立体声");
    } else {
      parts.push(`${metadata.audioChannels} 声道`);
    }
  }
  return parts.join(" · ");
}

export function formatEncoderLabel(encoder: EncoderKind | null): string {
  switch (encoder) {
    case "h264_videotoolbox":
      return "苹果 VideoToolbox H.264 硬编";
    case "hevc_videotoolbox":
      return "苹果 VideoToolbox HEVC 硬编";
    case "h264_nvenc":
      return "英伟达 NVENC 硬编";
    case "h264_qsv":
      return "英特尔 QSV 硬编";
    case "h264_amf":
      return "AMD AMF 硬编";
    case "libx264":
      return "CPU 软编 H.264";
    case "libx265":
      return "CPU 软编 HEVC";
    default:
      return "待分配编码器";
  }
}

export function formatTauriError(err: unknown): string {
  if (typeof err === "string") {
    return err;
  }
  if (err && typeof err === "object") {
    const payload = err as Partial<AppErrorPayload>;
    if (typeof payload.message === "string") {
      return payload.code
        ? `[${payload.code}] ${payload.message}`
        : payload.message;
    }
    if (err instanceof Error) {
      return err.message;
    }
  }
  return "发生未知错误";
}
