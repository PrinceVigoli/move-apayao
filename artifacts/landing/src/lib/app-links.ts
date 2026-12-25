/**
 * Download-link logic for the public site, kept free of `import.meta.env` so
 * it can be unit tested with plain Node. `content/site.ts` feeds it the build
 * environment.
 */

export type AppLink = {
  /** Where the button goes: the configured download URL or a mailto fallback. */
  href: string;
  /** True when `href` is a configured download URL, false for the fallback. */
  direct: boolean;
};

export const trimmed = (input: string | undefined): string => input?.trim() ?? "";

/**
 * A mailto link with an optional subject. Without an email address the link
 * falls back to the on-page contact section so a button never goes nowhere.
 */
export function emailLink(email: string, subject?: string): string {
  return email
    ? `mailto:${email}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`
    : "#contact";
}

/** The email subject used to ask for an app that has no download link. */
export function accessSubject(appName: string): string {
  return `${appName} app access`;
}

/** The configured download URL, or an email asking for the app when none is set. */
export function appLink(
  url: string | undefined,
  supportEmail: string,
  fallbackSubject: string,
): AppLink {
  const configured = trimmed(url);
  return configured
    ? { href: configured, direct: true }
    : { href: emailLink(supportEmail, fallbackSubject), direct: false };
}

export type StoreEnv = {
  VITE_STORES_LIVE?: string;
  VITE_PASSENGER_ANDROID_URL?: string;
  VITE_DRIVER_ANDROID_URL?: string;
  VITE_TRIKE_DRIVER_ANDROID_URL?: string;
};

/**
 * Store listings count as live only when the flag is on and both the
 * passenger and LGU Driver URLs are set. The C-trike Driver URL is
 * deliberately not required, so adding the third app does not change when
 * the site switches to store wording.
 */
export function storesLive(env: StoreEnv): boolean {
  return (
    env.VITE_STORES_LIVE === "true" &&
    Boolean(
      trimmed(env.VITE_PASSENGER_ANDROID_URL) &&
        trimmed(env.VITE_DRIVER_ANDROID_URL),
    )
  );
}
