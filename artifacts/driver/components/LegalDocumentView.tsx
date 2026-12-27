import React, { useMemo } from "react";
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { InlineNode, LegalDocumentKey } from "@workspace/legal-content";
import { useColors } from "@/hooks/useColors";
import { ScreenHeader } from "@/components/ui/ScreenHeader";
import { font, minTarget, radius, space, typography } from "@/constants/theme";
import { openLegalDocument } from "@/lib/legal";
import {
  buildLegalViewByKey,
  formatLegalVersion,
  resolveLegalLink,
  type LegalContact,
} from "@/lib/legal-view";

/**
 * A bundled Terms or Privacy document with its own back header. Works offline:
 * the text ships in the app. Used by the legal/[doc] route and, inline, by the
 * re-consent gate (a native modal that no route can open above), where
 * `onClose` only closes the reader and never the gate.
 */
export function LegalDocumentView({
  doc,
  onClose,
  onOpenDocument,
}: {
  doc: LegalDocumentKey;
  onClose: () => void;
  /** Opens the other document, from a link inside the text. */
  onOpenDocument: (doc: LegalDocumentKey) => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const view = useMemo(() => buildLegalViewByKey(doc), [doc]);
  const linkStyle = { color: colors.primaryText, fontFamily: font.semibold } as const;

  const openLink = (target: string) => {
    const action = resolveLegalLink(target);
    if (action.kind === "document") onOpenDocument(action.doc);
    else if (action.kind === "website") {
      openLegalDocument(action.page).catch(() => Alert.alert("Could not open page", "Check your connection and try again."));
    } else if (action.kind === "external") {
      Linking.openURL(action.url).catch(() => Alert.alert("Could not open page", "Check your connection and try again."));
    }
  };

  const runs = (nodes: InlineNode[]) =>
    nodes.map((node, i) => {
      if (node.type === "bold") return <Text key={i} style={styles.bold}>{node.text}</Text>;
      if (node.type === "link") {
        return (
          <Text key={i} style={linkStyle} accessibilityRole="link" onPress={() => openLink(node.target)}>
            {node.text}
          </Text>
        );
      }
      return <Text key={i}>{node.text}</Text>;
    });

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScreenHeader
        title={view.title}
        onBack={onClose}
        style={[styles.header, { borderBottomColor: colors.border }]}
      />
      <ScrollView contentContainerStyle={{ padding: space.xl, paddingBottom: insets.bottom + 40 }}>
        <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header">
          {view.title}
        </Text>
        <Text style={[styles.version, { color: colors.mutedForeground }]}>
          {formatLegalVersion(view.version)}
        </Text>
        <Text style={[styles.lead, { color: colors.foreground }]}>{runs(view.lead)}</Text>
        {view.sections.map((section) => (
          <View key={section.id} style={styles.section}>
            <Text style={[styles.heading, { color: colors.foreground }]} accessibilityRole="header">
              {section.heading}
            </Text>
            {section.blocks.map((block, i) =>
              block.kind === "p" ? (
                <Text key={i} style={[styles.body, { color: colors.foreground }]}>
                  {runs(block.runs)}
                </Text>
              ) : (
                <View key={i} style={styles.list}>
                  {block.items.map((item, j) => (
                    <View key={j} style={styles.bulletRow}>
                      <Text style={[styles.bullet, { color: colors.primaryText }]}>{"•"}</Text>
                      <Text style={[styles.body, styles.bulletText, { color: colors.foreground }]}>
                        {runs(item)}
                      </Text>
                    </View>
                  ))}
                </View>
              ),
            )}
            {section.contact && <ContactBlock contact={section.contact} />}
          </View>
        ))}
        <Pressable
          onPress={() =>
            openLegalDocument(doc).catch(() =>
              Alert.alert("Could not open page", `Open the ${view.title} on the MOVE Apayao website.`),
            )
          }
          accessibilityRole="link"
          accessibilityLabel="View on website"
          style={({ pressed }) => [
            styles.website,
            { borderColor: colors.borderStrong, backgroundColor: pressed ? colors.muted : "transparent" },
          ]}
        >
          <Feather name="external-link" size={18} color={colors.primaryText} />
          <Text style={[styles.websiteText, { color: colors.primaryText }]}>View on website</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

function ContactBlock({ contact }: { contact: LegalContact }) {
  const colors = useColors();
  return (
    <View style={[styles.contact, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={[styles.contactTitle, { color: colors.foreground }]}>{contact.title}</Text>
      <Text style={[styles.contactLine, { color: colors.mutedForeground }]}>{contact.operator}</Text>
      <Pressable
        onPress={() =>
          Linking.openURL(`mailto:${contact.email}?subject=${encodeURIComponent(contact.subject)}`).catch(() =>
            Alert.alert("Could not open email", contact.email),
          )
        }
        accessibilityRole="link"
        accessibilityLabel={`Email ${contact.email}`}
        style={styles.emailLink}
      >
        <Text style={[styles.contactLine, { color: colors.primaryText, fontFamily: font.semibold }]}>
          {contact.email}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { borderBottomWidth: 1 },
  title: { ...typography.title },
  version: { ...typography.caption, fontSize: 12, marginTop: space.xs },
  lead: { ...typography.body, fontSize: 15, lineHeight: 23, marginTop: 14 },
  section: { marginTop: space.xxl, gap: space.sm },
  heading: { ...typography.h3, fontFamily: font.bold },
  body: { ...typography.body, fontSize: 15, lineHeight: 23 },
  bold: { fontFamily: font.bold },
  list: { gap: 6 },
  bulletRow: { flexDirection: "row", gap: space.sm, paddingRight: space.xs },
  bullet: { fontSize: 15, lineHeight: 23 },
  bulletText: { flex: 1 },
  contact: { borderWidth: 1, borderRadius: radius.md, padding: 14, gap: space.xs, marginTop: space.xs },
  contactTitle: { ...typography.label, fontFamily: font.bold },
  contactLine: { ...typography.bodySm },
  emailLink: { minHeight: minTarget, justifyContent: "center" },
  website: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    alignSelf: "flex-start",
    borderWidth: 1.5,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    minHeight: minTarget,
    marginTop: 28,
  },
  websiteText: { ...typography.label },
});
