import React, { useEffect, useRef, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useRouter } from "expo-router";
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
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { FormField } from "@/components/ui/FormField";
import { Screen } from "@/components/ui/Screen";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { LoadingState } from "@/components/ui/StateView";
import { spacing } from "@/constants/theme";
import { useAuth } from "@/contexts/AuthContext";
import { openLegalDocument } from "@/lib/legal";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { ProfilePhotoEditor } from "@/components/ProfilePhotoEditor";

export default function AccountScreen() {
  const colors = useColors();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { signOut } = useAuth();
  const { data, isLoading } = useGetProfile();
  const updateProfile = useUpdateProfile();
  const changePassword = useChangePassword();
  const deactivate = useDeactivateAccount();
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [deactivatePassword, setDeactivatePassword] = useState("");
  const initialisedUser = useRef<string | null>(null);

  useEffect(() => {
    if (!data?.user || initialisedUser.current === data.user.id) return;
    initialisedUser.current = data.user.id;
    setFullName(data.user.fullName ?? "");
    setPhone(data.user.phone ?? "");
  }, [data?.user]);

  const saveProfile = () => {
    if (!fullName.trim())
      return Alert.alert("Name required", "Enter your full name.");
    updateProfile.mutate(
      { data: { fullName: fullName.trim(), phone: phone.trim() || undefined } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getGetProfileQueryKey() });
          Alert.alert("Profile updated", "Your account information was saved.");
        },
        onError: (error) =>
          Alert.alert("Could not save your profile", offlineAwareErrorMessage(error)),
      },
    );
  };

  const savePassword = () => {
    if (!currentPassword || newPassword.length < 8) {
      return Alert.alert(
        "Check passwords",
        "Enter your current password and a new password of at least 8 characters.",
      );
    }
    changePassword.mutate(
      { data: { currentPassword, newPassword } },
      {
        onSuccess: async () => {
          Alert.alert(
            "Password changed",
            "Sign in again using your new password.",
          );
          await signOut();
        },
        onError: (error) =>
          Alert.alert("Could not change your password", offlineAwareErrorMessage(error)),
      },
    );
  };

  const confirmDeactivate = () => {
    if (!deactivatePassword)
      return Alert.alert("Password required", "Enter your password first.");
    Alert.alert(
      "Deactivate account?",
      "You will be signed out and can't sign in. We keep the records of your rides, for safety.",
      [
        { text: "Keep account", style: "cancel" },
        {
          text: "Deactivate",
          style: "destructive",
          onPress: () =>
            deactivate.mutate(
              { data: { password: deactivatePassword } },
              {
                onSuccess: () => signOut(),
                onError: (error) =>
                  Alert.alert("Could not deactivate your account", offlineAwareErrorMessage(error)),
              },
            ),
        },
      ],
    );
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
    <Screen gap={spacing.md} scrollViewProps={{ keyboardShouldPersistTaps: "handled" }}>
      <ScreenHeader title="Account & security" onBack={() => router.back()} />
      <SectionHeader title="Personal information" />
      <Card style={styles.card}>
        <ProfilePhotoEditor
          name={data?.user.fullName ?? ""}
          avatarUrl={data?.user.avatarUrl}
        />
        {isLoading && (
          <LoadingState inline label="Loading your details…" style={styles.loading} />
        )}
        <FormField
          label="Full name"
          icon="user"
          value={fullName}
          onChangeText={setFullName}
          placeholder="Full name"
        />
        <FormField
          label="Phone number"
          icon="phone"
          value={phone}
          onChangeText={setPhone}
          placeholder="Phone number"
          keyboardType="phone-pad"
        />
        <Button
          title="Save profile"
          onPress={saveProfile}
          loading={updateProfile.isPending}
        />
      </Card>

      <SectionHeader title="Change password" style={styles.section} />
      <Card style={styles.card}>
        <FormField
          label="Current password"
          icon="lock"
          value={currentPassword}
          onChangeText={setCurrentPassword}
          placeholder="Current password"
          secure
        />
        <FormField
          label="New password"
          icon="shield"
          value={newPassword}
          onChangeText={setNewPassword}
          placeholder="New password"
          hint="At least 8 characters."
          secure
        />
        <Button
          title="Change password"
          onPress={savePassword}
          loading={changePassword.isPending}
        />
      </Card>

      <SectionHeader
        title="Close your account"
        subtitle="These actions affect your whole account."
        style={styles.section}
      />
      <Card tone="outlined" style={[styles.card, { borderColor: colors.destructive }]}>
        <View style={styles.dangerHead}>
          <Feather name="trash-2" size={20} color={colors.destructive} />
          <AppText variant="subtitle" tone="destructive" accessibilityRole="header" style={{ flex: 1 }}>
            Delete account and personal data
          </AppText>
        </View>
        <AppText variant="bodySm" tone="muted">
          You ask for this on our website. Verify your account there, and keep
          the reference number to see how far it is. Finish your rides and
          settle any balance first.
        </AppText>
        <Button
          title="Request account deletion"
          variant="destructiveOutline"
          onPress={() =>
            openLegalDocument("delete-account").catch(() =>
              Alert.alert(
                "Could not open page",
                "Open https://moveapayao.com/delete-account in your browser.",
              ),
            )
          }
        />
      </Card>
      <Card tone="outlined" style={[styles.card, { borderColor: colors.destructive }]}>
        <View style={styles.dangerHead}>
          <Feather name="user-x" size={20} color={colors.destructive} />
          <AppText variant="subtitle" tone="destructive" accessibilityRole="header" style={{ flex: 1 }}>
            Deactivate account
          </AppText>
        </View>
        <AppText variant="bodySm" tone="muted">
          After this you can't sign in. Contact support if you want your
          account back.
        </AppText>
        <FormField
          label="Confirm password"
          icon="lock"
          value={deactivatePassword}
          onChangeText={setDeactivatePassword}
          placeholder="Confirm password"
          secure
        />
        <Button
          title="Deactivate account"
          variant="destructive"
          onPress={confirmDeactivate}
          loading={deactivate.isPending}
        />
      </Card>
    </Screen>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: spacing.xs },
  card: { gap: spacing.md },
  loading: { paddingVertical: spacing.xs },
  dangerHead: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
});
