import type { TextStyle } from "react-native";

/**
 * Layout and type tokens for the driver app. Colours stay in
 * constants/colors.ts (read them with `useColors()`); this file holds the
 * scheme-independent rest so every screen spaces, rounds and sets text the
 * same way.
 *
 * Usage:
 *   import { space, radius, typography, minTarget } from "@/constants/theme";
 *   title: { ...typography.title, marginBottom: space.sm }
 *
 * Rules of thumb for the driving context:
 * - Nothing on screen smaller than 12 px (`typography.overline` / `typography.caption`).
 * - Values a driver glances at while working (fare, timer, distance, seats)
 *   are at least 17 px: use `typography.h3` or bigger, `typography.value` for numbers.
 * - Every tappable thing is at least `minTarget` (48 dp) tall and wide, by
 *   size or hitSlop.
 * - Use minHeight, never a fixed height, on anything holding text, so it
 *   grows with the system font size instead of clipping.
 */

/** Spacing scale (dp). `screenX` is the horizontal padding of every screen. */
export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  screenX: 16,
} as const;

/** Corner radii (dp). `lg` matches the palette's `colors.radius` (cards). */
export const radius = {
  sm: 10,
  md: 14,
  lg: 18,
  /** Bottom sheet top corners. */
  xl: 22,
  pill: 999,
} as const;

/** Minimum touch target (dp) on every axis (Android's 48 dp guideline). */
export const minTarget = 48;

/** Inter font family names loaded in app/_layout.tsx. */
export const font = {
  regular: "Inter_400Regular",
  medium: "Inter_500Medium",
  semibold: "Inter_600SemiBold",
  bold: "Inter_700Bold",
} as const;

/**
 * Type scale. Each entry is a ready-to-spread TextStyle that already names an
 * Inter family, so text never falls back to the system font. Add colour at
 * the call site (`{ ...typography.body, color: colors.foreground }`).
 */
export const typography = {
  /** Screen-dominant numbers or a hero line (30/36). */
  display: { fontFamily: font.bold, fontSize: 30, lineHeight: 36, letterSpacing: -0.5 },
  /** Page titles (24/30). */
  title: { fontFamily: font.bold, fontSize: 24, lineHeight: 30, letterSpacing: -0.3 },
  /** Section and sheet titles (20/26). */
  h2: { fontFamily: font.bold, fontSize: 20, lineHeight: 26 },
  /**
   * Content section headings inside a screen ("By day", "Daily runs",
   * "Passenger manifest") (18/24 bold). Groups of settings rows use the
   * quieter `overline` instead (SectionTitle's default).
   */
  section: { fontFamily: font.bold, fontSize: 18, lineHeight: 24 },
  /** Card titles, list-row labels that matter, glanceable values (17/23). */
  h3: { fontFamily: font.semibold, fontSize: 17, lineHeight: 23 },
  /** Default reading text (16/22). */
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 22 },
  /** Emphasised body text (16/22 semibold). */
  bodyStrong: { fontFamily: font.semibold, fontSize: 16, lineHeight: 22 },
  /** Secondary text (14/20). */
  bodySm: { fontFamily: font.regular, fontSize: 14, lineHeight: 20 },
  /** Field labels, chip labels, small buttons (14 semibold). */
  label: { fontFamily: font.semibold, fontSize: 14, lineHeight: 20 },
  /** Meta lines, timestamps, helper text (13/18). */
  caption: { fontFamily: font.medium, fontSize: 13, lineHeight: 18 },
  /** Uppercase eyebrows and stat labels (12, tracked). The minimum size. */
  overline: {
    fontFamily: font.semibold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  /** Big glanceable numbers in stat tiles, fares and timers (22/28). */
  value: { fontFamily: font.bold, fontSize: 22, lineHeight: 28 },
} satisfies Record<string, TextStyle>;

/**
 * A 6-digit hex colour with an alpha channel, for tinted fills
 * (`withAlpha(colors.success, 0.16)`). Non-hex input is returned unchanged.
 */
export function withAlpha(hex: string, alpha: number): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
  return `${hex}${a.toString(16).padStart(2, "0")}`;
}
