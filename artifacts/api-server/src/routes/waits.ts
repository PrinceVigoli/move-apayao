import { Router, type IRouter, type RequestHandler } from "express";
import { APAYAO_MUNICIPALITIES, type EmergencyPhoneKind } from "@workspace/db";
import { requireAdminScope, type AdminScope, type ScopedRequest } from "../lib/admin-scope";
import { ejeepWaits } from "../lib/ejeep-day";
import type { EjeepProblem } from "../lib/ejeep-problems";
import { STUCK_ACTIVE_WORK_MS } from "../lib/freshness";
import { countRidesNotEnded } from "../lib/rides-not-ended-db";
import { gather, missingEmergencyNumbers, townsWithoutOffice } from "../lib/waits";
import {
  countApplications,
  countDeletions,
  countOpenFeedback,
  countOpenReports,
  countTrackerAlerts,
  savedEmergencyPhones,
  savedOfficePhones,
} from "../lib/waits-db";
import { requireAuth } from "../middlewares/auth";

type Waiting = { count: number; oldestAt: Date | null };
type FromPeople = Waiting & { fromPassengers: number; fromDrivers: number };

/** What the list is made of, each read by itself; a test gives its own. */
export interface WaitsDeps {
  officePhones(): Promise<{ area: string; phone: string }[]>;
  reports(): Promise<FromPeople>;
  rides(): Promise<Waiting & { oldest: { kind: "trip" | "walk_up" | "ejeep"; id: number; status: string } | null }>;
  ejeep(): Promise<{ problems: EjeepProblem[] }>;
  applications(scope: AdminScope): Promise<Waiting>;
  emergencyPhones(): Promise<{ area: string; kind: EmergencyPhoneKind; phone: string }[]>;
  trackers(): Promise<Waiting>;
  deletions(): Promise<Waiting>;
  feedback(): Promise<FromPeople>;
}

const appDeps: WaitsDeps = {
  officePhones: savedOfficePhones,
  reports: countOpenReports,
  rides: () => countRidesNotEnded(new Date(Date.now() - STUCK_ACTIVE_WORK_MS)),
  ejeep: ejeepWaits,
  applications: countApplications,
  emergencyPhones: savedEmergencyPhones,
  trackers: countTrackerAlerts,
  deletions: countDeletions,
  feedback: countOpenFeedback,
};

/** The page asks every minute. An answer that takes longer than this helps nobody. */
const BUDGET_MS = 5_000;

/** GET /api/admin/waits. Always 200 for an admin: a part that could not be checked is null, never 0. */
export function waitsHandler(deps: WaitsDeps = appDeps): RequestHandler {
  return async (req, res): Promise<void> => {
    const scope = (req as ScopedRequest).adminScope;
    const towns = APAYAO_MUNICIPALITIES.filter((town) => scope.kind === "province" || town === scope.municipality);

    const officePhone = async () => ({ townsWithout: townsWithoutOffice(await deps.officePhones(), towns) });
    const applications = () => deps.applications(scope);
    const emergencyPhones = async () => ({ missing: missingEmergencyNumbers(await deps.emergencyPhones(), towns) });
    const { reports, rides, ejeep, trackers, deletions, feedback } = deps;

    // In the order of the page: when the time runs out, the last ones are missing.
    const answers = await gather(
      scope.kind === "province"
        ? { officePhone, reports, rides, ejeep, applications, emergencyPhones, trackers, deletions, feedback }
        : { officePhone, applications, emergencyPhones },
      {
        budgetMs: BUDGET_MS,
        failed: (part, err) => req.log.warn({ err, part }, "A part of what waits for the office could not be checked"),
      },
    );
    res.setHeader("Cache-Control", "no-store");
    res.json({
      checkedAt: new Date().toISOString(),
      municipality: scope.kind === "province" ? null : scope.municipality,
      ...answers,
    });
  };
}

const router: IRouter = Router();

/**
 * What waits for the office: counts, dates and the number of the oldest ride,
 * for the first page and the menu. No name and no text leaves it, so reading
 * it is not audited. A municipal admin gets only the parts of their own town.
 */
router.get("/admin/waits", requireAuth, requireAdminScope(), waitsHandler());

export default router;
