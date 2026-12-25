import { pesoA11yLabel, pesoText } from "./earnings-view";
import { DUTY_CHECKING } from "./shown-duty";

export type EarningsPillInput = {
  online: boolean;
  /** Not known yet whether the driver is online. */
  checking?: boolean;
} & (
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; pesos: number; trips: number }
);

export interface EarningsPill {
  /** The dot beside the text: the driver's shift. */
  dot: "on" | "off";
  text: string;
  a11y: string;
  /** A tap loads the numbers again. */
  retry: boolean;
}

/**
 * Today's earnings on Home. ₱0 is shown only when the server said so: while
 * loading it is "--", and a failed load says so.
 */
export function earningsPill(input: EarningsPillInput): EarningsPill {
  const dot = input.online ? "on" : "off";
  const shift = input.checking ? DUTY_CHECKING : input.online ? "Online" : "Offline";
  if (input.state === "error") {
    return {
      dot,
      text: "Couldn't load. Tap to retry",
      a11y: `${shift}. Couldn't load today's earnings. Tap to retry.`,
      retry: true,
    };
  }
  const online = input.online ? "Online · " : "";
  if (input.state === "loading") {
    return { dot, text: `${online}-- today`, a11y: `${shift}. Loading today's earnings.`, retry: false };
  }
  const trips = `${input.trips} ${input.trips === 1 ? "trip" : "trips"}`;
  return {
    dot,
    text: `${online}${pesoText(input.pesos)} today${input.online ? "" : ` · ${trips}`}`,
    a11y: `${shift}. Earned today: ${pesoA11yLabel(input.pesos)}, ${trips}.`,
    retry: false,
  };
}

/** A driver nobody has rated is stored as 0, which is not a rating. */
export function ratingText(rating: number | null | undefined): string {
  return rating ? rating.toFixed(1) : "No ratings yet";
}
