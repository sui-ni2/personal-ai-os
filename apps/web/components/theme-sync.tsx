"use client";

import { useEffect } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { applyThemeToDocument, setThemePreference, type ThemePreference, useTheme } from "@/lib/theme";

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  icon: typeof Sun;
}> = [
  { value: "light", label: "Light", icon: Sun },
  { value: "system", label: "System", icon: Monitor },
  { value: "dark", label: "Dark", icon: Moon },
];

export function ThemeSync() {
  const { preference, resolvedTheme } = useTheme();

  useEffect(() => {
    applyThemeToDocument(preference);
  }, [preference, resolvedTheme]);

  return null;
}

export function ThemeSwitcher({
  compact = false,
  className = "",
}: {
  compact?: boolean;
  className?: string;
}) {
  const { preference } = useTheme();

  return (
    <div
      role="group"
      aria-label="Color theme"
      className={[
        "inline-flex items-center rounded-control border border-line bg-surface-subtle p-0.5",
        compact ? "gap-0.5" : "gap-1",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {THEME_OPTIONS.map((option) => {
        const Icon = option.icon;
        const isActive = preference === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={isActive}
            onClick={() => setThemePreference(option.value)}
            className={[
              "inline-flex items-center justify-center rounded-small font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-accent",
              compact ? "min-h-9 gap-1.5 px-2 text-xs" : "min-h-11 gap-2 px-3 text-sm",
              isActive
                ? "bg-surface-elevated text-text-primary shadow-soft"
                : "text-text-secondary hover:text-text-primary",
            ].join(" ")}
          >
            <Icon className={compact ? "h-3.5 w-3.5 shrink-0" : "h-4 w-4 shrink-0"} aria-hidden="true" />
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
