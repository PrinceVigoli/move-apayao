import React, { useState } from "react";
import { View, Text, StyleSheet, Alert } from "react-native";
import { useColors } from "@/hooks/useColors";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { ListRow } from "@/components/ui/ListRow";
import { StatRow, StatTile } from "@/components/ui/StatTile";
import { ChoiceChip, ChoiceGroup } from "@/components/ui/ChoiceChip";
import { SectionTitle, TabScreen } from "@/components/ui/TabScreen";
import { space, typography } from "@/constants/theme";
import { Feather } from "@expo/vector-icons";
import { useGetProfile } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { useRouter } from "expo-router";
import { contactSupport } from "@/lib/legal";
import { APP_VARIANT } from "@/lib/app-variant";
import { driverGreeting } from "@/lib/greeting";
import { NAV_VOICE_ENGINE_AVAILABLE, useNavVoiceSettings } from "@/lib/nav-voice";
import { ratingText } from "@/lib/home-pill";
import { MUNICIPALITY_NOT_SET } from "@/lib/municipality";
import { shiftWords } from "@/lib/shift-words";
import { dutyWord } from "@/lib/shown-duty";
import { confirmSignOutWithTaps } from "@/lib/run-taps-sign-out";
import { confirmSignOutWithSos } from "@/lib/sos-sign-out";
import { LguVoiceRow } from "@/components/LguVoiceRow";
import { WorkSummaryCard } from "@/components/WorkSummaryCard";
import { WellnessProfileRow } from "@/components/WellnessProfileRow";
import { vehicleTypeLabel } from "@/lib/vehicle-label";
import { vehicleIconName } from "@/lib/vehicle-icon";

const WORDS = shiftWords(APP_VARIANT);

export default function ProfileScreen() {
  const colors = useColors();
  const { signOut, user: account } = useAuth();
  const router = useRouter();
  const { isOnline, duty, goOffline } = useDriverStatus();
  const navVoice = useNavVoiceSettings();
  // Part 25: "Navigation voice: English / Filipino". Shown once the build has
  // a speech engine (see lib/nav-voice.ts); Filipino only with a device voice.
  const showNavVoice = APP_VARIANT === "trike" && NAV_VOICE_ENGINE_AVAILABLE;

  // Task 36 / final review B minor 3: the generated key, so every profile
  // invalidation (the municipality choice, the account screen) reaches it.
  const { data, isLoading } = useGetProfile();
  const user = data?.user;
  const dp = data?.driverProfile;
  // As on Home: without signal the letter saved with the session, or the person icon.
  const initial = driverGreeting(user?.fullName).initial ?? account?.initial;

  const [signingOut, setSigningOut] = useState(false);
  const confirmSignOut = () => {
    Alert.alert("Sign out", "Are you sure you want to sign out?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Sign out",
        style: "destructive",
        onPress: async () => {
          setSigningOut(true);
          try {
            // An SOS on this phone: ask before going offline (review I4).
            if (!(await confirmSignOutWithSos())) return;
            // E-jeep taps that were not sent yet, for up to 12 seconds: also before the duty ends.
            if (!(await confirmSignOutWithTaps())) return;
            if (isOnline) await goOffline();
            await signOut({ sosConfirmed: true, taps: "delete" });
          } finally {
            setSigningOut(false);
          }
        },
      },
    ]);
  };

  return (
    <TabScreen>
      <View style={styles.headerRow}>
        <View
          style={[styles.avatar, { backgroundColor: colors.secondary }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {initial ? (
            <Text style={[styles.avatarText, { color: colors.accent }]}>{initial}</Text>
          ) : (
            <Feather name="user" size={28} color={colors.accent} />
          )}
        </View>
        <View style={{ flex: 1 }}>
          {isLoading ? (
            <Skeleton style={{ height: 26, width: 160 }} />
          ) : (
            <Text style={[styles.name, { color: colors.foreground }]} accessibilityRole="header">
              {user?.fullName || "Your profile"}
            </Text>
          )}
          <View style={styles.statusLine}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: duty === "on" ? colors.success : colors.mutedForeground },
              ]}
            />
            <Text style={[styles.statusText, { color: colors.mutedForeground }]}>
              {dutyWord(duty, WORDS)}
            </Text>
          </View>
        </View>
      </View>

      {/* Both count C-trike rides only: an LGU driver would always see 0. */}
      {APP_VARIANT === "trike" && (
        <StatRow style={styles.statsRow}>
          <StatTile
            icon="star"
            label="Rating"
            value={dp ? ratingText(dp.rating) : "--"}
            style={styles.statTile}
          />
          <StatTile
            icon="check-circle"
            label="Trips"
            value={dp ? String(dp.totalTrips) : "--"}
            style={styles.statTile}
          />
        </StatRow>
      )}

      {/* Part 18: E-Jeep "My work" summary (renders nothing in the Trike build). */}
      <WorkSummaryCard enabled={user?.role === "driver"} />

      <SectionTitle title="Account" style={styles.firstSection} />
      <Card padding={space.sm} style={styles.card}>
        <ListRow icon="mail" label="Email" value={user?.email || "—"} inlineValue divider />
        <ListRow icon="phone" label="Phone" value={user?.phone || "—"} inlineValue divider />
        {/* Part 14: read-only; only the MOVE Apayao office can change it. */}
        <ListRow
          icon="map-pin"
          label="Municipality"
          value={dp ? dp.municipality || MUNICIPALITY_NOT_SET : "—"}
          inlineValue
          divider
        />
        <ListRow
          icon="shield"
          label="Account & security"
          subtitle="Name, phone, password and account deletion"
          onPress={() => router.push("/account" as never)}
          accessibilityLabel="Account & security"
        />
      </Card>
      {/* Part 13: E-Jeep build, e-jeep driver; switch on, or off with the driver's data ("Paused"). Trike build: only with data left from e-jeep driving (delete). Renders nothing otherwise. */}
      <WellnessProfileRow
        serviceClass={user?.role === "driver" ? dp?.serviceClass : undefined}
      />

      <SectionTitle title="Vehicle" />
      <Card padding={space.sm} style={styles.card}>
        <ListRow
          icon={{ mci: vehicleIconName({ serviceClass: dp?.serviceClass, vehicleType: dp?.vehicleType, variant: APP_VARIANT }) }}
          label="Type"
          value={vehicleTypeLabel(dp?.vehicleType)}
          inlineValue
          divider
        />
        <ListRow icon="hash" label="Plate" value={dp?.plateNumber || "—"} inlineValue divider />
        <ListRow icon="droplet" label="Color" value={dp?.vehicleColor || "—"} inlineValue divider />
        <ListRow icon="credit-card" label="License" value={dp?.licenseNumber || "—"} inlineValue />
      </Card>

      {APP_VARIANT !== "trike" && <LguVoiceRow />}
      {showNavVoice && (
        <>
          <SectionTitle title="Navigation voice" />
          <ChoiceGroup label="Navigation voice" style={styles.voiceRow}>
            {(
              [
                { code: "en", label: "English", enabled: true },
                { code: "fil", label: "Filipino", enabled: navVoice.filipinoAvailable },
              ] as const
            ).map((o) => (
              <ChoiceChip
                key={o.code}
                label={o.label}
                selected={navVoice.language === o.code}
                onPress={() => navVoice.setLanguage(o.code)}
                disabled={!o.enabled}
                accessibilityLabel={`Navigation voice: ${o.label}`}
                accessibilityHint={o.enabled ? undefined : "This phone has no Filipino voice installed"}
                style={styles.voiceOption}
              />
            ))}
          </ChoiceGroup>
        </>
      )}

      <SectionTitle title="Legal & support" />
      <Card padding={space.sm} style={styles.card}>
        <ListRow
          icon="message-square"
          label="Common questions"
          onPress={() => router.push("/faq" as never)}
          divider
        />
        <ListRow
          icon="file-text"
          label="Terms of Service"
          onPress={() => router.push({ pathname: "/legal/[doc]", params: { doc: "terms" } })}
          divider
        />
        <ListRow
          icon="lock"
          label="Privacy Notice"
          onPress={() => router.push({ pathname: "/legal/[doc]", params: { doc: "privacy" } })}
          divider
        />
        <ListRow
          icon="help-circle"
          label="Help & support"
          onPress={contactSupport}
          external
          accessibilityHint="Opens your email app"
        />
      </Card>

      <Button
        title="Sign out"
        variant="destructiveOutline"
        icon={<Feather name="log-out" size={18} color={colors.destructiveText} />}
        onPress={confirmSignOut}
        loading={signingOut}
        style={{ marginTop: space.sm }}
      />
    </TabScreen>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.lg,
    marginBottom: space.xxl,
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { ...typography.title, fontSize: 26, lineHeight: 32 },
  name: { ...typography.title },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: space.xs,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { ...typography.caption },
  statsRow: { marginBottom: space.xxl },
  statTile: { flexBasis: 120 },
  firstSection: { marginTop: 0 },
  card: { paddingVertical: space.xs },
  voiceRow: { marginBottom: space.xs },
  voiceOption: { flexGrow: 1, flexBasis: 120, justifyContent: "center" },
});
