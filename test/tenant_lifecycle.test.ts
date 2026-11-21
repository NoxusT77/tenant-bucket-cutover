import assert from "node:assert/strict";
import test from "node:test";
import type { InfraiClient } from "../src/infrai.js";
import { bucketFor, createTenantLifecycle, objectKeyFor } from "../src/tenant_lifecycle.js";

test("one tenant maps to one stable bucket and a domain-shaped object key", () => {
  assert.equal(bucketFor("tenant-north-12"), bucketFor("tenant-north-12"));
  assert.notEqual(bucketFor("tenant-north-12"), bucketFor("tenant-south-34"));
  assert.equal(objectKeyFor({
    tenantId: "tenant-north-12",
    kind: "maintenance-request",
    recordId: "leak-204",
    contentType: "image/jpeg",
    maxBytes: 500_000,
  }), "maintenance-request/leak-204");
});

test("offboarding always schedules bucket deletion and credential revocation together", async () => {
  const calls: string[] = [];
  const infrai = {
    storage: {
      bucket: {
        create: async () => undefined,
        delete: async (bucket: string) => { calls.push(`bucket:${bucket}`); },
      },
      object: { presign: async () => ({ url: "https://upload.example/signed" }) },
    },
    account: {
      keys: {
        create: async () => ({ id: "credential-1", key: "issued-once" }),
        revoke: async (id: string) => { calls.push(`credential:${id}`); },
      },
    },
  } as InfraiClient;

  const result = await createTenantLifecycle(infrai).offboard({
    tenantId: "tenant-north-12",
    credentialId: "credential-1",
  });

  assert.deepEqual(calls.sort(), [
    `bucket:${bucketFor("tenant-north-12")}`,
    "credential:credential-1",
  ].sort());
  assert.equal(result.status, "offboarded");
});
