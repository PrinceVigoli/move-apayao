import React, { useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Platform,
  KeyboardAvoidingView,
  ScrollView,
  Pressable,
  type TextInput,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useColors } from "@/hooks/useColors";
import { Button } from "@/components/ui/Button";
import { PremiumField } from "@/components/PremiumField";
import { Notice } from "@/components/ui/Notice";
import { minTarget, space, typography } from "@/constants/theme";
import { BrandHero } from "@/components/BrandHero";
import { useAuth } from "@/contexts/AuthContext";
import { WrongAppGate } from "@/components/WrongAppGate";
import { SosNotSentCard } from "@/components/SosNotSentCard";
import { isWrongAppError } from "@/lib/wrong-app";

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
  const [wrongApp, setWrongApp] = useState(false);
  const handleLogin = async () => {
    if (inFlight.current) return;
    setError(null);
    setInfo(null);
    setWrongApp(false);
    if (!identifier.trim() || !password)
      return setError("Enter your email or phone number and password.");
    inFlight.current = true;
    setLoading(true);
    try {
      await signInWithPassword(identifier.trim(), password);
    } catch (err: any) {
      if (isWrongAppError(err)) setWrongApp(true);
      else setError(err?.message ?? "Could not sign in.");
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  };
  /** What was wrong before is not about what is typed now. */
  const typed = (set: (value: string) => void) => (value: string) => {
    set(value);
    setError(null);
    setWrongApp(false);
  };
  const handleReset = async () => {
    if (!identifier.includes("@"))
      return setError("Enter your email above to reset your password.");
    setError(null);
    try {
      setInfo(await sendPasswordReset(identifier.trim()));
    } catch (err: any) {
      setError(err?.message ?? "Could not request a reset link.");
    }
  };
  return (
    <KeyboardAvoidingView
      style={[styles.page, { backgroundColor: colors.background }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View
        pointerEvents="none"
        style={[styles.glow, { backgroundColor: colors.primary + "18" }]}
      />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 28 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <SosNotSentCard />
        <BrandHero />
        <View style={styles.heading}>
          {/* BrandHero above already shows the app name; this is the form title. */}
          <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
            Sign in
          </Text>
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
            Sign in to your approved driver account.
          </Text>
        </View>
        <View style={styles.form}>
          <PremiumField
            icon="user"
            label="Email or phone"
            value={identifier}
            onChangeText={typed(setIdentifier)}
            autoCapitalize="none"
            autoComplete="username"
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => passwordField.current?.focus()}
          />
          <PremiumField
            ref={passwordField}
            icon="lock"
            label="Password"
            value={password}
            onChangeText={typed(setPassword)}
            secure
            autoComplete="password"
            returnKeyType="go"
            onSubmitEditing={handleLogin}
          />
        </View>
        {wrongApp && <WrongAppGate inline />}
        {error && (
          <Notice tone="error" style={styles.notice}>
            {error}
          </Notice>
        )}
        {info && (
          <Notice tone="success" announce style={styles.notice}>
            {info}
          </Notice>
        )}
        <Button
          title="Sign in"
          size="lg"
          loading={loading}
          onPress={handleLogin}
          style={styles.primaryButton}
        />
        <Pressable
          onPress={handleReset}
          accessibilityRole="button"
          accessibilityHint="Sends a reset link to the email above"
          style={({ pressed }) => [styles.linkButton, pressed && { opacity: 0.7 }]}
        >
          <Text style={[styles.link, { color: colors.accent }]}>
            Forgot password?
          </Text>
        </Pressable>
        <View style={styles.divider} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <View style={[styles.rule, { backgroundColor: colors.border }]} />
          <Text style={[styles.or, { color: colors.mutedForeground }]}>or</Text>
          <View style={[styles.rule, { backgroundColor: colors.border }]} />
        </View>
        <View style={styles.footer}>
          <Text style={[styles.footerText, { color: colors.mutedForeground }]}>
            New to driving with us?
          </Text>
          <Button
            title="Apply to become a driver"
            variant="outline"
            onPress={() => router.push("/(auth)/signup")}
            wrap
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1 },
  glow: {
    position: "absolute",
    width: 360,
    height: 360,
    borderRadius: 180,
    top: -190,
    alignSelf: "center",
  },
  content: { flexGrow: 1, paddingHorizontal: space.xxl },
  heading: { alignItems: "center", marginBottom: space.xxl },
  title: { ...typography.title, fontSize: 28, lineHeight: 34 },
  subtitle: { ...typography.bodySm, marginTop: 6, textAlign: "center" },
  form: { gap: space.lg },
  notice: { marginTop: space.md },
  primaryButton: { marginTop: space.xl },
  linkButton: {
    alignSelf: "center",
    minHeight: minTarget,
    paddingHorizontal: space.lg,
    justifyContent: "center",
    marginTop: space.xs,
  },
  link: { ...typography.label, fontSize: 15 },
  divider: { flexDirection: "row", alignItems: "center", gap: space.md, marginTop: space.sm },
  rule: { flex: 1, height: 1 },
  or: { ...typography.overline },
  footer: { gap: space.sm, marginTop: space.xl, alignItems: "stretch" },
  footerText: { ...typography.bodySm, textAlign: "center" },
});
