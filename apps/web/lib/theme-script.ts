export type ThemePreference = "light" | "system" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "personal-ai-os:theme";
export const THEME_CHANGED_EVENT = "personal-ai-os:theme-changed";
export const LIGHT_THEME_COLOR = "#f9f9f7";
export const DARK_THEME_COLOR = "#151515";

export const THEME_INIT_SCRIPT = `(() => {
  try {
    const storageKey = ${JSON.stringify(THEME_STORAGE_KEY)};
    let stored = null;
    try {
      stored = window.localStorage.getItem(storageKey);
    } catch {}
    const preference = stored === "light" || stored === "system" || stored === "dark" ? stored : "light";
    let prefersDark = false;
    if (preference === "system") {
      try {
        prefersDark = Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
      } catch {}
    }
    const resolved = preference === "dark" || (preference === "system" && prefersDark) ? "dark" : "light";
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.dataset.themePreference = preference;
    root.style.colorScheme = resolved;
    const themeColor = resolved === "dark" ? ${JSON.stringify(DARK_THEME_COLOR)} : ${JSON.stringify(LIGHT_THEME_COLOR)};
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    for (const meta of metas) {
      meta.setAttribute("content", themeColor);
    }
  } catch {}
})();`;
