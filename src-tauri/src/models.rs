use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

/// Status of a single target-triple FFmpeg sidecar binary.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarTargetEntry {
    pub target_triple: String,
    pub file_name: String,
    pub relative_path: String,
    pub present: bool,
    pub executable: bool,
    pub size_bytes: Option<u64>,
    pub is_active_target: bool,
}

/// Overall sidecar readiness status exposed to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatus {
    pub ready: bool,
    pub platform: String,
    pub arch: String,
    pub target_triple: String,
    pub resolved_path: Option<String>,
    pub targets: Vec<SidecarTargetEntry>,
    pub message: String,
}

/// Video metadata extracted via `ffmpeg -i <input>` stderr parsing (no `ffprobe` bundled).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoMetadata {
    pub path: String,
    pub file_name: String,
    pub file_size_bytes: u64,
    pub duration_seconds: f64,
    pub duration_us: u64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_codec: String,
    pub audio_codec: Option<String>,
    #[serde(default)]
    pub audio_stream_count: u32,
    #[serde(default)]
    pub audio_channels: Option<u32>,
    pub bitrate_kbps: Option<u32>,
    #[serde(default)]
    pub pixel_format: Option<String>,
    #[serde(default)]
    pub bit_depth: Option<u8>,
    #[serde(default)]
    pub color_space: Option<String>,
    #[serde(default)]
    pub color_primaries: Option<String>,
    #[serde(default)]
    pub color_transfer: Option<String>,
    #[serde(default)]
    pub color_range: Option<String>,
    #[serde(default)]
    pub hdr_format: Option<String>,
    #[serde(default)]
    pub subtitle_stream_count: u32,
    #[serde(default)]
    pub text_subtitle_stream_indices: Vec<u32>,
    #[serde(default)]
    pub bitmap_subtitle_stream_count: u32,
    #[serde(default)]
    pub chapter_count: u32,
    #[serde(default)]
    pub attachment_stream_count: u32,
    #[serde(default)]
    pub data_stream_count: u32,
}

/// Cross-platform hardware/software video encoder identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EncoderKind {
    H264Videotoolbox,
    HevcVideotoolbox,
    H264Nvenc,
    H264Qsv,
    H264Amf,
    Libx264,
    Libx265,
}

/// Hardware encoder probe summary for the current machine.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareCapability {
    pub preferred_h264: Option<EncoderKind>,
    pub preferred_hevc: Option<EncoderKind>,
    pub available_encoders: Vec<EncoderKind>,
    #[serde(default)]
    pub disabled_encoders: Vec<EncoderKind>,
    pub using_software_fallback: bool,
    pub probe_summary: String,
    #[serde(default = "default_true")]
    pub supports_hdr_tonemap: bool,
}

/// Built-in compression presets exposed to the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompressionPresetId {
    Social,
    Balanced,
    Archive,
    TargetSize,
}

/// Desired output video codec family.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VideoCodecChoice {
    H264,
    Hevc,
}

/// Policy for HDR / 10-bit video color handling during transcoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HdrMode {
    #[default]
    Auto,
    PreserveHdr,
    TonemapSdr,
}

/// Compression configuration passed when enqueueing or running a task.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressionOptions {
    pub preset: CompressionPresetId,
    pub codec: VideoCodecChoice,
    pub target_size_mb: Option<f64>,
    pub max_width: Option<u32>,
    pub prefer_hardware: bool,
    pub output_dir: Option<String>,
    pub strip_audio: bool,
    #[serde(default)]
    pub keep_all_audio_tracks: bool,
    #[serde(default = "default_true")]
    pub downmix_stereo: bool,
    #[serde(default)]
    pub hdr_mode: HdrMode,
    #[serde(default = "default_true")]
    pub preserve_subtitles_and_chapters: bool,
}

/// Real-time progress payload emitted from `-progress pipe:1 -nostats`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressionProgressEvent {
    pub task_id: String,
    pub percent: f64,
    pub out_time_us: u64,
    pub total_duration_us: u64,
    pub speed: Option<String>,
    pub fps: Option<f64>,
    pub bitrate: Option<String>,
    pub encoder_used: EncoderKind,
    pub used_fallback: bool,
}

/// Notification emitted when hardware encoding fails and falls back seamlessly to CPU software encoding.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressionFallbackEvent {
    pub task_id: String,
    pub failed_encoder: EncoderKind,
    pub fallback_encoder: EncoderKind,
    pub reason: String,
    #[serde(default)]
    pub session_demoted: bool,
}

/// Lifecycle status change notification emitted by the backend task manager.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLifecycleEvent {
    pub task_id: String,
    pub status: String,
    pub message: Option<String>,
}

/// Preview of computed encoding plan (used by UI for TargetSize bitrate/resolution feedback).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodingPlanPreview {
    pub encoder: EncoderKind,
    pub target_video_bitrate_kbps: Option<u32>,
    pub audio_bitrate_kbps: Option<u32>,
    pub output_width: u32,
    pub output_height: u32,
    pub estimated_size_mb: Option<f64>,
    pub summary: String,
    pub audio_note: Option<String>,
    #[serde(default)]
    pub color_note: Option<String>,
    #[serde(default)]
    pub extra_tracks_note: Option<String>,
    #[serde(default)]
    pub budget_warning: Option<String>,
    #[serde(default)]
    pub blocking_error: Option<String>,
}

/// Final summary returned when a compression task completes.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressionResult {
    pub task_id: String,
    pub input_path: String,
    pub output_path: String,
    pub input_size_bytes: u64,
    pub output_size_bytes: u64,
    pub compression_ratio: f64,
    pub encoder_used: EncoderKind,
    pub used_fallback: bool,
    pub elapsed_ms: u64,
}
