import React, { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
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
import { Button } from "@/components/ui/Button";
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
  const insets = useSafeAreaInsets();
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
    <View style={[styles.page, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => router.back()}
          hitSlop={8}
        >
          <Feather name="arrow-left" size={24} color={colors.foreground} />
        </Pressable>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
          Receipt
        </Text>
      </View>
      <ScrollView
        contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 32, gap: 16 }}
      >
        {query.isLoading && valid ? (
          <ActivityIndicator color={colors.primary} />
        ) : !valid || !view ? (
          <View style={{ gap: 14 }}>
            <Text style={{ color: colors.mutedForeground, lineHeight: 22 }}>
              {valid ? loadFailure : "We couldn't find this receipt."}
            </Text>
            {valid && (
              <Button title="Retry" variant="outline" onPress={() => query.refetch()} />
            )}
          </View>
        ) : (
          <>
            <View
              style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              <Text style={[styles.number, { color: colors.primaryStrong }]} selectable>
                {view.number}
              </Text>
              <Text style={[styles.heading, { color: colors.mutedForeground }]}>
                {view.heading}
              </Text>
              {view.rows.map((row) => (
                <View key={row.label} style={styles.row}>
                  <Text style={[styles.rowLabel, { color: colors.mutedForeground }]}>
                    {row.label}
                  </Text>
                  <Text style={[styles.rowValue, { color: colors.foreground }]}>{row.value}</Text>
                </View>
              ))}
              {view.fareLines.length > 0 && (
                <View style={[styles.divider, { borderColor: colors.border }]}>
                  {view.fareLines.map((line) => (
                    <View key={line.label} style={styles.row}>
                      <Text style={[styles.rowLabel, { color: colors.mutedForeground }]}>
                        {line.label}
                      </Text>
                      <Text style={[styles.rowValue, { color: colors.foreground }]}>
                        {line.amount}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
              {view.total && (
                <View style={[styles.divider, { borderColor: colors.border }]}>
                  <View style={styles.row}>
                    <Text style={[styles.totalLabel, { color: colors.foreground }]}>
                      {view.total.label}
                    </Text>
                    <Text style={[styles.totalValue, { color: colors.foreground }]}>
                      {view.total.value}
                    </Text>
                  </View>
                </View>
              )}
              {view.note && (
                <View style={[styles.divider, { borderColor: colors.border }]}>
                  <Text style={[styles.rowValue, { color: colors.foreground, textAlign: "left" }]}>
                    {view.note}
                  </Text>
                </View>
              )}
              <Text style={[styles.footer, { color: colors.mutedForeground }]}>{view.footer}</Text>
            </View>

            {status && (
              <Text
                accessibilityLiveRegion="polite"
                style={{
                  color: status.tone === "ok" ? colors.success : colors.destructive,
                  fontFamily: "Inter_600SemiBold",
                  lineHeight: 21,
                }}
              >
                {status.text}
              </Text>
            )}
            <Button
              title="Share PDF"
              loading={sharing}
              disabled={emailPending}
              onPress={() => void sharePdf()}
              icon={<Feather name="share-2" size={18} color={colors.primaryForeground} />}
            />
            <Button
              title="Email to me"
              variant="outline"
              loading={emailPending}
              disabled={sharing}
              onPress={emailToMe}
            />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 18, paddingBottom: 12 },
  title: { fontFamily: "Inter_700Bold", fontSize: 23 },
  card: { borderRadius: 18, borderWidth: 1, padding: 22, gap: 10 },
  number: { fontFamily: "Inter_700Bold", fontSize: 22 },
  heading: { fontFamily: "Inter_600SemiBold", fontSize: 13, marginBottom: 6 },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 16 },
  rowLabel: { fontFamily: "Inter_400Regular", fontSize: 14, width: 108 },
  rowValue: { fontFamily: "Inter_500Medium", fontSize: 14, flex: 1, textAlign: "right" },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, marginTop: 4, gap: 10 },
  totalLabel: { fontFamily: "Inter_700Bold", fontSize: 16, flex: 1 },
  totalValue: { fontFamily: "Inter_700Bold", fontSize: 18 },
  footer: { fontFamily: "Inter_400Regular", fontSize: 12, lineHeight: 18, marginTop: 8 },
});
