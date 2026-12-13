import {
  CheckCircle2,
  Cpu,
  Film,
  HardDrive,
  Monitor,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  Zap,
} from "lucide-react";
import { formatEncoderLabel } from "../lib/tauri";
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

export function HeaderBar({
  sidecarStatus,
  hardware,
  probingHardware,
  themeMode,
  onChangeThemeMode,
  onRefreshHardware,
  onOpenDiagnostics,
}: HeaderBarProps) {
  const hwActive = hardware && !hardware.usingSoftwareFallback;

  return (
    <header className="sticky top-0 z-20 shrink-0 border-b border-zinc-200 bg-white/90 backdrop-blur-md dark:border-zinc-800/80 dark:bg-zinc-950/90">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 ring-1 ring-emerald-500/30 dark:text-emerald-400">
            <Film className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                SlimClip
              </h1>
              <span className="rounded-md border border-zinc-200 bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                v{__APP_VERSION__}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                100% 纯本地离线
              </span>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              纯本地极速转码 · 自动硬件加速与无感软编回退 · 隐私零上传
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
                  <span className="hidden sm:inline">{label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onRefreshHardware}
            disabled={probingHardware}
            title={hardware?.probeSummary ?? "点击重新探测本机硬件编码器"}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
              hwActive
                ? "border-sky-500/35 bg-sky-500/10 text-sky-700 hover:bg-sky-500/15 dark:text-sky-300"
                : "border-zinc-300 bg-white text-zinc-700 hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-500 dark:hover:bg-zinc-800"
            }`}
          >
            {hwActive ? (
              <Zap className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
            ) : (
              <Cpu className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400" />
            )}
            <span>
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
              className={`h-3 w-3 opacity-75 ${probingHardware ? "animate-spin" : ""}`}
            />
          </button>

          <button
            type="button"
            onClick={onOpenDiagnostics}
            title={sidecarStatus?.targetTriple ?? "查看本地转码引擎诊断信息"}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              sidecarStatus?.ready
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
                : "border-amber-500/35 bg-amber-500/10 text-amber-800 hover:bg-amber-500/15 dark:text-amber-300"
            }`}
          >
            {sidecarStatus?.ready ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <HardDrive className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
            )}
            <span>
              {sidecarStatus?.ready ? "本地引擎就绪" : "本地引擎诊断"}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
