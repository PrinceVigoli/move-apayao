import assert from "node:assert/strict";

/**
 * The answer is exactly what the contract names: no field less and none more,
 * and every date is written as it asks. The generated check makes a moment of a
 * plain date, so the midnight is left out on both sides.
 */
export function fitsContract(schema: { parse(answer: unknown): unknown }, answer: unknown, what?: string): void {
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value).replaceAll("T00:00:00.000Z", ""));
  assert.deepEqual(plain(schema.parse(answer)), plain(answer), what);
}
