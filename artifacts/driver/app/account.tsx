import React, { useEffect, useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetProfileQueryKey,
  useChangePassword,
  useDeactivateAccount,
  useGetProfile,
  useUpdateProfile,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { PremiumField } from "@/components/PremiumField";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { FormScrollView } from "@/components/ui/FormScrollView";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { SectionTitle } from "@/components/ui/TabScreen";
import { space, typography } from "@/constants/theme";
import { useAuth } from "@/contexts/AuthContext";
import { APP_VARIANT } from "@/lib/app-variant";
import { openLegalDocument } from "@/lib/legal";

const SHIFT_ENDS =
  APP_VARIANT === "trike" ? "You will be taken offline and signed out." : "Your duty will end and you will be signed out.";

/**
 * The server's message from a failed call (final review B minor 6). The
 * generated client's ApiError carries the parsed body in `data`; the old
 * axios-style `response.data` never held it.
 */
function serverMessage(error: unknown, fallback: string): string {
  const data = (error as { data?: { error?: unknown } } | null)?.data;
  return typeof data?.error === "string" && data.error ? data.error : fallback;
}

export default function AccountScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { signOut } = useAuth();
  const { data } = useGetProfile();
  const updateProfile = useUpdateProfile();
  const changePassword = useChangePassword();
  const deactivate = useDeactivateAccount();
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [deactivatePassword, setDeactivatePassword] = useState("");

  useEffect(() => {
    if (!data?.user) return;
    setFullName(data.user.fullName ?? "");
    setPhone(data.user.phone ?? "");
  }, [data?.user]);

  const saveProfile = () => {
    if (!fullName.trim()) return Alert.alert("Name required", "Enter your full name.");
    updateProfile.mutate(
      { data: { fullName: fullName.trim(), phone: phone.trim() || undefined } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getGetProfileQueryKey() });
          Alert.alert("Profile updated", "Your account information was saved.");
        },
        onError: (error: unknown) =>
          Alert.alert("Could not update", serverMessage(error, "Please try again.")),
      },
    );
  };

  const savePassword = () => {
    if (!currentPassword || newPassword.length < 8) {
      return Alert.alert("Check passwords", "Use your current password and a new password of at least 8 characters.");
    }
    changePassword.mutate(
      { data: { currentPassword, newPassword } },
      {
        onSuccess: async () => {
          Alert.alert("Password changed", "Sign in again using your new password.");
          // The server already revoked the session: no SOS prompt (an unsent
          // SOS is kept for the sign-in screen, lib/session.ts). E-jeep taps
          // wait for the driver to sign in with the new password.
          await signOut({ sosConfirmed: true, taps: "keep" });
        },
        onError: (error: unknown) =>
          Alert.alert("Could not change password", serverMessage(error, "Please try again.")),
      },
    );
  };

  const confirmDeactivate = () => {
    if (!deactivatePassword) return Alert.alert("Password required", "Enter your password first.");
    Alert.alert(
      "Deactivate account?",
      `${SHIFT_ENDS} Trip records remain available for safety and audit purposes.`,
      [
        { text: "Keep account", style: "cancel" },
        {
          text: "Deactivate",
          style: "destructive",
          onPress: () =>
            deactivate.mutate(
              { data: { password: deactivatePassword } },
              {
                onSuccess: async () => {
                  // Deactivated: the session is gone server-side, no SOS prompt.
                  await signOut({ sosConfirmed: true, taps: "delete" });
                },
                onError: (error: unknown) =>
                  Alert.alert("Could not deactivate", serverMessage(error, "Please try again.")),
              },
            ),
        },
      ],
    );
  };

  return (
    <View style={[styles.page, { backgroundColor: colors.background }]}>
      <ScreenHeader title="Account & security" onBack={() => router.back()} />
      <FormScrollView
        contentContainerStyle={{ padding: space.screenX, paddingBottom: insets.bottom + space.xxxl }}
      >
        <SectionTitle title="Personal information" style={styles.firstSection} />
        <Card style={styles.card}>
          <PremiumField icon="user" label="Full name" value={fullName} onChangeText={setFullName} autoComplete="name" />
          <PremiumField icon="phone" label="Phone number" value={phone} onChangeText={setPhone} placeholder="09XX XXX XXXX" keyboardType="phone-pad" />
          <Button title="Save profile" onPress={saveProfile} loading={updateProfile.isPending} />
        </Card>

        <SectionTitle title="Change password" />
        <Card style={styles.card}>
          <PremiumField icon="lock" label="Current password" value={currentPassword} onChangeText={setCurrentPassword} secure />
          <PremiumField icon="shield" label="New password" hint="At least 8 characters." value={newPassword} onChangeText={setNewPassword} secure />
          <Button title="Change password" onPress={savePassword} loading={changePassword.isPending} />
        </Card>

        <SectionTitle title="Delete account and personal data" />
        <Card style={styles.card}>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            Request permanent deletion on our secure website. Verify your account there and keep your private request reference to follow its progress. Active journeys or balances must be resolved first.
          </Text>
          <Button
            title="Request account deletion"
            variant="destructiveOutline"
            icon={<Feather name="external-link" size={18} color={colors.destructiveText} />}
            accessibilityHint="Opens the MOVE Apayao website"
            wrap
            onPress={() => openLegalDocument("delete-account").catch(() => Alert.alert("Could not open page", "Open https://moveapayao.com/delete-account in your browser."))}
          />
        </Card>

        <SectionTitle title="Deactivate account" />
        <Card style={styles.card}>
          <Text style={[styles.body, { color: colors.mutedForeground }]}>
            Deactivation blocks sign-in immediately. Contact operations if the account needs to be restored.
          </Text>
          <PremiumField icon="lock" label="Your password" value={deactivatePassword} onChangeText={setDeactivatePassword} secure />
          <Button title="Deactivate account" variant="destructive" onPress={confirmDeactivate} loading={deactivate.isPending} />
        </Card>
      </FormScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  firstSection: { marginTop: space.sm },
  card: { gap: space.md },
  body: { ...typography.bodySm },
});
