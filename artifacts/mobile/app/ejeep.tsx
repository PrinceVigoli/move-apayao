import React from "react";
import { useRouter } from "expo-router";
import FixedLoopBookingScreen from "@/components/FixedLoopBookingScreen";

/** The E-jeep card's screen: the loop timetable and seat reservation. */
export default function EjeepScreen() {
  const router = useRouter();
  return <FixedLoopBookingScreen onBack={() => router.back()} />;
}
