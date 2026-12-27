import React from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import FixedLoopBookingScreen from "@/components/FixedLoopBookingScreen";
import { ejeepStart } from "@/lib/ejeep-booking";

/** The e-jeep: its timetable and seats, or "Pick me up here" from Home. */
export default function EjeepScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  return <FixedLoopBookingScreen start={ejeepStart(params)} onBack={() => router.back()} />;
}
