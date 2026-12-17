/**
 * Height of the driver app's floating tab bar (app/(tabs)/_layout.tsx), so
 * overlays on a tab screen can sit just above it. Kept free of React Native
 * imports.
 */
export function driverTabBarHeight(bottomInset: number, isWeb: boolean): number {
  return isWeb ? 84 : 64 + bottomInset;
}
