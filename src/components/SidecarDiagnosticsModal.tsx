import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  FolderOpen,
  RefreshCw,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import {
  formatBytes,
  formatEncoderLabel,
  formatTauriError,
  getLogFilePath,
  isTauriRuntime,
  openLogFolder,
} from "../lib/tauri";
import { useAccessibleModal } from "../hooks/useAccessibleModal";
import type { HardwareCapability, SidecarStatus } from "../types/video";

interface SidecarDiagnosticsModalProps {
  open: boolean;
  sidecarStatus: SidecarStatus | null;
  hardware: HardwareCapability | null;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

function getPlatformSidecarGuidance(platform?: string): {
  title: string;
  commands: string;
} {
  const detected =
    platform ??
    (typeof navigator !== "undefined" && /win/i.test(navigator.userAgent)
      ? "windows"
      : /linux/i.test(navigator.userAgent)
        ? "linux"
        : "macos");

  if (detected === "windows") {
    return {
      title: "Windows 引擎放置与校验命令（PowerShell）",
      commands: String.raw`New-Item -ItemType Directory -Force -Path src-tauri\binaries
# 将静态 ffmpeg.exe 放置为：
# src-tauri\binaries\ffmpeg-x86_64-pc-windows-msvc.exe
npm run check:sidecars:strict`,
    };
  }

  if (detected === "macos") {
    return {
      title: "macOS 引擎放置与权限校验命令",
      commands: `chmod +x src-tauri/binaries/ffmpeg-aarch64-apple-darwin src-tauri/binaries/ffmpeg-x86_64-apple-darwin
xattr -dr com.apple.quarantine src-tauri/binaries/ffmpeg-*
npm run check:sidecars:strict`,
    };
  }

  return {
    title: "Linux / Unix 引擎放置与权限校验命令",
    commands: `chmod +x src-tauri/binaries/ffmpeg-*
npm run check:sidecars:strict`,
  };
}

export function SidecarDiagnosticsModal({
  open,
  sidecarStatus,
  hardware,
  loading,
  onRefresh,
  onClose,
}: SidecarDiagnosticsModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [logPath, setLogPath] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);

  useAccessibleModal(open, dialogRef, onClose);

  useEffect(() => {
    if (!open || !isTauriRuntime()) {
      return;
    }
    void getLogFilePath()
      .then((path) => setLogPath(path))
      .catch(() => setLogPath(null));
  }, [open]);

  if (!open) {
    return null;
  }

  const guidance = getPlatformSidecarGuidance(sidecarStatus?.platform);

  const handleOpenLogFolder = async () => {
    setLogError(null);
    try {
      await openLogFolder();
    } catch (err) {
      setLogError(formatTauriError(err));
    }
  };

  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs dark:bg-black/75"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sidecar-diagnostics-title"
        tabIndex={-1}
        className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-[24px] border border-slate-200/80 bg-white p-6 shadow-[0_16px_48px_rgba(15,23,42,0.12)] outline-none dark:border-slate-800 dark:bg-[#161a22]"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="sidecar-diagnostics-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              本地转码引擎、硬件加速与日志诊断
            </h2>
            <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
              {sidecarStatus?.message ?? "正在检查本地内置转码引擎状态..."}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60 dark:bg-blue-500 dark:hover:bg-blue-400"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              刷新检测
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-white p-1.5 text-slate-400 transition hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-[#1e232d] dark:text-slate-400 dark:hover:text-slate-100"
              aria-label="关闭诊断弹窗"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {sidecarStatus?.resolvedPath && (
          <div className="mt-5 flex items-center gap-2 rounded-2xl bg-[#f7f8fa] px-3.5 py-2.5 text-xs dark:bg-[#1e232d]">
            <Terminal className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <span className="shrink-0 text-slate-400 dark:text-slate-500">
              当前加载路径：
            </span>
            <code className="truncate font-mono text-slate-700 dark:text-slate-200">
              {sidecarStatus.resolvedPath}
            </code>
          </div>
        )}

        {logPath && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#f7f8fa] px-3.5 py-2.5 text-xs dark:bg-[#1e232d]">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <FileText className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
              <span className="shrink-0 text-slate-400 dark:text-slate-500">
                应用日志：
              </span>
              <code className="truncate font-mono text-slate-700 dark:text-slate-200">
                {logPath}
              </code>
            </div>
            <button
              type="button"
              onClick={() => void handleOpenLogFolder()}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-blue-600 transition hover:border-blue-200 hover:bg-blue-50/70 dark:border-slate-700 dark:bg-[#161a22] dark:text-blue-400"
            >
              <FolderOpen className="h-3 w-3" />
              打开日志位置
            </button>
          </div>
        )}

        {logError && (
          <p className="mt-2 text-xs text-red-600 dark:text-red-400">
            {logError}
          </p>
        )}

        {hardware && (
          <div className="mt-4 rounded-2xl bg-[#f7f8fa] p-4 text-xs dark:bg-[#1e232d]">
            <div className="font-semibold text-slate-800 dark:text-slate-200">
              本机硬件编码探测结果
            </div>
            <p className="mt-1 text-slate-500 dark:text-slate-400">
              {hardware.probeSummary}
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {hardware.availableEncoders.map((enc) => (
                <span
                  key={enc}
                  className="rounded-lg bg-white px-2.5 py-1 font-mono text-[11px] text-slate-700 dark:bg-[#161a22] dark:text-slate-300"
                  title={enc}
                >
                  {formatEncoderLabel(enc)}
                </span>
              ))}
              {hardware.disabledEncoders.map((enc) => (
                <span
                  key={`disabled-${enc}`}
                  className="rounded-lg bg-red-50 px-2.5 py-1 font-mono text-[11px] text-red-600 line-through dark:bg-red-500/15 dark:text-red-400"
                  title="本会话运行时失败并已自动降级"
                >
                  {formatEncoderLabel(enc)}
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-[#1e232d]/40">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 bg-[#f7f8fa] text-slate-400 dark:border-slate-800 dark:bg-[#1e232d] dark:text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">目标平台架构</th>
                <th className="px-4 py-2.5 font-medium">预期文件路径</th>
                <th className="px-4 py-2.5 font-medium">文件大小</th>
                <th className="px-4 py-2.5 font-medium">状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {(sidecarStatus?.targets ?? []).map((entry) => (
                <tr key={entry.targetTriple}>
                  <td className="px-4 py-2.5 font-mono text-slate-800 dark:text-slate-200">
                    <span>{entry.targetTriple}</span>
                    {entry.isActiveTarget && (
                      <span className="ml-2 rounded-full bg-blue-50 px-2 py-0.5 font-sans text-[10px] font-medium text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                        当前宿主机
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-slate-400 dark:text-slate-500">
                    {entry.relativePath}
                  </td>
                  <td className="px-4 py-2.5 tabular-nums text-slate-600 dark:text-slate-300">
                    {formatBytes(entry.sizeBytes)}
                  </td>
                  <td className="px-4 py-2.5">
                    {entry.present && entry.executable ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">
                        <CheckCircle2 className="h-3 w-3" />
                        就绪
                      </span>
                    ) : entry.present && !entry.executable ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-600 dark:bg-red-500/15 dark:text-red-400">
                        <AlertTriangle className="h-3 w-3" />
                        缺少执行权限
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                        <XCircle className="h-3 w-3" />
                        待放置
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-4 rounded-2xl bg-[#f7f8fa] p-4 text-xs text-slate-500 dark:bg-[#1e232d] dark:text-slate-400">
          <p className="font-semibold text-slate-800 dark:text-slate-200">
            {guidance.title}
          </p>
          <pre className="mt-2.5 overflow-x-auto rounded-xl bg-white p-3 font-mono text-[11px] text-slate-700 dark:bg-[#161a22] dark:text-slate-300">
            {guidance.commands}
          </pre>
        </div>
      </div>
    </div>
  );
}
