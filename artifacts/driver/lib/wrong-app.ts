import { DRIVER_APP_HEADER, OTHER_APP } from "@/lib/app-variant";

export const WRONG_SERVICE_APP_CODE = "WRONG_SERVICE_APP";

/** Thrown by the auth calls when the server says this account belongs to the other driver app. */
export class WrongServiceAppError extends Error {
  readonly code = WRONG_SERVICE_APP_CODE;
  constructor(message: string) {
    super(message);
    this.name = "WrongServiceAppError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** True for a WrongServiceAppError or a generated-client ApiError carrying the WRONG_SERVICE_APP code. */
export function isWrongAppError(err: unknown): boolean {
  if (err instanceof WrongServiceAppError) return true;
  const e = err as { status?: number; data?: { code?: string } | null } | null;
  return e?.status === 403 && e?.data?.code === WRONG_SERVICE_APP_CODE;
}

/** Which driver app serves an account with this service class. */
export function appForServiceClass(serviceClass?: string): string | null {
  if (serviceClass === "ejeep") return "ejeep-driver";
  if (serviceClass === "ctrike" || serviceClass === "etrike") return "trike-driver";
  return null;
}

/** Client-side mirror of the server check: the profile belongs to the other app. */
export function isServiceClassForOtherApp(serviceClass?: string): boolean {
  const app = appForServiceClass(serviceClass);
  return app !== null && app !== DRIVER_APP_HEADER;
}

export function playStoreUrl(packageName: string): string {
  return `https://play.google.com/store/apps/details?id=${packageName}`;
}

export const WRONG_APP_TITLE = "Wrong app for this account";
export const WRONG_APP_BODY = `This account is for ${OTHER_APP.name}.`;
export const GET_OTHER_APP_LABEL = `Get ${OTHER_APP.name}`;
