import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime } from "../lib/tauri";
import type { ThemeMode } from "../types/video";

const STORAGE_KEY = "slimclip-state-v1";
const LEGACY_STORAGE_KEY = "videocompressor-state-v1";
const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export function readPersistedThemeMode(): ThemeMode {
  try {
    const raw =
      window.localStorage.getItem(STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) {
      return "system";
    }
    const parsed = JSON.parse(raw) as { state?: { themeMode?: unknown } };
    const mode = parsed?.state?.themeMode;
    if (mode === "light" || mode === "dark" || mode === "system") {
      return mode;
    }
  } catch {
    // Ignore storage read errors in restricted contexts.
  }
  return "system";
}

export function applyThemeToDocument(mode: ThemeMode): "light" | "dark" {
  const prefersDark =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(DARK_MEDIA_QUERY).matches;

  const resolved: "light" | "dark" =
    mode === "system" ? (prefersDark ? "dark" : "light") : mode;

  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.classList.toggle("dark", resolved === "dark");
    root.classList.toggle("light", resolved === "light");
    root.style.colorScheme = resolved;
  }

  if (isTauriRuntime()) {
    void Promise.resolve()
      .then(() => getCurrentWindow().setTheme(mode === "system" ? null : mode))
      .catch(() => {});
  }

  return resolved;
}

export function useThemeSync(themeMode: ThemeMode) {
  useEffect(() => {
    applyThemeToDocument(themeMode);

    if (
      themeMode !== "system" ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const mediaQuery = window.matchMedia(DARK_MEDIA_QUERY);
    const handleChange = () => {
      applyThemeToDocument("system");
    };

    mediaQuery.addEventListener("change", handleChange);
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
    };
  }, [themeMode]);
}
