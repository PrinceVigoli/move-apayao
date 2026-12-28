import assert from "node:assert/strict";
import { test } from "node:test";
import { adminSiteUrl } from "./admin-site";

test("a page of the admin page gets its full address from DASHBOARD_DOMAIN", (t) => {
  const before = process.env.DASHBOARD_DOMAIN;
  t.after(() => {
    if (before === undefined) delete process.env.DASHBOARD_DOMAIN;
    else process.env.DASHBOARD_DOMAIN = before;
  });
  process.env.DASHBOARD_DOMAIN = "admin.example.com";
  assert.equal(adminSiteUrl("/sos/12"), "https://admin.example.com/sos/12");
  assert.equal(adminSiteUrl("/login", " office.move-apayao.gov.ph\n"), "https://office.move-apayao.gov.ph/login");

  delete process.env.DASHBOARD_DOMAIN;
  assert.equal(adminSiteUrl("/sos/12"), null);
});

test("anything but a plain host name gives no address: no link is better than one that leads nowhere", () => {
  for (const domain of [
    "", "  ", "localhost", "https://admin.example.com", "admin.example.com/office", "admin.example.com:8443", "admin@example.com",
    "admin example.com", "admin.example.com, www.example.com", ".example.com", "admin..example.com", "admin.example.com.", "-admin.example.com",
    "*.example.com", "10.0.0.7", 'admin.example.com"><b>', `${"a".repeat(64)}.example.com`,
  ]) assert.equal(adminSiteUrl("/sos", domain), null, domain);
});
