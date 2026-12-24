import React, { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { spacing } from "@/constants/theme";
import { FIRST_DRIVER_NOTE, type CtrikePopupView } from "@/lib/ctrike-view";
import { GONE_COPY } from "@/lib/home-popup";

export interface CtrikeDriverPopupProps {
  /** The tapped c-trike, from `ctrikePopupView`. */
  view: CtrikePopupView;
  /** This c-trike is not on the map any more. Book still finds another. */
  gone: boolean;
  /** Continue to the booking flow (pickup, destination, fare). */
  onBook: () => void;
  onClose: () => void;
}

const PHOTO_SIZE = 56;

/**
 * The pop-up shown when a c-trike on the map is tapped: who is driving, the
 * vehicle and the price (this driver's own estimate, or the lowest fare).
 * Book does not target this driver; it opens the normal booking flow, and
 * matching picks the driver. The screen owns the state; this only renders.
 */
export function CtrikeDriverPopup({ view, gone, onBook, onClose }: CtrikeDriverPopupProps) {
  const colors = useColors();
  // A photo that fails to load falls back to the initial.
  const [photoFailed, setPhotoFailed] = useState(false);
  const showPhoto = view.photoUrl != null && !photoFailed;

  return (
    <Card style={styles.card}>
      <View
        style={styles.info}
        accessible
        accessibilityLabel={view.accessibilityLabel}
        accessibilityLiveRegion="polite"
      >
        <View style={[styles.photo, { backgroundColor: colors.secondary }]}>
          {showPhoto ? (
            <Image
              source={{ uri: view.photoUrl ?? undefined }}
              style={styles.photoImage}
              contentFit="cover"
              onError={() => setPhotoFailed(true)}
            />
          ) : (
            <AppText variant="headline" tone="primary">
              {view.firstName.charAt(0).toUpperCase()}
            </AppText>
          )}
        </View>
        <View style={styles.details}>
          <AppText variant="subtitle">{view.firstName}</AppText>
          <AppText variant="label" tone="primary">
            {view.ratingText}
          </AppText>
          <AppText variant="bodySm" tone="muted">
            {view.colourText ? `${view.plateText} · ${view.colourText}` : view.plateText}
          </AppText>
          <AppText variant="bodySm" tone="muted">
            {view.distanceText}
          </AppText>
          {view.fareText != null && (
            <AppText variant="bodyStrong">{view.fareText}</AppText>
          )}
        </View>
      </View>
      <AppText variant="bodySm" tone={gone ? "warning" : "muted"} accessibilityLiveRegion="polite">
        {gone ? GONE_COPY : FIRST_DRIVER_NOTE}
      </AppText>
      <View style={styles.actions}>
        <Button title="Close" variant="outline" onPress={onClose} style={styles.action} />
        <Button title="Book" onPress={onBook} style={styles.action} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm },
  info: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  photo: {
    width: PHOTO_SIZE,
    height: PHOTO_SIZE,
    borderRadius: PHOTO_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  photoImage: { width: PHOTO_SIZE, height: PHOTO_SIZE },
  details: { flex: 1, gap: 2 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  action: { flexGrow: 1, flexBasis: 120 },
});
