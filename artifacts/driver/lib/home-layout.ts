import { driverTabBarHeight } from "./tab-bar";

/**
 * Sizes and places of the map-first Home (components/home/DriverMapHome.tsx).
 * Pure, so they are tested. All in dp.
 */

/** Space between the parts floating on the map, and to the screen's edges. */
export const HOME_GAP = 8;
/** The SOS button's size, the tallest thing in the top bar at normal text size. */
export const HOME_TOP_BAR_HEIGHT = 52;
/** Map that must stay free between the top bar and the buttons. */
const MIN_FREE_MAP = 120;

type BannerSlot = "signal" | "gate";

/**
 * How much of the screen's top the app's own banners cover, below the phone's
 * bar. They are drawn over every screen and grow with the text size, so they
 * report their real height here, and app/_layout.tsx moves every screen down.
 */
export class TopBanners {
  private heights: Record<BannerSlot, number> = { signal: 0, gate: 0 };
  private readonly listeners = new Set<() => void>();

  set = (slot: BannerSlot, height: number): void => {
    if (this.heights[slot] === height) return;
    this.heights = { ...this.heights, [slot]: height };
    this.listeners.forEach((listener) => listener());
  };

  height = (): number => this.heights.signal + this.heights.gate;
  /** Of "No signal" alone: the other one sits below it. */
  signalHeight = (): number => this.heights.signal;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

/** One per app: components/OfflineBanner.tsx and DeferredGateBanner.tsx write it. */
export const topBanners = new TopBanners();

/** Top of the top bar (avatar, pill, SOS). The banners are in the inset already. */
export function homeTopOffset(topInset: number): number {
  return topInset + HOME_GAP;
}

/** Bottom of the buttons: above the tab bar, which is above the phone's own bar. */
export function homeBottomOffset(bottomInset: number, isWeb: boolean): number {
  return driverTabBarHeight(bottomInset, isWeb) + HOME_GAP;
}

/**
 * How tall the strips and buttons may get (large text): 55 % of the page, and
 * never up to the top bar. More than that scrolls. `top` and `bottom` are
 * measured from the page's edges.
 */
export function homeBottomMaxHeight(input: { pageHeight: number; top: number; bottom: number }): number {
  const { pageHeight, top, bottom } = input;
  return Math.max(0, Math.min(Math.floor(pageHeight * 0.55), pageHeight - top - bottom));
}

/**
 * Whether the online button has its round sign. Beside "Walk-up" on a narrow
 * phone, larger words need that room, or the button grows over the map.
 */
export function onlineSignShows(input: { besideButton: boolean; fontScale: number }): boolean {
  return !input.besideButton || input.fontScale <= 1.3;
}

/** Whether the button on a small card stands beside its words. Larger words need the whole width: it goes under them. */
export function stripButtonBeside(fontScale: number): boolean {
  return fontScale <= 1.15;
}

export interface HomeMapPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The part of the map that is covered, so the vehicle is centred in the rest.
 * `top` and `bottom` are measured from the page's edges.
 */
export function homeMapPadding(input: { pageHeight: number; top: number; bottom: number }): HomeMapPadding {
  const covered = input.top + input.bottom;
  const room = Math.max(0, input.pageHeight - MIN_FREE_MAP);
  const scale = covered > room ? room / covered : 1;
  return { top: Math.floor(input.top * scale), right: 0, bottom: Math.floor(input.bottom * scale), left: 0 };
}

// --- The details sheet: 0 is closed, 1 is open ----------------------------------

/** Where the sheet is while a finger drags it. */
export function sheetProgress(from: number, translationY: number, sheetHeight: number): number {
  if (sheetHeight <= 0) return from;
  return Math.min(1, Math.max(0, from - translationY / sheetHeight));
}

const FLICK_DP_PER_S = 500;

/** Whether the sheet opens when the finger lets go. */
export function settleDetails(progress: number, velocityY: number): boolean {
  if (Math.abs(velocityY) >= FLICK_DP_PER_S) return velocityY < 0;
  return progress >= 0.5;
}
