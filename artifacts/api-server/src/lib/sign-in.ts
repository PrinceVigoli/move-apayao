import { createHash } from "node:crypto";

/** At least 7 digits, whatever stands between them. */
export const WHOLE_PHONE = /(\d\D*){7}/;

/** Stored normalised so "0908 924 9750" and "09089249750" are one account. */
export function normalisePhone(phone: string): string {
  return phone.replace(/[^\d+]/g, "");
}

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * What a sign-in searches by: one thing only. The digits in an email address
 * never count as a phone number: an account with that phone, or with an empty
 * one, would be found in place of the right one. Null: no account is searched.
 */
export function signInSearch(identifier: string): { by: "email" | "phone"; value: string } | null {
  if (identifier.includes("@")) return { by: "email", value: normaliseEmail(identifier) };
  const phone = normalisePhone(identifier);
  return WHOLE_PHONE.test(phone) ? { by: "phone", value: phone } : null;
}

/**
 * Sign-ins are counted per internet address and name. The name is hashed, so
 * that no email address and no phone number gets into Redis.
 */
export function signInRateKey(ip: string | undefined, identifier: unknown): string {
  const name = typeof identifier === "string" ? signInSearch(identifier)?.value : undefined;
  return `${ip ?? "unknown"}:${name ? createHash("sha256").update(name).digest("hex").slice(0, 32) : "no name"}`;
}
