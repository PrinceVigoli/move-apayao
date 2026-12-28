const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/** "admin.example.com": no scheme, port, path or blank, and no number address. */
const PLAIN_HOST = new RegExp(`^(?:${LABEL}\\.)+(?!\\d+$)${LABEL}$`, "i");

/**
 * The full address of a page of the admin page, for a link in an e-mail or in
 * the app. DASHBOARD_DOMAIN is set on the live server. Null without a plain
 * host name there: the caller then says the way in words.
 */
export function adminSiteUrl(path: `/${string}`, domain: string | undefined = process.env.DASHBOARD_DOMAIN): string | null {
  const host = domain?.trim() ?? "";
  return PLAIN_HOST.test(host) ? `https://${host}${path}` : null;
}
