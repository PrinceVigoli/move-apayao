import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Keyboard, Linking } from "react-native";
import * as Haptics from "expo-haptics";
import {
  PHOTOS_WAITING_TEXT,
  PHOTO_INVALID_TEXT,
  PHOTO_NO_SPACE_TEXT,
  PHOTO_TOO_LARGE_TEXT,
} from "@/lib/chat-copy";
import { enqueueChatPhoto } from "@/lib/chat-outbox";
import {
  dropTemporary,
  photoFromBeforeRestart,
  pickPhoto,
  shrinkPhoto,
  type ChosenPhoto,
  type PhotoSource,
} from "@/lib/chat-photo";

/** The photo waiting for "Send photo". */
export interface PhotoDraft extends ChosenPhoto {
  source: PhotoSource;
}

export interface ChatPhotoDraft {
  photo: PhotoDraft | null;
  /** It is being made small and put in the queue. */
  preparing: boolean;
  /** Why the last try did not work. */
  problem: string | null;
  /** Opens the camera or the gallery. */
  choose: (source: PhotoSource) => Promise<void>;
  send: () => Promise<void>;
  cancel: () => void;
}

const NO_ACCOUNT_TEXT = "Your account is still loading. Try again in a moment.";

/** Taking or choosing one chat photo, up to its place in the outbox. `canSend`: the chat takes a photo now. */
export function useChatPhotoDraft(tripId: number, ownerId: string | null, canSend: boolean): ChatPhotoDraft {
  const allowed = useRef(canSend);
  allowed.current = canSend;
  const [photo, setPhoto] = useState<PhotoDraft | null>(null);
  const shown = useRef<PhotoDraft | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const picking = useRef(false);
  const sending = useRef(false);
  const mounted = useRef(false);

  /** Shows this photo in place of the last one, whose copy goes. */
  const show = useCallback((next: PhotoDraft | null) => {
    if (shown.current && shown.current.uri !== next?.uri) dropTemporary(shown.current.uri);
    if (next && !mounted.current) {
      dropTemporary(next.uri);
      return;
    }
    shown.current = next;
    setProblem(null);
    setPhoto(next);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // After "Send photo" it goes on without the chat, up to its place in the queue.
      if (!sending.current) show(null);
    };
  }, [show]);

  // Android may close the app while the camera is open. The photo comes back
  // when the chat it was taken for opens again.
  useEffect(() => {
    if (!ownerId || picking.current) return;
    void photoFromBeforeRestart(tripId, ownerId).then((back) => {
      if (!back) return;
      if (shown.current) dropTemporary(back.photo.uri);
      else show({ ...back.photo, source: back.source });
    });
  }, [tripId, ownerId, show]);

  const choose = async (source: PhotoSource) => {
    if (!allowed.current || picking.current) return;
    if (!ownerId) {
      Alert.alert("One moment", NO_ACCOUNT_TEXT);
      return;
    }
    picking.current = true;
    Keyboard.dismiss();
    const picked = await pickPhoto({ tripId, ownerId, source });
    picking.current = false;
    if (picked.kind === "photo") show({ ...picked.photo, source });
    else if (!mounted.current) return;
    else if (picked.kind === "denied") {
      Alert.alert("Camera is off", "Turn on the camera in your phone settings, or choose a photo instead.", [
        { text: "Cancel", style: "cancel" },
        { text: "Open settings", onPress: () => void Linking.openSettings().catch(() => undefined) },
      ]);
    } else if (picked.kind === "failed") {
      Alert.alert(source === "camera" ? "The camera did not open" : "Your photos did not open", "Please try again.");
    }
  };

  /** Null: queued, or cancelled meanwhile. Else what to say. */
  const queue = async (draft: PhotoDraft): Promise<string | null> => {
    const small = await shrinkPhoto(draft);
    if (small === "too_large") return PHOTO_TOO_LARGE_TEXT;
    if (small === "unreadable") return PHOTO_INVALID_TEXT;
    if (small === "not_saved") return PHOTO_NO_SPACE_TEXT;
    const wanted = () => shown.current === draft && allowed.current;
    const result = await enqueueChatPhoto(tripId, ownerId, small, wanted).finally(() => dropTemporary(small.uri));
    if (result.ok) {
      void Haptics.selectionAsync();
      if (shown.current === draft) show(null);
      return null;
    }
    switch (result.reason) {
      case "not_wanted":
        return null;
      case "storage":
        return PHOTO_NO_SPACE_TEXT;
      case "signed_out":
        return mounted.current ? NO_ACCOUNT_TEXT : null;
      default:
        return PHOTOS_WAITING_TEXT;
    }
  };

  const send = async () => {
    const photo = shown.current;
    if (!photo || sending.current || !allowed.current) return;
    sending.current = true;
    setPreparing(true);
    setProblem(null);
    const failed = await queue(photo).catch(() => PHOTO_NO_SPACE_TEXT);
    sending.current = false;
    const wanted = shown.current === photo;
    if (mounted.current) {
      setPreparing(false);
      if (wanted) setProblem(failed);
      return;
    }
    show(null);
    if (wanted && failed) Alert.alert("Photo not sent", failed);
  };

  return { photo, preparing, problem, choose, send, cancel: () => show(null) };
}
