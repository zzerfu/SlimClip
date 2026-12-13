use std::collections::VecDeque;
use std::path::{Path, PathBuf};

use tokio::io::AsyncReadExt;

use crate::error::AppError;
use crate::models::{SidecarStatus, SidecarTargetEntry};

/// Windows creation flag (`CREATE_NO_WINDOW`) to prevent flashing a CMD console window.
#[cfg(target_os = "windows")]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// All target triples supported by this cross-platform desktop build.
pub const REQUIRED_TARGETS: [(&str, &str); 3] = [
    ("aarch64-apple-darwin", "ffmpeg-aarch64-apple-darwin"),
    ("x86_64-apple-darwin", "ffmpeg-x86_64-apple-darwin"),
    (
        "x86_64-pc-windows-msvc",
        "ffmpeg-x86_64-pc-windows-msvc.exe",
    ),
];

/// Returns the active compile-time Rust target triple.
pub fn current_target_triple() -> &'static str {
    if let Some(triple) = option_env!("TARGET_TRIPLE") {
        if !triple.is_empty() && triple != "unknown" {
            return triple;
        }
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "x86_64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "aarch64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
        all(target_os = "linux", target_arch = "x86_64"),
    )))]
    {
        "unknown"
    }
}

/// Computes the expected sidecar binary filename for a given Rust target triple.
pub fn expected_binary_name_for_triple(triple: &str) -> String {
    if triple.contains("windows") {
        format!("ffmpeg-{triple}.exe")
    } else {
        format!("ffmpeg-{triple}")
    }
}

/// Returns the filename Tauri uses when placing the bundled sidecar next to the app binary.
fn bundled_sidecar_filename(triple: &str) -> &'static str {
    if triple.contains("windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    }
}

fn is_file_executable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    let is_non_empty_file = meta.is_file() && meta.len() > 0;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        is_non_empty_file && (meta.permissions().mode() & 0o111) != 0
    }

    #[cfg(not(unix))]
    {
        is_non_empty_file
    }
}

fn collect_candidate_paths(triple: &str) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let bundled_name = bundled_sidecar_filename(triple);
    let triple_name = expected_binary_name_for_triple(triple);

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join(bundled_name));
            candidates.push(exe_dir.join(&triple_name));
        }
    }

    if cfg!(debug_assertions) {
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("binaries")
                .join(&triple_name),
        );
    }

    candidates
}

fn resolve_ffmpeg_from_candidates(
    triple: &str,
    candidates: &[PathBuf],
) -> Result<PathBuf, AppError> {
    let mut searched = Vec::with_capacity(candidates.len());
    let mut first_non_executable: Option<String> = None;

    for candidate in candidates {
        searched.push(candidate.display().to_string());
        if let Ok(meta) = std::fs::metadata(candidate) {
            if meta.is_file() && meta.len() > 0 {
                if is_file_executable(candidate) {
                    return Ok(candidate.clone());
                }
                first_non_executable.get_or_insert_with(|| candidate.display().to_string());
            }
        }
    }

    if let Some(path) = first_non_executable {
        return Err(AppError::SidecarNotExecutable { path });
    }

    Err(AppError::SidecarMissing {
        target_triple: triple.to_string(),
        searched,
    })
}

/// Resolves the bundled static FFmpeg sidecar path without touching system PATH or network.
pub fn resolve_ffmpeg_path() -> Result<PathBuf, AppError> {
    let triple = current_target_triple();
    let candidates = collect_candidate_paths(triple);
    resolve_ffmpeg_from_candidates(triple, &candidates)
}

/// Creates a `std::process::Command` pointing to the bundled FFmpeg sidecar.
/// On Windows, applies `CREATE_NO_WINDOW` (`0x08000000`) to suppress CMD console popups.
pub fn build_std_ffmpeg_command() -> Result<std::process::Command, AppError> {
    let ffmpeg_path = resolve_ffmpeg_path()?;
    #[allow(unused_mut)]
    let mut cmd = std::process::Command::new(ffmpeg_path);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    Ok(cmd)
}

/// Creates a `tokio::process::Command` inheriting the Windows `CREATE_NO_WINDOW` flag.
pub fn build_tokio_ffmpeg_command() -> Result<tokio::process::Command, AppError> {
    let std_cmd = build_std_ffmpeg_command()?;
    Ok(tokio::process::Command::from(std_cmd))
}

/// Drains an async pipe completely until EOF while retaining only the leading and trailing
/// byte windows in memory so FFmpeg never hits EPIPE/SIGPIPE and final errors stay intact.
pub async fn drain_pipe_bounded<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    max_head_bytes: usize,
    max_tail_bytes: usize,
) -> String {
    let mut head = Vec::with_capacity(max_head_bytes.min(16 * 1024));
    let mut tail = VecDeque::with_capacity(max_tail_bytes.min(16 * 1024));
    let mut omitted_bytes: usize = 0;
    let mut chunk = [0u8; 4096];

    loop {
        match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                let mut slice = &chunk[..n];
                if head.len() < max_head_bytes {
                    let room = max_head_bytes - head.len();
                    let take = room.min(slice.len());
                    head.extend_from_slice(&slice[..take]);
                    slice = &slice[take..];
                }
                if !slice.is_empty() {
                    if max_tail_bytes == 0 {
                        omitted_bytes = omitted_bytes.saturating_add(slice.len());
                    } else if slice.len() >= max_tail_bytes {
                        let drop_from_slice = slice.len() - max_tail_bytes;
                        omitted_bytes = omitted_bytes
                            .saturating_add(tail.len())
                            .saturating_add(drop_from_slice);
                        tail.clear();
                        tail.extend(&slice[drop_from_slice..]);
                    } else {
                        let needed = tail.len() + slice.len();
                        if needed > max_tail_bytes {
                            let overflow = needed - max_tail_bytes;
                            omitted_bytes = omitted_bytes.saturating_add(overflow);
                            tail.drain(..overflow);
                        }
                        tail.extend(slice.iter().copied());
                    }
                }
            }
            Err(_) => break,
        }
    }

    if omitted_bytes == 0 {
        head.extend(tail.iter().copied());
        return String::from_utf8_lossy(&head).into_owned();
    }

    let tail_bytes: Vec<u8> = tail.into_iter().collect();
    let head_str = String::from_utf8_lossy(&head);
    let tail_lossy = String::from_utf8_lossy(&tail_bytes);
    let tail_str = if tail_lossy.len() > 256 {
        if let Some(pos) = tail_lossy.find('\n') {
            &tail_lossy[pos + 1..]
        } else {
            tail_lossy.as_ref()
        }
    } else {
        tail_lossy.as_ref()
    };

    format!("{head_str}\n... [已省略中间 {omitted_bytes} 字节日志] ...\n{tail_str}")
}

/// Validates a user-provided filesystem path safely across Windows backslashes, spaces, CJK, and Emoji.
pub fn validate_existing_file(raw_path: &str) -> Result<PathBuf, AppError> {
    if raw_path.trim().is_empty() {
        return Err(AppError::InvalidPath {
            path: raw_path.to_string(),
            reason: String::from("路径不能为空"),
        });
    }

    if raw_path.contains('\0') {
        return Err(AppError::InvalidPath {
            path: raw_path.to_string(),
            reason: String::from("路径包含非法的 NUL 字符"),
        });
    }

    let path = PathBuf::from(raw_path);
    if !path.exists() {
        return Err(AppError::InvalidPath {
            path: raw_path.to_string(),
            reason: String::from("文件不存在或已被移动"),
        });
    }

    if !path.is_file() {
        return Err(AppError::InvalidPath {
            path: raw_path.to_string(),
            reason: String::from("目标路径不是有效文件"),
        });
    }

    Ok(path)
}

fn inspect_target_entry(
    triple: &str,
    file_name: &str,
    active_triple: &str,
    dev_binaries_dir: Option<&Path>,
    bundled_resolved: Option<&Path>,
) -> SidecarTargetEntry {
    let is_active = triple == active_triple;
    let relative_path = format!("src-tauri/binaries/{file_name}");

    let candidate = dev_binaries_dir
        .map(|dir| dir.join(file_name))
        .filter(|path| path.is_file())
        .or_else(|| {
            if is_active {
                bundled_resolved.map(Path::to_path_buf)
            } else {
                None
            }
        });

    let (present, executable, size_bytes) = match candidate {
        Some(path) => match std::fs::metadata(&path) {
            Ok(meta) if meta.is_file() && meta.len() > 0 => {
                let exec = if triple.contains("windows") {
                    true
                } else {
                    is_file_executable(&path)
                };
                (true, exec, Some(meta.len()))
            }
            _ => (false, false, None),
        },
        None => (false, false, None),
    };

    SidecarTargetEntry {
        target_triple: triple.to_string(),
        file_name: file_name.to_string(),
        relative_path,
        present,
        executable,
        size_bytes,
        is_active_target: is_active,
    }
}

/// Inspects active sidecar readiness and cross-platform binary presence for the UI.
pub fn inspect_sidecar_status() -> SidecarStatus {
    let active_triple = current_target_triple();
    let dev_binaries_dir = if cfg!(debug_assertions) {
        Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries"))
    } else {
        None
    };

    let resolved = resolve_ffmpeg_path();
    let resolved_path_buf = resolved.as_ref().ok().map(PathBuf::as_path);

    let targets = REQUIRED_TARGETS
        .iter()
        .map(|(triple, file_name)| {
            inspect_target_entry(
                triple,
                file_name,
                active_triple,
                dev_binaries_dir.as_deref(),
                resolved_path_buf,
            )
        })
        .collect();

    let (ready, resolved_path, message) = match resolved {
        Ok(path) => (
            true,
            Some(path.display().to_string()),
            format!("本地转码引擎已就绪 ({active_triple})"),
        ),
        Err(err) => (false, None, err.to_string()),
    };

    SidecarStatus {
        ready,
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        target_triple: active_triple.to_string(),
        resolved_path,
        targets,
        message,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_triple_binary_naming_covers_macos_and_windows() {
        assert_eq!(
            expected_binary_name_for_triple("aarch64-apple-darwin"),
            "ffmpeg-aarch64-apple-darwin"
        );
        assert_eq!(
            expected_binary_name_for_triple("x86_64-apple-darwin"),
            "ffmpeg-x86_64-apple-darwin"
        );
        assert_eq!(
            expected_binary_name_for_triple("x86_64-pc-windows-msvc"),
            "ffmpeg-x86_64-pc-windows-msvc.exe"
        );
    }

    #[test]
    fn rejects_empty_and_nul_byte_paths() {
        assert!(matches!(
            validate_existing_file(""),
            Err(AppError::InvalidPath { .. })
        ));
        assert!(matches!(
            validate_existing_file("   "),
            Err(AppError::InvalidPath { .. })
        ));
        assert!(matches!(
            validate_existing_file("/tmp/demo\0video.mp4"),
            Err(AppError::InvalidPath { .. })
        ));
    }

    #[test]
    fn accepts_unicode_spaces_and_emoji_file_paths() {
        let unique = uuid::Uuid::new_v4();
        let dir = std::env::temp_dir().join(format!("vc_test_{unique}_中文 🎬"));
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        let file = dir.join("测试 视频 2026 🚀.mp4");
        std::fs::write(&file, b"demo").expect("write temp test file");

        let raw = file.to_string_lossy().into_owned();
        let validated = validate_existing_file(&raw).expect("validate unicode emoji path");
        assert_eq!(validated, file);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn skips_non_executable_candidate_and_resolves_later_executable() {
        use std::os::unix::fs::PermissionsExt;

        let unique = uuid::Uuid::new_v4();
        let dir = std::env::temp_dir().join(format!("vc_sidecar_skip_{unique}"));
        std::fs::create_dir_all(&dir).expect("create temp test dir");

        let first = dir.join("ffmpeg-nonexec");
        let second = dir.join("ffmpeg-exec");
        std::fs::write(&first, b"#!/bin/sh\necho first\n").expect("write first candidate");
        std::fs::write(&second, b"#!/bin/sh\necho second\n").expect("write second candidate");

        std::fs::set_permissions(&first, std::fs::Permissions::from_mode(0o644))
            .expect("chmod 644 first");
        std::fs::set_permissions(&second, std::fs::Permissions::from_mode(0o755))
            .expect("chmod 755 second");

        let resolved =
            resolve_ffmpeg_from_candidates("aarch64-apple-darwin", &[first, second.clone()])
                .expect("should skip non-executable candidate and resolve second");
        assert_eq!(resolved, second);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn returns_not_executable_when_no_later_candidate_is_executable() {
        use std::os::unix::fs::PermissionsExt;

        let unique = uuid::Uuid::new_v4();
        let dir = std::env::temp_dir().join(format!("vc_sidecar_noexec_{unique}"));
        std::fs::create_dir_all(&dir).expect("create temp test dir");

        let non_exec = dir.join("ffmpeg-nonexec");
        let missing = dir.join("ffmpeg-missing");
        std::fs::write(&non_exec, b"binary").expect("write nonexec candidate");
        std::fs::set_permissions(&non_exec, std::fs::Permissions::from_mode(0o644))
            .expect("chmod 644 nonexec");

        let err =
            resolve_ffmpeg_from_candidates("aarch64-apple-darwin", &[non_exec.clone(), missing])
                .expect_err("should fail with SidecarNotExecutable");
        assert!(matches!(
            err,
            AppError::SidecarNotExecutable { path } if path == non_exec.display().to_string()
        ));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn drain_pipe_bounded_reads_small_stream_verbatim() {
        let payload = b"Duration: 00:01:00.00\nStream #0:0: Video: h264\n";
        let output = drain_pipe_bounded(&payload[..], 1024, 1024).await;
        assert_eq!(output, String::from_utf8_lossy(payload));
    }

    #[tokio::test]
    async fn drain_pipe_bounded_drains_to_eof_and_keeps_head_and_tail() {
        let head_marker = "HEADER_STREAM_INFO: Video: hevc 3840x2160\n";
        let middle_line = "WARNING: corrupt macroblock decoding frame padding\n";
        let tail_marker = "FATAL_FINAL_ERROR: No space left on device\n";

        let mut data = String::from(head_marker);
        while data.len() < 150 * 1024 {
            data.push_str(middle_line);
        }
        data.push_str(tail_marker);

        let (mut writer, reader) = tokio::io::duplex(4096);
        let bytes = data.into_bytes();
        let write_handle = tokio::spawn(async move {
            use tokio::io::AsyncWriteExt;
            writer.write_all(&bytes).await
        });

        let drained = drain_pipe_bounded(reader, 256, 2048).await;
        let write_res = write_handle.await.expect("writer task");
        assert!(
            write_res.is_ok(),
            "pipe must drain completely without EPIPE"
        );
        assert!(drained.starts_with("HEADER_STREAM_INFO"));
        assert!(drained.contains("已省略中间"));
        assert!(drained.contains(tail_marker.trim()));
    }
}
