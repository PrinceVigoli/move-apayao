// Type-only: SymbolView `name` and NativeTabs `Icon sf` need SFSymbol, and
// tsx erases this import so the node tests still run.
import type { SymbolViewProps } from "expo-symbols";

type SFName = SymbolViewProps["name"];
type FeatherName = "home" | "list" | "user";

/** The tab bar lies over the screen, so a sheet above it needs its height. */
export function tabBarHeight(platform: string, bottomInset: number): number {
  if (platform === "web") return 84;
  return (platform === "ios" ? 50 : 64) + bottomInset;
}

/** The passenger app's tab bar, in order. Both tab layouts render from it. */
export const PASSENGER_TABS: readonly {
  name: "index" | "rides" | "profile";
  title: string;
  sf: { default: SFName; selected: SFName };
  feather: FeatherName;
}[] = [
  { name: "index", title: "Home", sf: { default: "house", selected: "house.fill" }, feather: "home" },
  {
    name: "rides",
    title: "My rides",
    sf: { default: "list.bullet.rectangle", selected: "list.bullet.rectangle.fill" },
    feather: "list",
  },
  { name: "profile", title: "Profile", sf: { default: "person", selected: "person.fill" }, feather: "user" },
];
