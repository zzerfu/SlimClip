use std::path::{Path, PathBuf};

use crate::error::AppError;
use crate::hardware::encoder_ffmpeg_name;
use crate::models::{
    CompressionOptions, CompressionPresetId, EncoderKind, EncodingPlanPreview, HdrMode,
    VideoMetadata,
};

/// Complete FFmpeg argument plan computed for a specific video and encoder.
#[derive(Debug, Clone)]
pub struct EncodingPlan {
    pub encoder: EncoderKind,
    pub pre_input_args: Vec<String>,
    pub post_input_args: Vec<String>,
    pub target_video_bitrate_kbps: Option<u32>,
    pub audio_bitrate_kbps: Option<u32>,
    pub output_width: u32,
    pub output_height: u32,
    pub estimated_size_mb: Option<f64>,
    pub summary: String,
    pub audio_note: Option<String>,
    pub color_note: Option<String>,
    pub extra_tracks_note: Option<String>,
    pub budget_warning: Option<String>,
    pub blocking_error: Option<String>,
}

impl EncodingPlan {
    /// Converts this plan into a frontend-safe preview DTO.
    pub fn to_preview(&self) -> EncodingPlanPreview {
        EncodingPlanPreview {
            encoder: self.encoder,
            target_video_bitrate_kbps: self.target_video_bitrate_kbps,
            audio_bitrate_kbps: self.audio_bitrate_kbps,
            output_width: self.output_width,
            output_height: self.output_height,
            estimated_size_mb: self.estimated_size_mb,
            summary: self.summary.clone(),
            audio_note: self.audio_note.clone(),
            color_note: self.color_note.clone(),
            extra_tracks_note: self.extra_tracks_note.clone(),
            budget_warning: self.budget_warning.clone(),
            blocking_error: self.blocking_error.clone(),
        }
    }
}

const MIN_TARGET_VIDEO_KBPS: u32 = 150;
const MAX_TARGET_VIDEO_KBPS: u32 = 50_000;
const MIN_AUDIO_PER_TRACK_KBPS: u32 = 32;

fn round_even(value: u32) -> u32 {
    (value / 2 * 2).max(2)
}

fn compute_output_dimensions(
    source_width: u32,
    source_height: u32,
    max_long_edge: Option<u32>,
) -> (u32, u32) {
    let safe_src_w = source_width.max(2);
    let safe_src_h = source_height.max(2);
    let long_edge = safe_src_w.max(safe_src_h);

    if let Some(cap) = max_long_edge.map(|c| c.max(2)).filter(|&c| c < long_edge) {
        let capped_long = round_even(cap);
        if safe_src_w >= safe_src_h {
            let scaled_h =
                ((safe_src_h as f64) * (capped_long as f64 / safe_src_w as f64)).round() as u32;
            (capped_long, round_even(scaled_h))
        } else {
            let scaled_w =
                ((safe_src_w as f64) * (capped_long as f64 / safe_src_h as f64)).round() as u32;
            (round_even(scaled_w), capped_long)
        }
    } else {
        (round_even(safe_src_w), round_even(safe_src_h))
    }
}

fn combine_max_long_edge(a: Option<u32>, b: Option<u32>) -> Option<u32> {
    match (a, b) {
        (Some(x), Some(y)) => Some(x.min(y)),
        (Some(x), None) | (None, Some(x)) => Some(x),
        (None, None) => None,
    }
}

fn push_hevc_tag_if_needed(args: &mut Vec<String>, encoder: EncoderKind) {
    if matches!(
        encoder,
        EncoderKind::Libx265 | EncoderKind::HevcVideotoolbox
    ) {
        args.push(String::from("-tag:v"));
        args.push(String::from("hvc1"));
    }
}

fn push_quality_preset_args(
    args: &mut Vec<String>,
    preset: CompressionPresetId,
    encoder: EncoderKind,
) {
    match (preset, encoder) {
        (CompressionPresetId::Social, EncoderKind::Libx264) => {
            args.extend(["-preset", "medium", "-crf", "28"].map(String::from));
        }
        (CompressionPresetId::Social, EncoderKind::Libx265) => {
            args.extend(["-preset", "medium", "-crf", "30"].map(String::from));
        }
        (
            CompressionPresetId::Social,
            EncoderKind::H264Videotoolbox | EncoderKind::HevcVideotoolbox,
        ) => {
            args.extend(["-q:v", "52"].map(String::from));
        }
        (CompressionPresetId::Social, EncoderKind::H264Nvenc) => {
            args.extend(
                ["-preset", "p4", "-rc", "vbr", "-cq", "31", "-b:v", "0"].map(String::from),
            );
        }
        (CompressionPresetId::Social, EncoderKind::H264Qsv) => {
            args.extend(["-global_quality", "30"].map(String::from));
        }
        (CompressionPresetId::Social, EncoderKind::H264Amf) => {
            args.extend(["-rc", "cqp", "-qp_i", "30", "-qp_p", "30"].map(String::from));
        }

        (CompressionPresetId::Balanced, EncoderKind::Libx264) => {
            args.extend(["-preset", "medium", "-crf", "23"].map(String::from));
        }
        (CompressionPresetId::Balanced, EncoderKind::Libx265) => {
            args.extend(["-preset", "medium", "-crf", "25"].map(String::from));
        }
        (
            CompressionPresetId::Balanced,
            EncoderKind::H264Videotoolbox | EncoderKind::HevcVideotoolbox,
        ) => {
            args.extend(["-q:v", "65"].map(String::from));
        }
        (CompressionPresetId::Balanced, EncoderKind::H264Nvenc) => {
            args.extend(
                ["-preset", "p4", "-rc", "vbr", "-cq", "25", "-b:v", "0"].map(String::from),
            );
        }
        (CompressionPresetId::Balanced, EncoderKind::H264Qsv) => {
            args.extend(["-global_quality", "24"].map(String::from));
        }
        (CompressionPresetId::Balanced, EncoderKind::H264Amf) => {
            args.extend(["-rc", "cqp", "-qp_i", "24", "-qp_p", "24"].map(String::from));
        }

        (CompressionPresetId::Archive, EncoderKind::Libx264) => {
            args.extend(["-preset", "slow", "-crf", "18"].map(String::from));
        }
        (CompressionPresetId::Archive, EncoderKind::Libx265) => {
            args.extend(["-preset", "slow", "-crf", "20"].map(String::from));
        }
        (
            CompressionPresetId::Archive,
            EncoderKind::H264Videotoolbox | EncoderKind::HevcVideotoolbox,
        ) => {
            args.extend(["-q:v", "78"].map(String::from));
        }
        (CompressionPresetId::Archive, EncoderKind::H264Nvenc) => {
            args.extend(
                ["-preset", "p5", "-rc", "vbr", "-cq", "19", "-b:v", "0"].map(String::from),
            );
        }
        (CompressionPresetId::Archive, EncoderKind::H264Qsv) => {
            args.extend(["-global_quality", "18"].map(String::from));
        }
        (CompressionPresetId::Archive, EncoderKind::H264Amf) => {
            args.extend(["-rc", "cqp", "-qp_i", "18", "-qp_p", "18"].map(String::from));
        }

        (CompressionPresetId::TargetSize, _) => {}
    }

    push_hevc_tag_if_needed(args, encoder);
}

fn push_target_bitrate_args(args: &mut Vec<String>, encoder: EncoderKind, video_kbps: u32) {
    match encoder {
        EncoderKind::Libx264 | EncoderKind::Libx265 => {
            args.extend(["-preset", "medium"].map(String::from));
        }
        EncoderKind::H264Nvenc => {
            args.extend(["-preset", "p4"].map(String::from));
        }
        _ => {}
    }

    let maxrate_kbps = ((video_kbps as f64) * 1.45).round() as u32;
    let bufsize_kbps = video_kbps.saturating_mul(2);

    args.push(String::from("-b:v"));
    args.push(format!("{video_kbps}k"));
    args.push(String::from("-maxrate"));
    args.push(format!("{maxrate_kbps}k"));
    args.push(String::from("-bufsize"));
    args.push(format!("{bufsize_kbps}k"));

    push_hevc_tag_if_needed(args, encoder);
}

fn build_audio_note(
    options: &CompressionOptions,
    known_tracks: u32,
    channels: Option<u32>,
    reduced_audio_note: Option<String>,
) -> Option<String> {
    if options.strip_audio {
        return Some(String::from(
            "已勾选移除音轨（-an），输出视频将不含任何声音",
        ));
    }

    let mut notes = Vec::new();
    if known_tracks == 0 {
        notes.push(String::from(
            "未探测到音轨；转码仍保留安全可选映射 (-map 0:a:0?) 防止漏解析误静音",
        ));
    } else if known_tracks > 1 {
        if options.keep_all_audio_tracks {
            notes.push(format!("检测到 {known_tracks} 条音轨，将全部保留转码"));
        } else {
            notes.push(format!(
                "检测到 {known_tracks} 条音轨，当前仅保留首条主音轨（可在右侧开启保留全部音轨）"
            ));
        }
    }

    if let Some(ch) = channels {
        if ch > 2 && options.downmix_stereo {
            notes.push(format!("检测到 {ch} 声道音频，将下混为立体声 (-ac 2)"));
        }
    }

    if let Some(note) = reduced_audio_note {
        notes.push(note);
    }

    if notes.is_empty() {
        None
    } else {
        Some(notes.join("；"))
    }
}

fn build_extra_tracks_note(
    metadata: &VideoMetadata,
    options: &CompressionOptions,
) -> Option<String> {
    let text_subs = metadata.text_subtitle_stream_indices.len();
    let bitmap_subs = metadata.bitmap_subtitle_stream_count;
    let total_subs = metadata
        .subtitle_stream_count
        .max(text_subs as u32 + bitmap_subs);
    let chapters = metadata.chapter_count;
    let attachments = metadata.attachment_stream_count;
    let data_tracks = metadata.data_stream_count;

    if total_subs == 0 && chapters == 0 && attachments == 0 && data_tracks == 0 {
        return None;
    }

    let mut kept = Vec::new();
    let mut dropped = Vec::new();

    if options.preserve_subtitles_and_chapters {
        if text_subs > 0 {
            kept.push(format!("保留 {text_subs} 条文本字幕 (mov_text)"));
        }
        if chapters > 0 {
            kept.push(format!("保留 {chapters} 个章节"));
        }
        if bitmap_subs > 0 {
            dropped.push(format!(
                "跳过 {bitmap_subs} 条图形字幕 (PGS/DVD 不兼容 MP4)"
            ));
        }
    } else {
        if total_subs > 0 {
            dropped.push(format!("按当前设置未保留 {total_subs} 条字幕"));
        }
        if chapters > 0 {
            dropped.push(format!("按当前设置未保留 {chapters} 个章节"));
        }
    }

    if attachments > 0 {
        dropped.push(format!(
            "MP4 不支持内封 {attachments} 个字体附件，输出将不包含"
        ));
    }
    if data_tracks > 0 {
        dropped.push(format!("MP4 封装忽略 {data_tracks} 条附加数据轨"));
    }

    let mut parts = Vec::new();
    if !kept.is_empty() {
        parts.push(kept.join(" · "));
    }
    if !dropped.is_empty() {
        parts.push(dropped.join("；"));
    }
    (!parts.is_empty()).then(|| parts.join("；"))
}

struct ColorPlan {
    vf_tonemap: Option<String>,
    profile: Option<&'static str>,
    pix_fmt: &'static str,
    color_primaries: Option<String>,
    color_trc: Option<String>,
    colorspace: Option<String>,
    color_note: Option<String>,
    blocking_error: Option<String>,
}

fn zscale_input_transfer(raw: Option<&str>) -> &'static str {
    match raw {
        Some("arib-std-b67") => "arib-std-b67",
        Some("bt709") => "bt709",
        _ => "smpte2084",
    }
}

fn zscale_input_primaries(raw: Option<&str>) -> &'static str {
    match raw {
        Some("bt709") => "bt709",
        Some("smpte432") => "smpte432",
        _ => "bt2020",
    }
}

fn zscale_input_matrix(raw: Option<&str>) -> &'static str {
    match raw {
        Some("bt2020c") => "bt2020c",
        Some("bt709") => "bt709",
        _ => "bt2020nc",
    }
}

fn zscale_input_range(raw: Option<&str>) -> &'static str {
    match raw {
        Some("pc" | "full") => "full",
        _ => "limited",
    }
}

fn build_color_plan(
    metadata: &VideoMetadata,
    options: &CompressionOptions,
    encoder: EncoderKind,
    supports_hdr_tonemap: bool,
) -> ColorPlan {
    let is_hdr = metadata.hdr_format.is_some()
        || matches!(
            metadata.color_transfer.as_deref(),
            Some("smpte2084" | "arib-std-b67")
        );
    let is_10bit = metadata.bit_depth.is_some_and(|b| b >= 10);
    let encoder_supports_10bit = matches!(
        encoder,
        EncoderKind::HevcVideotoolbox | EncoderKind::Libx265
    );
    let ten_bit_pix_fmt = if matches!(encoder, EncoderKind::HevcVideotoolbox) {
        "p010le"
    } else {
        "yuv420p10le"
    };

    if is_hdr {
        let should_preserve_hdr = encoder_supports_10bit
            && (options.hdr_mode == HdrMode::PreserveHdr
                || (options.hdr_mode == HdrMode::Auto
                    && options.preset != CompressionPresetId::Social));

        if should_preserve_hdr {
            let hdr_label = metadata.hdr_format.as_deref().unwrap_or("HDR");
            let primaries = metadata
                .color_primaries
                .clone()
                .unwrap_or_else(|| String::from("bt2020"));
            let trc = metadata
                .color_transfer
                .clone()
                .unwrap_or_else(|| String::from("smpte2084"));
            let space = metadata
                .color_space
                .clone()
                .unwrap_or_else(|| String::from("bt2020nc"));

            return ColorPlan {
                vf_tonemap: None,
                profile: Some("main10"),
                pix_fmt: ten_bit_pix_fmt,
                color_primaries: Some(primaries),
                color_trc: Some(trc),
                colorspace: Some(space),
                color_note: Some(format!(
                    "检测到 {hdr_label}（10-bit）：将通过 HEVC Main10 ({ten_bit_pix_fmt}) 完整保留 HDR 10-bit 与 BT.2020 色彩标签"
                )),
                blocking_error: None,
            };
        }

        let reason_hint = if !encoder_supports_10bit && options.hdr_mode == HdrMode::PreserveHdr {
            "当前选择了 H.264 编码器（仅支持 8-bit）；如希望完整保留 HDR，请切换右侧为 HEVC / H.265，已自动执行 HDR→SDR 色调映射"
        } else if !encoder_supports_10bit {
            "当前 H.264 输出仅支持 8-bit SDR，已自动启用 Hable 色调映射转为标准 BT.709 色彩"
        } else if options.hdr_mode == HdrMode::TonemapSdr {
            "已按设置执行 HDR→SDR Hable 色调映射并输出 8-bit BT.709"
        } else {
            "社交分享预设优先广谱兼容，已自动执行 HDR→SDR 色调映射（如需保留原片 HDR 可将色彩选项设为「保留 HDR」）"
        };

        if supports_hdr_tonemap {
            let in_trc = zscale_input_transfer(metadata.color_transfer.as_deref());
            let in_primaries = zscale_input_primaries(metadata.color_primaries.as_deref());
            let in_space = zscale_input_matrix(metadata.color_space.as_deref());
            let in_range = zscale_input_range(metadata.color_range.as_deref());

            return ColorPlan {
                vf_tonemap: Some(format!(
                    "zscale=tin={in_trc}:min={in_space}:pin={in_primaries}:rin={in_range}:t=linear:npl=100:p=bt709:m=gbr:r=full,format=gbrpf32le,tonemap=tonemap=hable:desat=0,zscale=tin=linear:min=gbr:pin=bt709:rin=full:t=bt709:m=bt709:p=bt709:r=limited,format=yuv420p"
                )),
                profile: None,
                pix_fmt: "yuv420p",
                color_primaries: Some(String::from("bt709")),
                color_trc: Some(String::from("bt709")),
                colorspace: Some(String::from("bt709")),
                color_note: Some(String::from(reason_hint)),
                blocking_error: None,
            };
        }

        let block_msg = String::from(
            "当前 FFmpeg 缺少 zscale/tonemap 滤镜，无法安全将 HDR 视频映射为 8-bit SDR（已阻止转码，避免生成错误标记的 8-bit HDR 文件）。请改选 HEVC / H.265 并使用「保留 HDR」，或更换包含 libzimg 的 FFmpeg 二进制。",
        );
        return ColorPlan {
            vf_tonemap: None,
            profile: None,
            pix_fmt: "yuv420p",
            color_primaries: None,
            color_trc: None,
            colorspace: None,
            color_note: Some(block_msg.clone()),
            blocking_error: Some(block_msg),
        };
    }

    if is_10bit {
        let preserve_10bit = encoder_supports_10bit
            && options.hdr_mode != HdrMode::TonemapSdr
            && options.preset != CompressionPresetId::Social;
        if preserve_10bit {
            return ColorPlan {
                vf_tonemap: None,
                profile: Some("main10"),
                pix_fmt: ten_bit_pix_fmt,
                color_primaries: metadata.color_primaries.clone(),
                color_trc: metadata.color_transfer.clone(),
                colorspace: metadata.color_space.clone(),
                color_note: Some(format!(
                    "检测到 10-bit 源片：将通过 HEVC Main10 ({ten_bit_pix_fmt}) 保留 10-bit 色深减少色带断层"
                )),
                blocking_error: None,
            };
        }

        return ColorPlan {
            vf_tonemap: None,
            profile: None,
            pix_fmt: "yuv420p",
            color_primaries: metadata.color_primaries.clone(),
            color_trc: metadata.color_transfer.clone(),
            colorspace: metadata.color_space.clone(),
            color_note: Some(String::from(
                "检测到 10-bit 源片，当前输出格式将统一转换为广谱兼容的 8-bit yuv420p",
            )),
            blocking_error: None,
        };
    }

    ColorPlan {
        vf_tonemap: None,
        profile: None,
        pix_fmt: "yuv420p",
        color_primaries: metadata.color_primaries.clone(),
        color_trc: metadata.color_transfer.clone(),
        colorspace: metadata.color_space.clone(),
        color_note: None,
        blocking_error: None,
    }
}

/// Builds a full FFmpeg argument plan for the given video metadata, compression options, and encoder.
pub fn build_encoding_plan(
    metadata: &VideoMetadata,
    options: &CompressionOptions,
    encoder: EncoderKind,
    supports_hdr_tonemap: bool,
) -> EncodingPlan {
    let known_tracks = metadata
        .audio_stream_count
        .max(u32::from(metadata.audio_codec.is_some()));
    let has_known_audio = known_tracks > 0 && !options.strip_audio;
    let budgeted_tracks = if options.strip_audio || known_tracks == 0 {
        0
    } else if options.keep_all_audio_tracks {
        known_tracks
    } else {
        1
    };

    let pre_input_args = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-progress",
        "pipe:1",
        "-nostats",
        "-y",
    ]
    .into_iter()
    .map(String::from)
    .collect();

    let mut post_input_args = vec![String::from("-map"), String::from("0:v:0")];

    let (
        target_video_bitrate_kbps,
        audio_encode_kbps,
        effective_max_edge,
        estimated_size_mb,
        capped_reason,
        reduced_audio_note,
        budget_warning,
    ) = match options.preset {
        CompressionPresetId::TargetSize => {
            let target_mb = options.target_size_mb.unwrap_or(25.0).max(0.5);
            let duration_s = metadata.duration_seconds.max(0.5);
            let total_kbps = (target_mb * 1024.0 * 1024.0 * 8.0 / 1000.0 * 0.96) / duration_s;

            let desired_per_track: u32 = if total_kbps < 450.0 {
                64
            } else if total_kbps < 1200.0 {
                96
            } else {
                128
            };

            let (per_track_kbps, reduced_audio_note) = if budgeted_tracks == 0 {
                (0u32, None)
            } else if budgeted_tracks == 1 {
                let max_audio_budget = (total_kbps - MIN_TARGET_VIDEO_KBPS as f64).max(0.0);
                let cap = (max_audio_budget.floor() as u32).max(MIN_AUDIO_PER_TRACK_KBPS);
                (desired_per_track.min(cap), None)
            } else {
                let max_audio_budget = (total_kbps - MIN_TARGET_VIDEO_KBPS as f64).max(0.0);
                let target_audio_budget = max_audio_budget.min(total_kbps * 0.40);
                let cap = ((target_audio_budget / budgeted_tracks as f64).floor() as u32)
                    .max(MIN_AUDIO_PER_TRACK_KBPS);
                let chosen = desired_per_track.min(cap);
                let note = (chosen < desired_per_track).then(|| {
                    format!("多音轨场景下已自动将每轨音频码率下调至 {chosen} kbps 以控制总文件体积")
                });
                (chosen, note)
            };

            let total_audio_kbps = per_track_kbps.saturating_mul(budgeted_tracks);
            let raw_video_kbps = (total_kbps - total_audio_kbps as f64)
                .max(MIN_TARGET_VIDEO_KBPS as f64)
                .round() as u32;

            let source_total_kbps = metadata.bitrate_kbps.filter(|&b| b > 0).or_else(|| {
                if metadata.duration_seconds > 0.0 && metadata.file_size_bytes > 0 {
                    let est = ((metadata.file_size_bytes as f64 * 8.0)
                        / metadata.duration_seconds
                        / 1000.0)
                        .round();
                    if est.is_finite() && est > 0.0 {
                        Some(est as u32)
                    } else {
                        None
                    }
                } else {
                    None
                }
            });
            let source_video_cap = source_total_kbps.map(|src| {
                src.saturating_sub(total_audio_kbps)
                    .max(MIN_TARGET_VIDEO_KBPS)
            });
            let upper_bound = source_video_cap
                .map(|c| c.min(MAX_TARGET_VIDEO_KBPS))
                .unwrap_or(MAX_TARGET_VIDEO_KBPS);
            let capped_reason = if raw_video_kbps > upper_bound {
                if source_video_cap.is_some_and(|c| c <= MAX_TARGET_VIDEO_KBPS) {
                    Some("已按源码率上限封顶，防止体积膨胀")
                } else {
                    Some("已按安全码率上限封顶，防止体积膨胀")
                }
            } else {
                None
            };
            let video_kbps = raw_video_kbps.min(upper_bound);

            let auto_cap = if video_kbps < 650 {
                Some(854)
            } else if video_kbps < 1600 {
                Some(1280)
            } else if video_kbps < 4000 {
                Some(1920)
            } else {
                None
            };

            let combined_cap = combine_max_long_edge(auto_cap, options.max_width);
            let encode_kbps = if options.strip_audio {
                None
            } else {
                Some(if per_track_kbps > 0 {
                    per_track_kbps
                } else {
                    96
                })
            };
            let estimated = ((video_kbps + total_audio_kbps) as f64 / 0.96 * 1000.0 / 8.0
                * duration_s)
                / (1024.0 * 1024.0);

            let budget_warning = if (video_kbps + total_audio_kbps) as f64 > total_kbps * 1.02
                && budgeted_tracks > 0
            {
                Some(format!(
                    "目标体积过小：{} 条音轨（保底 {} kbps/轨）叠加视频保底 {} kbps 后，预估约 {:.1} MB 仍可能超出目标 {:.0} MB；建议调大目标体积、关闭「保留全部音轨」或勾选「移除音轨」",
                    budgeted_tracks, per_track_kbps, MIN_TARGET_VIDEO_KBPS, estimated, target_mb
                ))
            } else {
                None
            };

            (
                Some(video_kbps),
                encode_kbps,
                combined_cap,
                Some(estimated),
                capped_reason,
                reduced_audio_note,
                budget_warning,
            )
        }
        CompressionPresetId::Social => {
            let cap = combine_max_long_edge(Some(1920), options.max_width);
            (
                None,
                (!options.strip_audio).then_some(96),
                cap,
                None,
                None,
                None,
                None,
            )
        }
        CompressionPresetId::Balanced => (
            None,
            (!options.strip_audio).then_some(128),
            options.max_width,
            None,
            None,
            None,
            None,
        ),
        CompressionPresetId::Archive => (
            None,
            (!options.strip_audio).then_some(192),
            options.max_width,
            None,
            None,
            None,
            None,
        ),
    };

    let (output_width, output_height) =
        compute_output_dimensions(metadata.width, metadata.height, effective_max_edge);
    let source_long_edge = metadata.width.max(metadata.height);
    let downscale_requested = effective_max_edge.is_some_and(|cap| cap < source_long_edge);
    let color_plan = build_color_plan(metadata, options, encoder, supports_hdr_tonemap);

    let mut vf_filters = Vec::new();
    if downscale_requested && (output_width < metadata.width || output_height < metadata.height) {
        let scale_expr = if metadata.width >= metadata.height {
            format!("scale={output_width}:-2:flags=lanczos")
        } else {
            format!("scale=-2:{output_height}:flags=lanczos")
        };
        vf_filters.push(scale_expr);
    } else if metadata.width % 2 != 0 || metadata.height % 2 != 0 {
        vf_filters.push(String::from("scale=trunc(iw/2)*2:trunc(ih/2)*2"));
    }

    if let Some(ref tonemap_chain) = color_plan.vf_tonemap {
        vf_filters.push(tonemap_chain.clone());
    }

    if !vf_filters.is_empty() {
        post_input_args.push(String::from("-vf"));
        post_input_args.push(vf_filters.join(","));
    }

    post_input_args.push(String::from("-c:v"));
    post_input_args.push(String::from(encoder_ffmpeg_name(encoder)));
    if let Some(profile) = color_plan.profile {
        post_input_args.extend([String::from("-profile:v"), String::from(profile)]);
    }
    post_input_args.push(String::from("-pix_fmt"));
    post_input_args.push(String::from(color_plan.pix_fmt));
    if let Some(ref primaries) = color_plan.color_primaries {
        post_input_args.extend([String::from("-color_primaries"), primaries.clone()]);
    }
    if let Some(ref trc) = color_plan.color_trc {
        post_input_args.extend([String::from("-color_trc"), trc.clone()]);
    }
    if let Some(ref space) = color_plan.colorspace {
        post_input_args.extend([String::from("-colorspace"), space.clone()]);
    }

    if let Some(video_kbps) = target_video_bitrate_kbps {
        push_target_bitrate_args(&mut post_input_args, encoder, video_kbps);
    } else {
        push_quality_preset_args(&mut post_input_args, options.preset, encoder);
    }

    if let Some(audio_kbps) = audio_encode_kbps {
        let map_spec = if options.keep_all_audio_tracks {
            "0:a?"
        } else {
            "0:a:0?"
        };
        post_input_args.extend([
            String::from("-map"),
            String::from(map_spec),
            String::from("-c:a"),
            String::from("aac"),
            String::from("-b:a"),
            format!("{audio_kbps}k"),
        ]);
        if options.downmix_stereo {
            post_input_args.extend([String::from("-ac"), String::from("2")]);
        }
    } else {
        post_input_args.push(String::from("-an"));
    }

    if options.preserve_subtitles_and_chapters {
        post_input_args.extend([String::from("-map_chapters"), String::from("0")]);
        if !metadata.text_subtitle_stream_indices.is_empty() {
            for &sub_idx in &metadata.text_subtitle_stream_indices {
                post_input_args.extend([String::from("-map"), format!("0:s:{sub_idx}?")]);
            }
            post_input_args.extend([String::from("-c:s"), String::from("mov_text")]);
        }
    } else {
        post_input_args.extend([String::from("-map_chapters"), String::from("-1")]);
    }

    post_input_args.extend([String::from("-movflags"), String::from("+faststart")]);

    let reported_audio_kbps = if has_known_audio {
        audio_encode_kbps
    } else {
        None
    };

    let summary = match target_video_bitrate_kbps {
        Some(kbps) => format!(
            "目标体积反推：{}x{} · 视频码率 {} kbps{} · 编码器 {}{}",
            output_width,
            output_height,
            kbps,
            reported_audio_kbps
                .map(|a| format!(" · 音频 {a} kbps"))
                .unwrap_or_else(|| {
                    if options.strip_audio {
                        String::from(" · 静音")
                    } else {
                        String::from(" · 无探测音轨(可选保留)")
                    }
                }),
            encoder_ffmpeg_name(encoder),
            capped_reason
                .map(|note| format!(" · {note}"))
                .unwrap_or_default(),
        ),
        None => format!(
            "输出规格：{}x{} · 编码器 {}{}",
            output_width,
            output_height,
            encoder_ffmpeg_name(encoder),
            reported_audio_kbps
                .map(|a| format!(" · AAC {a} kbps"))
                .unwrap_or_else(|| {
                    if options.strip_audio {
                        String::from(" · 已移除音频")
                    } else {
                        String::from(" · 音频可选直通/转码")
                    }
                }),
        ),
    };

    let audio_note = build_audio_note(
        options,
        known_tracks,
        metadata.audio_channels,
        reduced_audio_note,
    );
    let extra_tracks_note = build_extra_tracks_note(metadata, options);

    EncodingPlan {
        encoder,
        pre_input_args,
        post_input_args,
        target_video_bitrate_kbps,
        audio_bitrate_kbps: reported_audio_kbps,
        output_width,
        output_height,
        estimated_size_mb,
        summary,
        audio_note,
        color_note: color_plan.color_note,
        extra_tracks_note,
        budget_warning,
        blocking_error: color_plan.blocking_error,
    }
}

/// Resolves a unique non-colliding `*_compressed[_N].mp4` output path inside `target_dir`.
pub fn resolve_non_colliding_output_path(input_path: &Path, target_dir: &Path) -> PathBuf {
    let stem = input_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| String::from("video"));

    let mut final_output = target_dir.join(format!("{stem}_compressed.mp4"));
    let mut suffix = 2u32;
    while final_output.exists() || final_output == input_path {
        final_output = target_dir.join(format!("{stem}_compressed_{suffix}.mp4"));
        suffix = suffix.saturating_add(1);
    }
    final_output
}

/// Computes non-colliding final output path and an ASCII atomic temp path in the target directory.
pub fn resolve_output_and_temp_paths(
    input_path: &Path,
    output_dir: Option<&str>,
) -> Result<(PathBuf, PathBuf), AppError> {
    let target_dir = match output_dir {
        Some(raw_dir) if !raw_dir.trim().is_empty() => {
            if raw_dir.contains('\0') {
                return Err(AppError::InvalidPath {
                    path: raw_dir.to_string(),
                    reason: String::from("输出目录路径包含非法字符"),
                });
            }
            let dir = PathBuf::from(raw_dir);
            if !dir.is_dir() {
                return Err(AppError::InvalidPath {
                    path: raw_dir.to_string(),
                    reason: String::from("自定义输出目录不存在或不是目录"),
                });
            }
            dir
        }
        _ => input_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .ok_or_else(|| AppError::InvalidPath {
                path: input_path.display().to_string(),
                reason: String::from("无法确定输入文件所在目录"),
            })?,
    };

    let final_output = resolve_non_colliding_output_path(input_path, &target_dir);
    let temp_name = format!(".vc_tmp_{}.mp4", uuid::Uuid::new_v4().simple());
    let temp_path = target_dir.join(temp_name);

    Ok((final_output, temp_path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::VideoCodecChoice;

    fn sample_metadata(width: u32, height: u32, duration_seconds: f64) -> VideoMetadata {
        VideoMetadata {
            path: String::from("/tmp/sample.mp4"),
            file_name: String::from("sample.mp4"),
            file_size_bytes: 100_000_000,
            duration_seconds,
            duration_us: (duration_seconds * 1_000_000.0) as u64,
            width,
            height,
            fps: 30.0,
            video_codec: String::from("h264"),
            audio_codec: Some(String::from("aac")),
            audio_stream_count: 1,
            audio_channels: Some(2),
            bitrate_kbps: Some(8000),
            pixel_format: Some(String::from("yuv420p")),
            bit_depth: Some(8),
            color_space: Some(String::from("bt709")),
            color_primaries: Some(String::from("bt709")),
            color_transfer: Some(String::from("bt709")),
            color_range: Some(String::from("tv")),
            hdr_format: None,
            subtitle_stream_count: 0,
            text_subtitle_stream_indices: Vec::new(),
            bitmap_subtitle_stream_count: 0,
            chapter_count: 0,
            attachment_stream_count: 0,
            data_stream_count: 0,
        }
    }

    fn default_options(preset: CompressionPresetId) -> CompressionOptions {
        CompressionOptions {
            preset,
            codec: VideoCodecChoice::H264,
            target_size_mb: None,
            max_width: None,
            prefer_hardware: true,
            output_dir: None,
            strip_audio: false,
            keep_all_audio_tracks: false,
            downmix_stereo: true,
            hdr_mode: HdrMode::Auto,
            preserve_subtitles_and_chapters: true,
        }
    }

    #[test]
    fn target_size_computes_bitrate_and_downscales_when_needed() {
        let meta = sample_metadata(3840, 2160, 120.0);
        let mut opts = default_options(CompressionPresetId::TargetSize);
        opts.target_size_mb = Some(15.0);

        let plan = build_encoding_plan(&meta, &opts, EncoderKind::Libx264, true);
        assert!(plan.pre_input_args.contains(&String::from("-progress")));
        assert!(plan.pre_input_args.contains(&String::from("pipe:1")));
        assert!(plan.pre_input_args.contains(&String::from("-nostats")));
        assert_eq!(plan.audio_bitrate_kbps, Some(96));
        assert!(plan.target_video_bitrate_kbps.unwrap_or(0) < 1200);
        assert_eq!(plan.output_width, 1280);
        assert_eq!(plan.output_height, 720);
        assert!(
            plan.post_input_args
                .contains(&String::from("scale=1280:-2:flags=lanczos"))
        );
    }

    #[test]
    fn rounds_odd_source_dimensions_even_without_downscaling() {
        let meta = sample_metadata(1919, 1079, 20.0);
        let mut opts = default_options(CompressionPresetId::Balanced);
        opts.codec = VideoCodecChoice::Hevc;
        opts.prefer_hardware = false;
        opts.strip_audio = true;

        let plan = build_encoding_plan(&meta, &opts, EncoderKind::Libx265, true);
        assert_eq!(plan.output_width, 1918);
        assert_eq!(plan.output_height, 1078);
        assert!(
            plan.post_input_args
                .contains(&String::from("scale=trunc(iw/2)*2:trunc(ih/2)*2"))
        );
        assert!(plan.post_input_args.contains(&String::from("-an")));
        assert!(plan.post_input_args.contains(&String::from("hvc1")));
    }

    #[test]
    fn preserves_optional_audio_mapping_and_supports_multitrack_policy() {
        let mut unprobed_audio = sample_metadata(1920, 1080, 30.0);
        unprobed_audio.audio_codec = None;
        unprobed_audio.audio_stream_count = 0;
        unprobed_audio.audio_channels = None;

        let opts = default_options(CompressionPresetId::Balanced);
        let safe_plan = build_encoding_plan(&unprobed_audio, &opts, EncoderKind::Libx264, true);
        assert!(!safe_plan.post_input_args.contains(&String::from("-an")));
        assert!(safe_plan.post_input_args.contains(&String::from("0:a:0?")));

        let mut multi_audio = sample_metadata(1920, 1080, 30.0);
        multi_audio.audio_stream_count = 2;
        multi_audio.audio_channels = Some(6);
        let mut multi_opts = default_options(CompressionPresetId::Balanced);
        multi_opts.keep_all_audio_tracks = true;
        multi_opts.downmix_stereo = false;

        let multi_plan = build_encoding_plan(&multi_audio, &multi_opts, EncoderKind::Libx264, true);
        assert!(multi_plan.post_input_args.contains(&String::from("0:a?")));
        assert!(!multi_plan.post_input_args.contains(&String::from("-ac")));
        assert!(
            multi_plan
                .audio_note
                .as_deref()
                .is_some_and(|n| n.contains("2 条音轨"))
        );
    }

    #[test]
    fn resolves_non_colliding_output_and_temp_paths_with_unicode() {
        let unique = uuid::Uuid::new_v4();
        let dir = std::env::temp_dir().join(format!("vc_preset_{unique}_中文 🎬"));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let input = dir.join("我的视频 2026 🚀.mov");
        std::fs::write(&input, b"src").expect("write source");
        let existing_out = dir.join("我的视频 2026 🚀_compressed.mp4");
        std::fs::write(&existing_out, b"out").expect("write existing compressed");

        let (final_out, temp_out) =
            resolve_output_and_temp_paths(&input, None).expect("resolve paths");
        assert_eq!(
            final_out.file_name().and_then(|s| s.to_str()),
            Some("我的视频 2026 🚀_compressed_2.mp4")
        );
        assert!(
            temp_out
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|n| n.starts_with(".vc_tmp_") && n.ends_with(".mp4"))
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn downscales_portrait_video_by_long_edge_for_720p_and_480p() {
        let meta = sample_metadata(1080, 1920, 30.0);

        let mut opts_720p = default_options(CompressionPresetId::Balanced);
        opts_720p.max_width = Some(1280);
        let plan_720p = build_encoding_plan(&meta, &opts_720p, EncoderKind::Libx264, true);
        assert_eq!(plan_720p.output_width, 720);
        assert_eq!(plan_720p.output_height, 1280);
        assert!(
            plan_720p
                .post_input_args
                .contains(&String::from("scale=-2:1280:flags=lanczos"))
        );

        let mut opts_480p = default_options(CompressionPresetId::Balanced);
        opts_480p.max_width = Some(854);
        let plan_480p = build_encoding_plan(&meta, &opts_480p, EncoderKind::Libx264, true);
        assert_eq!(plan_480p.output_width, 480);
        assert_eq!(plan_480p.output_height, 854);
        assert!(
            plan_480p
                .post_input_args
                .contains(&String::from("scale=-2:854:flags=lanczos"))
        );

        let mut opts_1080p = default_options(CompressionPresetId::Balanced);
        opts_1080p.max_width = Some(1920);
        let plan_1080p = build_encoding_plan(&meta, &opts_1080p, EncoderKind::Libx264, true);
        assert_eq!(plan_1080p.output_width, 1080);
        assert_eq!(plan_1080p.output_height, 1920);
        assert!(!plan_1080p.post_input_args.contains(&String::from("-vf")));
    }

    #[test]
    fn target_size_auto_downscales_portrait_4k_video() {
        let meta = sample_metadata(2160, 3840, 120.0);
        let mut opts = default_options(CompressionPresetId::TargetSize);
        opts.target_size_mb = Some(15.0);

        let plan = build_encoding_plan(&meta, &opts, EncoderKind::Libx264, true);
        assert_eq!(plan.output_width, 720);
        assert_eq!(plan.output_height, 1280);
        assert!(
            plan.post_input_args
                .contains(&String::from("scale=-2:1280:flags=lanczos"))
        );
    }

    #[test]
    fn target_size_caps_bitrate_at_source_bitrate_and_absolute_ceiling() {
        let mut short_known = sample_metadata(1920, 1080, 2.0);
        short_known.file_size_bytes = 2_000_000;
        short_known.bitrate_kbps = Some(8000);

        let mut opts = default_options(CompressionPresetId::TargetSize);
        opts.target_size_mb = Some(100.0);

        let capped_by_source = build_encoding_plan(&short_known, &opts, EncoderKind::Libx264, true);
        assert_eq!(capped_by_source.target_video_bitrate_kbps, Some(7872));
        assert!(capped_by_source.estimated_size_mb.unwrap_or(99.0) < 3.0);
        assert!(capped_by_source.summary.contains("封顶"));

        let mut short_unknown = sample_metadata(1920, 1080, 2.0);
        short_unknown.file_size_bytes = 0;
        short_unknown.bitrate_kbps = None;

        let capped_by_ceiling =
            build_encoding_plan(&short_unknown, &opts, EncoderKind::Libx264, true);
        assert_eq!(
            capped_by_ceiling.target_video_bitrate_kbps,
            Some(MAX_TARGET_VIDEO_KBPS)
        );
        assert!(capped_by_ceiling.summary.contains("封顶"));
    }

    #[test]
    fn preserves_10bit_hdr_for_hevc_and_tonemaps_hdr_for_h264_and_social() {
        let mut hdr_meta = sample_metadata(3840, 2160, 30.0);
        hdr_meta.video_codec = String::from("hevc");
        hdr_meta.pixel_format = Some(String::from("yuv420p10le"));
        hdr_meta.bit_depth = Some(10);
        hdr_meta.color_space = Some(String::from("bt2020nc"));
        hdr_meta.color_primaries = Some(String::from("bt2020"));
        hdr_meta.color_transfer = Some(String::from("smpte2084"));
        hdr_meta.hdr_format = Some(String::from("HDR10 (PQ)"));

        let mut archive_opts = default_options(CompressionPresetId::Archive);
        archive_opts.codec = VideoCodecChoice::Hevc;
        let vt_plan = build_encoding_plan(
            &hdr_meta,
            &archive_opts,
            EncoderKind::HevcVideotoolbox,
            true,
        );
        assert!(vt_plan.post_input_args.contains(&String::from("main10")));
        assert!(vt_plan.post_input_args.contains(&String::from("p010le")));
        assert!(vt_plan.post_input_args.contains(&String::from("smpte2084")));
        assert!(vt_plan.post_input_args.contains(&String::from("bt2020")));
        assert!(
            vt_plan
                .color_note
                .as_deref()
                .is_some_and(|n| n.contains("保留 HDR"))
        );

        let x265_plan = build_encoding_plan(&hdr_meta, &archive_opts, EncoderKind::Libx265, true);
        assert!(
            x265_plan
                .post_input_args
                .contains(&String::from("yuv420p10le"))
        );

        let h264_plan = build_encoding_plan(&hdr_meta, &archive_opts, EncoderKind::Libx264, true);
        assert!(h264_plan.post_input_args.contains(&String::from("yuv420p")));
        assert!(
            h264_plan
                .post_input_args
                .iter()
                .any(|a| a.contains("tonemap=tonemap=hable"))
        );
        assert!(h264_plan.post_input_args.contains(&String::from("bt709")));

        let mut social_hevc = default_options(CompressionPresetId::Social);
        social_hevc.codec = VideoCodecChoice::Hevc;
        let social_plan =
            build_encoding_plan(&hdr_meta, &social_hevc, EncoderKind::HevcVideotoolbox, true);
        assert!(
            social_plan
                .post_input_args
                .contains(&String::from("yuv420p"))
        );
        assert!(
            social_plan
                .post_input_args
                .iter()
                .any(|a| a.contains("tonemap=tonemap=hable"))
        );
    }

    #[test]
    fn multitrack_target_size_scales_audio_budget_and_warns_when_impossible() {
        let mut multi = sample_metadata(1920, 1080, 60.0);
        multi.audio_stream_count = 6;
        multi.bitrate_kbps = Some(12_000);

        let mut feasible = default_options(CompressionPresetId::TargetSize);
        feasible.target_size_mb = Some(5.0);
        feasible.keep_all_audio_tracks = true;
        let feasible_plan = build_encoding_plan(&multi, &feasible, EncoderKind::Libx264, true);
        assert!(feasible_plan.audio_bitrate_kbps.unwrap_or(999) < 96);
        assert!(feasible_plan.estimated_size_mb.unwrap_or(99.0) <= 5.2);
        assert_eq!(feasible_plan.budget_warning, None);

        multi.audio_stream_count = 10;
        multi.duration_seconds = 120.0;
        let mut tight = default_options(CompressionPresetId::TargetSize);
        tight.target_size_mb = Some(2.0);
        tight.keep_all_audio_tracks = true;
        let tight_plan = build_encoding_plan(&multi, &tight, EncoderKind::Libx264, true);
        assert_eq!(
            tight_plan.audio_bitrate_kbps,
            Some(MIN_AUDIO_PER_TRACK_KBPS)
        );
        assert!(
            tight_plan
                .budget_warning
                .as_deref()
                .is_some_and(|w| w.contains("目标体积过小"))
        );
    }

    #[test]
    fn preserves_text_subtitles_and_chapters_and_skips_bitmap_subtitles() {
        let mut meta = sample_metadata(1920, 1080, 60.0);
        meta.subtitle_stream_count = 3;
        meta.text_subtitle_stream_indices = vec![0, 1];
        meta.bitmap_subtitle_stream_count = 1;
        meta.chapter_count = 4;
        meta.attachment_stream_count = 2;

        let keep_opts = default_options(CompressionPresetId::Balanced);
        let keep_plan = build_encoding_plan(&meta, &keep_opts, EncoderKind::Libx264, true);
        assert!(keep_plan.post_input_args.contains(&String::from("0:s:0?")));
        assert!(keep_plan.post_input_args.contains(&String::from("0:s:1?")));
        assert!(!keep_plan.post_input_args.contains(&String::from("0:s:2?")));
        assert!(
            keep_plan
                .post_input_args
                .contains(&String::from("mov_text"))
        );
        assert!(
            keep_plan
                .post_input_args
                .contains(&String::from("-map_chapters"))
        );
        assert!(keep_plan.post_input_args.contains(&String::from("0")));
        assert!(
            keep_plan
                .extra_tracks_note
                .as_deref()
                .is_some_and(|n| n.contains("保留 2 条文本字幕") && n.contains("跳过 1 条图形字幕"))
        );

        let mut drop_opts = default_options(CompressionPresetId::Balanced);
        drop_opts.preserve_subtitles_and_chapters = false;
        let drop_plan = build_encoding_plan(&meta, &drop_opts, EncoderKind::Libx264, true);
        assert!(
            !drop_plan
                .post_input_args
                .contains(&String::from("mov_text"))
        );
        assert!(drop_plan.post_input_args.contains(&String::from("-1")));
    }

    #[test]
    fn blocks_hdr_to_sdr_without_tonemap_filter_and_never_emits_hdr_8bit_tags() {
        let mut hdr_meta = sample_metadata(1920, 1080, 10.0);
        hdr_meta.video_codec = String::from("hevc");
        hdr_meta.pixel_format = Some(String::from("yuv420p10le"));
        hdr_meta.bit_depth = Some(10);
        hdr_meta.color_space = Some(String::from("bt2020nc"));
        hdr_meta.color_primaries = Some(String::from("bt2020"));
        hdr_meta.color_transfer = Some(String::from("smpte2084"));
        hdr_meta.hdr_format = Some(String::from("HDR10 (PQ)"));

        let opts = default_options(CompressionPresetId::Balanced);
        let plan = build_encoding_plan(&hdr_meta, &opts, EncoderKind::Libx264, false);
        assert!(
            plan.blocking_error
                .as_deref()
                .is_some_and(|e| e.contains("已阻止转码"))
        );
        assert!(!plan.post_input_args.contains(&String::from("bt2020")));
        assert!(!plan.post_input_args.contains(&String::from("smpte2084")));
        assert!(!plan.post_input_args.contains(&String::from("bt2020nc")));
    }

    #[tokio::test]
    async fn executes_hdr_to_sdr_tonemap_plan_against_real_ffmpeg_sidecar() {
        if crate::sidecar::resolve_ffmpeg_path().is_err() {
            return;
        }

        struct TempDirGuard(PathBuf);
        impl Drop for TempDirGuard {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }

        let unique = uuid::Uuid::new_v4();
        let dir = TempDirGuard(std::env::temp_dir().join(format!("vc_hdr_exec_{unique}")));
        std::fs::create_dir_all(&dir.0).expect("create temp test dir");

        let cases = [
            (
                "pq_tv",
                "testsrc2=size=640x360:duration=0.3",
                "smpte2084",
                "tv",
                true,
            ),
            (
                "pq_pc",
                "testsrc2=size=640x360:duration=0.3",
                "smpte2084",
                "pc",
                true,
            ),
            (
                "hlg_tv",
                "testsrc2=size=640x360:duration=0.3",
                "arib-std-b67",
                "tv",
                true,
            ),
            (
                "pq_unknown_frame_vui",
                "color=c=white:s=640x360:d=0.3",
                "smpte2084",
                "tv",
                false,
            ),
        ];

        let probe_mgr = crate::probe::ProbeManager::default();
        for (name, lavfi_src, trc, range, tag_frames) in cases {
            let src_path = dir.0.join(format!("{name}_src.mp4"));
            let mut gen_cmd = crate::sidecar::build_std_ffmpeg_command().expect("ffmpeg sidecar");
            gen_cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                lavfi_src,
            ]);
            if tag_frames {
                gen_cmd.args([
                    "-vf",
                    &format!("format=yuv420p10le,setparams=color_primaries=bt2020:color_trc={trc}:colorspace=bt2020nc:range={range}"),
                ]);
            } else {
                gen_cmd.args(["-vf", "format=yuv420p10le"]);
            }
            gen_cmd
                .args([
                    "-c:v",
                    "libx265",
                    "-profile:v",
                    "main10",
                    "-pix_fmt",
                    "yuv420p10le",
                    "-color_primaries",
                    "bt2020",
                    "-color_trc",
                    trc,
                    "-colorspace",
                    "bt2020nc",
                    "-color_range",
                    range,
                ])
                .arg(&src_path);
            let gen_out = gen_cmd.output().expect("generate HDR sample");
            assert!(
                gen_out.status.success(),
                "generate {name} failed: {}",
                String::from_utf8_lossy(&gen_out.stderr)
            );

            let mut meta = crate::probe::probe_video_file_cancellable(
                &probe_mgr,
                None,
                &src_path.to_string_lossy(),
            )
            .await
            .expect("probe generated HDR sample");

            if !tag_frames {
                // Simulate container-level HDR metadata even when frame-level VUI was unknown.
                meta.color_primaries = Some(String::from("bt2020"));
                meta.color_transfer = Some(String::from(trc));
                meta.color_space = Some(String::from("bt2020nc"));
                meta.hdr_format = Some(String::from("HDR10 (PQ)"));
            }

            for max_edge in [None, Some(480)] {
                let mut opts = default_options(CompressionPresetId::Balanced);
                opts.max_width = max_edge;
                let plan = build_encoding_plan(&meta, &opts, EncoderKind::Libx264, true);
                assert_eq!(plan.blocking_error, None);

                let out_path = dir
                    .0
                    .join(format!("{name}_sdr_{}.mp4", max_edge.unwrap_or(0)));
                let mut run_cmd =
                    crate::sidecar::build_std_ffmpeg_command().expect("ffmpeg sidecar");
                run_cmd
                    .args(&plan.pre_input_args)
                    .arg("-i")
                    .arg(&src_path)
                    .args(&plan.post_input_args)
                    .arg(&out_path);
                let run_out = run_cmd.output().expect("execute tonemap plan");
                assert!(
                    run_out.status.success(),
                    "HDR->SDR failed for {name} (max_edge={max_edge:?}): {}",
                    String::from_utf8_lossy(&run_out.stderr)
                );

                let out_meta = crate::probe::probe_video_file_cancellable(
                    &probe_mgr,
                    None,
                    &out_path.to_string_lossy(),
                )
                .await
                .expect("probe SDR output");
                assert_eq!(out_meta.pixel_format.as_deref(), Some("yuv420p"));
                assert_eq!(out_meta.color_primaries.as_deref(), Some("bt709"));
                assert_eq!(out_meta.hdr_format, None);
                assert!(out_meta.file_size_bytes > 0);
            }
        }
    }
}
