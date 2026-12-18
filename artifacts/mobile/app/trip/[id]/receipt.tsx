import React from "react";
import { useLocalSearchParams } from "expo-router";
import { ReceiptScreen } from "@/components/ReceiptScreen";

export default function TripReceiptRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ReceiptScreen kind="trip" id={Number(id)} />;
}
