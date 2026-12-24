import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import { Image, type ImageSource } from "expo-image";
import { photoUrl } from "@/lib/chat-photo";
import { afterPhotoLoadError, askPhotoStatus, watchSignal, type PhotoLoadState } from "@/lib/chat-photo-core";
import { useIsOffline } from "@/lib/network";
import { getAccessToken, replaceAccessToken } from "@/lib/session";

/** A photo still on this phone, or one kept by the server. */
export type ChatPhotoRef = { uri: string } | { tripId: number; messageId: number };

export interface ChatPhotoLoad {
  source: ImageSource | null;
  /** Goes up with every new try, so the picture is really loaded again. */
  round: number;
  state: PhotoLoadState;
  onLoad: () => void;
  onError: () => void;
  retry: () => void;
}

/**
 * Loads one chat photo. The server gives it only to the two people of the
 * trip, so the request carries the passenger's token; a refused token is
 * replaced once. A photo that needed signal loads by itself when it is back.
 */
export function useChatPhoto(photo: ChatPhotoRef): ChatPhotoLoad {
  const local = "uri" in photo;
  const url = "uri" in photo ? photo.uri : photoUrl(photo.tripId, photo.messageId);
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<PhotoLoadState>("loading");
  const [round, setRound] = useState(0);
  const repairs = useRef(0);
  const alive = useRef(true);
  const offline = useIsOffline();

  const open = useCallback(async (getToken: () => Promise<string | null>) => {
    const next = await getToken().catch(() => null);
    if (!alive.current) return;
    if (!next) {
      setState("no_signal");
      return;
    }
    setToken(next);
    setRound((r) => r + 1);
  }, []);

  useEffect(() => {
    alive.current = true;
    if (!local) void open(getAccessToken);
    return () => {
      alive.current = false;
    };
  }, [local, url, open]);

  const retry = useCallback(() => {
    repairs.current = 0;
    setState("loading");
    if (local) setRound((r) => r + 1);
    else void open(getAccessToken);
  }, [local, open]);

  const signal = useRef({ offline, cameBack: false });
  useEffect(() => {
    const { watch, again } = watchSignal(signal.current, offline, state);
    signal.current = watch;
    if (again) retry();
  }, [offline, state, retry]);

  const headers = { Authorization: `Bearer ${token}` };
  const findOut = async () => {
    if (local || !token) {
      setState("failed");
      return;
    }
    // Why, without fetching the photo again.
    const status = await askPhotoStatus((signal) => fetch(url, { method: "HEAD", headers, signal }));
    if (!alive.current) return;
    const step = afterPhotoLoadError(status, repairs.current);
    if (step !== "refresh" && step !== "reload") {
      setState(step);
      return;
    }
    repairs.current += 1;
    await open(step === "refresh" ? () => replaceAccessToken(token) : getAccessToken);
  };

  return {
    source: local ? { uri: url } : token ? { uri: url, headers, cacheKey: `chat-photo-${url}` } : null,
    round,
    state,
    onLoad: () => setState("ready"),
    onError: () => void findOut(),
    retry,
  };
}

/** The picture itself. Kept in memory only: a private photo is never written to the phone. */
export function ChatPhotoImage({ load, contentFit }: { load: ChatPhotoLoad; contentFit: "cover" | "contain" }) {
  if (!load.source) return null;
  return (
    <Image
      key={load.round}
      source={load.source}
      cachePolicy="memory"
      contentFit={contentFit}
      onLoad={load.onLoad}
      onError={load.onError}
      accessible={false}
      style={StyleSheet.absoluteFill}
    />
  );
}
