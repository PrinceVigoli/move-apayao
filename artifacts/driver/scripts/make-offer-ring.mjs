/**
 * Makes assets/sounds/offer_ring.wav, the sound of a ride offer: 30 s of a
 * two-tone ring in step with the vibration (lib/ride-offer.ts). Made here so
 * the sound has no licence. Run: node scripts/make-offer-ring.mjs
 * A changed sound also needs a new channel id (lib/offer-ring-core.ts).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const RATE = 16_000;
const SECONDS = 30;
/** One round: ring, pause, ring, rest. */
const ROUND_MS = 2_500;
const RINGS_MS = [
  [0, 500],
  [800, 1_300],
];
/** The two tones, swapped every 50 ms. High enough for a small phone speaker. */
const TONES_HZ = [1_047, 1_319];
const SWAP_MS = 50;
const FADE_MS = 8;
const PEAK = 0.95 * 32_767;

function sampleAt(i) {
  const ms = ((i * 1000) / RATE) % ROUND_MS;
  const ring = RINGS_MS.find(([from, to]) => ms >= from && ms < to);
  if (!ring) return 0;
  const [from, to] = ring;
  const at = ms - from;
  const hz = TONES_HZ[Math.floor(at / SWAP_MS) % 2];
  const turn = 2 * Math.PI * hz * (at / 1000);
  // A second, softer tone an octave up makes it brighter.
  const tone = (Math.sin(turn) + 0.4 * Math.sin(2 * turn)) / 1.21;
  const fade = Math.min(1, at / FADE_MS, (to - ms) / FADE_MS);
  return Math.round(Math.max(-1, Math.min(1, tone)) * fade * PEAK);
}

export function makeOfferRing() {
  const samples = RATE * SECONDS;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0, "latin1");
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8, "latin1");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "latin1");
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(sampleAt(i), 44 + i * 2);
  return wav;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(new URL("../assets/sounds/", import.meta.url), { recursive: true });
  writeFileSync(new URL("../assets/sounds/offer_ring.wav", import.meta.url), makeOfferRing());
}
