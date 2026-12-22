/**
 * Premium passenger palette approved in the MOVE Apayao UI concept.
 *
 * Contrast notes (WCAG 2.x, measured on `card` #FFFEFB unless stated). The
 * app is used outdoors on mid-range Android screens, so every text pairing
 * aims for AA (4.5:1) and every control outline for 3:1:
 * - `mutedForeground` #56655E: 5.4:1 on `muted`, 5.6:1 on `background`.
 * - `destructive` #C62828: 5.6:1 with white text (Emergency, Sign out) and as
 *   text on light surfaces.
 * - `warning` #FFB020 is a FILL only (9.4:1 behind `foreground` text, as the
 *   offline banner uses it). For warning icons, borders or text on a light
 *   surface use `warningStrong` #8A5A00 (5.9:1).
 * - `border` #DFE4DE is decorative (dividers, card hairlines). Any outline
 *   that is the only cue for a control (inputs, unchecked boxes, unselected
 *   chips) uses `borderStrong` #7C8983 (3.6:1).
 * - `onPrimaryMuted` #D8EBDF: secondary text on a `primary` fill (6.2:1).
 * - `tones.*` are tinted status surfaces (bg) with their readable text (fg);
 *   each fg clears 4.5:1 on its bg.
 */
const tones = {
  brand: { bg: "#E8F1EA", fg: "#124B2D" },
  success: { bg: "#E4F4EA", fg: "#0F7A43" },
  warning: { bg: "#FDF1DD", fg: "#7A4A06" },
  destructive: { bg: "#FBE9E9", fg: "#A32020" },
  info: { bg: "#E6EEF8", fg: "#1D4F8C" },
  neutral: { bg: "#F2F0ED", fg: "#56655E" },
} as const;

const colors = {
  light: {
    text: "#0E1B2E",
    background: "#F7F5F0",
    foreground: "#0E1B2E",
    card: "#FFFEFB",
    cardForeground: "#0E1B2E",
    primary: "#1B5E3A",
    primaryForeground: "#FFFFFF",
    primaryStrong: "#124B2D",
    /** Secondary text on a `primary` fill (PIN card, track header). */
    onPrimaryMuted: "#D8EBDF",
    secondary: "#E8F1EA",
    secondaryForeground: "#174A30",
    muted: "#EEF0ED",
    mutedForeground: "#56655E",
    accent: "#C6F15A",
    accentForeground: "#0E1B2E",
    destructive: "#C62828",
    destructiveForeground: "#FFFFFF",
    /** Pressed state of a destructive fill. */
    destructiveStrong: "#A32020",
    success: "#16875B",
    successForeground: "#FFFFFF",
    /** Success-coloured TEXT or icons on light surfaces. */
    successText: "#0F7A43",
    /** Fill only — put `foreground` text on it. */
    warning: "#FFB020",
    /** Warning icons, borders and text on light surfaces. */
    warningStrong: "#8A5A00",
    /** Decorative dividers and card hairlines. */
    border: "#DFE4DE",
    /** Outlines that are a control's only boundary (>= 3:1). */
    borderStrong: "#7C8983",
    input: "#D5DBD5",
    /** Backdrop behind bottom sheets and dialogs. */
    scrim: "rgba(14,27,46,0.5)",
    mapRoute: "#155F3C",
    tones,
  },
  // Kept in the same shape for type-compatibility. useColors() is light-only
  // (app.json sets userInterfaceStyle "light"), so these are not used today.
  dark: {
    text: "#F7F6F2",
    background: "#0E1B2E",
    foreground: "#F7F6F2",
    card: "#172638",
    cardForeground: "#F7F6F2",
    primary: "#2A8A59",
    primaryForeground: "#FFFFFF",
    primaryStrong: "#6FCF8D",
    onPrimaryMuted: "#D8EBDF",
    secondary: "#1F3B31",
    secondaryForeground: "#DDF5E5",
    muted: "#1C2B3B",
    mutedForeground: "#A8B4B0",
    accent: "#C6F15A",
    accentForeground: "#0E1B2E",
    destructive: "#EF5350",
    destructiveForeground: "#FFFFFF",
    destructiveStrong: "#E53935",
    success: "#45D483",
    successForeground: "#071A12",
    successText: "#6EE7B7",
    warning: "#FFB020",
    warningStrong: "#FBD570",
    border: "#2A3A4A",
    borderStrong: "#5D6E7F",
    input: "#354657",
    scrim: "rgba(0,0,0,0.6)",
    mapRoute: "#7FD860",
    tones,
  },
  radius: 18,
};

export type StatusTone = keyof typeof tones;
export default colors;
