import type * as React from "react"
import {
  AlertTriangle,
  BarChart3,
  BatteryCharging,
  Calculator,
  CarFront,
  ClipboardCheck,
  CreditCard,
  FileDown,
  HeartPulse,
  LayoutDashboard,
  Leaf,
  LocateFixed,
  MapPin,
  MapPinned,
  MessageSquare,
  Network,
  Phone,
  Radio,
  Route,
  ScrollText,
  Signpost,
  Siren,
  UserX,
  Users,
  Waypoints,
} from "lucide-react"

/**
 * One icon per page; no two nav rows share an icon. The sidebar and each
 * page's PageHeader read the same map, so a page's header icon always matches
 * its nav row.
 */
export const NAV_ICONS: Record<string, React.ElementType> = {
  "/": LayoutDashboard,
  "/sos": Siren,
  "/fleet": LocateFixed,
  "/trips": Route,
  "/incidents": AlertTriangle,
  "/trackers": Radio,
  "/drivers": CarFront,
  "/shift-checks": ClipboardCheck,
  "/wellness": HeartPulse,
  "/loops": Waypoints,
  "/etrike-routes": Signpost,
  "/terminals": MapPinned,
  "/places": MapPin,
  "/charging-stations": BatteryCharging,
  "/fare-policy": Calculator,
  "/subscriptions": CreditCard,
  "/analytics": BarChart3,
  "/reports": FileDown,
  "/environment": Leaf,
  "/feedback": MessageSquare,
  "/account-deletion": UserX,
  "/users": Users,
  "/office-phone": Phone,
  "/audit-logs": ScrollText,
  "/gis-intelligence": Network,
}

/** The nav icon for a page path; the Overview icon when the path has none. */
export function navIcon(href: string): React.ElementType {
  return NAV_ICONS[href] ?? LayoutDashboard
}
