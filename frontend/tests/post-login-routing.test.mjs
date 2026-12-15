import assert from "node:assert/strict";
import test from "node:test";
import {
  getDefaultHomeForRole,
  isPathAllowedForRole,
  resolvePostLoginTarget,
} from "../src/lib/format.ts";

test("LSN-005 regression: stale CS/Admin ?next= never redirects CUSTOMER to a 403 page", () => {
  assert.equal(resolvePostLoginTarget("/cs/customers", "CUSTOMER"), "/catalog");
  assert.equal(resolvePostLoginTarget("/cs/orders", "CUSTOMER"), "/catalog");
  assert.equal(resolvePostLoginTarget("/cs/refunds", "CUSTOMER"), "/catalog");
  assert.equal(resolvePostLoginTarget("/admin/products", "CUSTOMER"), "/catalog");
  assert.equal(resolvePostLoginTarget("/admin/users", "CUSTOMER"), "/catalog");
});

test("LSN-005 regression: stale Admin/Customer ?next= falls back safely for CS and ADMIN", () => {
  assert.equal(resolvePostLoginTarget("/admin/products", "CS"), "/cs/customers");
  assert.equal(resolvePostLoginTarget("/admin/audit-logs", "CS"), "/cs/customers");
  assert.equal(resolvePostLoginTarget("/wallet", "CS"), "/cs/customers");
  assert.equal(resolvePostLoginTarget("/wallet", "ADMIN"), "/admin/products");
  assert.equal(resolvePostLoginTarget("/catalog", "ADMIN"), "/admin/products");
  assert.equal(resolvePostLoginTarget("/orders", "ADMIN"), "/admin/products");
});

test("Valid same-role and shared deep-link ?next= targets are preserved on login", () => {
  assert.equal(resolvePostLoginTarget("/wallet", "CUSTOMER"), "/wallet");
  assert.equal(resolvePostLoginTarget("/refunds", "CUSTOMER"), "/refunds");
  assert.equal(
    resolvePostLoginTarget("/catalog/5f09e312-0000-0000-0000-000000000001", "CUSTOMER"),
    "/catalog/5f09e312-0000-0000-0000-000000000001"
  );
  assert.equal(resolvePostLoginTarget("/cs/refunds", "CS"), "/cs/refunds");
  assert.equal(resolvePostLoginTarget("/cs/refunds", "ADMIN"), "/cs/refunds");
  assert.equal(
    resolvePostLoginTarget("/admin/audit-logs", "ADMIN"),
    "/admin/audit-logs"
  );

  // Order detail /orders/[id] is shared across CUSTOMER, CS, and ADMIN
  const orderDetailPath = "/orders/5f09e312-0000-0000-0000-000000000099";
  assert.equal(resolvePostLoginTarget(orderDetailPath, "CUSTOMER"), orderDetailPath);
  assert.equal(resolvePostLoginTarget(orderDetailPath, "CS"), orderDetailPath);
  assert.equal(resolvePostLoginTarget(orderDetailPath, "ADMIN"), orderDetailPath);
});

test("Open-redirect and auth-loop ?next= values are rejected", () => {
  assert.equal(isPathAllowedForRole("//evil.example/phish", "CUSTOMER"), false);
  assert.equal(isPathAllowedForRole("https://evil.example", "ADMIN"), false);
  assert.equal(isPathAllowedForRole("/login", "CUSTOMER"), false);
  assert.equal(isPathAllowedForRole("/register", "CUSTOMER"), false);
  assert.equal(
    resolvePostLoginTarget("//evil.example", "ADMIN"),
    getDefaultHomeForRole("ADMIN")
  );
});
