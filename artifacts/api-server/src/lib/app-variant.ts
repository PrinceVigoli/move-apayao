import type { NextFunction, Request, Response } from "express";
import { hasProvincialAdminAccess } from "../middlewares/auth";
import { SERVICE_CLASSES, type ServiceClass } from "./service-class";

/**
 * The two driver apps built from artifacts/driver. Each one sends its own
 * identity in the X-Move-App header; requests without a recognised header
 * (the already-installed app, the dashboard, curl) get no new checks.
 */
export type DriverApp = "ejeep-driver" | "trike-driver";

export const APP_HEADER = "x-move-app";

const APP_LABEL: Record<DriverApp, string> = {
  "ejeep-driver": "MOVE LGU Driver",
  "trike-driver": "MOVE C-trike Driver",
};

/** Reads X-Move-App (case-insensitive). Unknown or absent values are null. */
export function appFromRequest(req: Request): DriverApp | null {
  const raw = req.headers[APP_HEADER];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase();
  return value === "ejeep-driver" || value === "trike-driver" ? value : null;
}

export function appForServiceClass(serviceClass: ServiceClass): DriverApp {
  return serviceClass === "ctrike" ? "trike-driver" : "ejeep-driver";
}

/** For a driver who has just been approved: which app to open. */
export function signInText(serviceClass: string | null | undefined): string {
  const known = SERVICE_CLASSES.find((one) => one === serviceClass);
  return known ? `You can now sign in to the ${APP_LABEL[appForServiceClass(known)]} app.` : "You can now sign in to your MOVE driver app.";
}

/** 403 body for an account or route that belongs to `app`. */
export function wrongAppBody(app: DriverApp) {
  return {
    error: `This account is for ${APP_LABEL[app]}.`,
    code: "WRONG_SERVICE_APP" as const,
    app,
  };
}

/**
 * Route guard: when the request names the other driver app, reply 403.
 * No header, or an admin caller, passes. Mount after requireAuth.
 */
export function requireDriverApp(app: DriverApp) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const caller = appFromRequest(req);
    const role = (req as Request & { user?: { role?: string } }).user?.role;
    if (caller === null || caller === app || (role && hasProvincialAdminAccess(role))) {
      next();
      return;
    }
    res.status(403).json(wrongAppBody(app));
  };
}
