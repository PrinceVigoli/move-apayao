import { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { NavVoiceLanguage } from "@/lib/navigation-phrases";

/**
 * Voice guidance for in-app navigation (Part 25).
 *
 * VISUAL-ONLY FOR NOW (Task 65 ruling): `expo-speech` is not installed and
 * was not available offline from the pnpm store, so this build cannot speak.
 * Everything else is wired: the screen decides what to say through the pure
 * `voicePrompt` / `spokenPrompt`, and calls `speakNavigation`. To turn voice
 * on:
 *   1. `npx expo install expo-speech` in artifacts/driver;
 *   2. set NAV_VOICE_ENGINE_AVAILABLE to true;
 *   3. implement the three functions below with `Speech.speak(text,
 *      { language: lang === "fil" ? "fil-PH" : "en-US" })`, `Speech.stop()`
 *      and `Speech.getAvailableVoicesAsync()` (a voice whose language
 *      starts with "fil" or "tl").
 * The mute toggle and the Profile language setting appear once it is true.
 */
export const NAV_VOICE_ENGINE_AVAILABLE: boolean = false;

export function speakNavigation(_text: string, _lang: NavVoiceLanguage): void {
  // No speech engine in this build (see above).
}

export function stopNavigationSpeech(): void {
  // No speech engine in this build (see above).
}

/** Whether the device has a Filipino voice. Filipino is offered only then. */
export async function hasFilipinoVoice(): Promise<boolean> {
  return false;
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
  filipinoAvailable: boolean;
  setLanguage: (l: NavVoiceLanguage) => void;
  setMuted: (m: boolean) => void;
} {
  const [settings, setSettings] = useState<NavVoiceSettings>(DEFAULT_NAV_VOICE_SETTINGS);
  const [filipinoAvailable, setFilipinoAvailable] = useState(false);
  useEffect(() => {
    let active = true;
    void loadNavVoiceSettings().then((s) => active && setSettings(s));
    void hasFilipinoVoice().then((ok) => active && setFilipinoAvailable(ok));
    return () => {
      active = false;
    };
  }, []);
  return {
    language: settings.language === "fil" && filipinoAvailable ? "fil" : "en",
    muted: settings.muted,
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
