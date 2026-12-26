import React, { useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";
import { useShowEnd } from "@/hooks/useShowEnd";
import { Button } from "@/components/ui/Button";
import { FormScrollView } from "@/components/ui/FormScrollView";
import { PremiumField } from "@/components/PremiumField";
import { Notice } from "@/components/ui/Notice";
import { ChoiceChip, ChoiceGroup } from "@/components/ui/ChoiceChip";
import { font, minTarget, radius, space, typography, withAlpha } from "@/constants/theme";
import { BrandHero } from "@/components/BrandHero";
import { SosNotSentCard } from "@/components/SosNotSentCard";
import { useAuth } from "@/contexts/AuthContext";
import { PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal";
import {
  CONSENT_INCOMPLETE_MESSAGE,
  ConsentBlock,
  NO_CONSENT,
  consentComplete,
  errorAfterTicks,
} from "@/components/ConsentBlock";
import { APP_VARIANT } from "@/lib/app-variant";
import type { Municipality } from "@workspace/api-client-react";
import { MUNICIPALITY_OPTIONS, MunicipalityPicker } from "@/components/MunicipalityPicker";
import { MUNICIPALITY_REQUIRED_MESSAGE, isMunicipalityChoice } from "@/lib/municipality";
import { signupVehiclesFor } from "@/lib/signup-vehicles";
import { vehicleIconName } from "@/lib/vehicle-icon";

const VEHICLES = signupVehiclesFor(APP_VARIANT);

export default function DriverSignupScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const router = useRouter();
  const { signUpWithPassword } = useAuth();
  const [step, setStep] = useState<1 | 2>(1);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [vehicleType, setVehicleType] = useState(VEHICLES[0].value);
  const [plateNumber, setPlateNumber] = useState("");
  const [vehicleColor, setVehicleColor] = useState("");
  const [licenseNumber, setLicenseNumber] = useState("");
  // Required, no default: the driver must pick their own town (Part 14).
  const [municipality, setMunicipality] = useState<Municipality | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [consent, setConsent] = useState(NO_CONSENT);
  // The message appears above the last button, on both steps.
  const end = useShowEnd(!!error);
  // Single flight (rule 7): set synchronously, so a double tap sends once.
  const inFlight = useRef(false);
  const next = () => {
    setError(null);
    if (!fullName.trim() || !email.trim() || password.length < 8)
      return setError(
        "Enter your name, email, and a password of at least 8 characters.",
      );
    setStep(2);
  };
  const submit = async () => {
    if (inFlight.current) return;
    setError(null);
    if (!plateNumber.trim() || !licenseNumber.trim())
      return setError("Plate number and license number are required.");
    if (!isMunicipalityChoice(municipality, MUNICIPALITY_OPTIONS))
      return setError(MUNICIPALITY_REQUIRED_MESSAGE);
    if (!consentComplete(consent, false))
      return setError(CONSENT_INCOMPLETE_MESSAGE);
    inFlight.current = true;
    setLoading(true);
    try {
      await signUpWithPassword({
        fullName: fullName.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
        password,
        vehicleType,
        plateNumber: plateNumber.trim(),
        vehicleColor: vehicleColor.trim() || undefined,
        licenseNumber: licenseNumber.trim(),
        municipality,
        acceptedTerms: true,
        termsVersion: TERMS_VERSION,
        acceptedPrivacy: true,
        privacyVersion: PRIVACY_VERSION,
      });
      setInfo("Application pending");
    } catch (err: any) {
      setError(err?.message ?? "Could not submit your application.");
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
  return (
    <View style={[styles.page, { backgroundColor: colors.background, paddingTop: insets.top }]}>
      <FormScrollView
        {...end}
        contentContainerStyle={[
          styles.content,
          { paddingTop: 18, paddingBottom: insets.bottom + 30 },
        ]}
      >
        <SosNotSentCard />
        <View style={styles.top}>
          <Pressable
            onPress={() => {
              if (step === 1) return router.back();
              setError(null);
              setStep(1);
            }}
            accessibilityRole="button"
            accessibilityLabel={step === 2 ? "Back to step 1" : "Back"}
            style={({ pressed }) => [
              styles.back,
              { backgroundColor: pressed ? colors.muted : colors.card, borderColor: colors.border },
            ]}
          >
            <Feather name="arrow-left" size={22} color={colors.foreground} />
          </Pressable>
          <BrandHero compact />
          <View style={{ width: minTarget }} />
        </View>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
          Driver application
        </Text>
        <Text style={[styles.stepText, { color: colors.primaryStrong }]}>
          Step {step} of 2
        </Text>
        <View
          style={styles.progress}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <View
            style={[styles.progressLine, { backgroundColor: colors.border }]}
          />
          <View
            style={[
              styles.progressFill,
              {
                backgroundColor: colors.accent,
                width: step === 1 ? "50%" : "100%",
              },
            ]}
          />
          <View
            style={[
              styles.stepDot,
              styles.dotOne,
              { backgroundColor: colors.accent },
            ]}
          >
            <Text maxFontSizeMultiplier={1.2} style={[styles.dotText, { color: colors.accentForeground }]}>1</Text>
          </View>
          <View
            style={[
              styles.stepDot,
              styles.dotTwo,
              {
                backgroundColor: step === 2 ? colors.accent : colors.card,
                borderColor: colors.accent,
              },
            ]}
          >
            <Text
              maxFontSizeMultiplier={1.2}
              style={[
                styles.dotText,
                { color: step === 1 ? colors.accent : colors.accentForeground },
              ]}
            >
              2
            </Text>
          </View>
        </View>
        {info ? (
          <View
            style={[styles.successCard, { borderColor: colors.warning, backgroundColor: colors.card }]}
            collapsable={false}
            accessibilityLiveRegion="polite"
          >
            <View
              style={[
                styles.pendingIcon,
                { backgroundColor: withAlpha(colors.warning, 0.14) },
              ]}
            >
              <Feather name="clock" size={28} color={colors.warning} />
            </View>
            <Text accessibilityRole="header" style={[styles.successTitle, { color: colors.foreground }]}>
              Application pending
            </Text>
            <Text
              style={[styles.successText, { color: colors.mutedForeground }]}
            >
              We&apos;ll notify you after an administrator verifies your license
              and vehicle.
            </Text>
            <Button
              title="Back to sign in"
              onPress={() => router.replace("/(auth)/login")}
              style={{ marginTop: space.xl, alignSelf: "stretch" }}
            />
          </View>
        ) : step === 1 ? (
          <>
            <Text
              accessibilityRole="header"
              style={[styles.sectionLabel, { color: colors.mutedForeground }]}
            >
              Personal information
            </Text>
            <View style={styles.form}>
              <PremiumField
                icon="user"
                label="Full name"
                value={fullName}
                onChangeText={typed(setFullName)}
                placeholder="e.g. Juan Dela Cruz"
              />
              <PremiumField
                icon="mail"
                label="Email"
                value={email}
                onChangeText={typed(setEmail)}
                placeholder="name@example.com"
                autoCapitalize="none"
                keyboardType="email-address"
              />
              <PremiumField
                icon="phone"
                label="Phone (optional)"
                value={phone}
                onChangeText={typed(setPhone)}
                placeholder="09XX XXX XXXX"
                keyboardType="phone-pad"
              />
              <PremiumField
                icon="lock"
                label="Password"
                hint="At least 8 characters."
                value={password}
                onChangeText={typed(setPassword)}
                secure
              />
            </View>
            {error && (
              <Notice tone="error" style={styles.error}>
                {error}
              </Notice>
            )}
            <Button
              title="Continue"
              size="lg"
              onPress={next}
              style={{ marginTop: space.xl }}
            />
          </>
        ) : (
          <>
            <Text
              accessibilityRole="header"
              style={[styles.sectionLabel, { color: colors.mutedForeground }]}
            >
              Vehicle information
            </Text>
            <ChoiceGroup label="Vehicle type" direction="column" style={styles.vehicles}>
              {VEHICLES.map((vehicle) => (
                <ChoiceChip
                  key={vehicle.value}
                  variant="card"
                  icon={{ mci: vehicleIconName({ vehicleType: vehicle.value }) }}
                  label={vehicle.label}
                  description={`${vehicle.seats} seats`}
                  selected={vehicleType === vehicle.value}
                  onPress={() => setVehicleType(vehicle.value)}
                />
              ))}
            </ChoiceGroup>
            <View style={styles.form}>
              <PremiumField
                icon="credit-card"
                label="Plate number"
                value={plateNumber}
                onChangeText={typed(setPlateNumber)}
                placeholder="e.g. ABC 1234"
                autoCapitalize="characters"
              />
              <PremiumField
                icon="file-text"
                label="License number"
                value={licenseNumber}
                onChangeText={typed(setLicenseNumber)}
                autoCapitalize="characters"
              />
              <PremiumField
                icon="droplet"
                label="Vehicle color (optional)"
                value={vehicleColor}
                onChangeText={typed(setVehicleColor)}
                placeholder="e.g. White"
              />
            </View>
            <View style={{ marginTop: space.xl }}>
              <MunicipalityPicker
                value={municipality}
                onChange={(town) => {
                  setMunicipality(town);
                  setError(null);
                }}
                disabled={loading}
              />
            </View>
            <Notice
              tone="info"
              icon="shield"
              title="Verification & review"
              announce={false}
              style={styles.review}
            >
              Your application will be reviewed to keep every journey safe and
              trusted.
            </Notice>
            <ConsentBlock
              value={consent}
              onChange={(next) => {
                setConsent(next);
                setError((old) => errorAfterTicks(old, next, false));
              }}
            />
            {error && (
              <Notice tone="error" style={styles.error}>
                {error}
              </Notice>
            )}
            <Button
              title="Submit application"
              size="lg"
              loading={loading}
              disabled={loading}
              onPress={submit}
              style={{ marginTop: space.xl }}
            />
          </>
        )}
      </FormScrollView>
    </View>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: space.xxl },
  top: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: space.sm,
  },
  back: {
    width: minTarget,
    height: minTarget,
    borderRadius: minTarget / 2,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...typography.title, fontSize: 27, lineHeight: 33, textAlign: "center" },
  stepText: { ...typography.label, textAlign: "center", marginTop: 6 },
  progress: {
    height: 58,
    marginHorizontal: 28,
    marginTop: space.md,
    justifyContent: "center",
  },
  progressLine: { height: 2 },
  progressFill: { position: "absolute", left: 0, height: 3 },
  stepDot: {
    position: "absolute",
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
  },
  dotOne: { left: -1 },
  dotTwo: { right: -1 },
  dotText: { fontFamily: font.bold, fontSize: 14 },
  sectionLabel: { ...typography.overline, marginBottom: space.md, marginTop: space.sm },
  form: { gap: space.lg },
  vehicles: { marginBottom: space.lg },
  review: { marginTop: space.lg },
  error: { marginTop: space.lg },
  successCard: {
    borderWidth: 1,
    borderRadius: radius.xl,
    padding: space.xxl,
    alignItems: "center",
    marginTop: 28,
  },
  pendingIcon: {
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: "center",
    justifyContent: "center",
  },
  successTitle: { ...typography.h2, fontSize: 22, lineHeight: 28, marginTop: space.lg },
  successText: { ...typography.bodySm, fontSize: 15, lineHeight: 22, textAlign: "center", marginTop: space.sm },
});
