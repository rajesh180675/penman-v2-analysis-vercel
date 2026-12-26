import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const blob = vi.hoisted(() => ({ get: vi.fn(), list: vi.fn() }));
vi.mock("@vercel/blob", () => blob);

import handler from "./inspector.js";

function responseHarness() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

beforeEach(() => {
  process.env.BLOB_READ_WRITE_TOKEN = "configured";
  blob.get.mockReset();
  blob.list.mockReset();
  blob.list.mockResolvedValue({ blobs: [], hasMore: false });
});

afterEach(() => {
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.AUDIT_RUN_INSPECTOR_ENABLED;
});

describe("production run inspector handler", () => {
  it("serves nothing when the operator has switched it off", async () => {
    process.env.AUDIT_RUN_INSPECTOR_ENABLED = "false";
    const response = responseHarness();
    await handler({ method: "GET", query: { runId: "run-1" }, headers: {} }, response);
    expect(response.statusCode).toBe(404);
    expect(response.body.error).toMatch(/disabled/);
    // Refused before any stored run is read.
    expect(blob.list).not.toHaveBeenCalled();
    expect(blob.get).not.toHaveBeenCalled();
  });

  it("looks the run up when the switch is on (the default)", async () => {
    const response = responseHarness();
    await handler({ method: "GET", query: { runId: "run-1" }, headers: {} }, response);
    expect(response.statusCode).toBe(404);
    expect(response.body.error).toBe("Run not found.");
    expect(blob.list).toHaveBeenCalled();
  });
});
