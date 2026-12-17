import React from "react";
import { useLocalSearchParams } from "expo-router";
import { ReceiptScreen } from "@/components/ReceiptScreen";

export default function ReservationReceiptRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ReceiptScreen kind="reservation" id={Number(id)} />;
}
