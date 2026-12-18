/**
 * Pure helpers for navigation voice (Part 25), kept apart from expo-speech so
 * they can be unit-tested.
 */
import type { NavVoiceLanguage } from "./navigation-phrases";

/** The fields of an expo-speech Voice that the picker reads. */
export interface DeviceVoice {
  identifier: string;
  language: string;
}

/** True for a Filipino / Tagalog language tag (fil, fil-PH, tl, tl_PH, …). */
export function isFilipinoTag(language: string): boolean {
  const base = language.toLowerCase().split(/[-_]/)[0];
  return base === "fil" || base === "tl";
}

/**
 * The device voice to use for Filipino, or null when there is none. A
 * Philippine-region voice is preferred over another Filipino one.
 */
export function pickFilipinoVoice(voices: readonly DeviceVoice[]): DeviceVoice | null {
  const filipino = voices.filter((v) => isFilipinoTag(v.language));
  return filipino.find((v) => /[-_]ph$/i.test(v.language)) ?? filipino[0] ?? null;
}

/** expo-speech options for a prompt in `lang`, given the picked Filipino voice. */
export function speechOptionsFor(
  lang: NavVoiceLanguage,
  filipinoVoice: DeviceVoice | null,
): { language: string; voice?: string } {
  if (lang === "fil" && filipinoVoice) {
    return { language: filipinoVoice.language, voice: filipinoVoice.identifier };
  }
  return { language: "en-US" };
}
