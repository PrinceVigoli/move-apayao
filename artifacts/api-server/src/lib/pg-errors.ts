/** Postgres unique_violation (23505), from pg directly or wrapped by drizzle. */
export function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const value = err as { code?: string; cause?: { code?: string } };
  return value.code === "23505" || value.cause?.code === "23505";
}

/** The constraint (index) name of a Postgres error, if any. */
export function uniqueConstraint(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const value = err as { constraint?: string; cause?: { constraint?: string } };
  return value.constraint ?? value.cause?.constraint;
}

/** Postgres foreign_key_violation (23503), from pg directly or wrapped by drizzle. */
export function isForeignKeyViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const value = err as { code?: string; cause?: { code?: string } };
  return value.code === "23503" || value.cause?.code === "23503";
}
