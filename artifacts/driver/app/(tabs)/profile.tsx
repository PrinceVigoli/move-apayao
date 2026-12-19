import React from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Pressable,
  Alert,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/hooks/useColors";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { Feather } from "@expo/vector-icons";
import { useGetProfile } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useRouter } from "expo-router";
import { openSupportEmail } from "@/lib/legal";
import { OfflineMapSetupSheet, useOfflineMapPrompt } from "@/components/OfflineMapSetupSheet";
import { APP_VARIANT } from "@/lib/app-variant";
import { NAV_VOICE_ENGINE_AVAILABLE, useNavVoiceSettings } from "@/lib/nav-voice";
import { MUNICIPALITY_NOT_SET } from "@/lib/municipality";
import { confirmSignOutWithSos } from "@/lib/sos-sign-out";
import { WorkSummaryCard } from "@/components/WorkSummaryCard";
import { WellnessProfileRow } from "@/components/WellnessProfileRow";

export default function ProfileScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const { signOut } = useAuth();
  const router = useRouter();
  const { isOnline, goOffline } = useDriverStatus();
  const offlineMap = useOfflineMapPrompt({ autoShow: false });
  const navVoice = useNavVoiceSettings();
  // Part 25: "Navigation voice: English / Filipino". Shown once the build has
  // a speech engine (see lib/nav-voice.ts); Filipino only with a device voice.
  const showNavVoice = APP_VARIANT === "trike" && NAV_VOICE_ENGINE_AVAILABLE;

  // Task 36 / final review B minor 3: the generated key, so every profile
  // invalidation (the municipality choice, the account screen) reaches it.
  const { data, isLoading } = useGetProfile();
  const user = data?.user;
  const dp = data?.driverProfile;

  const confirmSignOut = () => {
    Alert.alert("Sign out", "Are you sure you want to sign out?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Sign out",
        style: "destructive",
        onPress: async () => {
          // An SOS on this phone: ask before going offline (review I4).
          if (!(await confirmSignOutWithSos())) return;
          if (isOnline) await goOffline();
          await signOut({ sosConfirmed: true });
        },
      },
    ]);
  };

  const Row = ({
    icon,
    label,
    value,
  }: {
    icon: any;
    label: string;
    value: string;
  }) => (
    <View style={styles.row}>
      <Feather
        name={icon}
        size={18}
        color={colors.mutedForeground}
        style={{ width: 26 }}
      />
      <Text style={[styles.rowLabel, { color: colors.mutedForeground }]}>
        {label}
      </Text>
      <Text
        style={[styles.rowValue, { color: colors.foreground }]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 100,
          paddingHorizontal: 16,
        }}
      >
        <View style={styles.headerRow}>
          <View style={[styles.avatar, { backgroundColor: colors.primary }]}>
            <Text style={styles.avatarText}>
              {(user?.fullName || user?.email || "D").charAt(0).toUpperCase()}
            </Text>
          </View>
          <View style={{ flex: 1 }}>
            {isLoading ? (
              <Skeleton style={{ height: 24, width: 160 }} />
            ) : (
              <Text style={[styles.name, { color: colors.foreground }]}>
                {user?.fullName || "Driver"}
              </Text>
            )}
            <View style={styles.statusLine}>
              <View
                style={[
                  styles.statusDot,
                  {
                    backgroundColor: isOnline
                      ? colors.success
                      : colors.mutedForeground,
                  },
                ]}
              />
              <Text
                style={[styles.statusText, { color: colors.mutedForeground }]}
              >
                {isOnline ? "Online" : "Offline"}
              </Text>
            </View>
          </View>
        </View>

        {/* Rating + trips */}
        <View style={styles.statsRow}>
          <Card style={styles.statCard}>
            <Feather name="star" size={18} color={colors.primary} />
            <Text style={[styles.statValue, { color: colors.foreground }]}>
              {dp?.rating != null ? dp.rating.toFixed(1) : "—"}
            </Text>
            <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>
              Rating
            </Text>
          </Card>
          <Card style={styles.statCard}>
            <Feather name="check-circle" size={18} color={colors.primary} />
            <Text style={[styles.statValue, { color: colors.foreground }]}>
              {dp?.totalTrips ?? 0}
            </Text>
            <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>
              Trips
            </Text>
          </Card>
        </View>

        {/* Part 18: E-Jeep "My work" summary (renders nothing in the Trike build). */}
        <WorkSummaryCard enabled={user?.role === "driver"} />

        <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
          Account
        </Text>
        <Card style={styles.infoCard}>
          <Row icon="mail" label="Email" value={user?.email || "—"} />
          <Row icon="phone" label="Phone" value={user?.phone || "—"} />
          {/* Part 14: read-only; only the MOVE Apayao office can change it. */}
          <Row
            icon="map-pin"
            label="Municipality"
            value={dp ? dp.municipality || MUNICIPALITY_NOT_SET : "—"}
          />
        </Card>
        <Pressable
          onPress={() => router.push("/account" as never)}
          style={[styles.manageRow, { borderColor: colors.border }]}
        >
          <Feather name="shield" size={18} color={colors.primaryStrong} />
          <Text style={[styles.manageText, { color: colors.foreground }]}>
            Account & security
          </Text>
          <Feather
            name="chevron-right"
            size={18}
            color={colors.mutedForeground}
          />
        </Pressable>
        {/* Part 13: E-Jeep build, e-jeep driver; switch on, or off with the driver's data ("Paused"). Trike build: only with data left from e-jeep driving (delete). Renders nothing otherwise. */}
        <WellnessProfileRow
          serviceClass={user?.role === "driver" ? dp?.serviceClass : undefined}
        />

        <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
          Vehicle
        </Text>
        <Card style={styles.infoCard}>
          <Row icon="truck" label="Type" value={dp?.vehicleType || "—"} />
          <Row icon="hash" label="Plate" value={dp?.plateNumber || "—"} />
          <Row icon="droplet" label="Color" value={dp?.vehicleColor || "—"} />
          <Row
            icon="credit-card"
            label="License"
            value={dp?.licenseNumber || "—"}
          />
        </Card>

        {showNavVoice && (
          <>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
              Navigation voice
            </Text>
            <View accessibilityRole="radiogroup" style={styles.voiceRow}>
              {(
                [
                  { code: "en", label: "English", enabled: true },
                  { code: "fil", label: "Filipino", enabled: navVoice.filipinoAvailable },
                ] as const
              ).map((o) => {
                const selected = navVoice.language === o.code;
                return (
                  <Pressable
                    key={o.code}
                    onPress={() => navVoice.setLanguage(o.code)}
                    disabled={!o.enabled}
                    accessibilityRole="radio"
                    accessibilityState={{ selected, disabled: !o.enabled }}
                    accessibilityLabel={`Navigation voice: ${o.label}`}
                    accessibilityHint={o.enabled ? undefined : "This phone has no Filipino voice installed"}
                    style={[
                      styles.voiceOption,
                      {
                        borderColor: selected ? colors.accent : colors.border,
                        opacity: o.enabled ? 1 : 0.5,
                      },
                    ]}
                  >
                    <Text style={[styles.manageText, { color: colors.foreground }]}>
                      {o.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </>
        )}

        <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
          Legal & support
        </Text>
        <Card style={styles.legalCard}>
          <Pressable
            onPress={offlineMap.open}
            accessibilityRole="button"
            style={[styles.legalRow, { borderBottomColor: colors.border }]}
          >
            <Feather name="map" size={18} color={colors.primaryStrong} />
            <Text style={[styles.manageText, { color: colors.foreground }]}>
              Offline map
            </Text>
            <Feather
              name="chevron-right"
              size={17}
              color={colors.mutedForeground}
            />
          </Pressable>
          <Pressable
            onPress={() => router.push({ pathname: "/legal/[doc]", params: { doc: "terms" } })}
            style={[styles.legalRow, { borderBottomColor: colors.border }]}
          >
            <Feather name="file-text" size={18} color={colors.primaryStrong} />
            <Text style={[styles.manageText, { color: colors.foreground }]}>
              Terms of Service
            </Text>
            <Feather
              name="chevron-right"
              size={17}
              color={colors.mutedForeground}
            />
          </Pressable>
          <Pressable
            onPress={() => router.push({ pathname: "/legal/[doc]", params: { doc: "privacy" } })}
            style={[styles.legalRow, { borderBottomColor: colors.border }]}
          >
            <Feather name="lock" size={18} color={colors.primaryStrong} />
            <Text style={[styles.manageText, { color: colors.foreground }]}>
              Privacy Notice
            </Text>
            <Feather
              name="chevron-right"
              size={17}
              color={colors.mutedForeground}
            />
          </Pressable>
          <Pressable
            onPress={() => openSupportEmail()}
            style={styles.legalRowLast}
          >
            <Feather
              name="help-circle"
              size={18}
              color={colors.primaryStrong}
            />
            <Text style={[styles.manageText, { color: colors.foreground }]}>
              Help & support
            </Text>
            <Feather
              name="external-link"
              size={17}
              color={colors.mutedForeground}
            />
          </Pressable>
        </Card>

        <OfflineMapSetupSheet
          visible={offlineMap.visible}
          onDone={offlineMap.markDone}
          onLater={offlineMap.remindLater}
        />

        <Button
          title="Sign Out"
          variant="destructive"
          onPress={confirmSignOut}
          style={{ marginTop: 24 }}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    marginBottom: 24,
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { fontSize: 26, fontFamily: "Inter_700Bold", color: "#fff" },
  name: { fontSize: 22, fontFamily: "Inter_700Bold" },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 4,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 13, fontFamily: "Inter_500Medium" },
  statsRow: { flexDirection: "row", gap: 12, marginBottom: 28 },
  statCard: { flex: 1, padding: 16, alignItems: "center", gap: 4 },
  statValue: { fontSize: 22, fontFamily: "Inter_700Bold" },
  statLabel: { fontSize: 12, fontFamily: "Inter_400Regular" },
  sectionTitle: {
    fontSize: 18,
    fontFamily: "Inter_600SemiBold",
    marginBottom: 12,
    marginTop: 4,
  },
  infoCard: { padding: 8, marginBottom: 20 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 8,
  },
  rowLabel: { fontSize: 14, fontFamily: "Inter_400Regular", width: 70 },
  rowValue: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    flex: 1,
    textAlign: "right",
  },
  manageRow: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginBottom: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  manageText: { flex: 1, fontSize: 14, fontFamily: "Inter_600SemiBold" },
  voiceRow: { flexDirection: "row", gap: 10, marginBottom: 20 },
  voiceOption: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  legalCard: { padding: 0, marginBottom: 20 },
  legalRow: {
    minHeight: 52,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderBottomWidth: 1,
  },
  legalRowLast: {
    minHeight: 52,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
});
