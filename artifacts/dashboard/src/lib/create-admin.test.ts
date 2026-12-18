import assert from "node:assert/strict"
import test from "node:test"
import { Municipality } from "@workspace/api-client-react"
import {
  CREATABLE_ADMIN_ROLES,
  MUNICIPALITY_OPTIONS,
  canCreateAdmins,
  validateCreateAdmin,
  type CreateAdminForm,
} from "./create-admin"

function form(over: Partial<CreateAdminForm> = {}): CreateAdminForm {
  return {
    fullName: "  Ana Reyes ",
    email: " ana@example.test ",
    password: "correct-horse-1",
    confirmPassword: "correct-horse-1",
    role: "admin",
    municipality: "",
    ...over,
  }
}

test("the municipality list is the seven Apayao towns from the generated enum", () => {
  assert.deepEqual(
    [...MUNICIPALITY_OPTIONS],
    ["Calanasan", "Conner", "Flora", "Kabugao", "Luna", "Pudtol", "Santa Marcela"],
  )
  assert.deepEqual([...MUNICIPALITY_OPTIONS], Object.values(Municipality))
})

test("roles offered are Admin and Municipal admin only", () => {
  assert.deepEqual(CREATABLE_ADMIN_ROLES.map((r) => r.value), ["admin", "municipal_admin"])
})

test("a provincial admin is sent without a municipality, trimmed", () => {
  const result = validateCreateAdmin(form({ municipality: "Luna" }))
  assert.deepEqual(result, {
    ok: true,
    body: { fullName: "Ana Reyes", email: "ana@example.test", password: "correct-horse-1", role: "admin" },
  })
})

test("a municipal admin requires a valid municipality", () => {
  const missing = validateCreateAdmin(form({ role: "municipal_admin" }))
  assert.equal(missing.ok, false)
  assert.equal(!missing.ok && missing.field, "municipality")
  const bogus = validateCreateAdmin(form({ role: "municipal_admin", municipality: "Manila" }))
  assert.equal(!bogus.ok && bogus.field, "municipality")
  const ok = validateCreateAdmin(form({ role: "municipal_admin", municipality: "Santa Marcela" }))
  assert.ok(ok.ok)
  assert.equal(ok.ok && ok.body.role, "municipal_admin")
  assert.equal(ok.ok && ok.body.municipality, "Santa Marcela")
})

test("name, email and password rules match the server", () => {
  assert.equal((validateCreateAdmin(form({ fullName: "  " })) as { field: string }).field, "fullName")
  assert.equal((validateCreateAdmin(form({ fullName: "x".repeat(101) })) as { field: string }).field, "fullName")
  assert.equal((validateCreateAdmin(form({ email: "not-an-email" })) as { field: string }).field, "email")
  assert.equal(
    (validateCreateAdmin(form({ password: "short", confirmPassword: "short" })) as { field: string }).field,
    "password",
  )
  assert.equal((validateCreateAdmin(form({ confirmPassword: "different-123" })) as { field: string }).field, "confirmPassword")
  const badRole = validateCreateAdmin(form({ role: "superadmin" as never }))
  assert.equal(!badRole.ok && badRole.field, "role")
})

test("only a superadmin can create admins", () => {
  assert.ok(canCreateAdmins("superadmin"))
  for (const role of ["admin", "municipal_admin", "developer", null, undefined]) {
    assert.ok(!canCreateAdmins(role), String(role))
  }
})
