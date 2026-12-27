import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { FixedLoopReservation } from "@workspace/api-client-react";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { hushLguVoice, lguVoiceFound, lguVoiceSwitch, prepareLguVoice, sayLgu } from "@/lib/lgu-voice";
import {
  NOTHING_TOLD,
  SAID_MS,
  ejeepVoiceStep,
  etrikeVoiceStep,
  isFresh,
  type EjeepVoice,
  type EtrikeVoice,
  type ToldPlace,
} from "@/lib/lgu-voice-core";
import { lastBackgroundFixAtMs } from "@/lib/location-task";

// Kept while the app runs: a page that opens again repeats nothing.
let ejeepTold = NOTHING_TOLD;
let etrikeTold: readonly ToldPlace[] = [];

/** What the phone just said, for the map. */
export interface Said {
  text: string;
  /** The voice says it; a screen reader need not. */
  aloud: boolean;
}

/** `step`: what is there to say now? Asked each time the page is drawn, so with every new position and answer. */
function useVoice(step: (ready: boolean) => string | null): Said | null {
  const { location } = useDriverStatus();
  const [said, setSaid] = useState<Said | null>(null);
  const seen = useRef(location);
  const fixAtMs = useRef<number | null>(null);

  useEffect(() => {
    void prepareLguVoice();
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") return;
      // Behind another app no position comes here: the last one is old when the driver is back.
      fixAtMs.current = null;
      setSaid(null);
      hushLguVoice();
    });
    return () => {
      app.remove();
      hushLguVoice();
    };
  }, []);

  useEffect(() => {
    const inFront = AppState.currentState === "active";
    const nowMs = Date.now();
    if (location !== seen.current) {
      seen.current = location;
      fixAtMs.current = inFront ? nowMs : null;
    }
    const text = step(inFront && isFresh({ fixAtMs: fixAtMs.current, taskAtMs: lastBackgroundFixAtMs(), nowMs }));
    if (text === null) return;
    void sayLgu(text);
    setSaid({ text, aloud: lguVoiceSwitch.isOn() && lguVoiceFound() });
  });

  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);

  return said;
}

/** "Booked passenger ahead", "Booked passenger here" */
export const useEjeepVoice = (i: Omit<EjeepVoice<FixedLoopReservation>, "ready">): Said | null =>
  useVoice((ready) => {
    const { told, say } = ejeepVoiceStep(ejeepTold, { ...i, ready });
    ejeepTold = told;
    return say;
  });

/** "2 people waiting ahead" */
export const useEtrikeVoice = (i: Omit<EtrikeVoice, "ready">): Said | null =>
  useVoice((ready) => {
    const { told, say } = etrikeVoiceStep(etrikeTold, { ...i, ready });
    etrikeTold = told;
    return say;
  });
