import { useEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  Minus,
  Monitor,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  X,
  Zap,
} from "lucide-react";
import { formatEncoderLabel, isTauriRuntime } from "../lib/tauri";
import type {
  HardwareCapability,
  SidecarStatus,
  ThemeMode,
} from "../types/video";

interface HeaderBarProps {
  sidecarStatus: SidecarStatus | null;
  hardware: HardwareCapability | null;
  probingHardware: boolean;
  themeMode: ThemeMode;
  onChangeThemeMode: (mode: ThemeMode) => void;
  onRefreshHardware: () => void;
  onOpenDiagnostics: () => void;
}

const THEME_OPTIONS: Array<{
  mode: ThemeMode;
  label: string;
  Icon: typeof Monitor;
}> = [
  { mode: "system", label: "跟随系统", Icon: Monitor },
  { mode: "light", label: "日间", Icon: Sun },
  { mode: "dark", label: "夜间", Icon: Moon },
];

function detectMacPlatformFallback(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const navWithUaData = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platform =
    navWithUaData.userAgentData?.platform ??
    navigator.platform ??
    navigator.userAgent;
  return /mac/i.test(platform);
}

export function HeaderBar({
  sidecarStatus,
  hardware,
  probingHardware,
  themeMode,
  onChangeThemeMode,
  onRefreshHardware,
  onOpenDiagnostics,
}: HeaderBarProps) {
  const [isMaximized, setIsMaximized] = useState(false);
  const [isWindowFocused, setIsWindowFocused] = useState(true);

  const hwActive = hardware && !hardware.usingSoftwareFallback;
  const isMac = sidecarStatus
    ? sidecarStatus.platform === "macos"
    : detectMacPlatformFallback();

  useEffect(() => {
    const handleFocus = () => setIsWindowFocused(true);
    const handleBlur = () => setIsWindowFocused(false);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("blur", handleBlur);

    let unlistenResize: (() => void) | null = null;
    let cancelled = false;

    if (isTauriRuntime()) {
      const appWindow = getCurrentWindow();
      const syncMaximized = () => {
        void appWindow
          .isMaximized()
          .then((maximized) => {
            if (!cancelled) {
              setIsMaximized(maximized);
            }
          })
          .catch(() => {});
      };

      syncMaximized();
      void appWindow
        .onResized(() => {
          syncMaximized();
        })
        .then((unlisten) => {
          if (cancelled) {
            unlisten();
          } else {
            unlistenResize = unlisten;
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("blur", handleBlur);
      unlistenResize?.();
    };
  }, []);

  const handleMinimize = () => {
    if (!isTauriRuntime()) {
      return;
    }
    void getCurrentWindow()
      .minimize()
      .catch(() => {});
  };

  const handleToggleMaximize = () => {
    if (!isTauriRuntime()) {
      return;
    }
    const appWindow = getCurrentWindow();
    void appWindow
      .toggleMaximize()
      .then(() => appWindow.isMaximized())
      .then((maximized) => setIsMaximized(maximized))
      .catch(() => {});
  };

  const handleClose = () => {
    if (!isTauriRuntime()) {
      return;
    }
    void getCurrentWindow()
      .close()
      .catch(() => {});
  };

  const handleHeaderMouseDown = (event: ReactMouseEvent<HTMLElement>) => {
    if (!isTauriRuntime() || event.button !== 0) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        "button, a, input, select, textarea, [data-no-drag='true']",
      )
    ) {
      return;
    }
    const appWindow = getCurrentWindow();
    if (event.detail === 2) {
      void appWindow
        .toggleMaximize()
        .then(() => appWindow.isMaximized())
        .then((maximized) => setIsMaximized(maximized))
        .catch(() => {});
    } else {
      void appWindow.startDragging().catch(() => {});
    }
  };

  return (
    <header
      onMouseDown={handleHeaderMouseDown}
      className="sticky top-0 z-20 shrink-0 select-none border-b border-zinc-200 bg-white/95 backdrop-blur-md dark:border-zinc-800/80 dark:bg-zinc-950/95"
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          {isMac && (
            <>
              <div
                data-no-drag="true"
                role="group"
                aria-label="窗口控制"
                className="group/lights flex shrink-0 items-center gap-2 pr-0.5"
              >
                <button
                  type="button"
                  onClick={handleClose}
                  title="关闭窗口"
                  aria-label="关闭窗口"
                  className={`flex h-3 w-3 items-center justify-center rounded-full border transition ${
                    isWindowFocused
                      ? "border-[#e0443e] bg-[#ff5f57]"
                      : "border-zinc-300 bg-zinc-300 group-hover/lights:border-[#e0443e] group-hover/lights:bg-[#ff5f57] dark:border-zinc-600 dark:bg-zinc-700"
                  }`}
                >
                  <svg
                    viewBox="0 0 8 8"
                    className="h-2 w-2 opacity-0 transition-opacity group-hover/lights:opacity-100"
                    aria-hidden="true"
                  >
                    <path
                      d="M1.5 1.5L6.5 6.5M6.5 1.5L1.5 6.5"
                      stroke="#4d0000"
                      strokeWidth="1.25"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={handleMinimize}
                  title="最小化"
                  aria-label="最小化"
                  className={`flex h-3 w-3 items-center justify-center rounded-full border transition ${
                    isWindowFocused
                      ? "border-[#d89e24] bg-[#febc2e]"
                      : "border-zinc-300 bg-zinc-300 group-hover/lights:border-[#d89e24] group-hover/lights:bg-[#febc2e] dark:border-zinc-600 dark:bg-zinc-700"
                  }`}
                >
                  <svg
                    viewBox="0 0 8 8"
                    className="h-2 w-2 opacity-0 transition-opacity group-hover/lights:opacity-100"
                    aria-hidden="true"
                  >
                    <path
                      d="M1.5 4H6.5"
                      stroke="#8a5200"
                      strokeWidth="1.25"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={handleToggleMaximize}
                  title={isMaximized ? "还原窗口" : "最大化窗口"}
                  aria-label={isMaximized ? "还原窗口" : "最大化窗口"}
                  className={`flex h-3 w-3 items-center justify-center rounded-full border transition ${
                    isWindowFocused
                      ? "border-[#1aab29] bg-[#28c840]"
                      : "border-zinc-300 bg-zinc-300 group-hover/lights:border-[#1aab29] group-hover/lights:bg-[#28c840] dark:border-zinc-600 dark:bg-zinc-700"
                  }`}
                >
                  <svg
                    viewBox="0 0 8 8"
                    className="h-2 w-2 opacity-0 transition-opacity group-hover/lights:opacity-100"
                    aria-hidden="true"
                  >
                    {isMaximized ? (
                      <path
                        d="M1.75 4H6.25"
                        stroke="#006500"
                        strokeWidth="1.25"
                        strokeLinecap="round"
                      />
                    ) : (
                      <path
                        d="M4 1.6V6.4M1.6 4H6.4"
                        stroke="#006500"
                        strokeWidth="1.25"
                        strokeLinecap="round"
                      />
                    )}
                  </svg>
                </button>
              </div>
              <span
                aria-hidden="true"
                className="h-5 w-px shrink-0 bg-zinc-200 dark:bg-zinc-800"
              />
            </>
          )}

          <img
            src="/favicon.svg"
            alt="SlimClip"
            draggable={false}
            className="h-9 w-9 shrink-0 rounded-xl shadow-xs"
          />

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-base">
                SlimClip
              </h1>
              <span className="shrink-0 rounded-md border border-zinc-200 bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                v{__APP_VERSION__}
              </span>
              <span className="hidden shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 md:inline-flex">
                <ShieldCheck className="h-3 w-3" />
                100% 纯本地离线
              </span>
            </div>
            <p className="hidden truncate text-[11px] text-zinc-500 dark:text-zinc-400 lg:block">
              纯本地极速转码 · 自动硬件加速与无感软编回退 · 隐私零上传
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            role="group"
            aria-label="界面主题模式"
            className="inline-flex items-center rounded-lg border border-zinc-200 bg-zinc-100/80 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-900"
          >
            {THEME_OPTIONS.map(({ mode, label, Icon }) => {
              const active = themeMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onChangeThemeMode(mode)}
                  aria-pressed={active}
                  title={`切换至${label}模式`}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
                    active
                      ? "bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">{label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onRefreshHardware}
            disabled={probingHardware}
            title={hardware?.probeSummary ?? "点击重新探测本机硬件编码器"}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
              hwActive
                ? "border-sky-500/35 bg-sky-500/10 text-sky-700 hover:bg-sky-500/15 dark:text-sky-300"
                : "border-zinc-300 bg-white text-zinc-700 hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-500 dark:hover:bg-zinc-800"
            }`}
          >
            {hwActive ? (
              <Zap className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
            ) : (
              <Cpu className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
            )}
            <span className="max-w-[165px] truncate">
              {probingHardware
                ? "探测编码器中..."
                : hardware
                  ? hardware.preferredH264
                    ? formatEncoderLabel(hardware.preferredH264)
                    : hardware.preferredHevc
                      ? formatEncoderLabel(hardware.preferredHevc)
                      : "无可用编码器"
                  : "未探测编码器"}
            </span>
            <RefreshCw
              className={`h-3 w-3 shrink-0 opacity-75 ${probingHardware ? "animate-spin" : ""}`}
            />
          </button>

          <button
            type="button"
            onClick={onOpenDiagnostics}
            title={sidecarStatus?.targetTriple ?? "查看本地转码引擎诊断信息"}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              sidecarStatus?.ready
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
                : "border-amber-500/35 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 dark:text-amber-300"
            }`}
          >
            {sidecarStatus?.ready ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <HardDrive className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            )}
            <span>
              {sidecarStatus?.ready ? "本地引擎就绪" : "本地引擎诊断"}
            </span>
          </button>

          {!isMac && (
            <>
              <span
                aria-hidden="true"
                className="ml-0.5 h-5 w-px shrink-0 bg-zinc-200 dark:bg-zinc-800"
              />
              <div
                data-no-drag="true"
                role="group"
                aria-label="窗口控制"
                className="flex shrink-0 items-center gap-0.5"
              >
                <button
                  type="button"
                  onClick={handleMinimize}
                  title="最小化"
                  aria-label="最小化"
                  className="inline-flex h-8 w-9 items-center justify-center rounded-md text-zinc-600 transition hover:bg-zinc-200/80 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleToggleMaximize}
                  title={isMaximized ? "还原窗口" : "最大化窗口"}
                  aria-label={isMaximized ? "还原窗口" : "最大化窗口"}
                  className="inline-flex h-8 w-9 items-center justify-center rounded-md text-zinc-600 transition hover:bg-zinc-200/80 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  {isMaximized ? (
                    <svg
                      viewBox="0 0 12 12"
                      className="h-3.5 w-3.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.25"
                      aria-hidden="true"
                    >
                      <rect x="2" y="4" width="6" height="6" rx="1" />
                      <path d="M4 4V2.8A.8.8 0 0 1 4.8 2h4.4a.8.8 0 0 1 .8.8v4.4a.8.8 0 0 1-.8.8H8" />
                    </svg>
                  ) : (
                    <svg
                      viewBox="0 0 12 12"
                      className="h-3.5 w-3.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.25"
                      aria-hidden="true"
                    >
                      <rect x="2" y="2" width="8" height="8" rx="1" />
                    </svg>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  title="关闭窗口"
                  aria-label="关闭窗口"
                  className="inline-flex h-8 w-9 items-center justify-center rounded-md text-zinc-600 transition hover:bg-rose-600 hover:text-white dark:text-zinc-400 dark:hover:bg-rose-600 dark:hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
