import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@vercel/blob", () => ({ get: vi.fn(), list: vi.fn(), put: vi.fn() }));

import { requireMonitorAuth } from "./_monitor-lib.js";

const ENV_KEYS = ["AUDIT_ADMIN_TOKEN", "AUDIT_ADMIN_WRITE_TOKEN", "AUDIT_ADMIN_TOKEN_PREVIOUS", "AUDIT_ADMIN_WRITE_TOKEN_PREVIOUS", "CRON_SECRET", "VERCEL"];

function responseHarness() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

function check(method, headers = {}) {
  const response = responseHarness();
  return { allowed: requireMonitorAuth({ method, headers }, response), status: response.statusCode };
}

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

describe("monitor auth", () => {
  it("takes the write token to POST once read and write tokens are split", () => {
    process.env.VERCEL = "1";
    process.env.AUDIT_ADMIN_TOKEN = "read-token";
    process.env.AUDIT_ADMIN_WRITE_TOKEN = "write-token";
    expect(check("GET", { "x-audit-token": "read-token" }).allowed).toBe(true);
    expect(check("POST", { "x-audit-token": "read-token" })).toEqual({ allowed: false, status: 401 });
    expect(check("POST", { "x-audit-token": "write-token" }).allowed).toBe(true);
  });

  it("accepts the previous token during a rotation", () => {
    process.env.VERCEL = "1";
    process.env.AUDIT_ADMIN_TOKEN = "new-token";
    process.env.AUDIT_ADMIN_TOKEN_PREVIOUS = "old-token";
    expect(check("GET", { "x-audit-token": "old-token" }).allowed).toBe(true);
    expect(check("POST", { "x-audit-token": "old-token" }).allowed).toBe(true);
  });

  it("keeps the cron secret and the single-token deployment working", () => {
    process.env.VERCEL = "1";
    process.env.AUDIT_ADMIN_TOKEN = "only-token";
    process.env.CRON_SECRET = "cron";
    expect(check("POST", { "x-audit-token": "only-token" }).allowed).toBe(true);
    expect(check("POST", { authorization: "Bearer cron" }).allowed).toBe(true);
    expect(check("GET", { "x-audit-token": "wrong" })).toEqual({ allowed: false, status: 401 });
  });

  it("fails closed when nothing is configured", () => {
    expect(check("GET")).toEqual({ allowed: false, status: 503 });
  });
});
