import React, { useEffect, useState } from "react";
import {
  View,
  StyleSheet,
  Modal,
  TextInput,
  ScrollView,
} from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useModalInsets } from "@/hooks/useModalInsets";
import {
  rateFixedLoopReservation,
  rateTrip as sendRateTrip,
  useRateTrip,
  useRateFixedLoopReservation,
  getGetPendingRatingQueryKey,
  getGetTripQueryKey,
  getListTripsQueryKey,
  getGetFixedLoopReservationQueryKey,
  getManilaDate,
  type PendingRatingResponse,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ChoiceChip } from "@/components/ui/ChoiceChip";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { StarRating } from "@/components/ui/StarRating";
import { radius, spacing } from "@/constants/theme";
import { usePendingRating } from "@/hooks/usePendingRating";
import { useStarNeeded } from "@/hooks/useStarNeeded";
import { ANSWER_TIMEOUT_MS, answerWithin, isOfflineFailure, OFFLINE_ACTION_MESSAGE } from "@/lib/offline-errors";
import { formatReceiptDay } from "@/lib/receipt-view";
import { alreadyRated, fareText } from "@/lib/trip-view";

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
 * completed trip or e-jeep reservation; after a submit the page closes, the
 * pending-rating query refetches and the next item (if any) opens it again.
 */
export function RequiredRatingPrompt() {
  const { item } = usePendingRating();
  const colors = useColors();
  const insets = useModalInsets();
  const queryClient = useQueryClient();
  // Nothing else can be reached while it sends, so never without a limit.
  const rateTrip = useRateTrip({
    mutation: { mutationFn: ({ id, data }) => answerWithin(sendRateTrip(id, data), ANSWER_TIMEOUT_MS) },
  });
  const rateReservation = useRateFixedLoopReservation({
    mutation: { mutationFn: ({ id, data }) => answerWithin(rateFixedLoopReservation(id, data), ANSWER_TIMEOUT_MS) },
  });

  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const starNeeded = useStarNeeded();

  const itemKey = item ? `${item.kind}:${item.id}` : null;
  useEffect(() => {
    setRating(0);
    setComment("");
    setTags([]);
    setError(null);
    starNeeded.clear();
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
    // The page closes now, also when the signal is gone. The next answer brings the next unrated ride.
    queryClient.setQueryData<PendingRatingResponse>(getGetPendingRatingQueryKey(), { item: null });
    queryClient.invalidateQueries({ queryKey: getGetPendingRatingQueryKey() });
  };

  const submit = async () => {
    if (rating < 1) {
      starNeeded.ask();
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
      const serverMsg = (err as { data?: { error?: unknown } } | null)?.data?.error;
      // Already rated (for example from another device): treat as done.
      if (alreadyRated(err)) {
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

  const dateLabel = formatReceiptDay(getManilaDate(new Date(item.completedAt)));

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={() => {}}
    >
      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top }}
        behavior="padding"
        // The keyboard's height has the phone's bar in it, and the foot keeps clear of that bar already.
        keyboardVerticalOffset={-insets.bottom}
      >
      <ScrollView
        {...starNeeded.scroll}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingTop: 32,
          paddingBottom: 24,
          paddingHorizontal: 24,
        }}
        keyboardShouldPersistTaps="handled"
      >
        <AppText variant="title" accessibilityRole="header">
          Rate your trip
        </AppText>
        <AppText variant="body" tone="muted" style={styles.sub}>
          Your rating helps keep MOVE Apayao safe. Please rate before continuing.
        </AppText>

        <Card tone="outlined" style={styles.itemCard}>
          <AppText variant="subtitle">
            {item.title}
          </AppText>
          <AppText variant="bodySm" tone="muted">
            {dateLabel}
          </AppText>
          {!!item.driverName && (
            <AppText variant="bodySm" tone="muted">
              Driver: {item.driverName}
              {item.vehiclePlate ? ` · ${item.vehiclePlate}` : ""}
            </AppText>
          )}
          {typeof item.fareAmount === "number" && (
            <AppText variant="bodyStrong" style={{ marginTop: spacing.xxs }}>
              You paid {fareText(item.fareAmount)} in cash
            </AppText>
          )}
        </Card>

        <StarRating
          value={rating}
          {...starNeeded.stars}
          onChange={(star) => {
            Haptics.selectionAsync();
            setRating(star);
            setError(null);
            starNeeded.clear();
          }}
          style={styles.starsRow}
        />

        <View style={styles.tagWrap}>
          {DRIVER_FEEDBACK_TAGS.map((tag) => {
            const selected = tags.includes(tag);
            return (
              <ChoiceChip
                key={tag}
                role="checkbox"
                label={tag}
                selected={selected}
                onPress={() =>
                  setTags((current) =>
                    selected
                      ? current.filter((t) => t !== tag)
                      : current.length < 5
                        ? [...current, tag]
                        : current,
                  )
                }
              />
            );
          })}
        </View>

        <TextInput
          value={comment}
          onChangeText={setComment}
          placeholder="Add a comment (optional)"
          placeholderTextColor={colors.mutedForeground}
          accessibilityLabel="Comment, optional"
          maxLength={500}
          multiline
          style={[
            styles.commentInput,
            {
              color: colors.foreground,
              borderColor: colors.borderStrong,
              backgroundColor: colors.card,
            },
          ]}
        />
      </ScrollView>
      {/* The page is longer than a small phone, and nothing else closes it. */}
      <View style={[styles.foot, { borderTopColor: colors.border, paddingBottom: insets.bottom + spacing.md }]}>
        {!!error && (
          <InlineNotice tone="error">
            {error}
          </InlineNotice>
        )}
        <Button
          title="Submit rating"
          variant="default"
          size="lg"
          onPress={submit}
          loading={pending}
          disabled={pending}
        />
      </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sub: { marginTop: spacing.xxs, marginBottom: spacing.lg },
  itemCard: {
    gap: 2,
    marginBottom: spacing.xl,
  },
  starsRow: {
    marginBottom: spacing.lg,
  },
  tagWrap: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs, marginBottom: spacing.md },
  commentInput: {
    minHeight: 88,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
    fontSize: 16,
    lineHeight: 24,
    fontFamily: "Inter_400Regular",
    textAlignVertical: "top",
  },
  foot: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 24,
    paddingTop: spacing.sm,
    gap: spacing.sm,
  },
});
