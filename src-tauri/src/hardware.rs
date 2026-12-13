use std::collections::HashSet;
use std::process::Stdio;
use std::time::Duration;

use tokio::sync::RwLock;

use crate::error::AppError;
use crate::logger;
use crate::models::{EncoderKind, HardwareCapability, VideoCodecChoice};
use crate::sidecar;

/// Thread-safe cache of detected hardware and software encoder capabilities.
#[derive(Default)]
pub struct HardwareProbeCache {
    inner: RwLock<Option<HardwareCapability>>,
}

impl HardwareProbeCache {
    /// Returns cached hardware capability or runs a fresh detection pass.
    pub async fn get_or_probe(&self, force_refresh: bool) -> Result<HardwareCapability, AppError> {
        if !force_refresh {
            let guard = self.inner.read().await;
            if let Some(cached) = guard.as_ref() {
                return Ok(cached.clone());
            }
        }

        let detected = detect_hardware_capability().await?;
        let mut guard = self.inner.write().await;
        *guard = Some(detected.clone());
        Ok(detected)
    }

    /// Demotes a runtime-failed encoder in the session cache so subsequent tasks skip it directly.
    pub async fn mark_encoder_failed(
        &self,
        failed: EncoderKind,
        reason: &str,
    ) -> Option<HardwareCapability> {
        let mut guard = self.inner.write().await;
        let current = guard.as_ref()?.clone();

        let remaining: Vec<EncoderKind> = current
            .available_encoders
            .into_iter()
            .filter(|&enc| enc != failed)
            .collect();
        let mut disabled = current.disabled_encoders;
        if !disabled.contains(&failed) {
            disabled.push(failed);
        }

        let updated = recompute_capability(remaining, disabled, current.supports_hdr_tonemap);
        logger::warn(
            "hardware",
            format!(
                "已将 {} 从本会话可用编码器中降级移除（原因: {reason}），当前首选 H.264: {:?}",
                encoder_ffmpeg_name(failed),
                updated.preferred_h264
            ),
        );

        *guard = Some(updated.clone());
        Some(updated)
    }
}

/// Maps `EncoderKind` to the exact FFmpeg `-c:v` encoder identifier.
pub fn encoder_ffmpeg_name(kind: EncoderKind) -> &'static str {
    match kind {
        EncoderKind::H264Videotoolbox => "h264_videotoolbox",
        EncoderKind::HevcVideotoolbox => "hevc_videotoolbox",
        EncoderKind::H264Nvenc => "h264_nvenc",
        EncoderKind::H264Qsv => "h264_qsv",
        EncoderKind::H264Amf => "h264_amf",
        EncoderKind::Libx264 => "libx264",
        EncoderKind::Libx265 => "libx265",
    }
}

/// Returns a human-readable label for summary formatting.
pub fn encoder_display_name(kind: EncoderKind) -> &'static str {
    match kind {
        EncoderKind::H264Videotoolbox => "Apple VideoToolbox (H.264)",
        EncoderKind::HevcVideotoolbox => "Apple VideoToolbox (HEVC)",
        EncoderKind::H264Nvenc => "NVIDIA NVENC (H.264)",
        EncoderKind::H264Qsv => "Intel QuickSync (H.264)",
        EncoderKind::H264Amf => "AMD AMF (H.264)",
        EncoderKind::Libx264 => "CPU 软件编码 (libx264)",
        EncoderKind::Libx265 => "CPU 软件编码 (libx265)",
    }
}

/// Returns `true` if the encoder relies on platform GPU/hardware acceleration.
pub fn is_hardware_encoder(kind: EncoderKind) -> bool {
    !matches!(kind, EncoderKind::Libx264 | EncoderKind::Libx265)
}

/// Returns the corresponding CPU software fallback encoder for the requested codec family.
pub fn software_fallback_for(codec: VideoCodecChoice) -> EncoderKind {
    match codec {
        VideoCodecChoice::H264 => EncoderKind::Libx264,
        VideoCodecChoice::Hevc => EncoderKind::Libx265,
    }
}

fn is_h264_encoder(kind: EncoderKind) -> bool {
    matches!(
        kind,
        EncoderKind::H264Videotoolbox
            | EncoderKind::H264Nvenc
            | EncoderKind::H264Qsv
            | EncoderKind::H264Amf
            | EncoderKind::Libx264
    )
}

fn is_hevc_encoder(kind: EncoderKind) -> bool {
    matches!(kind, EncoderKind::HevcVideotoolbox | EncoderKind::Libx265)
}

pub fn recompute_capability(
    available_encoders: Vec<EncoderKind>,
    disabled_encoders: Vec<EncoderKind>,
    supports_hdr_tonemap: bool,
) -> HardwareCapability {
    let preferred_h264 = available_encoders
        .iter()
        .copied()
        .find(|&e| is_h264_encoder(e) && is_hardware_encoder(e))
        .or_else(|| {
            available_encoders
                .iter()
                .copied()
                .find(|&e| e == EncoderKind::Libx264)
        });

    let preferred_hevc = available_encoders
        .iter()
        .copied()
        .find(|&e| is_hevc_encoder(e) && is_hardware_encoder(e))
        .or_else(|| {
            available_encoders
                .iter()
                .copied()
                .find(|&e| e == EncoderKind::Libx265)
        });

    let using_software_fallback = preferred_h264.is_none_or(|e| !is_hardware_encoder(e));
    let disabled_suffix = if disabled_encoders.is_empty() {
        String::new()
    } else {
        let names: Vec<&str> = disabled_encoders
            .iter()
            .map(|e| encoder_ffmpeg_name(*e))
            .collect();
        format!("（本会话已自动降级禁用: {}）", names.join(", "))
    };

    let probe_summary = match preferred_h264 {
        Some(h264) if is_hardware_encoder(h264) => {
            let hevc_note = preferred_hevc
                .map(|hevc| format!("，HEVC: {}", encoder_display_name(hevc)))
                .unwrap_or_default();
            format!(
                "已启用硬件加速：{}{hevc_note}{disabled_suffix}",
                encoder_display_name(h264)
            )
        }
        Some(_) => {
            format!("当前使用 CPU 软件编码 (libx264 / libx265){disabled_suffix}")
        }
        None => match preferred_hevc {
            Some(hevc) => format!(
                "当前 FFmpeg 缺少 H.264 编码器，仅可用 HEVC: {}{disabled_suffix}",
                encoder_display_name(hevc)
            ),
            None => format!("当前 FFmpeg 未内置任何可用的 H.264/HEVC 视频编码器{disabled_suffix}"),
        },
    };

    HardwareCapability {
        preferred_h264,
        preferred_hevc,
        available_encoders,
        disabled_encoders,
        using_software_fallback,
        probe_summary,
        supports_hdr_tonemap,
    }
}

/// Chooses the optimal verified encoder from `capability.available_encoders`.
pub fn select_encoder(
    capability: &HardwareCapability,
    codec: VideoCodecChoice,
    prefer_hardware: bool,
) -> Result<EncoderKind, AppError> {
    if !prefer_hardware {
        let sw = software_fallback_for(codec);
        if capability.available_encoders.contains(&sw) {
            return Ok(sw);
        }
        return Err(AppError::NoAvailableEncoder {
            message: format!(
                "已关闭硬件加速，但当前 FFmpeg 二进制未包含软编器 {}",
                encoder_ffmpeg_name(sw)
            ),
        });
    }

    match codec {
        VideoCodecChoice::H264 => {
            capability
                .preferred_h264
                .ok_or_else(|| AppError::NoAvailableEncoder {
                    message: String::from("当前 FFmpeg 二进制未包含可用的 H.264 编码器"),
                })
        }
        VideoCodecChoice::Hevc => {
            capability
                .preferred_hevc
                .ok_or_else(|| AppError::NoAvailableEncoder {
                    message: String::from("当前 FFmpeg 二进制未包含可用的 HEVC 编码器"),
                })
        }
    }
}

/// Picks the next verified encoder after `failed` fails at runtime (prioritizing CPU software fallback).
pub fn select_fallback_encoder(
    capability: &HardwareCapability,
    codec: VideoCodecChoice,
    failed: EncoderKind,
) -> Option<EncoderKind> {
    let sw = software_fallback_for(codec);
    if sw != failed && capability.available_encoders.contains(&sw) {
        return Some(sw);
    }

    capability.available_encoders.iter().copied().find(|&enc| {
        enc != failed
            && match codec {
                VideoCodecChoice::H264 => is_h264_encoder(enc),
                VideoCodecChoice::Hevc => is_hevc_encoder(enc),
            }
    })
}

/// Parses video encoder identifiers from `ffmpeg -hide_banner -encoders` output.
pub fn parse_listed_encoders(stdout: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    for line in stdout.lines() {
        let trimmed = line.trim_start();
        let mut parts = trimmed.split_whitespace();
        if let (Some(flags), Some(name)) = (parts.next(), parts.next()) {
            if flags.len() == 6 && flags.starts_with('V') {
                set.insert(name.to_string());
            }
        }
    }
    set
}

fn platform_h264_candidates() -> &'static [EncoderKind] {
    #[cfg(target_os = "macos")]
    {
        &[EncoderKind::H264Videotoolbox]
    }
    #[cfg(target_os = "windows")]
    {
        &[
            EncoderKind::H264Nvenc,
            EncoderKind::H264Qsv,
            EncoderKind::H264Amf,
        ]
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        &[]
    }
}

fn platform_hevc_candidates() -> &'static [EncoderKind] {
    #[cfg(target_os = "macos")]
    {
        &[EncoderKind::HevcVideotoolbox]
    }
    #[cfg(not(target_os = "macos"))]
    {
        &[]
    }
}

async fn list_supported_encoders() -> Result<HashSet<String>, AppError> {
    let mut cmd = sidecar::build_tokio_ffmpeg_command()?;
    cmd.arg("-hide_banner")
        .arg("-encoders")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let output = tokio::time::timeout(Duration::from_secs(8), cmd.output())
        .await
        .map_err(|_| AppError::ProcessSpawn {
            message: String::from("枚举 FFmpeg 编码器超时"),
        })?
        .map_err(|err| AppError::ProcessSpawn {
            message: format!("无法启动 FFmpeg 枚举编码器: {err}"),
        })?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_listed_encoders(&stdout))
}

/// Parses filter names from `ffmpeg -hide_banner -filters` output.
pub fn parse_listed_filters(stdout: &str) -> HashSet<String> {
    let mut set = HashSet::new();
    for line in stdout.lines() {
        let trimmed = line.trim_start();
        let mut parts = trimmed.split_whitespace();
        if let (Some(flags), Some(name)) = (parts.next(), parts.next()) {
            let valid_flags = (flags.len() == 2 || flags.len() == 3)
                && flags.chars().all(|ch| matches!(ch, 'T' | 'S' | 'C' | '.'));
            if valid_flags {
                set.insert(name.to_string());
            }
        }
    }
    set
}

async fn list_supported_filters() -> HashSet<String> {
    let Ok(mut cmd) = sidecar::build_tokio_ffmpeg_command() else {
        return HashSet::new();
    };
    cmd.arg("-hide_banner")
        .arg("-filters")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    match tokio::time::timeout(Duration::from_secs(8), cmd.output()).await {
        Ok(Ok(output)) if output.status.success() => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            parse_listed_filters(&stdout)
        }
        _ => HashSet::new(),
    }
}

/// Runs a 1-frame no-disk liveness probe for `kind` to verify hardware driver/encoder health.
pub async fn probe_encoder_live(kind: EncoderKind) -> bool {
    let Ok(mut cmd) = sidecar::build_tokio_ffmpeg_command() else {
        return false;
    };

    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:d=0.05",
        "-frames:v",
        "1",
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        encoder_ffmpeg_name(kind),
        "-f",
        "null",
        "-",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .kill_on_drop(true);

    match tokio::time::timeout(Duration::from_secs(4), cmd.status()).await {
        Ok(Ok(status)) => status.success(),
        _ => false,
    }
}

/// Runs a 2-step cross-platform hardware acceleration probe and records strictly verified encoders.
pub async fn detect_hardware_capability() -> Result<HardwareCapability, AppError> {
    let (listed_res, filters) = tokio::join!(list_supported_encoders(), list_supported_filters());
    let listed = listed_res?;
    let supports_hdr_tonemap = filters.contains("zscale") && filters.contains("tonemap");
    let mut available_encoders = Vec::new();

    for &candidate in platform_h264_candidates() {
        let name = encoder_ffmpeg_name(candidate);
        if listed.contains(name) && probe_encoder_live(candidate).await {
            available_encoders.push(candidate);
        }
    }

    for &candidate in platform_hevc_candidates() {
        let name = encoder_ffmpeg_name(candidate);
        if listed.contains(name) && probe_encoder_live(candidate).await {
            available_encoders.push(candidate);
        }
    }

    if listed.contains("libx264") {
        available_encoders.push(EncoderKind::Libx264);
    }
    if listed.contains("libx265") {
        available_encoders.push(EncoderKind::Libx265);
    }

    let capability = recompute_capability(available_encoders, Vec::new(), supports_hdr_tonemap);
    logger::info(
        "hardware",
        format!(
            "编码器探测完成: {} (可用列表: {:?}, HDR色调映射: {})",
            capability.probe_summary,
            capability.available_encoders,
            capability.supports_hdr_tonemap
        ),
    );
    Ok(capability)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_encoder_names_accurately() {
        assert_eq!(
            encoder_ffmpeg_name(EncoderKind::H264Videotoolbox),
            "h264_videotoolbox"
        );
        assert_eq!(
            encoder_ffmpeg_name(EncoderKind::HevcVideotoolbox),
            "hevc_videotoolbox"
        );
        assert_eq!(encoder_ffmpeg_name(EncoderKind::H264Nvenc), "h264_nvenc");
        assert_eq!(encoder_ffmpeg_name(EncoderKind::H264Qsv), "h264_qsv");
        assert_eq!(encoder_ffmpeg_name(EncoderKind::H264Amf), "h264_amf");
        assert_eq!(encoder_ffmpeg_name(EncoderKind::Libx264), "libx264");
        assert_eq!(encoder_ffmpeg_name(EncoderKind::Libx265), "libx265");
    }

    #[test]
    fn parses_ffmpeg_encoders_list() {
        let sample = r#"
Encoders:
 V..... = Video
 A..... = Audio
 ------
 V..... libx264              libx264 H.264 / AVC
 V....D h264_videotoolbox    VideoToolbox H.264 Encoder
 V....D h264_nvenc           NVIDIA NVENC H.264 encoder
 A....D aac                  AAC (Advanced Audio Coding)
"#;
        let parsed = parse_listed_encoders(sample);
        assert!(parsed.contains("libx264"));
        assert!(parsed.contains("h264_videotoolbox"));
        assert!(parsed.contains("h264_nvenc"));
        assert!(!parsed.contains("aac"));
    }

    #[test]
    fn parses_ffmpeg_filters_for_hdr_tonemap() {
        let sample = r#"
Filters:
  T.. = Timeline support
  ..S = Slice threading
 ... colorspace        V->V       Convert between colorspaces.
 .S. tonemap           V->V       Conversion to/from different dynamic ranges.
 .S  zscale            V->V       Apply resizing, colorspace and bit depth conversion.
"#;
        let parsed = parse_listed_filters(sample);
        assert!(parsed.contains("zscale"));
        assert!(parsed.contains("tonemap"));
        assert!(parsed.contains("colorspace"));
    }

    #[test]
    fn select_encoder_honors_strict_availability_and_fallback() {
        let cap_hw_only = recompute_capability(vec![EncoderKind::H264Videotoolbox], vec![], true);
        assert_eq!(
            cap_hw_only.preferred_h264,
            Some(EncoderKind::H264Videotoolbox)
        );
        assert!(matches!(
            select_encoder(&cap_hw_only, VideoCodecChoice::H264, false),
            Err(AppError::NoAvailableEncoder { .. })
        ));
        assert_eq!(
            select_fallback_encoder(
                &cap_hw_only,
                VideoCodecChoice::H264,
                EncoderKind::H264Videotoolbox
            ),
            None
        );

        let empty_cap = recompute_capability(vec![], vec![], false);
        assert_eq!(empty_cap.preferred_h264, None);
        assert!(!empty_cap.supports_hdr_tonemap);
        assert!(matches!(
            select_encoder(&empty_cap, VideoCodecChoice::H264, true),
            Err(AppError::NoAvailableEncoder { .. })
        ));
    }

    #[tokio::test]
    async fn cache_demotes_failed_hardware_encoder_across_session() {
        let cache = HardwareProbeCache::default();
        {
            let mut guard = cache.inner.write().await;
            *guard = Some(recompute_capability(
                vec![
                    EncoderKind::H264Nvenc,
                    EncoderKind::H264Qsv,
                    EncoderKind::Libx264,
                ],
                vec![],
                true,
            ));
        }

        let after_nvenc = cache
            .mark_encoder_failed(EncoderKind::H264Nvenc, "driver mismatch")
            .await
            .expect("updated cap");
        assert_eq!(after_nvenc.preferred_h264, Some(EncoderKind::H264Qsv));
        assert_eq!(after_nvenc.disabled_encoders, vec![EncoderKind::H264Nvenc]);

        let after_qsv = cache
            .mark_encoder_failed(EncoderKind::H264Qsv, "unsupported profile")
            .await
            .expect("updated cap 2");
        assert_eq!(after_qsv.preferred_h264, Some(EncoderKind::Libx264));
        assert!(after_qsv.using_software_fallback);
        assert_eq!(
            after_qsv.disabled_encoders,
            vec![EncoderKind::H264Nvenc, EncoderKind::H264Qsv]
        );
    }
}
