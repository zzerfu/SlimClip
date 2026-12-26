import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  FolderSearch,
  Pause,
  Play,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  allowAssetFile,
  formatBytes,
  formatDuration,
  formatEncoderLabel,
  formatTauriError,
  getMediaStreamUrl,
  isTauriRuntime,
  revealInFolder,
  toSafeAssetUrl,
} from "../lib/tauri";
import { useAccessibleModal } from "../hooks/useAccessibleModal";
import type { CompressionTask } from "../types/video";

interface SplitCompareModalProps {
  task: CompressionTask | null;
  onClose: () => void;
}

type CompareViewMode = "split" | "side";
type AudioSource = "orig" | "comp";
const PLAYBACK_RATES = [0.5, 1, 1.5, 2] as const;
const DRIFT_DEADBAND_SEC = 0.06;
const DRIFT_HARD_SYNC_SEC = 0.45;
const HARD_SYNC_COOLDOWN_MS = 1500;
const RATE_NUDGE_FACTOR = 0.04;

export function SplitCompareModal({ task, onClose }: SplitCompareModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const origVideoRef = useRef<HTMLVideoElement | null>(null);
  const compVideoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const splitRafRef = useRef<number | null>(null);
  const pendingSplitClientXRef = useRef<number | null>(null);
  const playRequestIdRef = useRef(0);
  const desiredPlayingRef = useRef(false);
  const playbackRateRef = useRef(1);
  const lastHardSyncAtRef = useRef(0);
  const pendingOrigSeekRef = useRef<number | null>(null);
  const pendingCompSeekRef = useRef<number | null>(null);

  const [viewMode, setViewMode] = useState<CompareViewMode>("split");
  const [splitPercent, setSplitPercent] = useState(50);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [mediaState, setMediaState] = useState<{
    key: string;
    origSrc: string;
    compSrc: string;
  } | null>(null);
  const [errorState, setErrorState] = useState<{
    key: string;
    message: string;
  } | null>(null);

  const [playbackState, setPlaybackState] = useState<{
    key: string | null;
    isPlaying: boolean;
    currentTime: number;
    duration: number;
  }>({
    key: null,
    isPlaying: false,
    currentTime: 0,
    duration: 0,
  });

  const [isMuted, setIsMuted] = useState(true);
  const [audioSource, setAudioSource] = useState<AudioSource>("comp");
  const [volume, setVolume] = useState(0.8);
  const [playbackRate, setPlaybackRate] = useState<number>(1);

  const isOpen = Boolean(task && task.result);
  useAccessibleModal(isOpen, dialogRef, onClose);

  const inputPath = task?.inputPath ?? null;
  const outputPath = task?.outputPath ?? null;
  const mediaKey =
    inputPath && outputPath ? `${inputPath}\0${outputPath}` : null;

  const origSrc = mediaState?.key === mediaKey ? mediaState.origSrc : null;
  const compSrc = mediaState?.key === mediaKey ? mediaState.compSrc : null;
  const loadError = errorState?.key === mediaKey ? errorState.message : null;
  const isPlaying =
    playbackState.key === mediaKey ? playbackState.isPlaying : false;
  const currentTime =
    playbackState.key === mediaKey ? playbackState.currentTime : 0;
  const duration = playbackState.key === mediaKey ? playbackState.duration : 0;

  const setIsPlaying = useCallback(
    (playing: boolean) => {
      setPlaybackState((prev) => ({
        key: mediaKey,
        isPlaying: playing,
        currentTime: prev.key === mediaKey ? prev.currentTime : 0,
        duration: prev.key === mediaKey ? prev.duration : 0,
      }));
    },
    [mediaKey],
  );

  const setCurrentTime = useCallback(
    (time: number) => {
      setPlaybackState((prev) => ({
        key: mediaKey,
        isPlaying: prev.key === mediaKey ? prev.isPlaying : false,
        currentTime: time,
        duration: prev.key === mediaKey ? prev.duration : 0,
      }));
    },
    [mediaKey],
  );

  const setDuration = useCallback(
    (nextDuration: number) => {
      setPlaybackState((prev) => ({
        key: mediaKey,
        isPlaying: prev.key === mediaKey ? prev.isPlaying : false,
        currentTime: prev.key === mediaKey ? prev.currentTime : 0,
        duration: nextDuration,
      }));
    },
    [mediaKey],
  );

  const origMuted = isMuted || audioSource !== "orig";
  const compMuted = isMuted || audioSource !== "comp";

  useEffect(() => {
    if (!mediaKey || !inputPath || !outputPath) {
      return;
    }

    let cancelled = false;

    const prepareUrls = async () => {
      try {
        if (isTauriRuntime()) {
          const resolveStreamUrl = async (filePath: string) => {
            const streamUrl = await getMediaStreamUrl(filePath);
            if (streamUrl) {
              return streamUrl;
            }
            const safePath = await allowAssetFile(filePath);
            return toSafeAssetUrl(safePath);
          };

          const [origUrl, compUrl] = await Promise.all([
            resolveStreamUrl(inputPath),
            resolveStreamUrl(outputPath),
          ]);
          if (!cancelled) {
            setErrorState(null);
            setMediaState({
              key: mediaKey,
              origSrc: origUrl,
              compSrc: compUrl,
            });
          }
        } else {
          if (!cancelled) {
            setErrorState(null);
            setMediaState({
              key: mediaKey,
              origSrc: toSafeAssetUrl(inputPath),
              compSrc: toSafeAssetUrl(outputPath),
            });
          }
        }
      } catch (err) {
        if (!cancelled) {
          setErrorState({ key: mediaKey, message: formatTauriError(err) });
        }
      }
    };

    void prepareUrls();
    return () => {
      cancelled = true;
    };
  }, [mediaKey, inputPath, outputPath]);

  useEffect(() => {
    const rate = playbackRate;
    playbackRateRef.current = rate;
    if (origVideoRef.current) {
      origVideoRef.current.playbackRate = rate;
    }
    if (compVideoRef.current) {
      compVideoRef.current.playbackRate = rate;
    }
  }, [playbackRate, viewMode, origSrc, compSrc]);

  useEffect(() => {
    if (origVideoRef.current) {
      origVideoRef.current.muted = origMuted;
      origVideoRef.current.volume = volume;
    }
    if (compVideoRef.current) {
      compVideoRef.current.muted = compMuted;
      compVideoRef.current.volume = volume;
    }
  }, [origMuted, compMuted, volume, viewMode, origSrc, compSrc]);

  useEffect(() => {
    playRequestIdRef.current += 1;
    desiredPlayingRef.current = false;
    pendingOrigSeekRef.current = null;
    pendingCompSeekRef.current = null;
    lastHardSyncAtRef.current = 0;
  }, [mediaKey, viewMode]);

  useEffect(() => {
    return () => {
      if (splitRafRef.current !== null) {
        cancelAnimationFrame(splitRafRef.current);
        splitRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen || viewMode !== "split" || !origSrc || !compSrc || loadError) {
      return;
    }
    const el = stageRef.current;
    if (!el) {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) {
        return;
      }
      const nextWidth = Math.round(entry.contentRect.width);
      const nextHeight = Math.round(entry.contentRect.height);
      if (nextWidth <= 0 || nextHeight <= 0) {
        return;
      }
      setStageSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [isOpen, viewMode, origSrc, compSrc, loadError]);

  const pauseBoth = useCallback(() => {
    playRequestIdRef.current += 1;
    desiredPlayingRef.current = false;
    const orig = origVideoRef.current;
    const comp = compVideoRef.current;
    const baseRate = playbackRateRef.current;
    orig?.pause();
    comp?.pause();
    if (orig) {
      orig.playbackRate = baseRate;
    }
    if (comp) {
      comp.playbackRate = baseRate;
      if (
        orig &&
        !orig.seeking &&
        !comp.seeking &&
        comp.readyState >= 1 &&
        Math.abs(comp.currentTime - orig.currentTime) > 0.05
      ) {
        comp.currentTime = orig.currentTime;
      }
    }
    setIsPlaying(false);
  }, [setIsPlaying]);

  const togglePlay = useCallback(async () => {
    const orig = origVideoRef.current;
    const comp = compVideoRef.current;
    if (!orig || !comp || loadError) {
      return;
    }

    if (desiredPlayingRef.current || isPlaying) {
      pauseBoth();
      return;
    }

    pendingOrigSeekRef.current = null;
    pendingCompSeekRef.current = null;
    const baseRate = playbackRateRef.current;
    orig.playbackRate = baseRate;
    comp.playbackRate = baseRate;

    const atEnd =
      orig.ended ||
      comp.ended ||
      (duration > 0 && orig.currentTime >= duration - 0.05);
    if (atEnd) {
      orig.currentTime = 0;
      comp.currentTime = 0;
      setCurrentTime(0);
    } else if (
      !comp.seeking &&
      comp.readyState >= 1 &&
      Math.abs(comp.currentTime - orig.currentTime) > 0.04
    ) {
      comp.currentTime = orig.currentTime;
    }

    lastHardSyncAtRef.current = performance.now();
    const reqId = ++playRequestIdRef.current;
    desiredPlayingRef.current = true;
    try {
      await Promise.all([orig.play(), comp.play()]);
      if (
        playRequestIdRef.current !== reqId ||
        !desiredPlayingRef.current ||
        origVideoRef.current !== orig ||
        compVideoRef.current !== comp
      ) {
        orig.pause();
        comp.pause();
        return;
      }
      setIsPlaying(true);
    } catch {
      if (playRequestIdRef.current === reqId) {
        pauseBoth();
      }
    }
  }, [duration, isPlaying, loadError, pauseBoth, setCurrentTime, setIsPlaying]);

  const handleVideoEnded = useCallback(
    (endedSource: "orig" | "comp") => {
      playRequestIdRef.current += 1;
      desiredPlayingRef.current = false;
      pendingOrigSeekRef.current = null;
      pendingCompSeekRef.current = null;
      const orig = origVideoRef.current;
      const comp = compVideoRef.current;
      const baseRate = playbackRateRef.current;
      orig?.pause();
      comp?.pause();
      if (orig) {
        orig.playbackRate = baseRate;
      }
      if (comp) {
        comp.playbackRate = baseRate;
      }

      const endedEl = endedSource === "orig" ? orig : comp;
      const finiteDurations = [orig?.duration, comp?.duration].filter(
        (d): d is number =>
          typeof d === "number" && Number.isFinite(d) && d > 0,
      );
      const syncEndTime =
        finiteDurations.length > 0
          ? Math.min(...finiteDurations)
          : (endedEl?.currentTime ?? 0);

      if (
        orig &&
        !orig.seeking &&
        Math.abs(orig.currentTime - syncEndTime) > 0.04
      ) {
        orig.currentTime = syncEndTime;
      }
      if (
        comp &&
        !comp.seeking &&
        Math.abs(comp.currentTime - syncEndTime) > 0.04
      ) {
        comp.currentTime = syncEndTime;
      }
      setCurrentTime(syncEndTime);
      setIsPlaying(false);
    },
    [setCurrentTime, setIsPlaying],
  );

  const handleVideoError = useCallback(
    (source: "orig" | "comp", event: SyntheticEvent<HTMLVideoElement>) => {
      pauseBoth();
      if (!mediaKey) {
        return;
      }
      const code = event.currentTarget.error?.code;
      const reason =
        code === 1
          ? "媒体加载被中断"
          : code === 2
            ? "本地文件读取失败（可能已被移动或权限受限）"
            : code === 3
              ? "视频解码出错，文件可能已损坏"
              : "当前系统内置播放器不支持该视频封装或编码格式，可点击下方「在文件夹中显示成品」使用系统播放器查看";
      const label = source === "orig" ? "原片" : "压缩成品";
      setErrorState({ key: mediaKey, message: `${label}${reason}` });
    },
    [mediaKey, pauseBoth],
  );

  const handleOrigTimeUpdate = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      const orig = event.currentTarget;
      const t = orig.currentTime;
      if (pendingOrigSeekRef.current === null) {
        setCurrentTime(t);
      }

      const comp = compVideoRef.current;
      if (!comp || orig.seeking || comp.seeking || comp.readyState < 2) {
        return;
      }

      const baseRate = playbackRateRef.current;
      if (orig.paused || comp.paused) {
        if (comp.playbackRate !== baseRate) {
          comp.playbackRate = baseRate;
        }
        return;
      }

      const diff = t - comp.currentTime;
      const absDiff = Math.abs(diff);

      if (absDiff <= DRIFT_DEADBAND_SEC) {
        if (comp.playbackRate !== baseRate) {
          comp.playbackRate = baseRate;
        }
        return;
      }

      if (absDiff <= DRIFT_HARD_SYNC_SEC) {
        const factor = diff > 0 ? 1 + RATE_NUDGE_FACTOR : 1 - RATE_NUDGE_FACTOR;
        const nudgedRate = Math.max(0.25, Math.min(4, baseRate * factor));
        if (Math.abs(comp.playbackRate - nudgedRate) > 0.005) {
          comp.playbackRate = nudgedRate;
        }
        return;
      }

      if (comp.playbackRate !== baseRate) {
        comp.playbackRate = baseRate;
      }
      const now = performance.now();
      if (now - lastHardSyncAtRef.current >= HARD_SYNC_COOLDOWN_MS) {
        lastHardSyncAtRef.current = now;
        comp.currentTime = t;
      }
    },
    [setCurrentTime],
  );

  const handleVideoSeeked = useCallback((source: "orig" | "comp") => {
    const video =
      source === "orig" ? origVideoRef.current : compVideoRef.current;
    const pendingRef =
      source === "orig" ? pendingOrigSeekRef : pendingCompSeekRef;
    const next = pendingRef.current;
    if (next === null || !video || video.seeking || video.readyState < 1) {
      return;
    }
    pendingRef.current = null;
    if (Math.abs(video.currentTime - next) >= 0.005) {
      video.currentTime = next;
    }
  }, []);

  const seekBoth = useCallback(
    (nextTime: number) => {
      const clamped = Math.max(0, Math.min(duration || 0, nextTime));
      const orig = origVideoRef.current;
      const comp = compVideoRef.current;
      const baseRate = playbackRateRef.current;

      if (orig) {
        orig.playbackRate = baseRate;
        if (orig.readyState >= 1 && !orig.seeking) {
          pendingOrigSeekRef.current = null;
          if (Math.abs(orig.currentTime - clamped) >= 0.005) {
            orig.currentTime = clamped;
          }
        } else {
          pendingOrigSeekRef.current = clamped;
        }
      }

      if (comp) {
        comp.playbackRate = baseRate;
        if (comp.readyState >= 1 && !comp.seeking) {
          pendingCompSeekRef.current = null;
          if (Math.abs(comp.currentTime - clamped) >= 0.005) {
            comp.currentTime = clamped;
          }
        } else {
          pendingCompSeekRef.current = clamped;
        }
      }

      lastHardSyncAtRef.current = performance.now();
      setCurrentTime(clamped);
    },
    [duration, setCurrentTime],
  );

  const nudgeStep = useCallback(
    (deltaSeconds: number) => {
      pauseBoth();
      const baseTime =
        pendingOrigSeekRef.current ??
        origVideoRef.current?.currentTime ??
        currentTime;
      seekBoth(baseTime + deltaSeconds);
    },
    [currentTime, pauseBoth, seekBoth],
  );

  const applySplitFromClientX = useCallback((clientX: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) {
      return;
    }
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPercent(Math.max(0, Math.min(100, pct)));
  }, []);

  const scheduleSplitFromClientX = useCallback(
    (clientX: number) => {
      pendingSplitClientXRef.current = clientX;
      if (splitRafRef.current !== null) {
        return;
      }
      splitRafRef.current = requestAnimationFrame(() => {
        splitRafRef.current = null;
        const nextX = pendingSplitClientXRef.current;
        pendingSplitClientXRef.current = null;
        if (nextX !== null) {
          applySplitFromClientX(nextX);
        }
      });
    },
    [applySplitFromClientX],
  );

  const stopDraggingSplit = useCallback(() => {
    draggingRef.current = false;
    if (splitRafRef.current !== null) {
      cancelAnimationFrame(splitRafRef.current);
      splitRafRef.current = null;
    }
    const lastX = pendingSplitClientXRef.current;
    pendingSplitClientXRef.current = null;
    if (lastX !== null) {
      applySplitFromClientX(lastX);
    }
  }, [applySplitFromClientX]);

  if (!task || !task.result) {
    return null;
  }

  const result = task.result;
  const deltaBytes = result.inputSizeBytes - result.outputSizeBytes;
  const isSaved = deltaBytes >= 0;
  const absBytes = Math.abs(deltaBytes);
  const absPercent = Math.abs((1 - result.compressionRatio) * 100);
  const hasMeasuredStage = stageSize.width > 0 && stageSize.height > 0;
  const clipWidthPx = hasMeasuredStage
    ? Math.round((stageSize.width * splitPercent) / 100)
    : 0;

  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 dark:bg-black/75"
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
        aria-labelledby="split-compare-modal-title"
        tabIndex={-1}
        className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-[24px] border border-slate-200/80 bg-white shadow-[0_16px_48px_rgba(15,23,42,0.12)] outline-none dark:border-slate-800 dark:bg-[#161a22]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-white px-6 py-4 dark:border-slate-800/80 dark:bg-[#161a22]">
          <div className="min-w-0">
            <h2
              id="split-compare-modal-title"
              className="truncate text-[15px] font-semibold text-slate-900 dark:text-slate-100"
            >
              画质与体积实时对比 · {task.metadata?.fileName ?? result.inputPath}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
              本地回环流式加载原片与压缩成品，零上传无缓冲
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex rounded-xl bg-[#f5f6f8] p-1 text-xs dark:bg-[#1e232d]">
              <button
                type="button"
                onClick={() => {
                  pauseBoth();
                  setViewMode("split");
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition ${
                  viewMode === "split"
                    ? "bg-blue-600 text-white dark:bg-blue-500"
                    : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                卷帘分屏
              </button>
              <button
                type="button"
                onClick={() => {
                  pauseBoth();
                  setViewMode("side");
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition ${
                  viewMode === "side"
                    ? "bg-blue-600 text-white dark:bg-blue-500"
                    : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                并排双屏
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-white p-1.5 text-slate-400 transition hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-[#1e232d] dark:text-slate-400 dark:hover:text-slate-100"
              aria-label="关闭对比窗口"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto bg-[#0e1116] p-4">
          {loadError ? (
            <div className="flex h-80 items-center justify-center rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-200">
              加载本地视频失败：{loadError}
            </div>
          ) : !origSrc || !compSrc ? (
            <div className="flex h-80 items-center justify-center text-xs text-slate-400">
              正在加载本地视频对比流...
            </div>
          ) : viewMode === "split" ? (
            <div className="mx-auto w-full rounded-2xl border border-slate-800 bg-black p-0.5">
              <div
                ref={stageRef}
                onPointerDown={(e) => {
                  draggingRef.current = true;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  applySplitFromClientX(e.clientX);
                }}
                onPointerMove={(e) => {
                  if (draggingRef.current) {
                    scheduleSplitFromClientX(e.clientX);
                  }
                }}
                onPointerUp={stopDraggingSplit}
                onPointerCancel={stopDraggingSplit}
                className="relative isolate mx-auto aspect-video max-h-[60vh] w-full cursor-ew-resize select-none overflow-hidden bg-black"
              >
                <div
                  style={{ transform: "translate3d(0, 0, 0)" }}
                  className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-black"
                >
                  <video
                    ref={compVideoRef}
                    src={compSrc}
                    muted={compMuted}
                    playsInline
                    preload="auto"
                    disablePictureInPicture
                    disableRemotePlayback
                    onLoadedMetadata={(e) => {
                      const vidDuration = e.currentTarget.duration;
                      if (
                        duration === 0 &&
                        Number.isFinite(vidDuration) &&
                        vidDuration > 0
                      ) {
                        setDuration(vidDuration);
                      }
                    }}
                    onSeeked={() => handleVideoSeeked("comp")}
                    onEnded={() => handleVideoEnded("comp")}
                    onError={(e) => handleVideoError("comp", e)}
                    className="pointer-events-none block h-full w-full object-contain"
                  />
                </div>

                <div
                  style={{
                    width: hasMeasuredStage
                      ? `${clipWidthPx}px`
                      : `${splitPercent}%`,
                    transform: "translate3d(0, 0, 0)",
                  }}
                  className="pointer-events-none absolute inset-y-0 left-0 z-10 overflow-hidden bg-black"
                >
                  <div
                    style={{
                      width: hasMeasuredStage ? `${stageSize.width}px` : "100%",
                      height: hasMeasuredStage
                        ? `${stageSize.height}px`
                        : "100%",
                    }}
                    className={`relative ${hasMeasuredStage ? "opacity-100" : "opacity-0"}`}
                  >
                    <video
                      ref={origVideoRef}
                      src={origSrc}
                      muted={origMuted}
                      playsInline
                      preload="auto"
                      disablePictureInPicture
                      disableRemotePlayback
                      onLoadedMetadata={(e) => {
                        const vidDuration = e.currentTarget.duration;
                        if (Number.isFinite(vidDuration) && vidDuration > 0) {
                          setDuration(vidDuration);
                        }
                      }}
                      onTimeUpdate={handleOrigTimeUpdate}
                      onSeeked={() => handleVideoSeeked("orig")}
                      onEnded={() => handleVideoEnded("orig")}
                      onError={(e) => handleVideoError("orig", e)}
                      className="pointer-events-none block h-full w-full object-contain"
                    />
                  </div>
                </div>

                <div className="pointer-events-none absolute top-3 left-3 z-20 rounded-lg bg-black/70 px-2.5 py-1 text-[11px] font-medium text-slate-100 ring-1 ring-white/15">
                  压缩前（原片 · {formatBytes(result.inputSizeBytes)}）
                </div>
                <div className="pointer-events-none absolute top-3 right-3 z-20 rounded-lg bg-blue-950/85 px-2.5 py-1 text-[11px] font-medium text-blue-100 ring-1 ring-blue-400/35">
                  压缩后（{formatBytes(result.outputSizeBytes)}）
                </div>

                <div
                  style={{
                    left: hasMeasuredStage
                      ? `${clipWidthPx}px`
                      : `${splitPercent}%`,
                  }}
                  className="pointer-events-none absolute inset-y-0 z-20 -translate-x-1/2"
                >
                  <div className="h-full w-0.5 bg-white shadow-[0_0_8px_rgba(0,0,0,0.8)]" />
                  <div className="absolute top-1/2 left-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/85 bg-slate-900/90 text-white shadow-md">
                    <ChevronLeft className="h-3.5 w-3.5 -mr-0.5" />
                    <ChevronRight className="h-3.5 w-3.5 -ml-0.5" />
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="overflow-hidden rounded-2xl border border-slate-800 bg-black">
                <div className="border-b border-slate-800 bg-slate-900/90 px-3.5 py-2 text-xs font-medium text-slate-200">
                  压缩前 · {formatBytes(result.inputSizeBytes)}
                </div>
                <video
                  ref={origVideoRef}
                  src={origSrc}
                  muted={origMuted}
                  playsInline
                  preload="auto"
                  disablePictureInPicture
                  disableRemotePlayback
                  onLoadedMetadata={(e) => {
                    const vidDuration = e.currentTarget.duration;
                    if (Number.isFinite(vidDuration) && vidDuration > 0) {
                      setDuration(vidDuration);
                    }
                  }}
                  onTimeUpdate={handleOrigTimeUpdate}
                  onSeeked={() => handleVideoSeeked("orig")}
                  onEnded={() => handleVideoEnded("orig")}
                  onError={(e) => handleVideoError("orig", e)}
                  className="aspect-video w-full object-contain"
                />
              </div>

              <div className="overflow-hidden rounded-2xl border border-blue-500/35 bg-black">
                <div className="border-b border-slate-800 bg-blue-950/35 px-3.5 py-2 text-xs font-medium text-blue-200">
                  压缩后 · {formatBytes(result.outputSizeBytes)}
                </div>
                <video
                  ref={compVideoRef}
                  src={compSrc}
                  muted={compMuted}
                  playsInline
                  preload="auto"
                  disablePictureInPicture
                  disableRemotePlayback
                  onLoadedMetadata={(e) => {
                    const vidDuration = e.currentTarget.duration;
                    if (
                      duration === 0 &&
                      Number.isFinite(vidDuration) &&
                      vidDuration > 0
                    ) {
                      setDuration(vidDuration);
                    }
                  }}
                  onSeeked={() => handleVideoSeeked("comp")}
                  onEnded={() => handleVideoEnded("comp")}
                  onError={(e) => handleVideoError("comp", e)}
                  className="aspect-video w-full object-contain"
                />
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-slate-100 bg-white px-6 py-4 dark:border-slate-800/80 dark:bg-[#161a22]">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void togglePlay()}
              disabled={Boolean(loadError) || !origSrc || !compSrc}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50 dark:bg-blue-500 dark:hover:bg-blue-400"
            >
              {isPlaying ? (
                <>
                  <Pause className="h-3.5 w-3.5 fill-current" />
                  暂停
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 fill-current" />
                  同步播放
                </>
              )}
            </button>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={Boolean(loadError) || !origSrc || !compSrc}
                onClick={() => nudgeStep(-0.1)}
                className="rounded-xl border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-[#1e232d] dark:text-slate-300"
              >
                -0.1 秒
              </button>
              <button
                type="button"
                disabled={Boolean(loadError) || !origSrc || !compSrc}
                onClick={() => nudgeStep(0.1)}
                className="rounded-xl border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-[#1e232d] dark:text-slate-300"
              >
                +0.1 秒
              </button>
            </div>

            <div className="flex min-w-[200px] flex-1 items-center gap-2.5 text-xs">
              <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                {formatDuration(currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={duration || 1}
                step={0.05}
                value={currentTime}
                disabled={Boolean(loadError) || !origSrc || !compSrc}
                aria-label="播放进度"
                onChange={(e) => seekBoth(Number(e.target.value))}
                className="h-1.5 flex-1 cursor-pointer accent-blue-600 disabled:opacity-50 dark:accent-blue-500"
              />
              <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                {formatDuration(duration)}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (isMuted && volume === 0) {
                    setVolume(0.8);
                  }
                  setIsMuted((m) => !m);
                }}
                className="rounded-xl border border-slate-200 bg-white p-1.5 text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-[#1e232d] dark:text-slate-300"
                title={isMuted ? "开启声音" : "静音"}
                aria-label={isMuted ? "开启声音" : "静音"}
              >
                {isMuted ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>

              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                aria-label="音量"
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setVolume(next);
                  setIsMuted(next === 0);
                }}
                className="h-1.5 w-16 cursor-pointer accent-blue-600 dark:accent-blue-500"
              />

              <div
                className="flex items-center rounded-xl bg-[#f5f6f8] p-0.5 text-[11px] dark:bg-[#1e232d]"
                role="group"
                aria-label="声源选择"
              >
                <button
                  type="button"
                  onClick={() => {
                    setAudioSource("orig");
                    if (isMuted) {
                      if (volume === 0) setVolume(0.8);
                      setIsMuted(false);
                    }
                  }}
                  className={`rounded-lg px-2 py-1 transition ${
                    audioSource === "orig" && !isMuted
                      ? "bg-blue-600 font-semibold text-white dark:bg-blue-500"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                  }`}
                >
                  原片音
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAudioSource("comp");
                    if (isMuted) {
                      if (volume === 0) setVolume(0.8);
                      setIsMuted(false);
                    }
                  }}
                  className={`rounded-lg px-2 py-1 transition ${
                    audioSource === "comp" && !isMuted
                      ? "bg-blue-600 font-semibold text-white dark:bg-blue-500"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                  }`}
                >
                  成品音
                </button>
              </div>
            </div>

            <div className="flex items-center gap-0.5 rounded-xl bg-[#f5f6f8] p-0.5 dark:bg-[#1e232d]">
              {PLAYBACK_RATES.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => setPlaybackRate(rate)}
                  className={`rounded-lg px-2 py-1 font-mono text-[11px] transition ${
                    playbackRate === rate
                      ? "bg-blue-600 font-semibold text-white dark:bg-blue-500"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                  }`}
                >
                  {rate}x
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-3.5 dark:border-slate-800/80">
            <div className="flex flex-wrap items-center gap-6">
              <div>
                <div className="text-[10px] text-slate-400 dark:text-slate-500">
                  原片体积
                </div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {formatBytes(result.inputSizeBytes)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400 dark:text-slate-500">
                  成品体积
                </div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {formatBytes(result.outputSizeBytes)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400 dark:text-slate-500">
                  {isSaved ? "净节省空间" : "体积变化"}
                </div>
                <div className="mt-0.5 flex items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                      isSaved
                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400"
                        : "bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400"
                    }`}
                  >
                    {isSaved
                      ? `-${formatBytes(absBytes)} (${absPercent.toFixed(1)}%)`
                      : `+${formatBytes(absBytes)} (+${absPercent.toFixed(1)}%)`}
                  </span>
                </div>
              </div>
              <span className="rounded-lg bg-[#f5f6f8] px-2.5 py-1 font-mono text-[11px] text-slate-500 dark:bg-[#1e232d] dark:text-slate-400">
                {formatEncoderLabel(result.encoderUsed)}
                {result.usedFallback ? "（软件回退）" : ""}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void revealInFolder(result.outputPath)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-blue-600 transition hover:border-blue-200 hover:bg-blue-50/70 dark:border-slate-700 dark:bg-[#1e232d] dark:text-blue-400 dark:hover:bg-blue-500/10"
            >
              <FolderSearch className="h-3.5 w-3.5" />
              在文件夹中显示成品
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
