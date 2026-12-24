import React from "react";
import { View, StyleSheet, Image } from "react-native";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { AppText } from "@/components/ui/AppText";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { ListRow } from "@/components/ui/ListRow";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/StateView";
import { StatusPill } from "@/components/ui/StatusPill";
import { radius, spacing } from "@/constants/theme";
import { Feather } from "@expo/vector-icons";
import { useGetProfile } from "@workspace/api-client-react";
import { useAuth } from "@/contexts/AuthContext";
import { confirmSignOut } from "@/lib/confirm-sign-out";
import { contactSupport } from "@/lib/legal";
import { useIsOffline } from "@/lib/network";

export default function ProfileScreen() {
  const colors = useColors();
  const router = useRouter();
  const { signOut } = useAuth();
  const offline = useIsOffline();

  const {
    data: profileData,
    isLoading: isLoadingProfile,
    isError,
    isRefetching,
    refetch,
  } = useGetProfile();
  // Spinner only for a user pull, not for background refetches.
  const pull = usePullToRefresh(() => refetch());

  return (
    <Screen tabBar gap={spacing.md} refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <ScreenHeader title="Profile" />

      {isError && !profileData && !offline ? (
        <ErrorState
          title="Could not load your profile"
          message="Check your connection and try again."
          onRetry={() => refetch()}
          retrying={isRefetching}
        />
      ) : (
        <Card style={styles.profileCard}>
          {isLoadingProfile ? (
            <Skeleton style={{ height: 80, width: "100%" }} />
          ) : (
            <View style={styles.profileHeader}>
              <View
                style={[styles.avatar, { backgroundColor: colors.primary }]}
              >
                {profileData?.user?.avatarUrl ? (
                  <Image
                    source={{ uri: profileData.user.avatarUrl }}
                    accessibilityLabel="Your profile photo"
                    style={styles.avatarImage}
                  />
                ) : (
                  <AppText variant="title" tone="onPrimary">
                    {profileData?.user?.fullName?.[0]?.toUpperCase() || "P"}
                  </AppText>
                )}
              </View>
              <View style={styles.profileInfo}>
                <AppText variant="headline">
                  {profileData?.user?.fullName || "Passenger"}
                </AppText>
                {profileData && (
                  <AppText variant="bodySm" tone="muted">
                    {profileData.user?.email || "No email provided"}
                  </AppText>
                )}
                <View style={{ marginTop: spacing.xs, alignSelf: "flex-start" }}>
                  <StatusPill
                    status={profileData?.user?.role || "passenger"}
                    tone="brand"
                  />
                </View>
              </View>
            </View>
          )}
        </Card>
      )}

      <SectionHeader title="Help & safety" size="label" style={styles.section} />
      <Card style={styles.listCard}>
        <ListRow
          icon="help-circle"
          title="Common questions (FAQ)"
          subtitle="How to ride, fares, booking, account"
          onPress={() => router.push("/faq" as never)}
          divider
        />
        <ListRow
          icon="mail"
          title="Contact support"
          subtitle="Email the MOVE Apayao team"
          onPress={contactSupport}
          divider
        />
        <ListRow
          icon="alert-triangle"
          title="Report a ride issue"
          onPress={() => router.push("/report" as never)}
          divider
        />
        <ListRow
          icon="message-square"
          title="Send feedback"
          subtitle="App bugs and suggestions"
          onPress={() => router.push("/feedback" as never)}
        />
      </Card>

      <SectionHeader title="Account" size="label" style={styles.section} />
      <Card style={styles.listCard}>
        <ListRow
          icon="user"
          title="Edit profile"
          subtitle="Name, phone number and photo"
          onPress={() => router.push("/account" as never)}
          divider
        />
        <ListRow
          icon="shield"
          title="Privacy & security"
          subtitle="Password and account controls"
          onPress={() => router.push("/account" as never)}
        />
      </Card>

      <SectionHeader title="Legal" size="label" style={styles.section} />
      <Card style={styles.listCard}>
        <ListRow
          icon="file-text"
          title="Terms of Service"
          onPress={() => router.push({ pathname: "/legal/[doc]", params: { doc: "terms" } })}
          divider
        />
        <ListRow
          icon="lock"
          title="Privacy Notice"
          onPress={() => router.push({ pathname: "/legal/[doc]", params: { doc: "privacy" } })}
        />
      </Card>

      <Button
        title="Sign out"
        variant="destructiveOutline"
        style={{ marginTop: spacing.md }}
        icon={<Feather name="log-out" size={20} color={colors.destructive} />}
        onPress={() => confirmSignOut(signOut)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  profileCard: {
    padding: spacing.lg,
  },
  profileHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  avatarImage: { width: "100%", height: "100%", borderRadius: 32 },
  profileInfo: {
    flex: 1,
    gap: 2,
  },
  section: { marginTop: spacing.xs },
  listCard: { paddingVertical: spacing.xxs },
});
