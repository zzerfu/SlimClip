use std::collections::HashMap;
use std::io::SeekFrom;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use uuid::Uuid;

use crate::logger;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const STREAM_BUF_BYTES: usize = 64 * 1024;
const IDLE_READ_TIMEOUT_SECS: u64 = 30;

#[derive(Default)]
struct TokenRegistry {
    path_to_token: HashMap<PathBuf, String>,
    token_to_path: HashMap<String, PathBuf>,
}

/// Local-only (`127.0.0.1`) HTTP/1.1 Byte-Range media streaming server for video comparison.
///
/// Tauri's built-in `asset://` protocol clamps every HTTP Range response to `1000 * 1024` bytes,
/// which truncates >1 MB 4K keyframes on macOS AVFoundation (`WKURLSchemeHandler`) and causes
/// green-band/macroblock corruption. Streaming over an ephemeral loopback socket with true
/// 64 KB chunked TCP streaming honors exact RFC 9110 byte ranges of any size with minimal RAM.
pub struct MediaServer {
    port: u16,
    registry: Arc<RwLock<TokenRegistry>>,
}

impl MediaServer {
    /// Starts the local loopback HTTP streaming server on an OS-assigned ephemeral port.
    pub fn start() -> Result<Self, String> {
        let std_listener = std::net::TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .map_err(|err| format!("绑定本地视频预览端口失败: {err}"))?;
        std_listener
            .set_nonblocking(true)
            .map_err(|err| format!("配置本地视频预览端口非阻塞模式失败: {err}"))?;
        let port = std_listener
            .local_addr()
            .map_err(|err| format!("读取本地视频预览端口失败: {err}"))?
            .port();

        let registry = Arc::new(RwLock::new(TokenRegistry::default()));
        let server_registry = Arc::clone(&registry);

        tauri::async_runtime::spawn(async move {
            let listener = match TcpListener::from_std(std_listener) {
                Ok(listener) => listener,
                Err(err) => {
                    logger::error("media_server", format!("启动本地视频流监听失败: {err}"));
                    return;
                }
            };
            run_accept_loop(listener, server_registry).await;
        });

        logger::info(
            "media_server",
            format!("本地对比视频流服务已启动: http://127.0.0.1:{port}"),
        );

        Ok(Self { port, registry })
    }

    /// Registers an already-validated local file path and returns an opaque tokenized loopback URL.
    pub fn register_file(&self, path: &Path) -> String {
        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let token = {
            let mut guard = self
                .registry
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(existing) = guard.path_to_token.get(&canonical) {
                existing.clone()
            } else {
                let new_token = Uuid::new_v4().simple().to_string();
                guard
                    .path_to_token
                    .insert(canonical.clone(), new_token.clone());
                guard
                    .token_to_path
                    .insert(new_token.clone(), canonical.clone());
                new_token
            }
        };

        let ext = sanitized_extension(&canonical);
        match ext {
            Some(ext) => format!("http://127.0.0.1:{}/media/{token}.{ext}", self.port),
            None => format!("http://127.0.0.1:{}/media/{token}", self.port),
        }
    }
}

async fn run_accept_loop(listener: TcpListener, registry: Arc<RwLock<TokenRegistry>>) {
    loop {
        match listener.accept().await {
            Ok((stream, _peer)) => {
                let _ = stream.set_nodelay(true);
                let conn_registry = Arc::clone(&registry);
                tokio::spawn(async move {
                    handle_connection(stream, conn_registry).await;
                });
            }
            Err(err) => {
                logger::warn("media_server", format!("接收本地流连接失败: {err}"));
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedRequest {
    method: String,
    target: String,
    range_header: Option<String>,
    keep_alive: bool,
}

async fn read_http_request(
    stream: &mut TcpStream,
    pending: &mut Vec<u8>,
) -> Result<Option<ParsedRequest>, ()> {
    let mut chunk = [0_u8; 2048];

    loop {
        if let Some(header_end) = find_header_end(pending) {
            let header_text = std::str::from_utf8(&pending[..header_end]).map_err(|_| ())?;
            let parsed = parse_http_headers(header_text)?;
            pending.drain(..header_end + 4);
            return Ok(Some(parsed));
        }

        if pending.len() > MAX_HEADER_BYTES {
            return Err(());
        }

        let read_res = tokio::time::timeout(
            Duration::from_secs(IDLE_READ_TIMEOUT_SECS),
            stream.read(&mut chunk),
        )
        .await;

        let n = match read_res {
            Ok(Ok(0)) => return Ok(None),
            Ok(Ok(n)) => n,
            Ok(Err(_)) | Err(_) => return Err(()),
        };

        pending.extend_from_slice(&chunk[..n]);
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_http_headers(header_text: &str) -> Result<ParsedRequest, ()> {
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().ok_or(())?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or(())?.to_ascii_uppercase();
    let target = parts.next().ok_or(())?.to_string();
    let version = parts.next().ok_or(())?;

    let mut range_header = None;
    let mut connection_header = None;

    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            let trimmed = value.trim();
            if name.eq_ignore_ascii_case("range") {
                range_header = Some(trimmed.to_string());
            } else if name.eq_ignore_ascii_case("connection") {
                connection_header = Some(trimmed.to_ascii_lowercase());
            }
        }
    }

    let keep_alive = match connection_header.as_deref() {
        Some(conn) if conn.contains("close") => false,
        Some(conn) if conn.contains("keep-alive") => true,
        _ => version == "HTTP/1.1",
    };

    Ok(ParsedRequest {
        method,
        target,
        range_header,
        keep_alive,
    })
}

async fn handle_connection(mut stream: TcpStream, registry: Arc<RwLock<TokenRegistry>>) {
    let mut pending = Vec::with_capacity(1024);
    loop {
        let req = match read_http_request(&mut stream, &mut pending).await {
            Ok(Some(req)) => req,
            Ok(None) | Err(()) => break,
        };

        let keep_alive = req.keep_alive;
        if handle_single_request(&mut stream, &req, &registry)
            .await
            .is_err()
        {
            break;
        }

        if !keep_alive {
            break;
        }
    }
}

async fn handle_single_request(
    stream: &mut TcpStream,
    req: &ParsedRequest,
    registry: &Arc<RwLock<TokenRegistry>>,
) -> std::io::Result<()> {
    let conn_val = if req.keep_alive {
        "keep-alive"
    } else {
        "close"
    };

    if req.method != "GET" && req.method != "HEAD" {
        return write_empty_response(
            stream,
            "405 Method Not Allowed",
            conn_val,
            &[("Allow", "GET, HEAD")],
        )
        .await;
    }

    let path_without_query = req.target.split('?').next().unwrap_or("");
    let Some(token) = extract_token_from_target(path_without_query) else {
        return write_empty_response(stream, "404 Not Found", conn_val, &[]).await;
    };

    let file_path = {
        let guard = registry
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.token_to_path.get(token).cloned()
    };

    let Some(file_path) = file_path else {
        return write_empty_response(stream, "403 Forbidden", conn_val, &[]).await;
    };

    let mut file = match File::open(&file_path).await {
        Ok(file) => file,
        Err(_) => {
            return write_empty_response(stream, "404 Not Found", conn_val, &[]).await;
        }
    };

    let file_len = match file.metadata().await {
        Ok(meta) if meta.is_file() => meta.len(),
        _ => {
            return write_empty_response(stream, "404 Not Found", conn_val, &[]).await;
        }
    };

    let content_type = mime_type_for_path(&file_path);
    let is_head = req.method == "HEAD";

    if let Some(range_raw) = req.range_header.as_deref() {
        let ranges = match parse_byte_ranges(range_raw, file_len) {
            Some(ranges) if !ranges.is_empty() => ranges,
            _ => {
                let cr = format!("bytes */{file_len}");
                return write_empty_response(
                    stream,
                    "416 Range Not Satisfiable",
                    conn_val,
                    &[("Content-Range", &cr), ("Accept-Ranges", "bytes")],
                )
                .await;
            }
        };

        if ranges.len() == 1 {
            let (start, end) = ranges[0];
            let content_len = end - start + 1;
            let header = format!(
                "HTTP/1.1 206 Partial Content\r\n\
                 Content-Type: {content_type}\r\n\
                 Accept-Ranges: bytes\r\n\
                 Content-Range: bytes {start}-{end}/{file_len}\r\n\
                 Content-Length: {content_len}\r\n\
                 Cache-Control: no-store\r\n\
                 Connection: {conn_val}\r\n\r\n"
            );
            stream.write_all(header.as_bytes()).await?;
            if !is_head {
                stream_file_slice(&mut file, start, content_len, stream).await?;
            }
            stream.flush().await?;
            return Ok(());
        }

        // Multipart byte ranges (RFC 9110 §14.2)
        let boundary = Uuid::new_v4().simple().to_string();
        let mut part_headers = Vec::with_capacity(ranges.len());
        let mut total_body_len: u64 = 0;

        for &(start, end) in &ranges {
            let part_hdr = format!(
                "\r\n--{boundary}\r\nContent-Type: {content_type}\r\nContent-Range: bytes {start}-{end}/{file_len}\r\n\r\n"
            );
            total_body_len += part_hdr.len() as u64 + (end - start + 1);
            part_headers.push(part_hdr);
        }
        let closing = format!("\r\n--{boundary}--\r\n");
        total_body_len += closing.len() as u64;

        let header = format!(
            "HTTP/1.1 206 Partial Content\r\n\
             Content-Type: multipart/byteranges; boundary={boundary}\r\n\
             Accept-Ranges: bytes\r\n\
             Content-Length: {total_body_len}\r\n\
             Cache-Control: no-store\r\n\
             Connection: {conn_val}\r\n\r\n"
        );
        stream.write_all(header.as_bytes()).await?;
        if !is_head {
            for ((start, end), part_hdr) in ranges.iter().zip(part_headers.iter()) {
                stream.write_all(part_hdr.as_bytes()).await?;
                stream_file_slice(&mut file, *start, *end - *start + 1, stream).await?;
            }
            stream.write_all(closing.as_bytes()).await?;
        }
        stream.flush().await?;
        return Ok(());
    }

    let header = format!(
        "HTTP/1.1 200 OK\r\n\
         Content-Type: {content_type}\r\n\
         Accept-Ranges: bytes\r\n\
         Content-Length: {file_len}\r\n\
         Cache-Control: no-store\r\n\
         Connection: {conn_val}\r\n\r\n"
    );
    stream.write_all(header.as_bytes()).await?;
    if !is_head && file_len > 0 {
        stream_file_slice(&mut file, 0, file_len, stream).await?;
    }
    stream.flush().await?;
    Ok(())
}

async fn write_empty_response(
    stream: &mut TcpStream,
    status: &str,
    conn_val: &str,
    extra_headers: &[(&str, &str)],
) -> std::io::Result<()> {
    let mut header = format!(
        "HTTP/1.1 {status}\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: {conn_val}\r\n"
    );
    for (name, value) in extra_headers {
        header.push_str(name);
        header.push_str(": ");
        header.push_str(value);
        header.push_str("\r\n");
    }
    header.push_str("\r\n");
    stream.write_all(header.as_bytes()).await?;
    stream.flush().await
}

async fn stream_file_slice(
    file: &mut File,
    start: u64,
    len: u64,
    stream: &mut TcpStream,
) -> std::io::Result<()> {
    file.seek(SeekFrom::Start(start)).await?;
    let mut reader = BufReader::with_capacity(STREAM_BUF_BYTES, file.take(len));
    tokio::io::copy_buf(&mut reader, stream).await?;
    Ok(())
}

fn extract_token_from_target(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("/media/")?;
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    let token = rest.split('.').next()?;
    if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(token)
}

fn sanitized_extension(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if !ext.is_empty() && ext.len() <= 8 && ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
        Some(ext)
    } else {
        None
    }
}

fn mime_type_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4" | "m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("avi") => "video/x-msvideo",
        Some("ts" | "mts" | "m2ts") => "video/mp2t",
        Some("mpg" | "mpeg") => "video/mpeg",
        Some("flv") => "video/x-flv",
        Some("wmv") => "video/x-ms-wmv",
        Some("3gp") => "video/3gpp",
        _ => "application/octet-stream",
    }
}

/// Parses an HTTP `Range: bytes=...` header into inclusive `(start, end)` intervals.
fn parse_byte_ranges(header: &str, file_len: u64) -> Option<Vec<(u64, u64)>> {
    if file_len == 0 {
        return None;
    }
    let trimmed = header.trim();
    let (unit, spec) = trimmed.split_once('=')?;
    if !unit.trim().eq_ignore_ascii_case("bytes") {
        return None;
    }

    let mut ranges = Vec::new();
    for raw_part in spec.split(',') {
        let part = raw_part.trim();
        let (start_str, end_str) = part.split_once('-')?;

        if start_str.is_empty() {
            let suffix_len: u64 = end_str.trim().parse().ok()?;
            if suffix_len == 0 {
                return None;
            }
            let start = file_len.saturating_sub(suffix_len);
            ranges.push((start, file_len - 1));
        } else {
            let start: u64 = start_str.trim().parse().ok()?;
            if start >= file_len {
                return None;
            }
            let end = if end_str.trim().is_empty() {
                file_len - 1
            } else {
                let parsed_end: u64 = end_str.trim().parse().ok()?;
                if parsed_end < start {
                    return None;
                }
                parsed_end.min(file_len - 1)
            };
            ranges.push((start, end));
        }
    }

    if ranges.is_empty() {
        None
    } else {
        Some(ranges)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_closed_open_and_suffix_byte_ranges_without_truncation() {
        let total = 31_262_783_u64;
        // >1.31 MB 4K keyframe range must be honored completely (never truncated at 1000 KB)
        assert_eq!(
            parse_byte_ranges("bytes=7172-1317939", total),
            Some(vec![(7172, 1_317_939)])
        );
        // Open-ended range streams to EOF
        assert_eq!(
            parse_byte_ranges("bytes=0-", total),
            Some(vec![(0, total - 1)])
        );
        // Suffix range for end-of-file moov atom
        assert_eq!(
            parse_byte_ranges("bytes=-65536", total),
            Some(vec![(total - 65_536, total - 1)])
        );
        // Out-of-bounds range rejected
        assert_eq!(parse_byte_ranges("bytes=31262783-", total), None);
        assert_eq!(parse_byte_ranges("bytes=500-400", total), None);
    }

    #[test]
    fn extracts_valid_tokens_and_rejects_traversal() {
        let valid = "0123456789abcdef0123456789abcdef";
        assert_eq!(
            extract_token_from_target(&format!("/media/{valid}.mp4")),
            Some(valid)
        );
        assert_eq!(
            extract_token_from_target(&format!("/media/{valid}")),
            Some(valid)
        );
        assert_eq!(extract_token_from_target("/media/../../etc/passwd"), None);
        assert_eq!(extract_token_from_target("/media/not-a-uuid.mp4"), None);
    }

    #[tokio::test]
    async fn streams_large_range_over_loopback_without_1mb_truncation() {
        let temp_path = std::env::temp_dir().join(format!(
            "vc_media_server_test_{}.mp4",
            Uuid::new_v4().simple()
        ));
        // 2.5 MiB deterministic payload (larger than Tauri asset:// 1000 KB cap)
        let payload_len = 2_621_440_usize;
        let payload: Vec<u8> = (0..payload_len).map(|i| ((i * 31) & 0xff) as u8).collect();
        tokio::fs::write(&temp_path, &payload).await.unwrap();

        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let registry = Arc::new(RwLock::new(TokenRegistry::default()));
        let token = Uuid::new_v4().simple().to_string();
        registry
            .write()
            .unwrap()
            .token_to_path
            .insert(token.clone(), temp_path.clone());

        let server_task = tokio::spawn(run_accept_loop(listener, Arc::clone(&registry)));

        let mut client = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
            .await
            .unwrap();

        // Request a 1.5 MiB single keyframe slice starting at byte 7172
        let start = 7172_usize;
        let end = start + 1_572_863;
        let expected_len = end - start + 1;
        let req = format!(
            "GET /media/{token}.mp4 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nRange: bytes={start}-{end}\r\nConnection: close\r\n\r\n"
        );
        client.write_all(req.as_bytes()).await.unwrap();

        let mut raw_resp = Vec::with_capacity(expected_len + 512);
        client.read_to_end(&mut raw_resp).await.unwrap();

        let header_end = find_header_end(&raw_resp).unwrap();
        let headers = std::str::from_utf8(&raw_resp[..header_end]).unwrap();
        let body = &raw_resp[header_end + 4..];

        assert!(headers.starts_with("HTTP/1.1 206 Partial Content\r\n"));
        assert!(headers.contains(&format!(
            "Content-Range: bytes {start}-{end}/{payload_len}\r\n"
        )));
        assert!(headers.contains(&format!("Content-Length: {expected_len}\r\n")));
        assert_eq!(body.len(), expected_len);
        assert_eq!(body, &payload[start..=end]);

        server_task.abort();
        let _ = tokio::fs::remove_file(&temp_path).await;
    }
}
