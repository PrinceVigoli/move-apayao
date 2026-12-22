import type { Insets, TextStyle } from "react-native";

/**
 * Layout and type tokens for the passenger app. Colours live in
 * constants/colors.ts (read them through useColors()); everything that is not
 * a colour lives here so screens stop hand-picking 16/18/20/24 paddings and
 * 19–33px titles.
 */

/** Spacing scale (dp). Use these for padding, margin and gap. */
export const spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
} as const;

/** The one horizontal screen gutter. */
export const GUTTER = spacing.lg;

/** Corner radii. `lg` equals the legacy `colors.radius` (18). */
export const radius = {
  sm: 10,
  md: 14,
  lg: 18,
  /** Bottom sheets and hero cards. */
  xl: 24,
  pill: 999,
} as const;

/**
 * Minimum touch target (dp). Android's guideline is 48dp; every pressable in
 * the app should be at least this tall/wide, or reach it with `hitSlop`.
 */
export const MIN_TARGET = 48;

/**
 * hitSlop that grows a control of `size` dp up to MIN_TARGET on every side.
 * e.g. `hitSlop={hitSlopFor(24)}` on a 24dp icon gives a 48dp target.
 */
export function hitSlopFor(size: number): Insets {
  const pad = Math.max(0, Math.ceil((MIN_TARGET - size) / 2));
  return { top: pad, bottom: pad, left: pad, right: pad };
}

/**
 * Bottom padding (added to `insets.bottom`) that keeps the last item of a tab
 * screen clear of the absolutely-positioned tab bar (64dp on Android, 50 on
 * iOS, 84 on web) plus breathing room. Replaces the magic +90/+100/+110/+120.
 */
export const TAB_BAR_CLEARANCE = 96;

/** Smallest font size allowed anywhere in the app. */
export const MIN_FONT_SIZE = 12;

/**
 * Type scale. Every entry carries an Inter family, so a Text styled with one
 * of these never falls back to Roboto on Android. Line heights are generous
 * so large system font sizes wrap cleanly instead of clipping.
 */
export const type = {
  /** Home hero line. */
  display: {
    fontFamily: "Inter_700Bold",
    fontSize: 32,
    lineHeight: 38,
    letterSpacing: -0.6,
  },
  /** Page title (one per screen). */
  title: {
    fontFamily: "Inter_700Bold",
    fontSize: 24,
    lineHeight: 30,
    letterSpacing: -0.3,
  },
  /** Section and sheet titles. */
  headline: { fontFamily: "Inter_700Bold", fontSize: 20, lineHeight: 26 },
  /** Card titles, list-row titles that need weight. */
  subtitle: { fontFamily: "Inter_600SemiBold", fontSize: 17, lineHeight: 24 },
  /** Default reading text. */
  body: { fontFamily: "Inter_400Regular", fontSize: 16, lineHeight: 24 },
  /** Emphasised body text. */
  bodyStrong: { fontFamily: "Inter_600SemiBold", fontSize: 16, lineHeight: 24 },
  /** Secondary text: row subtitles, helper copy. */
  bodySm: { fontFamily: "Inter_400Regular", fontSize: 14, lineHeight: 20 },
  /** Labels on controls, field labels, chip text. */
  label: { fontFamily: "Inter_600SemiBold", fontSize: 14, lineHeight: 20 },
  /** Small metadata (timestamps, captions under maps). */
  caption: { fontFamily: "Inter_500Medium", fontSize: 13, lineHeight: 18 },
  /** Small all-caps kicker above a value. Still >= MIN_FONT_SIZE. */
  overline: {
    fontFamily: "Inter_600SemiBold",
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  /** Big numeric value (departure time, PIN). */
  numeral: {
    fontFamily: "Inter_700Bold",
    fontSize: 32,
    lineHeight: 38,
    letterSpacing: -0.5,
  },
} as const satisfies Record<string, TextStyle>;

export type TypeVariant = keyof typeof type;

/** Soft elevation used by raised cards and floating controls. */
export const shadow = {
  card: {
    elevation: 2,
    shadowColor: "#0f291d",
    shadowOpacity: 0.07,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
  },
  raised: {
    elevation: 3,
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
} as const;
