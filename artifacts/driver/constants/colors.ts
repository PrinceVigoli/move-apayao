/** Premium driver palette approved in the MOVE Apayao UI concept. */
const driverPalette = {
  text: "#F6F2E8",
  background: "#0E1B2E",
  foreground: "#F6F2E8",
  card: "#172638",
  cardForeground: "#F6F2E8",
  primary: "#218C58",
  primaryForeground: "#FFFFFF",
  primaryStrong: "#86E36D",
  secondary: "#1D3A31",
  secondaryForeground: "#E3F7E8",
  muted: "#182838",
  mutedForeground: "#9EAEB0",
  accent: "#A6F04D",
  accentForeground: "#0A1723",
  /**
   * Red fill (SOS, Emergency, destructive confirms). White on it is about
   * 4:1: put only large text on it (bold 19 px or more, as Button does).
   */
  destructive: "#EF3935",
  destructiveForeground: "#FFFFFF",
  success: "#36D77D",
  successForeground: "#071A12",
  warning: "#FFB020",
  border: "#2A3B4C",
  input: "#35495B",
  mapRoute: "#A6F04D",
  /**
   * The only green allowed for text and icons. `primary` (#218C58) is a
   * surface colour: as text it is only 3.6:1 on a card. Same value as
   * primaryStrong.
   */
  primaryText: "#86E36D",
  /** Error text and icons on dark surfaces (5.5:1 on card). `destructive` is a fill. */
  destructiveText: "#FF6B66",
  /** Text and icons on a `warning` fill (10:1). */
  warningForeground: "#1A1300",
  /**
   * Visible edge for inputs, outline buttons and unselected chips/radios
   * (3.8:1 on card, 4.3:1 on background). `border` is for decorative
   * separators only.
   */
  borderStrong: "#6B8196",
  /** Dimmed backdrop behind bottom sheets and modals. */
  scrim: "rgba(0,0,0,0.55)",
};
const colors = { light: driverPalette, dark: driverPalette, radius: 18 };
export default colors;
