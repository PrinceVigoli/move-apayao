import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Modal,
  Pressable,
  TextInput,
  ScrollView,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  useRateTrip,
  useRateFixedLoopReservation,
  getGetPendingRatingQueryKey,
  getGetTripQueryKey,
  getListTripsQueryKey,
  getGetFixedLoopReservationQueryKey,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";
import { usePendingRating } from "@/hooks/usePendingRating";
import { isOfflineFailure, OFFLINE_ACTION_MESSAGE } from "@/lib/offline-errors";

// Same list the server accepts as DRIVER_FEEDBACK_TAGS.
export const DRIVER_FEEDBACK_TAGS = [
  "Safe driving",
  "Polite",
  "Clean vehicle",
  "Easy pickup",
  "Good route",
  "Unsafe driving",
] as const;

/**
 * Full-screen, non-dismissable rating prompt. Shows the oldest unrated
 * completed trip or e-jeep reservation; after a submit the pending-rating
 * query refetches and the next item (if any) replaces it.
 */
export function RequiredRatingPrompt() {
  const { item } = usePendingRating();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const rateTrip = useRateTrip();
  const rateReservation = useRateFixedLoopReservation();

  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const itemKey = item ? `${item.kind}:${item.id}` : null;
  useEffect(() => {
    setRating(0);
    setComment("");
    setTags([]);
    setError(null);
  }, [itemKey]);

  if (!item) return null;

  const pending = rateTrip.isPending || rateReservation.isPending;

  const done = () => {
    if (item.kind === "trip") {
      queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(item.id) });
      queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
    } else {
      queryClient.invalidateQueries({
        queryKey: getGetFixedLoopReservationQueryKey(item.id),
      });
    }
    queryClient.invalidateQueries({ queryKey: getGetPendingRatingQueryKey() });
  };

  const submit = async () => {
    if (rating < 1) {
      setError("Please tap a star from 1 to 5.");
      return;
    }
    setError(null);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const data = { rating, comment: comment.trim() || undefined, tags };
    try {
      if (item.kind === "trip") {
        await rateTrip.mutateAsync({ id: item.id, data });
      } else {
        await rateReservation.mutateAsync({ id: item.id, data });
      }
      done();
    } catch (err: unknown) {
      const status = (err as { status?: number } | null)?.status;
      const serverMsg = (err as { data?: { error?: unknown } } | null)?.data?.error;
      // Already rated (for example from another device): treat as done.
      if (status === 409) {
        done();
        return;
      }
      setError(
        isOfflineFailure(err)
          ? OFFLINE_ACTION_MESSAGE
          : typeof serverMsg === "string"
            ? serverMsg
            : "Could not submit your rating. Please try again.",
      );
    }
  };

  const dateLabel = new Date(item.completedAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={() => {}}
    >
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.background }}
        contentContainerStyle={{
          paddingTop: insets.top + 32,
          paddingBottom: insets.bottom + 24,
          paddingHorizontal: 24,
        }}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.title, { color: colors.foreground }]}>
          Rate your trip
        </Text>
        <Text style={[styles.sub, { color: colors.mutedForeground }]}>
          Your rating helps keep MOVE Apayao safe. Please rate before continuing.
        </Text>

        <View
          style={[
            styles.itemCard,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <Text style={[styles.itemTitle, { color: colors.foreground }]}>
            {item.title}
          </Text>
          <Text style={{ color: colors.mutedForeground, marginTop: 4 }}>
            {dateLabel}
          </Text>
          {!!item.driverName && (
            <Text style={{ color: colors.mutedForeground, marginTop: 2 }}>
              Driver: {item.driverName}
              {item.vehiclePlate ? ` · ${item.vehiclePlate}` : ""}
            </Text>
          )}
        </View>

        <View style={styles.starsRow}>
          {[1, 2, 3, 4, 5].map((star) => (
            <Pressable
              key={star}
              onPress={() => {
                Haptics.selectionAsync();
                setRating(star);
              }}
              hitSlop={8}
              style={{ marginHorizontal: 4 }}
              accessibilityRole="button"
              accessibilityLabel={`${star} star${star > 1 ? "s" : ""}`}
            >
              <Feather
                name="star"
                size={40}
                color={star <= rating ? colors.primary : colors.border}
              />
            </Pressable>
          ))}
        </View>

        <View style={styles.tagWrap}>
          {DRIVER_FEEDBACK_TAGS.map((tag) => {
            const selected = tags.includes(tag);
            return (
              <Pressable
                key={tag}
                onPress={() =>
                  setTags((current) =>
                    selected
                      ? current.filter((t) => t !== tag)
                      : current.length < 5
                        ? [...current, tag]
                        : current,
                  )
                }
                style={[
                  styles.tag,
                  {
                    borderColor: selected ? colors.primary : colors.border,
                    backgroundColor: selected ? colors.secondary : "transparent",
                  },
                ]}
              >
                <Text
                  style={{
                    color: selected ? colors.primaryStrong : colors.foreground,
                  }}
                >
                  {tag}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <TextInput
          value={comment}
          onChangeText={setComment}
          placeholder="Add a comment (optional)"
          placeholderTextColor={colors.mutedForeground}
          maxLength={500}
          multiline
          style={[
            styles.commentInput,
            {
              color: colors.foreground,
              borderColor: colors.border,
              backgroundColor: colors.card,
            },
          ]}
        />

        <Button
          title="Submit rating"
          variant="default"
          onPress={submit}
          loading={pending}
          disabled={pending}
          style={{ marginTop: 16 }}
        />
        {!!error && (
          <Text style={[styles.error, { color: colors.destructive }]}>
            {error}
          </Text>
        )}
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 26, fontFamily: "Inter_700Bold", marginBottom: 6 },
  sub: { fontSize: 14, fontFamily: "Inter_400Regular", marginBottom: 20 },
  itemCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginBottom: 24,
  },
  itemTitle: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  starsRow: {
    flexDirection: "row",
    justifyContent: "center",
    marginBottom: 20,
  },
  tagWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 },
  tag: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  commentInput: {
    minHeight: 80,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
    textAlignVertical: "top",
  },
  error: { marginTop: 12, fontSize: 14, textAlign: "center" },
});
