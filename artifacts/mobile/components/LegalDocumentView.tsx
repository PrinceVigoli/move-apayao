import React, { useMemo } from "react";
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { InlineNode, LegalDocumentKey } from "@workspace/legal-content";
import { useColors } from "@/hooks/useColors";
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
  const linkStyle = { color: colors.primaryStrong, fontFamily: "Inter_600SemiBold" } as const;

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
      <View style={[styles.header, { paddingTop: insets.top + 10, borderBottomColor: colors.border }]}>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={12}
          style={styles.back}
        >
          <Feather name="arrow-left" size={22} color={colors.foreground} />
        </Pressable>
        <Text style={[styles.headerTitle, { color: colors.foreground }]} numberOfLines={1}>
          {view.title}
        </Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 40 }}>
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
                      <Text style={[styles.bullet, { color: colors.primary }]}>{"•"}</Text>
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
          style={[styles.website, { borderColor: colors.border }]}
        >
          <Feather name="external-link" size={16} color={colors.primaryStrong} />
          <Text style={[styles.websiteText, { color: colors.primaryStrong }]}>View on website</Text>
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
      >
        <Text style={[styles.contactLine, { color: colors.primaryStrong, fontFamily: "Inter_600SemiBold" }]}>
          {contact.email}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingBottom: 12, borderBottomWidth: 1 },
  back: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, fontSize: 16, fontFamily: "Inter_600SemiBold" },
  title: { fontSize: 24, fontFamily: "Inter_700Bold" },
  version: { fontSize: 12, fontFamily: "Inter_500Medium", marginTop: 4 },
  lead: { fontSize: 14, lineHeight: 21, fontFamily: "Inter_400Regular", marginTop: 14 },
  section: { marginTop: 22, gap: 8 },
  heading: { fontSize: 16, fontFamily: "Inter_700Bold" },
  body: { fontSize: 14, lineHeight: 21, fontFamily: "Inter_400Regular" },
  bold: { fontFamily: "Inter_700Bold" },
  list: { gap: 6 },
  bulletRow: { flexDirection: "row", gap: 8, paddingRight: 4 },
  bullet: { fontSize: 14, lineHeight: 21 },
  bulletText: { flex: 1 },
  contact: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 4, marginTop: 4 },
  contactTitle: { fontSize: 13, fontFamily: "Inter_700Bold" },
  contactLine: { fontSize: 13, lineHeight: 19, fontFamily: "Inter_400Regular" },
  website: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start", borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, marginTop: 28 },
  websiteText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
});
