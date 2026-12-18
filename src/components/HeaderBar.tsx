import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, Loader2, Minus, Monitor, Moon, Sun, X } from "lucide-react";
import { formatEncoderLabel, isTauriRuntime } from "../lib/tauri";
import type {
  EncoderKind,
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
  onOpenDiagnostics: () => void;
}

const THEME_OPTIONS: Array<{
  mode: ThemeMode;
  label: string;
  Icon: typeof Monitor;
}> = [
  { mode: "system", label: "跟随系统", Icon: Monitor },
  { mode: "light", label: "日间模式", Icon: Sun },
  { mode: "dark", label: "夜间模式", Icon: Moon },
];

const THEME_META: Record<ThemeMode, { label: string; Icon: typeof Monitor }> = {
  system: { label: "跟随系统", Icon: Monitor },
  light: { label: "日间模式", Icon: Sun },
  dark: { label: "夜间模式", Icon: Moon },
};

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

function shortEncoderBadge(encoder: EncoderKind | null): string {
  switch (encoder) {
    case "h264_videotoolbox":
    case "hevc_videotoolbox":
      return "VideoToolbox";
    case "h264_nvenc":
      return "NVENC";
    case "h264_qsv":
      return "Intel QSV";
    case "h264_amf":
      return "AMD AMF";
    case "libx264":
    case "libx265":
      return "CPU 软编";
    default:
      return "本地引擎";
  }
}

export function HeaderBar({
  sidecarStatus,
  hardware,
  probingHardware,
  themeMode,
  onChangeThemeMode,
  onOpenDiagnostics,
}: HeaderBarProps) {
  const [isMaximized, setIsMaximized] = useState(false);
  const [isWindowFocused, setIsWindowFocused] = useState(true);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!themeMenuOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (
        themeMenuRef.current &&
        !themeMenuRef.current.contains(event.target as Node)
      ) {
        setThemeMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setThemeMenuOpen(false);
      }
    };

    const handleWindowBlur = () => {
      setThemeMenuOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [themeMenuOpen]);

  const handleSelectTheme = (mode: ThemeMode) => {
    onChangeThemeMode(mode);
    setThemeMenuOpen(false);
  };

  const themeInfo = THEME_META[themeMode];
  const ThemeIcon = themeInfo.Icon;

  const activeEncoder =
    hardware?.preferredH264 ?? hardware?.preferredHevc ?? null;
  const sidecarWarning = Boolean(sidecarStatus && !sidecarStatus.ready);
  const hwActive = Boolean(hardware && !hardware.usingSoftwareFallback);

  const statusLabel = sidecarWarning
    ? "引擎异常"
    : probingHardware
      ? "探测中"
      : activeEncoder
        ? shortEncoderBadge(activeEncoder)
        : sidecarStatus?.ready
          ? "引擎就绪"
          : "离线引擎";

  const statusTooltip = sidecarWarning
    ? `${sidecarStatus?.message ?? "本地转码引擎未就绪"}（点击查看诊断）`
    : hardware
      ? `${formatEncoderLabel(activeEncoder)} · 100% 本地离线（点击查看引擎诊断与日志）`
      : "100% 纯本地离线引擎（点击查看诊断与日志）";

  return (
    <header
      onMouseDown={handleHeaderMouseDown}
      className="sticky top-0 z-20 flex h-11 w-full shrink-0 select-none items-center justify-between border-b border-zinc-200/80 bg-zinc-100/90 backdrop-blur-md dark:border-zinc-800/70 dark:bg-zinc-950/90"
    >
      {/* Left: macOS Traffic Lights (on macOS) + Minimal App Identity */}
      <div className="flex min-w-0 items-center gap-3 pl-3.5">
        {isMac && (
          <div
            data-no-drag="true"
            role="group"
            aria-label="窗口控制"
            className="group/lights flex shrink-0 items-center gap-2 pr-1"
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
        )}

        <div className="flex min-w-0 items-center gap-2">
          <img
            src="/favicon.svg"
            alt="SlimClip"
            draggable={false}
            className="h-5 w-5 shrink-0 rounded-md"
          />
          <h1 className="truncate text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-100">
            SlimClip
          </h1>
          <span className="font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
            v{__APP_VERSION__}
          </span>
        </div>
      </div>

      {/* Right: Quiet Unified Status + Single Theme Toggle + Windows Controls */}
      <div className={`flex shrink-0 items-center ${isMac ? "pr-3" : ""}`}>
        <div className="flex items-center gap-1 pr-2">
          <button
            type="button"
            onClick={onOpenDiagnostics}
            title={statusTooltip}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition ${
              sidecarWarning
                ? "bg-amber-500/15 text-amber-800 hover:bg-amber-500/20 dark:text-amber-300"
                : "text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-100"
            }`}
          >
            {probingHardware ? (
              <Loader2 className="h-3 w-3 animate-spin text-zinc-500" />
            ) : (
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  sidecarWarning
                    ? "bg-amber-500"
                    : hwActive
                      ? "bg-emerald-500"
                      : sidecarStatus?.ready
                        ? "bg-sky-500"
                        : "bg-zinc-400"
                }`}
              />
            )}
            <span>{statusLabel}</span>
          </button>

          <div ref={themeMenuRef} data-no-drag="true" className="relative">
            <button
              type="button"
              onClick={() => setThemeMenuOpen((open) => !open)}
              title={`外观主题：${themeInfo.label}`}
              aria-label={`外观主题：${themeInfo.label}`}
              aria-haspopup="menu"
              aria-expanded={themeMenuOpen}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition ${
                themeMenuOpen
                  ? "bg-zinc-200/80 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
                  : "text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-100"
              }`}
            >
              <ThemeIcon className="h-3.5 w-3.5" />
            </button>

            <div
              role="menu"
              aria-label="选择外观主题"
              aria-hidden={!themeMenuOpen}
              className={`absolute top-full right-0 z-40 mt-1.5 w-32 origin-top-right rounded-xl border border-zinc-200/90 bg-white/95 p-1 shadow-lg ring-1 ring-black/5 backdrop-blur-md transition-[opacity,transform] duration-200 ease-out dark:border-zinc-800 dark:bg-zinc-900/95 dark:ring-white/5 ${
                themeMenuOpen
                  ? "pointer-events-auto translate-y-0 scale-100 opacity-100"
                  : "pointer-events-none -translate-y-1.5 scale-95 opacity-0"
              }`}
            >
              {THEME_OPTIONS.map(({ mode, label, Icon }) => {
                const active = themeMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    tabIndex={themeMenuOpen ? 0 : -1}
                    onClick={() => handleSelectTheme(mode)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-medium transition ${
                      active
                        ? "bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                        : "text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800/90 dark:hover:text-zinc-100"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{label}</span>
                    </span>
                    {active && <Check className="h-3 w-3 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {!isMac && (
          <>
            <span
              aria-hidden="true"
              className="h-4 w-px shrink-0 bg-zinc-200 dark:bg-zinc-800"
            />
            <div
              data-no-drag="true"
              role="group"
              aria-label="窗口控制"
              className="flex h-11 shrink-0 items-stretch"
            >
              <button
                type="button"
                onClick={handleMinimize}
                title="最小化"
                aria-label="最小化"
                className="inline-flex w-11 items-center justify-center text-zinc-600 transition hover:bg-zinc-200/80 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleToggleMaximize}
                title={isMaximized ? "还原窗口" : "最大化窗口"}
                aria-label={isMaximized ? "还原窗口" : "最大化窗口"}
                className="inline-flex w-11 items-center justify-center text-zinc-600 transition hover:bg-zinc-200/80 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                {isMaximized ? (
                  <svg
                    viewBox="0 0 12 12"
                    className="h-3 w-3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    aria-hidden="true"
                  >
                    <rect x="2" y="4" width="6" height="6" rx="0.8" />
                    <path d="M4 4V2.8A.8.8 0 0 1 4.8 2h4.4a.8.8 0 0 1 .8.8v4.4a.8.8 0 0 1-.8.8H8" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 12 12"
                    className="h-3 w-3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    aria-hidden="true"
                  >
                    <rect x="2" y="2" width="8" height="8" rx="0.8" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                onClick={handleClose}
                title="关闭窗口"
                aria-label="关闭窗口"
                className="inline-flex w-11 items-center justify-center text-zinc-600 transition hover:bg-rose-600 hover:text-white dark:text-zinc-400 dark:hover:bg-rose-600 dark:hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </>
        )}
      </div>
    </header>
  );
}
