use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use crate::logger;

const RETRY_BACKOFF_MS: [u64; 5] = [50, 100, 150, 250, 400];

/// Returns `true` only for managed temporary files created by SlimClip.
pub fn is_managed_temp_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| name.starts_with(".vc_tmp_") && name.ends_with(".mp4"))
}

/// Deletes a temporary file with bounded retries to wait out OS handle release (especially on Windows).
/// Returns `true` if deleted or already nonexistent, `false` if deletion stayed blocked.
pub fn cleanup_temp_file_with_retry(path: &Path) -> bool {
    if !path.exists() {
        return true;
    }

    for (idx, delay_ms) in RETRY_BACKOFF_MS.iter().enumerate() {
        match fs::remove_file(path) {
            Ok(()) => return true,
            Err(_) if !path.exists() => return true,
            Err(err) => {
                if idx + 1 == RETRY_BACKOFF_MS.len() {
                    logger::warn(
                        "temp_registry",
                        format!(
                            "删除临时文件仍被占用，保留至下次启动清理 {}: {err}",
                            path.display()
                        ),
                    );
                    return false;
                }
                std::thread::sleep(Duration::from_millis(*delay_ms));
            }
        }
    }

    !path.exists()
}

/// Asynchronous variant of `cleanup_temp_file_with_retry` that avoids blocking Tokio worker threads.
pub async fn cleanup_temp_file_async(path: &Path) -> bool {
    if !path.exists() {
        return true;
    }

    for (idx, delay_ms) in RETRY_BACKOFF_MS.iter().enumerate() {
        match fs::remove_file(path) {
            Ok(()) => return true,
            Err(_) if !path.exists() => return true,
            Err(err) => {
                if idx + 1 == RETRY_BACKOFF_MS.len() {
                    logger::warn(
                        "temp_registry",
                        format!(
                            "异步删除临时文件失败，保留至下次启动清理 {}: {err}",
                            path.display()
                        ),
                    );
                    return false;
                }
                tokio::time::sleep(Duration::from_millis(*delay_ms)).await;
            }
        }
    }

    !path.exists()
}

/// Persistent ledger of active `.vc_tmp_*.mp4` files for crash/force-quit recovery cleanup.
pub struct TempFileRegistry {
    ledger_path: PathBuf,
    paths: Mutex<HashSet<PathBuf>>,
}

impl TempFileRegistry {
    pub fn init(app_data_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&app_data_dir);
        let ledger_path = app_data_dir.join("pending_temps.json");
        let initial = load_ledger(&ledger_path);

        Self {
            ledger_path,
            paths: Mutex::new(initial),
        }
    }

    pub fn register(&self, temp_path: &Path) {
        if !is_managed_temp_file(temp_path) {
            return;
        }
        let mut guard = self.paths.lock().expect("temp registry lock");
        if guard.insert(temp_path.to_path_buf()) {
            persist_ledger(&self.ledger_path, &guard);
        }
    }

    pub fn unregister(&self, temp_path: &Path) {
        let mut guard = self.paths.lock().expect("temp registry lock");
        if guard.remove(temp_path) {
            persist_ledger(&self.ledger_path, &guard);
        }
    }

    /// Cleans up orphaned `.vc_tmp_*.mp4` files left behind by prior crashes or force-quits.
    pub fn cleanup_orphaned_on_startup(&self) -> usize {
        let recorded: Vec<PathBuf> = {
            let guard = self.paths.lock().expect("temp registry lock");
            guard.iter().cloned().collect()
        };

        if recorded.is_empty() {
            return 0;
        }

        let mut cleaned_count = 0usize;
        let mut still_locked = HashSet::new();
        let mut dirs_to_scan = HashSet::new();

        for path in &recorded {
            if let Some(parent) = path.parent() {
                dirs_to_scan.insert(parent.to_path_buf());
            }

            if !is_managed_temp_file(path) {
                continue;
            }

            if path.exists() {
                if cleanup_temp_file_with_retry(path) {
                    cleaned_count += 1;
                } else {
                    still_locked.insert(path.clone());
                }
            }
        }

        for dir in dirs_to_scan {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let candidate = entry.path();
                if is_managed_temp_file(&candidate) && candidate.is_file() {
                    if cleanup_temp_file_with_retry(&candidate) {
                        cleaned_count += 1;
                    } else {
                        still_locked.insert(candidate);
                    }
                }
            }
        }

        {
            let mut guard = self.paths.lock().expect("temp registry lock");
            *guard = still_locked;
            persist_ledger(&self.ledger_path, &guard);
        }

        if cleaned_count > 0 {
            logger::info(
                "temp_registry",
                format!("启动清理：已回收 {cleaned_count} 个异常中断残留的临时视频文件"),
            );
        }

        cleaned_count
    }
}

fn load_ledger(ledger_path: &Path) -> HashSet<PathBuf> {
    let Ok(raw) = fs::read_to_string(ledger_path) else {
        return HashSet::new();
    };
    match serde_json::from_str::<Vec<String>>(&raw) {
        Ok(items) => items.into_iter().map(PathBuf::from).collect(),
        Err(err) => {
            logger::warn(
                "temp_registry",
                format!(
                    "解析临时文件账本失败，将重置 {}: {err}",
                    ledger_path.display()
                ),
            );
            HashSet::new()
        }
    }
}

fn persist_ledger(ledger_path: &Path, paths: &HashSet<PathBuf>) {
    let list: Vec<String> = paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let Ok(json) = serde_json::to_string(&list) else {
        return;
    };

    let tmp_ledger = ledger_path.with_extension("json.tmp");
    if fs::write(&tmp_ledger, &json).is_ok() && fs::rename(&tmp_ledger, ledger_path).is_err() {
        let _ = fs::remove_file(&tmp_ledger);
        let _ = fs::write(ledger_path, json);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_cleanup_removes_orphaned_temp_files_only() {
        let unique = uuid::Uuid::new_v4();
        let root = std::env::temp_dir().join(format!("vc_temp_reg_{unique}"));
        let data_dir = root.join("app_data");
        let output_dir = root.join("videos");
        fs::create_dir_all(&output_dir).expect("create output dir");

        let orphan_1 = output_dir.join(".vc_tmp_orphan1.mp4");
        let orphan_2 = output_dir.join(".vc_tmp_orphan2.mp4");
        let user_video = output_dir.join("holiday.mp4");
        fs::write(&orphan_1, b"partial1").expect("write orphan1");
        fs::write(&orphan_2, b"partial2").expect("write orphan2");
        fs::write(&user_video, b"keep").expect("write user video");

        {
            let registry = TempFileRegistry::init(data_dir.clone());
            registry.register(&orphan_1);
        }

        // Simulate restart in a fresh registry instance.
        let restarted = TempFileRegistry::init(data_dir.clone());
        let cleaned = restarted.cleanup_orphaned_on_startup();
        assert_eq!(cleaned, 2);
        assert!(!orphan_1.exists());
        assert!(!orphan_2.exists());
        assert!(user_video.exists());

        // Subsequent startup should find 0 leftovers.
        assert_eq!(restarted.cleanup_orphaned_on_startup(), 0);

        let _ = fs::remove_dir_all(&root);
    }
}
