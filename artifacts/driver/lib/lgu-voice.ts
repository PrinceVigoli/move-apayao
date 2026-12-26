import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Speech from "expo-speech";
import { englishVoice, speaker, voiceSwitch } from "@/lib/lgu-voice-core";
import { speakNavigation, stopNavigationSpeech } from "@/lib/nav-voice";

/**
 * The voice of the LGU app: the phone's own English one, which also gives the
 * directions in the C-trike app. It works without signal. What it says and
 * when: lib/lgu-voice-core.ts.
 */
const english = englishVoice(
  () => Speech.getAvailableVoicesAsync(),
  (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
);

/** "Voice" in Profile. Turn it with `setLguVoice`. */
export const lguVoiceSwitch = voiceSwitch(AsyncStorage);

/** Reads the switch and starts the phone's speech, so the first sentence is not late. True: it has an English voice. */
export async function prepareLguVoice(): Promise<boolean> {
  await lguVoiceSwitch.load();
  return english.has();
}

/** `prepareLguVoice` found an English voice already. */
export const lguVoiceFound = (): boolean => english.isKnown();

/** Says it now, in place of what is still being said, or never. `hushLguVoice` stops it. */
export const { say: sayLgu, hush: hushLguVoice } = speaker({
  canSpeak: async () => (await prepareLguVoice()) && lguVoiceSwitch.isOn(),
  inFront: () => AppState.currentState === "active",
  speak: (text) => speakNavigation(text, "en"),
  stop: stopNavigationSpeech,
});

export function setLguVoice(on: boolean): void {
  lguVoiceSwitch.set(on);
  if (!on) hushLguVoice();
}
