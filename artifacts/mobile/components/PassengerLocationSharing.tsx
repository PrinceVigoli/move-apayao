import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import * as Location from "expo-location";
import {
  startPassengerSharing,
  stopPassengerSharing,
  updatePassengerSharing,
  type PassengerPoint,
} from "@workspace/api-client-react";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { radius, spacing } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";

export function PassengerLocationSharing({
  reservationId,
  notYet = null,
}: {
  reservationId: number;
  /** Too early: from when it can be shared. The server refuses it before. */
  notYet?: string | null;
}) {
  const colors = useColors();
  const [sharing, setSharing] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const wanted = useRef(false),
    session = useRef<string | null>(null),
    point = useRef<PassengerPoint | null>(null);
  const watch = useRef<Location.LocationSubscription | null>(null),
    timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const sending = useRef(false);
  const stop = useCallback(
    (visible = true) => {
      wanted.current = false;
      watch.current?.remove();
      watch.current = null;
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
      const old = session.current;
      session.current = null;
      point.current = null;
      if (visible) {
        setSharing(false);
        setMessage("Location sharing is off.");
      }
      if (old)
        void stopPassengerSharing(reservationId, old).catch(() => {
          if (visible)
            setMessage(
              "Sharing stopped on this phone. The last pin will disappear within a minute.",
            );
        });
    },
    [reservationId],
  );
  useFocusEffect(
    useCallback(() => {
      setSharing(false);
      setMessage("");
      return () => stop(false);
    }, [stop]),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active" && session.current) stop();
    });
    return () => subscription.remove();
  }, [stop]);
  const fromFix = (fix: Location.LocationObject): PassengerPoint => ({
    lat: fix.coords.latitude,
    lon: fix.coords.longitude,
    accuracyM: fix.coords.accuracy,
    capturedAt: new Date(fix.timestamp).toISOString(),
  });
  const start = async () => {
    if (busy || wanted.current) return;
    wanted.current = true;
    setBusy(true);
    setMessage("");
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== "granted") {
        stop();
        setMessage("Allow location for MOVE Apayao to share where you are. You can still ride without it.");
        return;
      }
      const first = fromFix(
        await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        }),
      );
      if (!wanted.current || AppState.currentState !== "active") {
        wanted.current = false;
        return;
      }
      const response = await startPassengerSharing(reservationId, first);
      if (!wanted.current || AppState.currentState !== "active") {
        wanted.current = false;
        await stopPassengerSharing(reservationId, response.sharingId);
        return;
      }
      session.current = response.sharingId;
      point.current = first;
      const subscription = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          distanceInterval: 0,
          timeInterval: 10_000,
        },
        (fix) => {
          point.current = fromFix(fix);
        },
      );
      if (!wanted.current) {
        subscription.remove();
        return;
      }
      watch.current = subscription;
      setSharing(true);
      setMessage("Your assigned driver can now see your live pickup location.");
      timer.current = setInterval(() => {
        const id = session.current,
          latest = point.current;
        if (!wanted.current || !id || !latest || sending.current) return;
        if (Date.now() - Date.parse(latest.capturedAt) > 40_000) {
          setMessage(
            "Waiting for a fresh GPS fix. Your old location will expire automatically.",
          );
          return;
        }
        sending.current = true;
        void updatePassengerSharing(reservationId, id, latest)
          .then(() => {
            if (wanted.current)
              setMessage(
                "Your assigned driver can see your live pickup location.",
              );
          })
          .catch((error) => {
            const status = (error as { status?: number }).status;
            if (status === 409 || status === 403 || status === 404) {
              stop();
              setMessage(offlineAwareErrorMessage(error, "Location sharing has ended."));
            } else if (wanted.current)
              setMessage(
                "Connection interrupted. The driver sees only recent location updates.",
              );
          })
          .finally(() => {
            sending.current = false;
          });
      }, 10_000);
    } catch (error) {
      stop();
      setMessage(offlineAwareErrorMessage(error, "Could not start location sharing."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card style={{ gap: spacing.sm, padding: spacing.lg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
        <View
          style={{
            width: 40,
            height: 40,
            borderRadius: radius.md,
            backgroundColor: colors.secondary,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Feather name="crosshair" size={20} color={colors.primaryStrong} />
        </View>
        <AppText variant="subtitle" accessibilityRole="header" style={{ flex: 1 }}>
          Help your driver find you
        </AppText>
      </View>
      <AppText variant="bodySm">
        Share your current location, name and profile photo with the driver
        assigned to this reservation.
      </AppText>
      <AppText variant="caption" tone="muted">
        Keep this screen open while you wait. Sharing stops when you leave it
        or get on. Your place to get on stays the same.
      </AppText>
      {!!message && (
        <InlineNotice tone="info" icon={sharing ? "radio" : "info"} live="polite">
          {message}
        </InlineNotice>
      )}
      {notYet !== null && !sharing && <AppText variant="label">{notYet}</AppText>}
      <Button
        title={
          sharing ? "Stop sharing my location" : "Share my pickup location"
        }
        variant={sharing ? "outline" : "default"}
        icon={
          <Feather
            name={sharing ? "pause-circle" : "share-2"}
            size={18}
            color={busy || (!sharing && notYet !== null) ? colors.mutedForeground : sharing ? colors.foreground : colors.primaryForeground}
          />
        }
        onPress={sharing ? () => stop() : start}
        loading={busy}
        disabled={!sharing && notYet !== null}
      />
    </Card>
  );
}
