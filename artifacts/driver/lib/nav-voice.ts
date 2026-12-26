import { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Speech from "expo-speech";
import type { NavVoiceLanguage } from "@/lib/navigation-phrases";
import { pickFilipinoVoice, speechOptionsFor, type DeviceVoice } from "@/lib/nav-voice-core";

/**
 * Voice guidance for in-app navigation (Part 25), spoken with expo-speech
 * (the phone's own text-to-speech; works offline once the phone has the
 * voice). The screen decides what to say through the pure `voicePrompt` /
 * `spokenPrompt` and calls `speakNavigation`. Filipino is offered only when
 * the phone has a Filipino (fil / tl) voice; otherwise prompts are English.
 */
export const NAV_VOICE_ENGINE_AVAILABLE: boolean = true;

// The phone's Filipino voice. Only a found voice is kept: on Android the TTS
// engine can still be starting when the app opens and list no voices, so an
// empty answer is retried a few times now and looked up again later.
let filipinoVoice: DeviceVoice | null = null;
let filipinoLookup: Promise<DeviceVoice | null> | null = null;
let lastEmptyLookupAt = 0;
const LOOKUP_ATTEMPTS = 3;
const LOOKUP_RETRY_MS = 1500;
const LOOKUP_AGAIN_AFTER_MS = 30_000;

async function findFilipinoVoice(): Promise<DeviceVoice | null> {
  for (let attempt = 1; attempt <= LOOKUP_ATTEMPTS; attempt++) {
    const voice = await Speech.getAvailableVoicesAsync()
      .then((voices) => pickFilipinoVoice(voices))
      .catch(() => null);
    if (voice) return voice;
    if (attempt < LOOKUP_ATTEMPTS) await new Promise((r) => setTimeout(r, LOOKUP_RETRY_MS));
  }
  return null;
}

function lookUpFilipinoVoice(): Promise<DeviceVoice | null> {
  if (filipinoVoice) return Promise.resolve(filipinoVoice);
  if (filipinoLookup) return filipinoLookup;
  if (Date.now() - lastEmptyLookupAt < LOOKUP_AGAIN_AFTER_MS) return Promise.resolve(null);
  filipinoLookup = findFilipinoVoice().then((voice) => {
    if (voice) filipinoVoice = voice;
    else lastEmptyLookupAt = Date.now();
    filipinoLookup = null;
    return voice;
  });
  return filipinoLookup;
}

/**
 * Speaks `text`. A navigation prompt (the default) first cuts off whatever is
 * still being said, so a stale direction never plays after a newer one; pass
 * `{ queue: true }` for a notice that should wait its turn instead, and
 * `onCut` to hear that a prompt cut it off.
 */
export function speakNavigation(
  text: string,
  lang: NavVoiceLanguage,
  opts: { queue?: boolean; onCut?: () => void } = {},
): void {
  if (!text) return;
  // Starts the lookup if nothing has yet; until it finds the voice, a
  // Filipino prompt is spoken in English.
  if (lang === "fil") void lookUpFilipinoVoice();
  try {
    if (!opts.queue) void Speech.stop().catch(() => undefined);
    Speech.speak(text, {
      ...speechOptionsFor(lang, filipinoVoice),
      ...(opts.onCut && { onStopped: opts.onCut }),
    });
  } catch (e) {
    console.warn("[nav-voice] speak failed:", e instanceof Error ? e.message : e);
  }
}

export function stopNavigationSpeech(): void {
  try {
    void Speech.stop().catch(() => undefined);
  } catch {
    // Nothing to stop.
  }
}

/** Whether the device has a Filipino voice. Filipino is offered only then. */
export async function hasFilipinoVoice(): Promise<boolean> {
  return (await lookUpFilipinoVoice()) !== null;
}

// ── Settings (stored on the device) ──────────────────────────────────────────

const LANGUAGE_KEY = "moveapayao.navVoiceLanguage";
const MUTED_KEY = "moveapayao.navVoiceMuted";

export interface NavVoiceSettings {
  language: NavVoiceLanguage;
  muted: boolean;
}

export const DEFAULT_NAV_VOICE_SETTINGS: NavVoiceSettings = { language: "en", muted: false };

export async function loadNavVoiceSettings(): Promise<NavVoiceSettings> {
  const [lang, muted] = await Promise.all([
    AsyncStorage.getItem(LANGUAGE_KEY).catch(() => null),
    AsyncStorage.getItem(MUTED_KEY).catch(() => null),
  ]);
  return { language: lang === "fil" ? "fil" : "en", muted: muted === "1" };
}

export async function saveNavVoiceLanguage(language: NavVoiceLanguage): Promise<void> {
  await AsyncStorage.setItem(LANGUAGE_KEY, language).catch(() => undefined);
}

export async function saveNavVoiceMuted(muted: boolean): Promise<void> {
  await AsyncStorage.setItem(MUTED_KEY, muted ? "1" : "0").catch(() => undefined);
}

/**
 * The stored settings, with Filipino used only when the device has a
 * Filipino voice (otherwise English).
 */
export function useNavVoiceSettings(): NavVoiceSettings & {
  /** Read from the phone. Before that nobody knows whether the voice is off. */
  loaded: boolean;
  filipinoAvailable: boolean;
  setLanguage: (l: NavVoiceLanguage) => void;
  setMuted: (m: boolean) => void;
} {
  const [settings, setSettings] = useState<NavVoiceSettings>(DEFAULT_NAV_VOICE_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [filipinoAvailable, setFilipinoAvailable] = useState(false);
  useEffect(() => {
    let active = true;
    void loadNavVoiceSettings().then((s) => {
      if (!active) return;
      setSettings(s);
      setLoaded(true);
    });
    void hasFilipinoVoice().then((ok) => active && setFilipinoAvailable(ok));
    return () => {
      active = false;
    };
  }, []);
  return {
    language: settings.language === "fil" && filipinoAvailable ? "fil" : "en",
    muted: settings.muted,
    loaded,
    filipinoAvailable,
    setLanguage: (language) => {
      setSettings((s) => ({ ...s, language }));
      void saveNavVoiceLanguage(language);
    },
    setMuted: (muted) => {
      setSettings((s) => ({ ...s, muted }));
      void saveNavVoiceMuted(muted);
    },
  };
}
