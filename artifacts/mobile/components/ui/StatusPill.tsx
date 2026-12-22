import React from "react";
import { Badge } from "@/components/ui/Badge";
import { statusLabel, statusTone } from "@/lib/status-labels";
import type { StatusTone } from "@/constants/colors";

const VARIANT: Record<StatusTone, React.ComponentProps<typeof Badge>["variant"]> = {
  brand: "default",
  success: "success",
  warning: "warning",
  destructive: "destructive",
  info: "info",
  neutral: "secondary",
};

export interface StatusPillProps {
  /** Raw API enum, e.g. "in_progress", "no_show", "confirmed", "passenger". */
  status: string | null | undefined;
  /** Override the label (e.g. the vehicle card's "Ready for service"). */
  label?: string;
  /** Override the tone picked from the status. */
  tone?: StatusTone;
  icon?: React.ReactNode;
}

/**
 * Badge for an API status/role enum: readable sentence-case label ("In
 * progress", "No show") and a tone that matches its meaning. The enum value
 * itself is never changed. Renders nothing when there is no status/label.
 */
export function StatusPill({ status, label, tone, icon }: StatusPillProps) {
  const text = label ?? statusLabel(status);
  if (!text) return null;
  return (
    <Badge
      label={text}
      variant={VARIANT[tone ?? statusTone(status)]}
      capitalize={false}
      icon={icon}
    />
  );
}
