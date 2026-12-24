import React, { useCallback, useEffect, useRef, useState } from "react";
import type { StyleProp, ImageStyle } from "react-native";
import { Image, type ImageSource } from "expo-image";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { afterPhotoLoadError } from "@/lib/chat-photo-core";
import { useIsOffline } from "@/lib/network";
import { forceRefreshAccessToken, getAccessToken } from "@/lib/session";

/** A photo still on this phone, or one kept by the server. */
export type ChatPhotoRef = { uri: string } | { tripId: number; messageId: number };

export type PhotoLoadState = "loading" | "ready" | "failed" | "gone";

export interface ChatPhotoLoad {
  source: ImageSource | null;
  /** Goes up with every new try, so the picture is really loaded again. */
  round: number;
  state: PhotoLoadState;
  onLoad: () => void;
  onError: () => void;
  retry: () => void;
}

/** The status the server gives for the photo, without fetching it again; null with no answer. */
async function photoStatus(url: string, headers: Record<string, string>): Promise<number | null> {
  try {
    return (await fetch(url, { method: "HEAD", headers })).status;
  } catch {
    return null;
  }
}

/**
 * Loads one chat photo. The server gives it only to the two people of the
 * trip, so the request carries the driver's token; a refused token is renewed
 * once. A photo that failed for lack of signal loads by itself when it is back.
 */
export function useChatPhoto(photo: ChatPhotoRef): ChatPhotoLoad {
  const local = "uri" in photo ? photo.uri : null;
  const url =
    "uri" in photo
      ? null
      : `${API_BASE_URL.replace(/\/+$/, "")}/api/trips/${photo.tripId}/messages/${photo.messageId}/photo`;
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<PhotoLoadState>("loading");
  const [round, setRound] = useState(0);
  const tries = useRef(0);
  const alive = useRef(true);
  const offline = useIsOffline();

  const open = useCallback(async () => {
    const next = await getAccessToken();
    if (!alive.current) return;
    if (!next) setState("failed");
    else {
      setToken(next);
      setRound((r) => r + 1);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    if (url) void open();
    return () => {
      alive.current = false;
    };
  }, [url, open]);

  const retry = useCallback(() => {
    tries.current = 0;
    setState("loading");
    if (url) void open();
    else setRound((r) => r + 1);
  }, [url, open]);

  const failed = state === "failed";
  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline && failed) retry();
    wasOffline.current = offline;
  }, [offline, failed, retry]);

  const headers: Record<string, string> = token ? { ...appHeaders(), Authorization: `Bearer ${token}` } : {};
  const onError = () => {
    if (!url) {
      setState("failed");
      return;
    }
    void (async () => {
      const step = afterPhotoLoadError(await photoStatus(url, headers), tries.current);
      if (!alive.current) return;
      if (step === "failed" || step === "gone") {
        setState(step);
        return;
      }
      tries.current += 1;
      if (step === "refresh" && (await forceRefreshAccessToken()).kind !== "token") {
        if (alive.current) setState("failed");
        return;
      }
      if (alive.current) await open();
    })();
  };

  const source: ImageSource | null = local
    ? { uri: local }
    : url && token
      ? { uri: url, headers, cacheKey: `chat-photo-${url}` }
      : null;
  return { source, round, state, onLoad: () => setState("ready"), onError, retry };
}

/** The picture itself. Kept in memory only: a private photo is never written to the phone. */
export function ChatPhotoImage({
  load,
  contentFit,
  style,
}: {
  load: ChatPhotoLoad;
  contentFit: "cover" | "contain";
  style?: StyleProp<ImageStyle>;
}) {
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
      style={style}
    />
  );
}
