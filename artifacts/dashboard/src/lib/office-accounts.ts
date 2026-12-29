/**
 * Switching an account of the office off and on again, on the page "Users".
 * Pure. The server checks who may do it for every request.
 */
import { isDashboardRole } from "./admin-access"

interface Account {
  id: string
  role: string
}

/** A superadmin switches the accounts that a superadmin makes: provincial and municipal admins. */
export function canSwitchAccount(viewer: Account | null | undefined, account: Account): boolean {
  return (
    viewer?.role === "superadmin" && viewer.id !== account.id && (account.role === "admin" || account.role === "municipal_admin")
  )
}

/** The badge of an account that is off. Passengers and drivers do that themselves in the app; nobody else can. */
export function switchedOffLabel(role: string): string {
  return isDashboardRole(role) ? "Switched off" : "Switched off by this person"
}
