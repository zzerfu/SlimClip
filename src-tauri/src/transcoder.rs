use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::{oneshot, watch};

use crate::error::AppError;
use crate::hardware::{self, HardwareProbeCache};
use crate::logger;
use crate::models::{
    CompressionFallbackEvent, CompressionOptions, CompressionProgressEvent, CompressionResult,
    EncoderKind, TaskLifecycleEvent, VideoMetadata,
};
use crate::preset::{self, EncodingPlan};
use crate::process_control;
use crate::sidecar;
use crate::temp_registry::{self, TempFileRegistry};

struct ActiveJobHandle {
    pid: u32,
    temp_path: PathBuf,
    cancelled: Arc<AtomicBool>,
    paused: bool,
    cancel_tx: Option<oneshot::Sender<()>>,
    exited_rx: watch::Receiver<bool>,
}

struct TaskRunGuard {
    task_id: String,
    running_tasks: Arc<Mutex<HashSet<String>>>,
    pre_cancelled: Arc<Mutex<HashSet<String>>>,
}

impl Drop for TaskRunGuard {
    fn drop(&mut self) {
        {
            let mut running = self.running_tasks.lock().expect("running_tasks lock");
            running.remove(&self.task_id);
        }
        let mut pre = self.pre_cancelled.lock().expect("pre_cancelled lock");
        pre.remove(&self.task_id);
    }
}

/// Coordinates active FFmpeg child processes, progress streaming, fallback, and cleanup.
pub struct TranscodeManager {
    active_jobs: Arc<Mutex<HashMap<String, ActiveJobHandle>>>,
    running_tasks: Arc<Mutex<HashSet<String>>>,
    pre_cancelled: Arc<Mutex<HashSet<String>>>,
    output_commit_lock: Mutex<()>,
    temp_registry: Arc<TempFileRegistry>,
}

impl TranscodeManager {
    pub fn new(temp_registry: Arc<TempFileRegistry>) -> Self {
        Self {
            active_jobs: Arc::new(Mutex::new(HashMap::new())),
            running_tasks: Arc::new(Mutex::new(HashSet::new())),
            pre_cancelled: Arc::new(Mutex::new(HashSet::new())),
            output_commit_lock: Mutex::new(()),
            temp_registry,
        }
    }
}

#[derive(Debug, Default, Clone)]
pub struct ProgressAccumulator {
    pub out_time_us: u64,
    pub speed: Option<String>,
    pub fps: Option<f64>,
    pub bitrate: Option<String>,
}

impl ProgressAccumulator {
    /// Applies a single `-progress pipe:1` line. Returns `Some(is_end)` when a `progress=` boundary arrives.
    pub fn apply_line(&mut self, line: &str) -> Option<bool> {
        let (key, raw_val) = line.trim().split_once('=')?;
        let val = raw_val.trim();

        match key {
            "out_time_us" => {
                if let Ok(us) = val.parse::<u64>() {
                    self.out_time_us = us;
                }
            }
            "out_time_ms" => {
                if self.out_time_us == 0 {
                    if let Ok(us) = val.parse::<u64>() {
                        self.out_time_us = us;
                    }
                }
            }
            "speed" => {
                if val != "N/A" && !val.is_empty() {
                    self.speed = Some(val.to_string());
                }
            }
            "fps" => {
                if let Ok(parsed) = val.parse::<f64>() {
                    if parsed.is_finite() && parsed > 0.0 {
                        self.fps = Some(parsed);
                    }
                }
            }
            "bitrate" => {
                if val != "N/A" && !val.is_empty() {
                    self.bitrate = Some(val.to_string());
                }
            }
            "progress" => {
                return Some(val == "end");
            }
            _ => {}
        }

        None
    }

    /// Computes percentage against total duration (clamped to `[0.0, 99.9]` during active encoding).
    pub fn to_event(
        &self,
        task_id: &str,
        total_duration_us: u64,
        encoder_used: EncoderKind,
        used_fallback: bool,
    ) -> CompressionProgressEvent {
        let percent = if total_duration_us > 0 {
            ((self.out_time_us as f64 / total_duration_us as f64) * 100.0).clamp(0.0, 99.9)
        } else {
            0.0
        };

        CompressionProgressEvent {
            task_id: task_id.to_string(),
            percent,
            out_time_us: self.out_time_us,
            total_duration_us,
            speed: self.speed.clone(),
            fps: self.fps,
            bitrate: self.bitrate.clone(),
            encoder_used,
            used_fallback,
        }
    }
}

/// Classification of a failed hardware-encoding attempt so single-file or I/O errors
/// never permanently poison session hardware acceleration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HardwareFailureDisposition {
    AbortNoFallback,
    FallbackTaskOnly,
    DemoteSessionAndFallback,
}

/// Classifies FFmpeg failure output into I/O/input abort, driver-level demotion, or per-task fallback.
pub fn classify_hardware_failure(stderr: &str) -> HardwareFailureDisposition {
    let lower = stderr.to_ascii_lowercase();

    // Check driver/device unavailability first because errors such as
    // "Cannot load libcuda.so.1: No such file or directory" mention missing libraries.
    const DEMOTE_PATTERNS: &[&str] = &[
        "cannot load libcuda",
        "cannot load nvcuda",
        "minimum required nvidia driver",
        "nvenc api version",
        "driver does not support",
        "no capable devices found",
        "incompatible client key",
        "unsupported device",
        "cannot init cuda",
        "error initializing an mfx session",
        "mfx_err_unsupported",
        "failed to create a vaapi device",
        "cannot open the qsv",
        "no qsv device",
        "amf failed to initialise",
        "dll amfrt",
        "amf_not_supported",
        "failed to create amf",
    ];
    if DEMOTE_PATTERNS.iter().any(|pat| lower.contains(pat)) {
        return HardwareFailureDisposition::DemoteSessionAndFallback;
    }

    const ABORT_PATTERNS: &[&str] = &[
        "no space left on device",
        "disk full",
        "not enough space",
        "permission denied",
        "access is denied",
        "read-only file system",
        "no such file or directory",
        "cannot find the file",
        "cannot find the path",
        "is a directory",
        "filename too long",
        "invalid data found when processing input",
        "moov atom not found",
        "ebml header parsing failed",
        "i/o error",
        "input/output error",
        "error splitting the argument list",
        "no such filter",
        "unable to choose an output format",
    ];
    if ABORT_PATTERNS.iter().any(|pat| lower.contains(pat)) {
        return HardwareFailureDisposition::AbortNoFallback;
    }

    HardwareFailureDisposition::FallbackTaskOnly
}

fn emit_lifecycle(app: &AppHandle, task_id: &str, status: &str, message: Option<String>) {
    let _ = app.emit(
        "compression:status",
        TaskLifecycleEvent {
            task_id: task_id.to_string(),
            status: status.to_string(),
            message,
        },
    );
}

impl TranscodeManager {
    async fn cleanup_and_unregister_async(&self, temp_path: &Path) {
        if temp_registry::cleanup_temp_file_async(temp_path).await {
            self.temp_registry.unregister(temp_path);
        }
    }

    fn cleanup_and_unregister_sync(&self, temp_path: &Path) {
        if temp_registry::cleanup_temp_file_with_retry(temp_path) {
            self.temp_registry.unregister(temp_path);
        }
    }

    fn finish_job(&self, task_id: &str, exited_tx: &watch::Sender<bool>) {
        {
            let mut jobs = self.active_jobs.lock().expect("active_jobs lock");
            jobs.remove(task_id);
        }
        let _ = exited_tx.send(true);
    }

    fn try_reserve_task(&self, task_id: &str) -> Result<TaskRunGuard, AppError> {
        {
            let mut running = self.running_tasks.lock().expect("running_tasks lock");
            if !running.insert(task_id.to_string()) {
                return Err(AppError::TaskAlreadyRunning {
                    task_id: task_id.to_string(),
                });
            }
        }
        {
            let mut pre = self.pre_cancelled.lock().expect("pre_cancelled lock");
            pre.remove(task_id);
        }
        Ok(TaskRunGuard {
            task_id: task_id.to_string(),
            running_tasks: Arc::clone(&self.running_tasks),
            pre_cancelled: Arc::clone(&self.pre_cancelled),
        })
    }

    fn take_pre_cancelled(&self, task_id: &str) -> bool {
        let mut pre = self.pre_cancelled.lock().expect("pre_cancelled lock");
        pre.remove(task_id)
    }

    /// Executes a single transcode task with automatic hardware -> verified software fallback & cache write-back.
    pub async fn run_task(
        &self,
        app: &AppHandle,
        cache: &HardwareProbeCache,
        task_id: &str,
        raw_input_path: &str,
        metadata: &VideoMetadata,
        options: &CompressionOptions,
    ) -> Result<CompressionResult, AppError> {
        let _run_guard = self.try_reserve_task(task_id)?;
        let capability = cache.get_or_probe(false).await?;
        let input_path = sidecar::validate_existing_file(raw_input_path)?;
        let (final_output_path, temp_path) =
            preset::resolve_output_and_temp_paths(&input_path, options.output_dir.as_deref())?;

        let primary_encoder =
            hardware::select_encoder(&capability, options.codec, options.prefer_hardware)?;
        let started = Instant::now();

        logger::info(
            "transcoder",
            format!(
                "开始任务 {task_id}: {} -> {} (首选编码器: {})",
                input_path.display(),
                final_output_path.display(),
                hardware::encoder_ffmpeg_name(primary_encoder)
            ),
        );

        let primary_plan = preset::build_encoding_plan(
            metadata,
            options,
            primary_encoder,
            capability.supports_hdr_tonemap,
        );
        if let Some(ref blocking_msg) = primary_plan.blocking_error {
            logger::error(
                "transcoder",
                format!("任务 {task_id} 已阻止执行: {blocking_msg}"),
            );
            return Err(AppError::TranscodeFailed {
                message: blocking_msg.clone(),
            });
        }

        self.temp_registry.register(&temp_path);
        let primary_attempt = self
            .execute_single_pass(
                app,
                task_id,
                &input_path,
                &temp_path,
                metadata.duration_us,
                &primary_plan,
                false,
            )
            .await;

        let used_encoder = match primary_attempt {
            Ok(()) => (primary_encoder, false),
            Err(AppError::TaskCancelled) => {
                self.cleanup_and_unregister_async(&temp_path).await;
                return Err(AppError::TaskCancelled);
            }
            Err(primary_err) if hardware::is_hardware_encoder(primary_encoder) => {
                self.cleanup_and_unregister_async(&temp_path).await;
                let reason = primary_err.to_string();
                let disposition = classify_hardware_failure(&reason);

                if disposition == HardwareFailureDisposition::AbortNoFallback {
                    logger::error(
                        "transcoder",
                        format!(
                            "任务 {task_id} 遇到非编码器错误（I/O、源文件或参数异常），终止任务且不禁用硬件加速: {reason}"
                        ),
                    );
                    return Err(primary_err);
                }

                let should_demote = match disposition {
                    HardwareFailureDisposition::DemoteSessionAndFallback => true,
                    HardwareFailureDisposition::FallbackTaskOnly => {
                        !hardware::probe_encoder_live(primary_encoder).await
                    }
                    HardwareFailureDisposition::AbortNoFallback => false,
                };

                let updated_cap = if should_demote {
                    let cap_opt = cache.mark_encoder_failed(primary_encoder, &reason).await;
                    if let Some(ref cap) = cap_opt {
                        let _ = app.emit("hardware:updated", cap);
                    }
                    cap_opt
                } else {
                    None
                };

                let effective_cap = updated_cap.as_ref().unwrap_or(&capability);
                let Some(fallback_encoder) = hardware::select_fallback_encoder(
                    effective_cap,
                    options.codec,
                    primary_encoder,
                ) else {
                    logger::error(
                        "transcoder",
                        format!(
                            "任务 {task_id} 硬编失败且当前 FFmpeg 缺少可用的回退编码器: {reason}"
                        ),
                    );
                    return Err(AppError::TranscodeFailed {
                        message: format!(
                            "硬件编码 ({}) 失败且当前 FFmpeg 未内置可用的软编回退编码器: {reason}",
                            hardware::encoder_ffmpeg_name(primary_encoder)
                        ),
                    });
                };

                logger::warn(
                    "transcoder",
                    format!(
                        "任务 {task_id} 编码器 {} 失败（会话级降级={}，原因: {reason}），仅当前任务回退至 {}",
                        hardware::encoder_ffmpeg_name(primary_encoder),
                        should_demote,
                        hardware::encoder_ffmpeg_name(fallback_encoder)
                    ),
                );

                let _ = app.emit(
                    "compression:fallback",
                    CompressionFallbackEvent {
                        task_id: task_id.to_string(),
                        failed_encoder: primary_encoder,
                        fallback_encoder,
                        reason,
                        session_demoted: should_demote,
                    },
                );

                let fallback_plan = preset::build_encoding_plan(
                    metadata,
                    options,
                    fallback_encoder,
                    effective_cap.supports_hdr_tonemap,
                );
                if let Some(ref blocking_msg) = fallback_plan.blocking_error {
                    logger::error(
                        "transcoder",
                        format!("任务 {task_id} 回退计划已阻止执行: {blocking_msg}"),
                    );
                    return Err(AppError::TranscodeFailed {
                        message: blocking_msg.clone(),
                    });
                }

                self.temp_registry.register(&temp_path);
                self.execute_single_pass(
                    app,
                    task_id,
                    &input_path,
                    &temp_path,
                    metadata.duration_us,
                    &fallback_plan,
                    true,
                )
                .await?;

                (fallback_encoder, true)
            }
            Err(err) => {
                self.cleanup_and_unregister_async(&temp_path).await;
                logger::error("transcoder", format!("任务 {task_id} 失败: {err}"));
                return Err(err);
            }
        };

        if self.take_pre_cancelled(task_id) {
            self.cleanup_and_unregister_async(&temp_path).await;
            emit_lifecycle(app, task_id, "cancelled", None);
            return Err(AppError::TaskCancelled);
        }

        let committed_output = {
            let _commit_guard = self.output_commit_lock.lock().expect("output_commit_lock");
            let candidate = if final_output_path.exists() || final_output_path == input_path {
                let target_dir = final_output_path.parent().unwrap_or_else(|| Path::new("."));
                preset::resolve_non_colliding_output_path(&input_path, target_dir)
            } else {
                final_output_path.clone()
            };

            match std::fs::rename(&temp_path, &candidate) {
                Ok(()) => {
                    self.temp_registry.unregister(&temp_path);
                    Ok(candidate)
                }
                Err(_) => std::fs::copy(&temp_path, &candidate).map(|_| candidate),
            }
        };

        let final_output_path = match committed_output {
            Ok(path) => {
                if temp_path.exists() {
                    self.cleanup_and_unregister_async(&temp_path).await;
                }
                path
            }
            Err(copy_err) => {
                self.cleanup_and_unregister_async(&temp_path).await;
                return Err(AppError::Io(copy_err));
            }
        };

        if let Err(err) = app.asset_protocol_scope().allow_file(&final_output_path) {
            logger::warn(
                "transcoder",
                format!(
                    "授权输出文件 {} 至 Asset Protocol 失败: {err}",
                    final_output_path.display()
                ),
            );
        }

        let output_size_bytes = std::fs::metadata(&final_output_path)?.len();
        let input_size_bytes = metadata.file_size_bytes.max(1);
        let compression_ratio = output_size_bytes as f64 / input_size_bytes as f64;
        let elapsed_ms = started.elapsed().as_millis() as u64;

        logger::info(
            "transcoder",
            format!(
                "任务 {task_id} 完成 ({}ms): {} -> {} bytes (编码器: {:?}, 回退: {})",
                elapsed_ms,
                metadata.file_size_bytes,
                output_size_bytes,
                used_encoder.0,
                used_encoder.1
            ),
        );

        emit_lifecycle(app, task_id, "completed", None);

        Ok(CompressionResult {
            task_id: task_id.to_string(),
            input_path: input_path.to_string_lossy().into_owned(),
            output_path: final_output_path.to_string_lossy().into_owned(),
            input_size_bytes: metadata.file_size_bytes,
            output_size_bytes,
            compression_ratio,
            encoder_used: used_encoder.0,
            used_fallback: used_encoder.1,
            elapsed_ms,
        })
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_single_pass(
        &self,
        app: &AppHandle,
        task_id: &str,
        input_path: &Path,
        temp_path: &Path,
        total_duration_us: u64,
        plan: &EncodingPlan,
        used_fallback: bool,
    ) -> Result<(), AppError> {
        if self.take_pre_cancelled(task_id) {
            self.cleanup_and_unregister_async(temp_path).await;
            return Err(AppError::TaskCancelled);
        }

        let mut cmd = sidecar::build_tokio_ffmpeg_command()?;
        cmd.args(&plan.pre_input_args)
            .arg("-i")
            .arg(input_path)
            .args(&plan.post_input_args)
            .arg(temp_path)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut child = cmd.spawn().map_err(|err| AppError::ProcessSpawn {
            message: format!("启动 FFmpeg 转码进程失败: {err}"),
        })?;

        let pid = child.id().ok_or_else(|| AppError::ProcessSpawn {
            message: String::from("未能获取 FFmpeg 子进程 PID"),
        })?;

        let stdout = child.stdout.take().ok_or_else(|| AppError::ProcessSpawn {
            message: String::from("无法接管 FFmpeg stdout 进度管道"),
        })?;
        let stderr = child.stderr.take();

        let stderr_handle = tokio::spawn(async move {
            match stderr {
                Some(err_pipe) => sidecar::drain_pipe_bounded(err_pipe, 8 * 1024, 56 * 1024)
                    .await
                    .trim()
                    .to_string(),
                None => String::new(),
            }
        });

        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        let cancelled = Arc::new(AtomicBool::new(false));
        let (exited_tx, exited_rx) = watch::channel(false);
        let duplicate_active = {
            let mut jobs = self.active_jobs.lock().expect("active_jobs lock");
            match jobs.entry(task_id.to_string()) {
                Entry::Vacant(slot) => {
                    slot.insert(ActiveJobHandle {
                        pid,
                        temp_path: temp_path.to_path_buf(),
                        cancelled: Arc::clone(&cancelled),
                        paused: false,
                        cancel_tx: Some(cancel_tx),
                        exited_rx,
                    });
                    false
                }
                Entry::Occupied(_) => true,
            }
        };

        if duplicate_active {
            let _ = child.start_kill();
            let _ = tokio::task::spawn_blocking(move || process_control::kill_process_by_pid(pid))
                .await;
            let _ = child.wait().await;
            let _ = stderr_handle.await;
            return Err(AppError::TaskAlreadyRunning {
                task_id: task_id.to_string(),
            });
        }

        let mut was_cancelled = self.take_pre_cancelled(task_id);
        if was_cancelled {
            cancelled.store(true, Ordering::SeqCst);
        } else {
            emit_lifecycle(app, task_id, "running", None);

            let mut lines = BufReader::new(stdout).lines();
            let mut accumulator = ProgressAccumulator::default();
            let mut last_emit: Option<Instant> = None;

            loop {
                tokio::select! {
                    biased;
                    _ = &mut cancel_rx => {
                        was_cancelled = true;
                        break;
                    }
                    line_res = lines.next_line() => {
                        match line_res {
                            Ok(Some(line)) => {
                                if let Some(is_end) = accumulator.apply_line(&line) {
                                    let should_emit = is_end
                                        || last_emit
                                            .is_none_or(|t| t.elapsed() >= Duration::from_millis(100));
                                    if should_emit {
                                        last_emit = Some(Instant::now());
                                        let event = accumulator.to_event(
                                            task_id,
                                            total_duration_us,
                                            plan.encoder,
                                            used_fallback,
                                        );
                                        let _ = app.emit("compression:progress", event);
                                    }
                                }
                            }
                            Ok(None) => break,
                            Err(err) => {
                                logger::warn(
                                    "transcoder",
                                    format!("读取 FFmpeg 进度管道失败 (任务 {task_id}): {err}"),
                                );
                                break;
                            }
                        }
                    }
                }
            }
        }

        if was_cancelled || cancelled.load(Ordering::SeqCst) {
            let _ = child.start_kill();
            let _ = tokio::task::spawn_blocking(move || process_control::kill_process_by_pid(pid))
                .await;
            let _ = child.wait().await;
            let _ = stderr_handle.await;
            self.cleanup_and_unregister_async(temp_path).await;
            self.finish_job(task_id, &exited_tx);
            return Err(AppError::TaskCancelled);
        }

        let status = match child.wait().await {
            Ok(status) => status,
            Err(err) => {
                let _ = stderr_handle.await;
                self.cleanup_and_unregister_async(temp_path).await;
                self.finish_job(task_id, &exited_tx);
                return Err(AppError::TranscodeFailed {
                    message: format!("等待 FFmpeg 进程退出失败: {err}"),
                });
            }
        };

        let stderr_text = stderr_handle.await.unwrap_or_default();

        if cancelled.load(Ordering::SeqCst) {
            self.cleanup_and_unregister_async(temp_path).await;
            self.finish_job(task_id, &exited_tx);
            return Err(AppError::TaskCancelled);
        }

        if !status.success() {
            self.cleanup_and_unregister_async(temp_path).await;
            self.finish_job(task_id, &exited_tx);
            let detail = if stderr_text.is_empty() {
                format!("FFmpeg 异常退出（退出码: {:?}）", status.code())
            } else {
                stderr_text
            };
            return Err(AppError::TranscodeFailed { message: detail });
        }

        self.finish_job(task_id, &exited_tx);
        Ok(())
    }

    async fn set_pause_state(
        &self,
        app: &AppHandle,
        task_id: &str,
        target_paused: bool,
    ) -> Result<(), AppError> {
        let pid = {
            let mut jobs = self.active_jobs.lock().expect("active_jobs lock");
            let job = jobs
                .get_mut(task_id)
                .ok_or_else(|| AppError::TaskNotFound {
                    task_id: task_id.to_string(),
                })?;
            if job.paused == target_paused {
                return Ok(());
            }
            job.paused = target_paused;
            job.pid
        };

        let res = tokio::task::spawn_blocking(move || {
            if target_paused {
                process_control::pause_process(pid)
            } else {
                process_control::resume_process(pid)
            }
        })
        .await
        .map_err(|err| AppError::ProcessControl {
            message: format!("执行进程生命周期操作失败: {err}"),
        })?;

        if let Err(err) = res {
            let mut jobs = self.active_jobs.lock().expect("active_jobs lock");
            if let Some(job) = jobs.get_mut(task_id) {
                if job.pid == pid {
                    job.paused = !target_paused;
                }
            }
            return Err(err);
        }

        if target_paused {
            logger::info("transcoder", format!("任务 {task_id} 已暂停 (PID {pid})"));
            emit_lifecycle(app, task_id, "paused", None);
        } else {
            logger::info(
                "transcoder",
                format!("任务 {task_id} 已恢复运行 (PID {pid})"),
            );
            emit_lifecycle(app, task_id, "running", None);
        }
        Ok(())
    }

    /// Suspends an active FFmpeg child process (`SIGSTOP` on Unix, `NtSuspendProcess` on Windows).
    pub async fn pause_task(&self, app: &AppHandle, task_id: &str) -> Result<(), AppError> {
        self.set_pause_state(app, task_id, true).await
    }

    /// Resumes a paused FFmpeg child process (`SIGCONT` on Unix, `NtResumeProcess` on Windows).
    pub async fn resume_task(&self, app: &AppHandle, task_id: &str) -> Result<(), AppError> {
        self.set_pause_state(app, task_id, false).await
    }

    /// Terminates an active FFmpeg child process, waits for handle release, and deletes temp file.
    /// Returns `Ok(true)` if an active/pending task was cancelled, or `Ok(false)` if already finished.
    pub async fn cancel_task(&self, app: &AppHandle, task_id: &str) -> Result<bool, AppError> {
        let active_handle = {
            let mut jobs = self.active_jobs.lock().expect("active_jobs lock");
            jobs.get_mut(task_id).map(|job| {
                job.cancelled.store(true, Ordering::SeqCst);
                (
                    job.pid,
                    job.temp_path.clone(),
                    job.cancel_tx.take(),
                    job.exited_rx.clone(),
                )
            })
        };

        let Some((pid, temp_path, cancel_tx, mut exited_rx)) = active_handle else {
            let is_running = {
                let running = self.running_tasks.lock().expect("running_tasks lock");
                running.contains(task_id)
            };
            if is_running {
                {
                    let mut pre = self.pre_cancelled.lock().expect("pre_cancelled lock");
                    pre.insert(task_id.to_string());
                }
                logger::info(
                    "transcoder",
                    format!("任务 {task_id} 处于准备/切换阶段，已登记取消标记"),
                );
                return Ok(true);
            }

            logger::info(
                "transcoder",
                format!("忽略取消请求：任务 {task_id} 已结束或未在运行"),
            );
            return Ok(false);
        };

        if let Some(tx) = cancel_tx {
            let _ = tx.send(());
        }

        let _ =
            tokio::task::spawn_blocking(move || process_control::kill_process_by_pid(pid)).await;

        // Wait for `execute_single_pass` to reap the child process before defensive temp cleanup.
        let _ =
            tokio::time::timeout(Duration::from_secs(3), exited_rx.wait_for(|&done| done)).await;

        self.cleanup_and_unregister_async(&temp_path).await;
        emit_lifecycle(app, task_id, "cancelled", None);
        logger::info(
            "transcoder",
            format!("任务 {task_id} 已取消并确认子进程 PID {pid} 释放文件句柄"),
        );
        Ok(true)
    }

    /// Synchronously terminates all active FFmpeg child processes and deletes temp files on app exit.
    pub fn terminate_all_sync(&self) {
        struct DrainedJob {
            pid: u32,
            temp_path: PathBuf,
            cancelled: Arc<AtomicBool>,
            cancel_tx: Option<oneshot::Sender<()>>,
        }

        let drained: Vec<DrainedJob> = {
            let mut jobs = self.active_jobs.lock().expect("active_jobs lock");
            jobs.drain()
                .map(|(_, mut job)| {
                    job.cancelled.store(true, Ordering::SeqCst);
                    DrainedJob {
                        pid: job.pid,
                        temp_path: job.temp_path,
                        cancelled: job.cancelled,
                        cancel_tx: job.cancel_tx.take(),
                    }
                })
                .collect()
        };

        for job in drained {
            job.cancelled.store(true, Ordering::SeqCst);
            if let Some(tx) = job.cancel_tx {
                let _ = tx.send(());
            }
            process_control::kill_process_by_pid(job.pid);
            self.cleanup_and_unregister_sync(&job.temp_path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ffmpeg_progress_blocks_and_clamps_percent() {
        let mut acc = ProgressAccumulator::default();
        assert_eq!(acc.apply_line("frame=120"), None);
        assert_eq!(acc.apply_line("fps=58.5"), None);
        assert_eq!(acc.apply_line("bitrate=1420.3kbits/s"), None);
        assert_eq!(acc.apply_line("out_time_us=5000000"), None);
        assert_eq!(acc.apply_line("speed=2.45x"), None);
        assert_eq!(acc.apply_line("progress=continue"), Some(false));

        let ev = acc.to_event("task-1", 10_000_000, EncoderKind::H264Videotoolbox, false);
        assert!((ev.percent - 50.0).abs() < 1e-6);
        assert_eq!(ev.out_time_us, 5_000_000);
        assert_eq!(ev.speed.as_deref(), Some("2.45x"));
        assert_eq!(ev.fps, Some(58.5));
        assert_eq!(ev.bitrate.as_deref(), Some("1420.3kbits/s"));

        assert_eq!(acc.apply_line("fps=N/A"), None);
        assert_eq!(acc.apply_line("speed=N/A"), None);
        assert_eq!(acc.apply_line("out_time_us=12000000"), None);
        assert_eq!(acc.apply_line("progress=end"), Some(true));

        let clamped = acc.to_event("task-1", 10_000_000, EncoderKind::Libx264, true);
        assert!((clamped.percent - 99.9).abs() < 1e-6);
        assert!(clamped.used_fallback);
    }

    #[test]
    fn rejects_duplicate_task_reservation_until_guard_drops() {
        let unique = uuid::Uuid::new_v4();
        let data_dir = std::env::temp_dir().join(format!("vc_transcoder_guard_{unique}"));
        let registry = Arc::new(TempFileRegistry::init(data_dir.clone()));
        let manager = TranscodeManager::new(registry);

        let guard = manager
            .try_reserve_task("dup-task-1")
            .expect("initial reservation must succeed");

        let dup_err = manager
            .try_reserve_task("dup-task-1")
            .err()
            .expect("duplicate reservation while active must fail");
        assert!(matches!(dup_err, AppError::TaskAlreadyRunning { .. }));

        drop(guard);

        let guard_again = manager
            .try_reserve_task("dup-task-1")
            .expect("reservation after drop must succeed");
        drop(guard_again);

        let _ = std::fs::remove_dir_all(&data_dir);
    }

    #[test]
    fn pre_cancel_flag_is_consumed_once_and_cleared_on_guard_drop() {
        let unique = uuid::Uuid::new_v4();
        let data_dir = std::env::temp_dir().join(format!("vc_transcoder_precancel_{unique}"));
        let registry = Arc::new(TempFileRegistry::init(data_dir.clone()));
        let manager = TranscodeManager::new(registry);

        let guard = manager
            .try_reserve_task("task-pre-1")
            .expect("reserve task");

        {
            let mut pre = manager.pre_cancelled.lock().expect("pre_cancelled lock");
            pre.insert(String::from("task-pre-1"));
        }
        assert!(manager.take_pre_cancelled("task-pre-1"));
        assert!(!manager.take_pre_cancelled("task-pre-1"));

        {
            let mut pre = manager.pre_cancelled.lock().expect("pre_cancelled lock");
            pre.insert(String::from("task-pre-1"));
        }
        drop(guard);
        assert!(!manager.take_pre_cancelled("task-pre-1"));

        let _ = std::fs::remove_dir_all(&data_dir);
    }

    #[test]
    fn classifies_hardware_failures_accurately() {
        assert_eq!(
            classify_hardware_failure("av_interleaved_write_frame(): No space left on device"),
            HardwareFailureDisposition::AbortNoFallback
        );
        assert_eq!(
            classify_hardware_failure("/out/video.mp4: Permission denied"),
            HardwareFailureDisposition::AbortNoFallback
        );
        assert_eq!(
            classify_hardware_failure(
                "moov atom not found / Invalid data found when processing input"
            ),
            HardwareFailureDisposition::AbortNoFallback
        );
        assert_eq!(
            classify_hardware_failure("[h264_nvenc] Cannot load libcuda.so.1"),
            HardwareFailureDisposition::DemoteSessionAndFallback
        );
        assert_eq!(
            classify_hardware_failure("[h264_qsv] Error initializing an MFX session: -3"),
            HardwareFailureDisposition::DemoteSessionAndFallback
        );
        assert_eq!(
            classify_hardware_failure("[h264_amf] DLL amfrt64.dll failed to open"),
            HardwareFailureDisposition::DemoteSessionAndFallback
        );
        assert_eq!(
            classify_hardware_failure("[h264_videotoolbox] Error: frame size exceeds level limit"),
            HardwareFailureDisposition::FallbackTaskOnly
        );
        assert_eq!(
            classify_hardware_failure(
                "Could not write header for output file #0 (incorrect codec parameters ?): Invalid argument"
            ),
            HardwareFailureDisposition::FallbackTaskOnly
        );
        assert_eq!(
            classify_hardware_failure(
                "Could not write header for output file #0: No space left on device"
            ),
            HardwareFailureDisposition::AbortNoFallback
        );
        assert_eq!(
            classify_hardware_failure(
                "[h264_nvenc] Cannot load libcuda.so.1: No such file or directory"
            ),
            HardwareFailureDisposition::DemoteSessionAndFallback
        );
        assert_eq!(
            classify_hardware_failure("[h264_qsv] Unrecognized option 'global_quality'"),
            HardwareFailureDisposition::FallbackTaskOnly
        );
    }
}
