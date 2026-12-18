import React from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { LegalDocumentView } from "@/components/LegalDocumentView";
import { parseLegalDocParam } from "@/lib/legal-view";

/** Terms or Privacy Notice from the bundled text. Works offline and signed out. */
export default function LegalDocumentScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ doc?: string | string[] }>();
  const doc = parseLegalDocParam(params.doc) ?? "terms";
  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));
  return (
    <LegalDocumentView
      doc={doc}
      onClose={close}
      onOpenDocument={(next) => router.replace({ pathname: "/legal/[doc]", params: { doc: next } })}
    />
  );
}
