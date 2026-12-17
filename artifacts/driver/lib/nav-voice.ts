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

// The phone's Filipino voice, looked up once (undefined = not looked up yet).
let filipinoVoice: DeviceVoice | null | undefined;
let filipinoLookup: Promise<DeviceVoice | null> | null = null;

function lookUpFilipinoVoice(): Promise<DeviceVoice | null> {
  if (filipinoVoice !== undefined) return Promise.resolve(filipinoVoice);
  filipinoLookup ??= Speech.getAvailableVoicesAsync()
    .then((voices) => pickFilipinoVoice(voices))
    .catch(() => null)
    .then((voice) => {
      filipinoVoice = voice;
      return voice;
    });
  return filipinoLookup;
}

export function speakNavigation(text: string, lang: NavVoiceLanguage): void {
  if (!text) return;
  try {
    // Before the lookup finishes, a Filipino prompt is spoken in English.
    Speech.speak(text, speechOptionsFor(lang, filipinoVoice ?? null));
  } catch (e) {
    console.warn("[nav-voice] speak failed:", e instanceof Error ? e.message : e);
  }
}

export function stopNavigationSpeech(): void {
  void Speech.stop().catch(() => undefined);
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
