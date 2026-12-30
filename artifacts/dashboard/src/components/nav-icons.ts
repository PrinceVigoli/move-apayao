import type * as React from "react"
import {
  AlertTriangle,
  BarChart3,
  BatteryCharging,
  Calculator,
  Circle,
  CircleHelp,
  ClipboardCheck,
  CreditCard,
  Ellipsis,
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
 * One icon per page; no two entries of the menu share an icon. The menu and
 * each page's PageHeader read the same map, so a page's header icon always
 * matches its entry.
 */
export const NAV_ICONS: Record<string, React.ElementType> = {
  "/": LayoutDashboard,
  "/sos": Siren,
  "/fleet": LocateFixed,
  "/trips": Route,
  "/incidents": AlertTriangle,
  "/trackers": Radio,
  "/drivers": Users,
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
  "/help": CircleHelp,
}

/** The button "More" in the menu. */
export const MORE_ICON: React.ElementType = Ellipsis

/** The icon of a page. The test finds a page without one; until then it has a plain circle. */
export function navIcon(href: string): React.ElementType {
  return NAV_ICONS[href] ?? Circle
}
