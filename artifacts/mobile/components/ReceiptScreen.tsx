import React, { useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import {
  getGetFixedLoopReservationReceiptQueryKey,
  getGetTripReceiptQueryKey,
  useEmailFixedLoopReservationReceipt,
  useEmailTripReceipt,
  useGetFixedLoopReservationReceipt,
  useGetTripReceipt,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { ErrorState, LoadingState } from "@/components/ui/StateView";
import { radius, spacing } from "@/constants/theme";
import { isDeviceOffline, isOfflineFailure } from "@/lib/offline-errors";
import { ReceiptShareError, downloadAndShareReceiptPdf } from "@/lib/receipt-download";
import {
  type ReceiptKind,
  type ReceiptView,
  failureFromError,
  receiptEmailSentMessage,
  receiptErrorMessage,
  reservationReceiptView,
  tripReceiptView,
} from "@/lib/receipt-view";

interface Props {
  kind: ReceiptKind;
  id: number;
}

type Status = { tone: "ok" | "error"; text: string } | null;

/**
 * A completed ride's receipt: the server's JSON laid out as a card, with
 * "Share PDF" (downloads with the auth header, then the OS share sheet) and
 * "Email to me". It is a ride record, not an official receipt; the footer
 * from the server says so. The JSON is in the persisted cache, so a receipt
 * already opened still shows offline.
 */
export function ReceiptScreen({ kind, id }: Props) {
  const colors = useColors();

  const router = useRouter();
  const valid = Number.isInteger(id) && id > 0;

  const tripQuery = useGetTripReceipt(id, undefined, {
    query: {
      queryKey: getGetTripReceiptQueryKey(id),
      enabled: valid && kind === "trip",
    },
  });
  const reservationQuery = useGetFixedLoopReservationReceipt(id, undefined, {
    query: {
      queryKey: getGetFixedLoopReservationReceiptQueryKey(id),
      enabled: valid && kind === "reservation",
    },
  });
  const query = kind === "trip" ? tripQuery : reservationQuery;

  const view: ReceiptView | null = useMemo(() => {
    if (kind === "trip") return tripQuery.data ? tripReceiptView(tripQuery.data) : null;
    return reservationQuery.data ? reservationReceiptView(reservationQuery.data) : null;
  }, [kind, tripQuery.data, reservationQuery.data]);

  const emailTrip = useEmailTripReceipt();
  const emailReservation = useEmailFixedLoopReservationReceipt();
  const emailPending = emailTrip.isPending || emailReservation.isPending;

  const [status, setStatus] = useState<Status>(null);
  const [sharing, setSharing] = useState(false);
  // One download or email at a time, however fast the buttons are tapped.
  const busy = useRef(false);

  const sharePdf = async () => {
    if (!view || busy.current) return;
    busy.current = true;
    setSharing(true);
    setStatus(null);
    try {
      await downloadAndShareReceiptPdf(kind, id, view.number);
    } catch (e) {
      setStatus({
        tone: "error",
        text:
          e instanceof ReceiptShareError
            ? e.message
            : receiptErrorMessage("pdf", { offline: isOfflineFailure(e) }),
      });
    } finally {
      busy.current = false;
      setSharing(false);
    }
  };

  const emailToMe = () => {
    if (!view || busy.current) return;
    // A paused mutation would wait for signal with no feedback; say it now.
    if (isDeviceOffline()) {
      setStatus({ tone: "error", text: receiptErrorMessage("email", { offline: true }) });
      return;
    }
    busy.current = true;
    setStatus(null);
    const options = {
      onSuccess: (data: { maskedEmail: string }) =>
        setStatus({ tone: "ok", text: receiptEmailSentMessage(data.maskedEmail) }),
      onError: (error: unknown) =>
        setStatus({
          tone: "error",
          text: receiptErrorMessage("email", {
            offline: isOfflineFailure(error),
            ...failureFromError(error),
          }),
        }),
      onSettled: () => {
        busy.current = false;
      },
    };
    if (kind === "trip") emailTrip.mutate({ id }, options);
    else emailReservation.mutate({ id }, options);
  };

  const loadError = !view && !query.isLoading;
  const loadFailure = loadError
    ? receiptErrorMessage("load", {
        offline: false,
        ...failureFromError(query.error),
      })
    : "";

  return (
    <Screen gap={spacing.md}>
      <ScreenHeader title="Receipt" onBack={() => router.back()} />
      {query.isLoading && valid ? (
        <LoadingState label="Loading receipt…" />
      ) : !valid || !view ? (
        <ErrorState
          icon="file-text"
          title={valid ? "Could not load this receipt" : "Receipt not found"}
          message={valid ? loadFailure : "We couldn't find this receipt."}
          onRetry={valid ? () => query.refetch() : undefined}
          retrying={query.isRefetching}
        />
      ) : (
        <>
          <Card style={styles.card}>
            <View style={styles.head}>
              <View style={[styles.headIcon, { backgroundColor: colors.secondary }]}>
                <Feather name="file-text" size={20} color={colors.primaryStrong} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <AppText variant="headline" tone="primary" selectable>
                  {view.number}
                </AppText>
                <AppText variant="caption" tone="muted">
                  {view.heading}
                </AppText>
              </View>
            </View>
            <View style={[styles.divider, { borderColor: colors.border }]}>
              {view.rows.map((row) => (
                <View key={row.label} style={styles.row}>
                  <AppText variant="bodySm" tone="muted" style={styles.rowLabel}>
                    {row.label}
                  </AppText>
                  <AppText variant="bodySm" style={styles.rowValue}>{row.value}</AppText>
                </View>
              ))}
            </View>
            {view.fareLines.length > 0 && (
              <View style={[styles.divider, { borderColor: colors.border }]}>
                {view.fareLines.map((line) => (
                  <View key={line.label} style={styles.row}>
                    <AppText variant="bodySm" tone="muted" style={styles.rowLabel}>
                      {line.label}
                    </AppText>
                    <AppText variant="bodySm" style={styles.rowValue}>
                      {line.amount}
                    </AppText>
                  </View>
                ))}
              </View>
            )}
            {view.total && (
              <View style={[styles.divider, { borderColor: colors.border }]}>
                <View style={[styles.row, styles.totalRow]}>
                  <AppText variant="subtitle" style={{ flex: 1 }}>
                    {view.total.label}
                  </AppText>
                  <AppText variant="headline">
                    {view.total.value}
                  </AppText>
                </View>
              </View>
            )}
            {view.note && (
              <View style={[styles.divider, { borderColor: colors.border }]}>
                <AppText variant="bodySm">
                  {view.note}
                </AppText>
              </View>
            )}
            <AppText variant="caption" tone="muted" style={styles.footer}>{view.footer}</AppText>
          </Card>

          {status && (
            <InlineNotice tone={status.tone === "ok" ? "success" : "error"}>
              {status.text}
            </InlineNotice>
          )}
          <Button
            title="Share PDF"
            loading={sharing}
            disabled={emailPending}
            onPress={() => void sharePdf()}
            icon={<Feather name="share-2" size={18} color={emailPending ? colors.mutedForeground : colors.primaryForeground} />}
          />
          <Button
            title="Email to me"
            variant="outline"
            loading={emailPending}
            disabled={sharing}
            onPress={emailToMe}
            icon={<Feather name="mail" size={18} color={sharing ? colors.mutedForeground : colors.foreground} />}
          />
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { padding: spacing.lg, gap: spacing.sm },
  head: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  headIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  row: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: spacing.md, rowGap: 2 },
  rowLabel: { flexShrink: 1, minWidth: 96 },
  rowValue: { fontFamily: "Inter_500Medium", flexGrow: 1, flexShrink: 1, textAlign: "right" },
  totalRow: { alignItems: "center" },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.sm, gap: spacing.xs },
  footer: { marginTop: spacing.xxs },
});
