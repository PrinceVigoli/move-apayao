import React, { useRef, useState } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { AppText } from "@/components/ui/AppText";
import { Button } from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { IconButton } from "@/components/ui/IconButton";
import { InlineNotice } from "@/components/ui/InlineNotice";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { radius, spacing } from "@/constants/theme";
import { BrandHero } from "@/components/BrandHero";
import { useAuth } from "@/contexts/AuthContext";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal";
import {
  CONSENT_INCOMPLETE_MESSAGE,
  ConsentBlock,
  NO_CONSENT,
  consentComplete,
  errorAfterTicks,
} from "@/components/ConsentBlock";

export default function SignupScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const router = useRouter();
  const { signUpWithPassword } = useAuth();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [consent, setConsent] = useState(NO_CONSENT);
  const page = useRef<ScrollView>(null);
  // Each press makes its own message, also when the words stay the same.
  const [press, setPress] = useState(0);
  const shownFor = useRef(0);
  // Single flight (rule 7): set synchronously, so a double tap sends once.
  const inFlight = useRef(false);
  const submit = async () => {
    if (inFlight.current) return;
    setPress((n) => n + 1);
    setError(null);
    if (!fullName.trim() || !email.trim() || password.length < 8)
      return setError(
        "Enter your name, a valid email, and a password of at least 8 characters.",
      );
    if (!consentComplete(consent, true))
      return setError(CONSENT_INCOMPLETE_MESSAGE);
    inFlight.current = true;
    setLoading(true);
    try {
      await signUpWithPassword({
        fullName: fullName.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
        password,
        acceptedTerms: true,
        termsVersion: TERMS_VERSION,
        acceptedPrivacy: true,
        privacyVersion: PRIVACY_VERSION,
        ageConfirmed: true,
      });
    } catch (err) {
      setError(offlineAwareErrorMessage(err, "Could not create your account."));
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
  const benefits = [
    ["clock", "Quick bookings"],
    ["shield", "Safe & reliable"],
    ["heart", "Support local"],
  ] as const;
  return (
    <KeyboardAvoidingView
      style={[styles.page, { backgroundColor: colors.background, paddingTop: insets.top }]}
      behavior="padding"
    >
      <ScrollView
        ref={page}
        contentContainerStyle={[
          styles.content,
          { paddingTop: spacing.xs, paddingBottom: insets.bottom + spacing.xl },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <IconButton
          icon="arrow-left"
          onPress={() => router.back()}
          accessibilityLabel="Back"
          variant="tinted"
          iconSize={22}
          style={styles.back}
        />
        <BrandHero compact />
        <View style={styles.heading}>
          <AppText variant="title" center accessibilityRole="header">
            Let&apos;s get you started
          </AppText>
          <AppText variant="body" tone="muted" center>
            Create an account and book your next ride.
          </AppText>
        </View>
        <View
          style={[
            styles.benefits,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          {benefits.map(([icon, label]) => (
            <View key={label} style={styles.benefit}>
              <View
                style={[
                  styles.benefitIcon,
                  { backgroundColor: colors.secondary },
                ]}
              >
                <Feather name={icon} size={18} color={colors.primaryStrong} />
              </View>
              <AppText variant="caption" tone="primary" center>
                {label}
              </AppText>
            </View>
          ))}
        </View>
        <SectionHeader title="Your details" size="label" style={styles.section} />
        <View style={styles.form}>
          <FormField
            label="Full name"
            icon="user"
            value={fullName}
            onChangeText={typed(setFullName)}
            placeholder="Full name"
            autoComplete="name"
          />
          <FormField
            label="Email"
            icon="mail"
            value={email}
            onChangeText={typed(setEmail)}
            placeholder="Email"
            autoCapitalize="none"
            keyboardType="email-address"
            autoComplete="email"
          />
          <FormField
            label="Phone (optional)"
            icon="phone"
            value={phone}
            onChangeText={typed(setPhone)}
            placeholder="Phone (optional)"
            keyboardType="phone-pad"
            autoComplete="tel"
          />
          <FormField
            label="Password"
            icon="lock"
            value={password}
            onChangeText={typed(setPassword)}
            placeholder="Password"
            secure
            autoComplete="password-new"
            hint="Use 8 or more characters. You can sign in with email or phone."
          />
        </View>
        <SectionHeader title="Agreements" size="label" style={styles.section} />
        <ConsentBlock
          value={consent}
          onChange={(next) => {
            setConsent(next);
            setError((old) => errorAfterTicks(old, next, true));
          }}
          showAge
        />
        {error && (
          // Not to the page's end: over an open keyboard "Sign in" would take the message's place on a small phone.
          <View
            key={press}
            style={styles.notice}
            onLayout={(e) => {
              // Once: with large text it moves a little with every field that is tapped or left.
              if (shownFor.current === press) return;
              shownFor.current = press;
              page.current?.scrollTo({ y: e.nativeEvent.layout.y - spacing.md, animated: true });
            }}
          >
            <InlineNotice tone="error">{error}</InlineNotice>
          </View>
        )}
        <Button
          title="Create account"
          size="lg"
          loading={loading}
          disabled={loading}
          onPress={submit}
          style={{ marginTop: spacing.lg }}
        />
        <View style={styles.footer}>
          <AppText variant="bodySm" tone="muted" center>
            Already have an account?
          </AppText>
          <Button
            title="Sign in"
            variant="outline"
            onPress={() => router.replace("/(auth)/login")}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: spacing.xl },
  back: { marginLeft: -spacing.xxs },
  heading: { gap: spacing.xxs, marginBottom: spacing.lg },
  benefits: {
    flexDirection: "row",
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.sm,
    gap: spacing.xs,
  },
  benefit: { flex: 1, alignItems: "center", gap: 6 },
  benefitIcon: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  section: { marginTop: spacing.xl, marginBottom: spacing.sm },
  form: { gap: spacing.md },
  notice: { marginTop: spacing.md },
  footer: { gap: spacing.xs, marginTop: spacing.xl },
});
