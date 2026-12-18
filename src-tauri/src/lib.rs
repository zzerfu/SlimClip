mod error;
mod hardware;
mod logger;
mod media_server;
#[cfg(target_os = "macos")]
mod menu;
mod models;
mod preset;
mod probe;
mod process_control;
mod sidecar;
mod temp_registry;
mod transcoder;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{Manager, RunEvent};
use tauri_plugin_opener::OpenerExt;

use crate::error::AppError;
use crate::hardware::HardwareProbeCache;
use crate::media_server::MediaServer;
use crate::models::{
    CompressionOptions, CompressionResult, EncodingPlanPreview, HardwareCapability, SidecarStatus,
    VideoMetadata,
};
use crate::probe::ProbeManager;
use crate::temp_registry::TempFileRegistry;
use crate::transcoder::TranscodeManager;

/// Returns the current FFmpeg sidecar readiness and all 3 cross-platform binary statuses.
#[tauri::command]
fn get_sidecar_status() -> SidecarStatus {
    sidecar::inspect_sidecar_status()
}

/// Authorizes an existing local media file in Tauri's asset protocol scope for `convertFileSrc`.
#[tauri::command]
fn allow_asset_file(app: tauri::AppHandle, path: String) -> Result<String, AppError> {
    let validated = sidecar::validate_existing_file(&path)?;
    app.asset_protocol_scope()
        .allow_file(&validated)
        .map_err(|err| AppError::AssetScope {
            message: err.to_string(),
        })?;

    Ok(validated.to_string_lossy().into_owned())
}

/// Registers an existing local media file on the loopback Byte-Range streaming server (`127.0.0.1`).
///
/// Returns an opaque tokenized `http://127.0.0.1:<port>/media/<token>.<ext>` URL so 4K/8K videos
/// with >1 MB keyframes stream without Tauri `asset://`'s 1000 KB range truncation.
#[tauri::command]
fn get_media_stream_url(
    app: tauri::AppHandle,
    media_server: tauri::State<'_, Option<MediaServer>>,
    path: String,
) -> Result<Option<String>, AppError> {
    let validated = sidecar::validate_existing_file(&path)?;
    if let Some(server) = media_server.inner() {
        return Ok(Some(server.register_file(&validated)));
    }
    app.asset_protocol_scope()
        .allow_file(&validated)
        .map_err(|err| AppError::AssetScope {
            message: err.to_string(),
        })?;
    Ok(None)
}

/// Reveals a local input or compressed output file in Finder (macOS) or Explorer (Windows).
#[tauri::command]
fn reveal_in_folder(app: tauri::AppHandle, path: String) -> Result<(), AppError> {
    let validated = sidecar::validate_existing_file(&path)?;
    app.opener()
        .reveal_item_in_dir(&validated)
        .map_err(|err| AppError::Opener {
            message: err.to_string(),
        })?;

    Ok(())
}

/// Probes video metadata via `ffmpeg -i <input>` (no `ffprobe`) with cancellation support.
#[tauri::command]
async fn probe_video(
    app: tauri::AppHandle,
    probe_manager: tauri::State<'_, ProbeManager>,
    task_id: Option<String>,
    path: String,
) -> Result<VideoMetadata, AppError> {
    let metadata =
        probe::probe_video_file_cancellable(&probe_manager, task_id.as_deref(), &path).await?;
    if let Err(err) = app.asset_protocol_scope().allow_file(&metadata.path) {
        logger::warn("probe", format!("授权源视频至 Asset Protocol 失败: {err}"));
    }
    Ok(metadata)
}

/// Cancels an active metadata probe process immediately.
#[tauri::command]
async fn cancel_probe(
    probe_manager: tauri::State<'_, ProbeManager>,
    task_id: String,
) -> Result<bool, AppError> {
    Ok(probe_manager.cancel_probe(&task_id).await)
}

/// Detects cross-platform hardware acceleration encoders with automatic CPU fallback.
#[tauri::command]
async fn detect_hardware_encoders(
    cache: tauri::State<'_, HardwareProbeCache>,
    force_refresh: Option<bool>,
) -> Result<HardwareCapability, AppError> {
    cache.get_or_probe(force_refresh.unwrap_or(false)).await
}

/// Computes an encoding plan preview (target bitrate, output dimensions, estimated size).
#[tauri::command]
async fn preview_compression_plan(
    cache: tauri::State<'_, HardwareProbeCache>,
    metadata: VideoMetadata,
    options: CompressionOptions,
) -> Result<EncodingPlanPreview, AppError> {
    let capability = cache.get_or_probe(false).await?;
    let encoder = hardware::select_encoder(&capability, options.codec, options.prefer_hardware)?;
    Ok(preset::build_encoding_plan(
        &metadata,
        &options,
        encoder,
        capability.supports_hdr_tonemap,
    )
    .to_preview())
}

/// Executes a single video compression task with `-progress pipe:1` events and automatic fallback.
#[tauri::command]
async fn start_compression(
    app: tauri::AppHandle,
    cache: tauri::State<'_, HardwareProbeCache>,
    manager: tauri::State<'_, TranscodeManager>,
    task_id: String,
    input_path: String,
    metadata: VideoMetadata,
    options: CompressionOptions,
) -> Result<CompressionResult, AppError> {
    manager
        .run_task(&app, &cache, &task_id, &input_path, &metadata, &options)
        .await
}

/// Pauses an active FFmpeg child process.
#[tauri::command]
async fn pause_compression(
    app: tauri::AppHandle,
    manager: tauri::State<'_, TranscodeManager>,
    task_id: String,
) -> Result<(), AppError> {
    manager.pause_task(&app, &task_id).await
}

/// Resumes a paused FFmpeg child process.
#[tauri::command]
async fn resume_compression(
    app: tauri::AppHandle,
    manager: tauri::State<'_, TranscodeManager>,
    task_id: String,
) -> Result<(), AppError> {
    manager.resume_task(&app, &task_id).await
}

/// Cancels an active FFmpeg child process, waits for handle release, and deletes temp file.
#[tauri::command]
async fn cancel_compression(
    app: tauri::AppHandle,
    manager: tauri::State<'_, TranscodeManager>,
    task_id: String,
) -> Result<bool, AppError> {
    manager.cancel_task(&app, &task_id).await
}

/// Checks file existence for persisted queue recovery and re-authorizes existing files for `convertFileSrc`.
#[tauri::command]
fn check_files_exist(app: tauri::AppHandle, paths: Vec<String>) -> Vec<bool> {
    paths
        .into_iter()
        .map(|raw| match sidecar::validate_existing_file(&raw) {
            Ok(valid) => {
                let _ = app.asset_protocol_scope().allow_file(&valid);
                true
            }
            Err(_) => false,
        })
        .collect()
}

/// Returns the active application log file path (`app.log`).
#[tauri::command]
fn get_log_file_path() -> Option<String> {
    logger::log_file_path().map(|p| p.to_string_lossy().into_owned())
}

/// Opens or reveals the active application log file in the system file manager.
#[tauri::command]
fn open_log_folder(app: tauri::AppHandle) -> Result<(), AppError> {
    reveal_log_file(&app)
}

/// Shared implementation for the `open_log_folder` command and the Help menu item.
fn reveal_log_file(app: &tauri::AppHandle) -> Result<(), AppError> {
    let Some(log_path) = logger::log_file_path() else {
        return Err(AppError::Opener {
            message: String::from("日志系统尚未初始化"),
        });
    };

    let target = if log_path.exists() {
        log_path
    } else if let Some(parent) = log_path.parent() {
        parent.to_path_buf()
    } else {
        log_path
    };

    app.opener()
        .reveal_item_in_dir(&target)
        .map_err(|err| AppError::Opener {
            message: err.to_string(),
        })?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(HardwareProbeCache::default())
        .manage(ProbeManager::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let log_dir: PathBuf = app
                .path()
                .app_log_dir()
                .or_else(|_| app.path().app_local_data_dir().map(|d| d.join("logs")))
                .unwrap_or_else(|_| std::env::temp_dir().join("SlimClip").join("logs"));
            logger::init(log_dir);
            logger::install_panic_hook();

            let data_dir: PathBuf = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("SlimClip"));
            let temp_registry = Arc::new(TempFileRegistry::init(data_dir));
            temp_registry.cleanup_orphaned_on_startup();

            app.manage(TranscodeManager::new(temp_registry));
            let media_server = match MediaServer::start() {
                Ok(server) => Some(server),
                Err(err) => {
                    logger::warn("media_server", format!("{err}，将回退到默认 Asset 协议"));
                    None
                }
            };
            app.manage(media_server);

            #[cfg(target_os = "macos")]
            match menu::build(app.handle()) {
                Ok(menu) => {
                    if let Err(err) = app.set_menu(menu) {
                        logger::warn("menu", format!("安装中文菜单栏失败: {err}"));
                    }
                }
                Err(err) => logger::warn("menu", format!("构建中文菜单栏失败: {err}")),
            }

            logger::info("app", "SlimClip 初始化完成");
            Ok(())
        });

    #[cfg(target_os = "macos")]
    let builder = builder.on_menu_event(|app, event| {
        if event.id().as_ref() == menu::MENU_ID_OPEN_LOG_FOLDER {
            if let Err(err) = reveal_log_file(app) {
                logger::error("menu", format!("打开日志文件夹失败: {err}"));
            }
        }
    });

    let app = builder
        .invoke_handler(tauri::generate_handler![
            get_sidecar_status,
            allow_asset_file,
            get_media_stream_url,
            reveal_in_folder,
            probe_video,
            cancel_probe,
            detect_hardware_encoders,
            preview_compression_plan,
            start_compression,
            pause_compression,
            resume_compression,
            cancel_compression,
            check_files_exist,
            get_log_file_path,
            open_log_folder
        ])
        .build(tauri::generate_context!())
        .expect("error while building SlimClip application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { .. } | RunEvent::Exit => {
            app_handle.state::<ProbeManager>().terminate_all_sync();
            app_handle.state::<TranscodeManager>().terminate_all_sync();
        }
        _ => {}
    });
}
