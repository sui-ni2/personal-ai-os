"use client";

import { useSyncExternalStore } from "react";
import {
  DARK_THEME_COLOR,
  LIGHT_THEME_COLOR,
  THEME_CHANGED_EVENT,
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
  type ResolvedTheme,
  type ThemePreference,
} from "./theme-script";

export {
  DARK_THEME_COLOR,
  LIGHT_THEME_COLOR,
  THEME_CHANGED_EVENT,
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
  type ResolvedTheme,
  type ThemePreference,
};

let memoryPreference: ThemePreference = "light";
let storageWriteFailed = false;

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "light" || value === "system" || value === "dark";
}

function getServerPreferenceSnapshot(): ThemePreference {
  return "light";
}

function getServerResolvedSnapshot(): ResolvedTheme {
  return "light";
}

export function getThemePreference(): ThemePreference {
  if (typeof window === "undefined") {
    return "light";
  }

  if (storageWriteFailed) {
    return memoryPreference;
  }

  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemePreference(stored)) {
      memoryPreference = stored;
      return stored;
    }
    memoryPreference = "light";
    return "light";
  } catch {
    return memoryPreference;
  }
}

export function resolveTheme(preference: ThemePreference = getThemePreference()): ResolvedTheme {
  if (preference === "dark") {
    return "dark";
  }

  if (preference === "system" && typeof window !== "undefined") {
    try {
      return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } catch {
      return "light";
    }
  }

  return "light";
}

export function getResolvedTheme(): ResolvedTheme {
  return resolveTheme(getThemePreference());
}

export function applyThemeToDocument(preference: ThemePreference = getThemePreference()): ResolvedTheme {
  const resolved = resolveTheme(preference);
  if (typeof document === "undefined") {
    return resolved;
  }

  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePreference = preference;
  root.style.colorScheme = resolved;

  const themeColor = resolved === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  for (const meta of metas) {
    meta.setAttribute("content", themeColor);
  }

  return resolved;
}

export function setThemePreference(preference: ThemePreference): void {
  memoryPreference = preference;

  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    storageWriteFailed = false;
  } catch {
    storageWriteFailed = true;
  }

  applyThemeToDocument(preference);
  window.dispatchEvent(new CustomEvent<ThemePreference>(THEME_CHANGED_EVENT, { detail: preference }));
}

function subscribeToTheme(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) {
      return;
    }
    storageWriteFailed = false;
    applyThemeToDocument();
    callback();
  };

  const handleThemeChanged = () => {
    applyThemeToDocument();
    callback();
  };

  const handleMediaChange = () => {
    applyThemeToDocument();
    callback();
  };

  window.addEventListener("storage", handleStorage);
  window.addEventListener(THEME_CHANGED_EVENT, handleThemeChanged);

  let mediaQuery: MediaQueryList | null = null;
  try {
    mediaQuery = window.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
  } catch {
    mediaQuery = null;
  }

  if (mediaQuery) {
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleMediaChange);
    } else if (typeof mediaQuery.addListener === "function") {
      mediaQuery.addListener(handleMediaChange);
    }
  }

  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(THEME_CHANGED_EVENT, handleThemeChanged);
    if (mediaQuery) {
      if (typeof mediaQuery.removeEventListener === "function") {
        mediaQuery.removeEventListener("change", handleMediaChange);
      } else if (typeof mediaQuery.removeListener === "function") {
        mediaQuery.removeListener(handleMediaChange);
      }
    }
  };
}

export function useTheme() {
  const preference = useSyncExternalStore(
    subscribeToTheme,
    getThemePreference,
    getServerPreferenceSnapshot,
  );
  const resolvedTheme = useSyncExternalStore(
    subscribeToTheme,
    getResolvedTheme,
    getServerResolvedSnapshot,
  );

  return {
    preference,
    resolvedTheme,
    setPreference: setThemePreference,
  };
}
