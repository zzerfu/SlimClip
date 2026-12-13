use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;

struct FileLogger {
    log_path: PathBuf,
}

static LOGGER: OnceLock<Mutex<FileLogger>> = OnceLock::new();
static PANIC_HOOK_ONCE: Once = Once::new();

/// Formats Unix epoch seconds into UTC ISO-8601 (`YYYY-MM-DDTHH:MM:SSZ`) using civil calendar math.
pub fn format_utc_timestamp(epoch_secs: u64) -> String {
    let days = (epoch_secs / 86_400) as i64;
    let rem = epoch_secs % 86_400;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;

    // Howard Hinnant's civil-from-days algorithm relative to 1970-01-01.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if month <= 2 { 1 } else { 0 };

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{min:02}:{sec:02}Z")
}

fn current_timestamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format_utc_timestamp(secs)
}

fn backup_path_for(log_path: &Path) -> PathBuf {
    let mut os = log_path.as_os_str().to_os_string();
    os.push(".1");
    PathBuf::from(os)
}

pub fn rotate_if_needed(log_path: &Path, max_bytes: u64) {
    let Ok(meta) = fs::metadata(log_path) else {
        return;
    };
    if meta.len() < max_bytes {
        return;
    }

    let backup = backup_path_for(log_path);
    let _ = fs::remove_file(&backup);
    let _ = fs::rename(log_path, &backup);
}

impl FileLogger {
    fn write_line(&self, line: &str) {
        rotate_if_needed(&self.log_path, MAX_LOG_BYTES);
        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.log_path)
        {
            let _ = writeln!(file, "{line}");
        }
    }
}

/// Initializes the rotating file logger inside `log_dir/app.log`.
pub fn init(log_dir: PathBuf) -> PathBuf {
    let _ = fs::create_dir_all(&log_dir);
    let log_path = log_dir.join("app.log");

    let logger = LOGGER.get_or_init(|| {
        if let Ok(mut file) = File::options().create(true).append(true).open(&log_path) {
            let ts = current_timestamp();
            let _ = writeln!(
                file,
                "[{ts}] [INFO] [logger] SlimClip 日志系统已就绪: {}",
                log_path.display()
            );
        }
        Mutex::new(FileLogger {
            log_path: log_path.clone(),
        })
    });

    logger
        .lock()
        .map(|guard| guard.log_path.clone())
        .unwrap_or(log_path)
}

/// Returns the active log file path once initialized.
pub fn log_file_path() -> Option<PathBuf> {
    LOGGER
        .get()
        .and_then(|m| m.lock().ok().map(|guard| guard.log_path.clone()))
}

fn log_message(level: &str, target: &str, message: &str) {
    let ts = current_timestamp();
    let formatted = format!("[{ts}] [{level}] [{target}] {message}");

    if cfg!(debug_assertions) {
        eprintln!("{formatted}");
    }

    if let Some(logger) = LOGGER.get() {
        if let Ok(guard) = logger.lock() {
            guard.write_line(&formatted);
        }
    }
}

pub fn info(target: &str, message: impl AsRef<str>) {
    log_message("INFO", target, message.as_ref());
}

pub fn warn(target: &str, message: impl AsRef<str>) {
    log_message("WARN", target, message.as_ref());
}

pub fn error(target: &str, message: impl AsRef<str>) {
    log_message("ERROR", target, message.as_ref());
}

/// Installs a panic hook that persists fatal panic details to `app.log` before aborting.
pub fn install_panic_hook() {
    PANIC_HOOK_ONCE.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |panic_info| {
            let location = panic_info
                .location()
                .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
                .unwrap_or_else(|| String::from("unknown"));
            let payload = if let Some(s) = panic_info.payload().downcast_ref::<&str>() {
                (*s).to_string()
            } else if let Some(s) = panic_info.payload().downcast_ref::<String>() {
                s.clone()
            } else {
                String::from("non-string panic payload")
            };
            error("panic", format!("发生未捕获异常 ({location}): {payload}"));
            previous(panic_info);
        }));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_utc_timestamps_accurately() {
        assert_eq!(format_utc_timestamp(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc_timestamp(1_796_294_400), "2026-12-03T10:40:00Z");
    }

    #[test]
    fn rotates_log_file_when_exceeding_threshold() {
        let unique = uuid::Uuid::new_v4();
        let dir = std::env::temp_dir().join(format!("vc_logger_test_{unique}"));
        fs::create_dir_all(&dir).expect("create log test dir");
        let log_path = dir.join("app.log");
        fs::write(&log_path, vec![b'a'; 128]).expect("write oversized log");

        rotate_if_needed(&log_path, 64);

        assert!(!log_path.exists());
        let rotated = backup_path_for(&log_path);
        assert!(rotated.is_file());
        assert_eq!(fs::metadata(&rotated).expect("rotated meta").len(), 128);

        let _ = fs::remove_dir_all(&dir);
    }
}
