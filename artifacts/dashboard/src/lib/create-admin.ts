/**
 * The superadmin's "Add admin" form (Part 14, Task 37). It mirrors the
 * server's `POST /auth/admins` rules so the form catches mistakes before
 * sending:
 * - the role is `admin` (provincial, the default) or `municipal_admin`;
 * - a municipal admin needs one of the Apayao municipalities;
 * - a provincial admin never sends a municipality (the server rejects one).
 * Pure, so it is tested without a browser.
 */
import { Municipality, type CreateAdminBody } from "@workspace/api-client-react"

export type CreatableAdminRole = "admin" | "municipal_admin"

export const CREATABLE_ADMIN_ROLES: ReadonlyArray<{ value: CreatableAdminRole; label: string }> = [
  { value: "admin", label: "Admin" },
  { value: "municipal_admin", label: "Municipal admin" },
]

/** The Apayao municipalities from the generated `Municipality` enum, in order. */
export const MUNICIPALITY_OPTIONS: readonly Municipality[] = Object.values(Municipality)

export function isMunicipality(value: unknown): value is Municipality {
  return typeof value === "string" && (MUNICIPALITY_OPTIONS as readonly string[]).includes(value)
}

export interface CreateAdminForm {
  fullName: string
  email: string
  password: string
  confirmPassword: string
  role: CreatableAdminRole
  municipality: string
}

export type CreateAdminValidation =
  | { ok: true; body: CreateAdminBody }
  | { ok: false; field: keyof CreateAdminForm; error: string }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function validateCreateAdmin(form: CreateAdminForm): CreateAdminValidation {
  const fullName = form.fullName.trim()
  const email = form.email.trim()
  if (!fullName) return { ok: false, field: "fullName", error: "Enter the admin's full name." }
  if (fullName.length > 100) return { ok: false, field: "fullName", error: "Use at most 100 characters for the name." }
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, field: "email", error: "Enter a valid email address." }
  }
  if (form.password.length < 12) return { ok: false, field: "password", error: "Use at least 12 characters for the password." }
  if (form.password.length > 200) return { ok: false, field: "password", error: "Use at most 200 characters for the password." }
  if (form.password !== form.confirmPassword) {
    return { ok: false, field: "confirmPassword", error: "Passwords do not match." }
  }
  if (form.role !== "admin" && form.role !== "municipal_admin") {
    return { ok: false, field: "role", error: "Choose a role." }
  }
  if (form.role === "municipal_admin") {
    if (!isMunicipality(form.municipality)) {
      return { ok: false, field: "municipality", error: "Choose the municipality this admin manages." }
    }
    return {
      ok: true,
      body: { fullName, email, password: form.password, role: "municipal_admin", municipality: form.municipality },
    }
  }
  return { ok: true, body: { fullName, email, password: form.password, role: "admin" } }
}

/** Only a superadmin may create admins (the server enforces this too). */
export function canCreateAdmins(role: string | null | undefined): boolean {
  return role === "superadmin"
}
