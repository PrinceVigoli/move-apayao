import React, { useRef, useState } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  type TextInput,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { TapOnce } from "@/components/ui/TapOnce";
import { MIN_TARGET, radius, spacing } from "@/constants/theme";
import { BrandHero } from "@/components/BrandHero";
import { useAuth } from "@/contexts/AuthContext";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";

export default function LoginScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const router = useRouter();
  const { signInWithPassword, sendPasswordReset } = useAuth();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const passwordField = useRef<TextInput>(null);
  // Single flight (rule 7): the keyboard's Go and the button together sign in once.
  const inFlight = useRef(false);

  const handleLogin = async () => {
    if (inFlight.current) return;
    setError(null);
    setInfo(null);
    if (!identifier.trim() || !password)
      return setError("Enter your email or phone number and password.");
    inFlight.current = true;
    setLoading(true);
    try {
      await signInWithPassword(identifier.trim(), password);
    } catch (err) {
      setError(offlineAwareErrorMessage(err, "Could not sign in. Please try again."));
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  };

  /** What was wrong before is not about what is typed now. */
  const typed = (set: (value: string) => void) => (value: string) => {
    set(value);
    setError(null);
  };

  const handleReset = async () => {
    if (!identifier.includes("@"))
      return setError("Enter your email above to reset your password.");
    setError(null);
    setInfo(null);
    try {
      setInfo(await sendPasswordReset(identifier.trim()));
    } catch (err) {
      setError(offlineAwareErrorMessage(err, "Could not request a reset link."));
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.page, { backgroundColor: colors.background, paddingTop: insets.top }]}
      behavior="padding"
    >
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: spacing.xs, paddingBottom: insets.bottom + spacing.xl },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <BrandHero />
        <View style={styles.heading}>
          <AppText variant="title" center accessibilityRole="header">
            Welcome back
          </AppText>
          <AppText variant="body" tone="muted" center>
            Sign in to continue your journey.
          </AppText>
        </View>
        <View style={styles.form}>
          <FormField
            label="Email or phone"
            icon="user"
            value={identifier}
            onChangeText={typed(setIdentifier)}
            placeholder="Email or phone"
            autoCapitalize="none"
            autoComplete="username"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => passwordField.current?.focus()}
          />
          <FormField
            ref={passwordField}
            label="Password"
            icon="lock"
            value={password}
            onChangeText={typed(setPassword)}
            placeholder="Password"
            secure
            autoComplete="password"
            returnKeyType="go"
            onSubmitEditing={handleLogin}
          />
        </View>
        <TapOnce
          onPress={handleReset}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.linkButton,
            pressed && { backgroundColor: colors.secondary },
          ]}
        >
          <AppText variant="label" tone="primary">
            Forgot password?
          </AppText>
        </TapOnce>
        {error && (
          <InlineNotice tone="error" style={styles.notice}>
            {error}
          </InlineNotice>
        )}
        {info && (
          <InlineNotice tone="success" style={styles.notice}>
            {info}
          </InlineNotice>
        )}
        <Button
          title="Sign in"
          size="lg"
          loading={loading}
          onPress={handleLogin}
          style={styles.primaryButton}
        />
        <View style={styles.footer}>
          <AppText variant="bodySm" tone="muted" center>
            Don&apos;t have an account?
          </AppText>
          <Button
            title="Create your account"
            variant="outline"
            onPress={() => router.push("/(auth)/signup")}
          />
        </View>
        <View style={[styles.trust, { borderColor: colors.border }]}>
          {TRUST.map((item) => (
            <View key={item.label} style={styles.trustItem}>
              <Feather name={item.icon} size={16} color={colors.primaryStrong} />
              <AppText variant="caption" tone="muted" center>
                {item.label}
              </AppText>
            </View>
          ))}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const TRUST = [
  { icon: "map-pin", label: "Local & trusted" },
  { icon: "wind", label: "Zero emission" },
  { icon: "shield", label: "Safe & secure" },
] as const;

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: spacing.xl },
  heading: { gap: spacing.xxs, marginBottom: spacing.xl },
  form: { gap: spacing.md },
  notice: { marginTop: spacing.xs },
  primaryButton: { marginTop: spacing.md },
  linkButton: {
    alignSelf: "flex-end",
    minHeight: MIN_TARGET,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    marginRight: -spacing.sm,
    borderRadius: radius.md,
  },
  footer: { gap: spacing.xs, marginTop: spacing.xl },
  trust: {
    borderTopWidth: 1,
    marginTop: "auto",
    paddingTop: spacing.lg,
    flexDirection: "row",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  trustItem: { flex: 1, alignItems: "center", gap: spacing.xxs },
});
