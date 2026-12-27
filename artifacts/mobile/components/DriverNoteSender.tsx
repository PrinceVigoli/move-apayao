import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { getGetTripQueryKey, useGetTrip } from "@workspace/api-client-react";
import { useSessionData } from "@/hooks/useSessionData";
import { notePollMs, type DriverNote } from "@/lib/driver-note";
import { driverNote, useDriverNote } from "@/lib/driver-note-store";
import { isForegroundAppState } from "@/lib/screen-visibility";

/**
 * Gives the passenger's note to the driver who accepts, whatever page the
 * passenger is on. Used once, at the root; it draws nothing.
 *
 * `ownerId`: the signed-in passenger, null while nobody is signed in or the
 * phone does not know yet who it is.
 */
export function DriverNoteSender({ ownerId }: { ownerId: string | null }) {
  const note = useDriverNote();
  const [inFront, setInFront] = useState(true);
  useEffect(() => {
    void driverNote.load();
    const sub = AppState.addEventListener("change", (state) => {
      const front = isForegroundAppState(state);
      setInFront(front);
      if (front) driverNote.expire();
    });
    return () => sub.remove();
  }, []);
  const someoneElses = !!note && ownerId !== null && note.ownerId !== ownerId;
  useEffect(() => {
    if (someoneElses) driverNote.clear();
  }, [someoneElses]);
  return note && note.ownerId === ownerId ? <RideOfNote key={note.tripId} note={note} inFront={inFront} /> : null;
}

function RideOfNote({ note, inFront }: { note: DriverNote; inFront: boolean }) {
  const ride = useGetTrip(note.tripId, {
    query: {
      queryKey: getGetTripQueryKey(note.tripId),
      enabled: inFront,
      refetchInterval: (query) => notePollMs(note, query.state.data?.trip),
    },
  });
  const trip = useSessionData(ride, inFront)?.trip;
  // At each answer, also one like the last: the chat's queue may take it now.
  useEffect(() => {
    if (trip) void driverNote.ride(trip);
  }, [note, trip, ride.dataUpdatedAt]);
  return null;
}
