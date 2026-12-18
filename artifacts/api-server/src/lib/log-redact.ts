import { stdSerializers } from "pino";

/**
 * Final review A-I2: never let a failed query's bound values reach the logs.
 *
 * drizzle-orm wraps every failed query in DrizzleQueryError, whose message is
 * `Failed query: <sql>\nparams: <values>` and which also keeps the values in an
 * enumerable `params` field. The values include driver and SOS coordinates,
 * heart-rate samples, chat text and addresses. The pg error in its `cause`
 * can carry row values too, in `detail` ("Failing row contains (...)",
 * "Key (x)=(...) already exists").
 *
 * The logger's `err` and `error` serializers (lib/logger.ts, and the pino-http
 * options in app.ts) run every logged error through this, so no route has to
 * remember to strip them. The SQL text with $n placeholders, the error code,
 * constraint, table and column stay: they are what a debugger needs.
 */
const PARAMS_MARKER = "\nparams:";
const REDACTED = "[redacted]";
const REDACTED_PARAMS = `${PARAMS_MARKER} ${REDACTED}`;
const SENSITIVE_FIELDS: readonly string[] = ["params", "detail"];

type ErrorLike = { message: string; stack?: unknown; cause?: unknown; name?: unknown } & Record<string, unknown>;

function isErrorLike(value: unknown): value is ErrorLike {
  return !!value && typeof value === "object" && typeof (value as { message?: unknown }).message === "string";
}

/** The text with everything from "\nparams:" on replaced (idempotent). */
export function stripQueryParams(text: string): string {
  const at = text.indexOf(PARAMS_MARKER);
  if (at === -1 || text.startsWith(REDACTED_PARAMS, at)) return text;
  return `${text.slice(0, at)}${REDACTED_PARAMS}`;
}

function stripStack(stack: string, original: string, redacted: string): string {
  if (original !== redacted && stack.includes(original)) return stack.replace(original, redacted);
  // The stack's first lines repeat the message. If it could not be matched
  // verbatim, cut the params out up to the first stack frame.
  const at = stack.indexOf(PARAMS_MARKER);
  if (at === -1 || stack.startsWith(REDACTED_PARAMS, at)) return stack;
  const frame = stack.indexOf("\n    at ", at);
  return `${stack.slice(0, at)}${REDACTED_PARAMS}${frame === -1 ? "" : stack.slice(frame)}`;
}

function needsRedaction(err: ErrorLike): boolean {
  if (stripQueryParams(err.message) !== err.message) return true;
  if (typeof err.stack === "string" && stripStack(err.stack, err.message, err.message) !== err.stack) return true;
  return SENSITIVE_FIELDS.some(field => err[field] !== undefined && err[field] !== REDACTED);
}

function define(target: object, key: string, value: unknown, source: object) {
  Object.defineProperty(target, key, {
    value,
    enumerable: Object.prototype.propertyIsEnumerable.call(source, key),
    writable: true,
    configurable: true,
  });
}

/**
 * A copy of the error (and its cause chain) without bound query values.
 * Errors that carry none are returned as they are; the original is never
 * modified.
 */
export function redactErrorForLog(value: unknown, seen: Set<unknown> = new Set()): unknown {
  if (!isErrorLike(value) || seen.has(value)) return value;
  seen.add(value);
  // A circular cause is dropped: returning the original would keep its values.
  const cause = value.cause === undefined || seen.has(value.cause) ? undefined : redactErrorForLog(value.cause, seen);
  if (!needsRedaction(value) && cause === value.cause) return value;

  const copy = Object.create(Object.getPrototypeOf(value)) as ErrorLike;
  for (const key of Object.keys(value)) {
    if (key === "cause" || key === "message" || key === "stack") continue;
    copy[key] = SENSITIVE_FIELDS.includes(key) ? REDACTED : value[key];
  }
  const message = stripQueryParams(value.message);
  define(copy, "message", message, value);
  if (typeof value.name === "string") define(copy, "name", value.name, value);
  if (typeof value.stack === "string") define(copy, "stack", stripStack(value.stack, value.message, message), value);
  if (value.cause !== undefined) define(copy, "cause", cause, value);
  return copy;
}

/** pino serializer for the `err` and `error` keys. */
export function errorLogSerializer(value: unknown): unknown {
  const redacted = redactErrorForLog(value);
  return redacted instanceof Error ? stdSerializers.err(redacted) : redacted;
}
