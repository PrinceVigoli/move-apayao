import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { accountDeletionRequestsTable as requests, auditLogsTable, db, usersTable, verifyPassword } from "@workspace/db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { sensitiveActionLimiter } from "../lib/rate-limit";
import { parsePagination } from "../lib/http";
import { afterDriverShiftEnded, endDriverShift, type EndShiftResult } from "../lib/driver-availability";
import { withDriverLock } from "../lib/driver-lock";
import { eraseAccountChat } from "../lib/chat-db";
import { coarsenDeletedPassengerSpots, coarsenDeletedPassengerTrips, eraseDriverReceiptSnapshots, eraseReservationRatingText } from "../lib/account-deletion-erase";
import { closeSosForDeletedAccount } from "../lib/sos-db";
import { deleteShareLinksForAccount } from "../lib/trip-share-db";
import { deleteWellnessDataForAccount, lockWellnessConsentForDeletion } from "../lib/wellness-db";
import { endWaits } from "../lib/etrike-waits-db";
import { removeEtrikeAssignment } from "../lib/etrike-routes-db";
import { closeOpenDutySession } from "../lib/etrike-duty-db";
import { clearEtrikeLiveState } from "../lib/etrike-live";
import { DELETION_OPEN } from "../lib/waits";
import { z } from "zod";

const router: IRouter = Router();
class DeletionError extends Error { constructor(public status: number, message: string) { super(message); } }
const safe = (handler: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response, next: NextFunction) => {
  try { res.setHeader("Cache-Control", "no-store"); await handler(req,res); }
  catch (error) { if (error instanceof DeletionError) res.status(error.status).json({ error: error.message }); else next(error); }
};
function receipt(row: typeof requests.$inferSelect) {
  return { reference: row.id, status: row.status, requestedAt: row.requestedAt.toISOString(), completedAt: row.completedAt?.toISOString() ?? null, retentionReason: row.retentionReason, retentionUntil: row.retentionUntil?.toISOString() ?? null };
}
const Create = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).max(256), confirm: z.literal(true) });

// Password verification also supports deactivated accounts. No account is
// disabled or erased merely by submitting a request.
router.post("/account-deletion/requests", sensitiveActionLimiter, safe(async (req,res) => {
  const body = Create.safeParse(req.body);
  if (!body.success) throw new DeletionError(400,"Enter your account email and password and confirm the deletion request.");
  const [user] = await db.select().from(usersTable).where(eq(usersTable.email,body.data.email.toLowerCase()));
  if (!user || user.deletedAt || !(await verifyPassword(body.data.password,user.passwordHash))) throw new DeletionError(401,"The email or password is incorrect. Reset your password from the app if needed.");
  if (!["passenger","driver","driver_applicant"].includes(user.role)) throw new DeletionError(403,"Staff accounts must be handled by the project administrator.");
  const row = await db.transaction(async tx => {
    const [current] = await tx.select().from(usersTable).where(eq(usersTable.id,user.id)).for("update");
    if (!current || current.deletedAt || current.passwordHash !== user.passwordHash) throw new DeletionError(409,"Your account changed. Please retry with your current password.");
    const [prior] = await tx.select().from(requests).where(eq(requests.userId,user.id));
    if (prior) return prior;
    const [created] = await tx.insert(requests).values({userId:user.id}).returning();
    await tx.insert(auditLogsTable).values({actorUserId:user.id,action:"account_deletion.requested",metadata:{requestId:created!.id}});
    return created!;
  });
  res.status(201).json({request:receipt(row)});
}));

// The random reference is a private receipt capability. Never return account
// names, emails or IDs from this public status endpoint.
router.get("/account-deletion/requests/:id", safe(async (req,res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) throw new DeletionError(400,"Invalid request reference.");
  const [row] = await db.select().from(requests).where(eq(requests.id,id.data));
  if (!row) throw new DeletionError(404,"Request not found.");
  res.json({request:receipt(row)});
}));

// `open` is what still has to be done, exactly as GET /admin/waits counts it:
// the one that waits longest comes first.
router.get("/account-deletion/requests",requireAuth,requireRole("admin"),safe(async (req,res) => {
  const status = z.enum(["open","pending","reviewing","completed"]).optional().safeParse(req.query.status);
  if (!status.success) throw new DeletionError(400,"Invalid status.");
  const open = status.data === "open";
  const {limit,offset} = parsePagination(req.query,{defaultLimit:50,maxLimit:100});
  const rows = await db.select({request:requests,name:usersTable.fullName,email:usersTable.email,role:usersTable.role}).from(requests).innerJoin(usersTable,eq(requests.userId,usersTable.id))
    .where(open ? inArray(requests.status,[...DELETION_OPEN]) : status.data ? eq(requests.status,status.data) : undefined)
    .orderBy(open ? asc(requests.requestedAt) : desc(requests.requestedAt)).limit(limit).offset(offset);
  res.json({requests:rows.map(row=>({...receipt(row.request),name:row.name,email:row.request.status==="completed"?null:row.email,role:row.role})),limit,offset});
}));

const Review = z.object({action:z.enum(["review","complete"]),confirmDeletion:z.boolean().optional(),retentionReason:z.string().trim().min(20).max(1000).optional(),retentionUntil:z.string().datetime().optional()});
router.patch("/account-deletion/requests/:id",requireAuth,requireRole("admin"),safe(async (req,res) => {
  const id = z.string().uuid().safeParse(req.params.id), body = Review.safeParse(req.body);
  if (body.error?.issues.some(issue => issue.path[0] === "retentionReason")) throw new DeletionError(400,"Write the legal reason in at least 20 letters, and in 1000 at most.");
  if (!id.success || !body.success) throw new DeletionError(400,"Choose a valid request and action.");
  const actor = (req as AuthenticatedRequest).user;
  let shiftEnded: EndShiftResult | null = null;
  const result = await db.transaction(async tx => {
    const [request] = await tx.select().from(requests).where(eq(requests.id,id.data)).for("update");
    if (!request) throw new DeletionError(404,"Request not found.");
    if (request.status === "completed") return request;
    // The account id is only known from the request row, so the driver lock
    // comes right after it and before the users row (same order as approval).
    await withDriverLock(tx,request.userId);
    // Part 13 (review M1): the wellness consent row is locked before the users
    // row, the order an in-flight ingest takes them, so the two can't deadlock.
    await lockWellnessConsentForDeletion(tx,request.userId);
    const [user] = await tx.select().from(usersTable).where(eq(usersTable.id,request.userId)).for("update");
    if (!user || !["passenger","driver","driver_applicant"].includes(user.role)) throw new DeletionError(409,"This account requires staff review outside the consumer deletion flow.");
    if (body.data.action === "review") {
      const [saved] = await tx.update(requests).set({status:"reviewing",reviewedBy:actor.id}).where(eq(requests.id,request.id)).returning();
      await tx.insert(auditLogsTable).values({actorUserId:actor.id,targetUserId:user.id,action:"account_deletion.reviewing",metadata:{requestId:request.id}});
      return saved!;
    }
    if (!body.data.confirmDeletion) throw new DeletionError(400,"Confirm permanent deletion before completing this request.");
    const uid = user.id;
    // Lock wallets as well as the account. Database insert guards prevent a
    // request already in flight from creating new personal records afterward.
    await tx.execute(sql`select id from fare_wallets where user_id=${uid} for update`);
    const {rows:[checks]} = await tx.execute<{active:boolean;balance:boolean;assigned:boolean;history:number}>(sql`select
      (exists(select 1 from trips where (passenger_id=${uid} or driver_id=${uid}) and status in ('requested','matched','accepted','arrived','in_progress','completing'))
       or exists(select 1 from fixed_loop_reservations where (passenger_id=${uid} or booked_by_id=${uid}) and status in ('confirmed','boarded'))
       or exists(select 1 from fixed_loop_runs r join loop_vehicles v on v.id=r.vehicle_id where v.driver_id=${uid} and r.status in ('boarding','on_route'))
       or exists(select 1 from walk_up_trips where driver_id=${uid} and status='in_progress')
       or exists(select 1 from pending_top_ups where user_id=${uid} and status='pending')) as active,
      exists(select 1 from fare_wallets where user_id=${uid} and balance<>0) as balance,
      exists(select 1 from fixed_loop_services s join loop_vehicles v on v.id=s.vehicle_id where v.driver_id=${uid} and s.enabled) as assigned,
      ((select count(*) from trips where passenger_id=${uid} or driver_id=${uid})+
       (select count(*) from fixed_loop_reservations where passenger_id=${uid} or booked_by_id=${uid})+
       (select count(*) from fare_transactions where user_id=${uid})+
       (select count(*) from walk_up_trips where driver_id=${uid})+
       (select count(*) from pending_top_ups where user_id=${uid})+
       (select count(*) from incident_reports where reporter_id=${uid})+
       (select count(*) from driver_shift_checks where driver_id=${uid})+
       (select count(*) from vehicle_driver_assignments where driver_id=${uid})+
       (select count(*) from etrike_waits where passenger_id=${uid})+
       (select count(*) from etrike_duty_sessions where driver_id=${uid})+
       (select count(*) from fixed_loop_taps where actor_id=${uid}))::int as history`);
    if (checks!.active || checks!.balance) throw new DeletionError(409,"First finish the open rides, bookings and top-ups, and empty the wallet. The request stays open.");
    if (checks!.assigned) throw new DeletionError(409,"This person drives the e-jeep. First choose another driver or switch the e-jeep off, on the page E-jeep.");
    const retaining = Number(checks!.history)>0 || !!body.data.retentionReason || !!body.data.retentionUntil;
    const until = body.data.retentionUntil ? new Date(body.data.retentionUntil) : null;
    if (retaining && (!body.data.retentionReason || !until || until.getTime()<=Date.now())) throw new DeletionError(400,"This person has rides or other records. First write the legal reason to keep them and the day until when they are kept; that day must be in the future.");
    await tx.execute(sql`delete from device_push_tokens where user_id=${uid}`);
    await tx.execute(sql`delete from refresh_tokens where user_id=${uid}`);
    await tx.execute(sql`delete from password_reset_tokens where user_id=${uid}`);
    await tx.execute(sql`delete from app_feedback where reporter_id=${uid}`);
    // E-trike waits and duty sessions are kept as LGU service reports (counted
    // in history above). A live wait ends now; the driver leaves their route;
    // the open duty session is closed and measured here, before the location
    // points it is measured from are deleted (endDriverShift below then finds
    // nothing open).
    await endWaits(tx,{passengerId:uid},"account_deleted");
    await removeEtrikeAssignment(tx,uid);
    await closeOpenDutySession(tx,uid);
    await tx.execute(sql`delete from driver_location_points where driver_id=${uid}`);
    await tx.execute(sql`update vehicle_location_points set driver_id=null where driver_id=${uid}`);
    // Part 24: a trip's OSRM-matched route is location data for both the
    // passenger and the driver, so it goes like the location points; the km and
    // its source stay for reports. Bumping travelled_km_computed_at (DB clock,
    // as in trail-distance-db.ts) stops a measurement that started before this
    // deletion from writing the route back, and writeTripDistance never writes
    // a route for a deleted account afterwards.
    await tx.execute(sql`update trips set travelled_polyline=null,travelled_km_computed_at=clock_timestamp() where (passenger_id=${uid} or driver_id=${uid}) and status='completed'`);
    await tx.execute(sql`update trip_ratings set comment=null,tags='[]'::jsonb where rater_id=${uid} or ratee_id=${uid}`);
    // Final review A-I1: e-jeep reservation rating text goes the same way.
    await eraseReservationRatingText(tx,uid);
    // Final review A-I3 (ruling, user question 22): the passenger's trips stay
    // (fare, km, times) but the places are coarsened: address text and the
    // planned route cleared, coordinates rounded to 2 decimals.
    await coarsenDeletedPassengerTrips(tx,uid);
    // Release 2: so are the points on the road of their e-jeep rides and e-trike waits.
    await coarsenDeletedPassengerSpots(tx,uid);
    // Part 20: the driver's name and plate stored for receipts go too.
    await eraseDriverReceiptSnapshots(tx,uid);
    // Part 23: the user's own cancel free text goes like rating comments; the
    // reason codes and cancelled_by_role stay for the cancellation counts.
    await tx.execute(sql`update trips set cancel_details=null,cancel_reason=cancel_reason_code where cancelled_by=${uid}`);
    await tx.execute(sql`update fixed_loop_reservations set cancel_details=null where passenger_id=${uid} or booked_by_id=${uid}`);
    // Part 15: pre-shift checks are safety records and stay (the FK is no
    // action, never CASCADE; C17), so they count as retained history above.
    // The driver's free-text note goes like rating comments; the answers and
    // results stay. The 0019 insert guard blocks an in-flight submit.
    await tx.execute(sql`update driver_shift_checks set note=null where driver_id=${uid}`);
    // Part 26: the user's own chat messages become 'deleted' (text, code and
    // position gone, sender unlinked); the other party's messages stay. Their
    // read cursors go. driver_id stays: it scopes the conversation, not content.
    // On a trip with an open incident the messages are kept as evidence and
    // blanked when it closes (review m12; see eraseAccountChat).
    // The 0014 insert guards stop an in-flight send or read from adding rows.
    await eraseAccountChat(tx,uid);
    // Part 21: trip share links (the user's own, and any on a trip they rode
    // or drove) are deleted, so every such link answers "ended" at once. The
    // share audit rows stay (their metadata is wiped below). The 0022 insert
    // guard stops an in-flight create from adding a link afterwards.
    await deleteShareLinksForAccount(tx,uid);
    // Part 13: the driver's wellness data (heart-rate summaries, watch links,
    // pairings and consent) is deleted outright; it is never evidence. The
    // consent and withdrawal audit rows stay (metadata wiped below). The 0023
    // insert guards stop an in-flight summary or link from adding rows.
    await deleteWellnessDataForAccount(tx,uid);
    await tx.execute(sql`delete from subscriptions where user_id=${uid}`);
    // Ends the shift and closes any terminal queue place (C3). The queue rows
    // are where and when the driver waited, so they are erased like the
    // location points; the insert guard trigger blocks new ones afterwards.
    shiftEnded = await endDriverShift(tx,uid);
    await tx.execute(sql`delete from trike_terminal_queue where driver_id=${uid}`);
    // Walk-ups stay for earnings and reports; their positions are location
    // data and go like the location points. trip_offer_attempts hold no
    // location or contact data and stay, pointing at the anonymised user.
    await tx.execute(sql`update walk_up_trips set start_position=null,end_position=null where driver_id=${uid}`);
    // Part 14: driver_profiles.municipality stays. It is where the work
    // happened, not contact data, and municipality-scoped reports still need
    // it. users.municipality belongs only to municipal admins, who are staff
    // and rejected above.
    await tx.execute(sql`update driver_profiles set license_number=null,plate_number=null,vehicle_color=null,review_reason=null,current_lat=null,current_lon=null,last_location_at=null,approval_status='revoked',updated_at=now() where user_id=${uid}`);
    await tx.execute(sql`update loop_vehicles set status='off_duty',current_lat=null,current_lon=null,updated_at=now() where driver_id=${uid}`);
    await tx.execute(sql`update vehicle_driver_assignments set unassigned_at=coalesce(unassigned_at,now()) where driver_id=${uid}`);
    await tx.execute(sql`update audit_logs set metadata=null where actor_user_id=${uid} or target_user_id=${uid}`);
    await tx.execute(sql`update gis_audit_events set metadata=null where actor_user_id=${uid}`);
    // Part 17 (C17): an open SOS is closed as resolved (account deleted) by
    // this admin, audited after the metadata wipe above so the reason stays.
    // The SOS and its incident_location_updates trail are kept as safety
    // evidence with the user's other incident reports (counted in history
    // above, so a retention reason is required); the trail FK is no action,
    // never CASCADE. A location post racing this locks the incident row and
    // either commits first or finds the SOS resolved (409 SOS_CLOSED).
    await closeSosForDeletedAccount(tx,uid,actor.id);
    // tracker_alerts.acknowledged_by: only staff acknowledge alerts and staff
    // accounts are rejected above. A former staff member's acknowledgement is
    // retained as an operational record pointing at the anonymised user, like
    // audit_logs.actor_user_id (the FK is SET NULL, never CASCADE; C17).
    // environmental_factor_sets.created_by (Part 12): likewise staff only; the
    // sets hold no personal data and stay (the FK is no action, never CASCADE).
    await tx.update(usersTable).set({email:`deleted-${uid}@deleted.invalid`,fullName:null,phone:null,avatarUrl:null,passwordHash:null,emailVerifiedAt:null,termsAcceptedAt:null,termsVersion:null,privacyVersion:null,privacyAcceptedAt:null,ageConfirmedAt:null,lastLoginAt:null,isActive:false,deletedAt:new Date(),updatedAt:new Date()}).where(eq(usersTable.id,uid));
    const [saved] = await tx.update(requests).set({status:"completed",completedAt:new Date(),reviewedBy:actor.id,retentionReason:retaining?body.data.retentionReason!:null,retentionUntil:retaining?until:null}).where(eq(requests.id,request.id)).returning();
    await tx.insert(auditLogsTable).values({actorUserId:actor.id,targetUserId:uid,action:"account_deletion.completed",metadata:{requestId:request.id,operationalRecordsRetained:retaining}});
    return saved!;
  });
  // Set only by the call that completed the deletion (assigned in the callback).
  const ended = shiftEnded as EndShiftResult | null;
  if (ended) {
    await afterDriverShiftEnded(result.userId,ended);
    await clearEtrikeLiveState(result.userId);
  }
  res.json({request:receipt(result)});
}));

export default router;
