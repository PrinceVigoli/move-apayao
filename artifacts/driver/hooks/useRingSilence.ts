import { useCallback, useEffect, useState } from "react";
import { Linking } from "react-native";
import Constants from "expo-constants";
import { useScreenVisible } from "@/hooks/useTripChat";
import { turnOnSound, whyNoRing } from "@/lib/offer-ring";
import { RING_CHANNEL_ID, type RingSilence } from "@/lib/offer-ring-core";

type Page = Parameters<typeof Linking.sendIntent>;

const SOUND_PAGE: Page = ["android.settings.SOUND_SETTINGS"];

/** The phone's settings page for each reason: the first that this phone has, else the app's own page. */
const PAGES: Record<RingSilence, Page[]> = {
  notifications_off: [],
  requests_muted: [
    [
      "android.settings.CHANNEL_NOTIFICATION_SETTINGS",
      [
        { key: "android.provider.extra.APP_PACKAGE", value: Constants.expoConfig?.android?.package ?? "" },
        { key: "android.provider.extra.CHANNEL_ID", value: RING_CHANNEL_ID },
      ],
    ],
  ],
  do_not_disturb: [["android.settings.ZEN_MODE_SETTINGS"], SOUND_PAGE],
  too_quiet: [SOUND_PAGE],
};

async function openPage(why: RingSilence): Promise<void> {
  for (const page of PAGES[why]) {
    try {
      await Linking.sendIntent(...page);
      return;
    } catch {
      /* not on this phone */
    }
  }
  await Linking.openSettings();
}

export interface RingNoticeState {
  /** Null when a ride request can be heard, or when the driver closed the notice. */
  why: RingSilence | null;
  fix: () => void;
  close: () => void;
}

/** C-trike Home: what keeps this phone from ringing for a ride request. */
export function useRingSilence(): RingNoticeState {
  const [why, setWhy] = useState<RingSilence | null>(null);
  const [closed, setClosed] = useState<RingSilence | null>(null);
  const visible = useScreenVisible();
  const look = useCallback(async (): Promise<RingSilence | null> => {
    const now = await whyNoRing();
    setWhy(now);
    // Closed for this reason only, and only while it lasts.
    setClosed((was) => (was === now ? was : null));
    return now;
  }, []);
  const check = useCallback(() => void look().catch(() => undefined), [look]);
  // The phone's volume bar and quick settings lie over the app and tell it nothing.
  useEffect(() => {
    if (!visible) return;
    check();
    const timer = setInterval(check, 3_000);
    return () => clearInterval(timer);
  }, [visible, check]);

  const fix = () => {
    if (!why) return;
    void (async () => {
      if (why === "too_quiet") {
        turnOnSound();
        if ((await look()) !== why) return;
      }
      await openPage(why);
    })().catch(() => undefined);
  };
  return { why: why === closed ? null : why, fix, close: () => setClosed(why) };
}
