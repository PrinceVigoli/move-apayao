/**
 * The passenger's note on how the driver finds them. It waits on the phone
 * until a driver accepts, and then goes to that driver as a chat message.
 *
 * Everything that touches the phone is injected, so the order of the steps is
 * unit tested with node:test. lib/driver-note-store.ts wires it up.
 */
import type { Trip } from "@workspace/api-client-react";
import { tripStage } from "./trip-view";

export const DRIVER_NOTE_KEY = "moveapayao.driverNote.v1";
/** Letters. */
export const DRIVER_NOTE_MAX = 100;
const MAX_AGE_MS = 24 * 60 * 60_000;

export interface DriverNote {
  ownerId: string;
  tripId: number;
  text: string;
  savedAtMs: number;
  /** Which driver gets it as which message. `done`: that message is in the chat's queue. */
  handover: { driverId: string; messageId: string; done: boolean } | null;
}

export type NoteTrip = Pick<
  Trip,
  "id" | "passengerId" | "status" | "offerPending" | "driverId" | "fareConfirm" | "cancelStage"
>;

/** One paragraph, and no longer than the field takes. */
export function cleanNote(text: string): string {
  return [...text.replace(/\s+/g, " ").trim()].slice(0, DRIVER_NOTE_MAX).join("").trim();
}

/** The driver who may have the note now: one who accepted, until the ride starts. An open fare question comes first. */
export function noteDriver(trip: NoteTrip): string | null {
  const stage = tripStage(trip);
  if (stage !== "accepted" && stage !== "arrived") return null;
  return trip.fareConfirm?.status === "pending" ? null : (trip.driverId ?? null);
}

/** From then on nobody needs the note. A ride that was cancelled before it started can be booked again with it. */
export function rideHasStarted(trip: NoteTrip): boolean {
  const stage = tripStage(trip);
  return stage === "riding" || stage === "completed" || (stage === "cancelled" && trip.cancelStage === "in_progress");
}

/** How often the ride is read for the note. Once its driver has it, only for the start of the ride or another driver. */
export function notePollMs(note: DriverNote, trip: NoteTrip | undefined): number | false {
  if (trip && tripStage(trip) === "cancelled") return false;
  return note.handover?.done ? 30_000 : 10_000;
}

/** What is saved on the phone, or null when that is not a note. */
function readNote(saved: string | null): DriverNote | null {
  try {
    const { v, note } = JSON.parse(saved ?? "") as { v: unknown; note: DriverNote };
    const { ownerId, tripId, savedAtMs, handover } = note;
    const text = cleanNote(note.text);
    if (v !== 1 || !text) return null;
    if (typeof ownerId !== "string" || typeof tripId !== "number" || typeof savedAtMs !== "number") return null;
    const given = typeof handover?.driverId === "string" && typeof handover.messageId === "string";
    return {
      ownerId,
      tripId,
      text,
      savedAtMs,
      handover: given
        ? { driverId: handover.driverId, messageId: handover.messageId, done: handover.done === true }
        : null,
    };
  } catch {
    return null;
  }
}

export interface DriverNoteDeps {
  storage: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
    removeItem(key: string): Promise<void>;
  };
  /** Puts the message in the chat's queue, also when it is there already. Resolves once that is saved; false: not now. */
  give(message: { tripId: number; driverId: string; messageId: string; text: string }): Promise<boolean>;
  /** Takes the message out of that queue, if it is still there. */
  takeBack(messageId: string): void;
  /** Sends the message again if the queue gave up on it. */
  tryAgain(messageId: string): void;
  signedIn(): boolean;
  newId(): string;
  now(): number;
}

export function createDriverNote(deps: DriverNoteDeps) {
  /** Undefined until it was read from the phone. */
  let note: DriverNote | null | undefined;
  let loading: Promise<void> | null = null;
  let writes: Promise<void> = Promise.resolve();
  let giving = false;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());

  const set = (next: DriverNote | null): Promise<void> => {
    note = next;
    writes = writes
      .then(() =>
        next
          ? deps.storage.setItem(DRIVER_NOTE_KEY, JSON.stringify({ v: 1, note: next }))
          : deps.storage.removeItem(DRIVER_NOTE_KEY),
      )
      .catch(() => undefined);
    emit();
    return writes;
  };

  const tooOld = (one: DriverNote) => Math.abs(deps.now() - one.savedAtMs) > MAX_AGE_MS;

  /** The note as it is goes, with its message if the driver does not have that yet. */
  const replace = (next: DriverNote | null): void => {
    if (note?.handover) deps.takeBack(note.handover.messageId);
    if (next || note !== null) void set(next);
  };
  const clear = (): void => replace(null);

  const give = async (from: DriverNote, driverId: string): Promise<void> => {
    let given = from;
    let handover = from.handover;
    if (handover?.driverId !== driverId) {
      // On the phone before it goes: after a crash the same message goes
      // again, and the server knows it.
      handover = { driverId, messageId: deps.newId(), done: false };
      given = { ...from, handover };
      await set(given);
      if (note !== given) return;
    }
    const { tripId, text } = given;
    const queued = await deps.give({ tripId, driverId, messageId: handover.messageId, text });
    if (queued && note === given) void set({ ...given, handover: { ...handover, done: true } });
  };

  return {
    get: (): DriverNote | null | undefined => note,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Reads the saved note, once. */
    load(): Promise<void> {
      loading ??= deps.storage
        .getItem(DRIVER_NOTE_KEY)
        .catch(() => null)
        .then((saved) => {
          // Booked or signed out meanwhile.
          if (note !== undefined) return;
          const read = readNote(saved);
          if (saved !== null && (!read || tooOld(read))) return void set(null);
          note = read;
          emit();
        });
      return loading;
    },

    /** The note for this ride, in place of any other. Empty: none. */
    save({ id: tripId, passengerId: ownerId }: Pick<NoteTrip, "id" | "passengerId">, written: string): void {
      // A booking that is answered after the sign-out.
      if (!deps.signedIn()) return;
      const text = cleanNote(written);
      if (note && note.ownerId === ownerId && note.tripId === tripId && note.text === text) return;
      replace(text ? { ownerId, tripId, text, savedAtMs: deps.now(), handover: null } : null);
    },

    /** Signed out, or somebody else is signed in. */
    clear,

    expire(): void {
      if (note && tooOld(note)) clear();
    },

    /** The ride as the server has just told it. */
    async ride(trip: NoteTrip): Promise<void> {
      if (giving || !note || note.tripId !== trip.id || note.ownerId !== trip.passengerId) return;
      if (tooOld(note) || rideHasStarted(trip)) return clear();
      const driverId = noteDriver(trip);
      if (driverId === null) return;
      if (note.handover?.driverId === driverId && note.handover.done) return deps.tryAgain(note.handover.messageId);
      giving = true;
      try {
        await give(note, driverId);
      } finally {
        giving = false;
      }
    },
  };
}
