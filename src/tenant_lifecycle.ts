import { createHash } from "node:crypto";
import { z } from "zod";
import type { InfraiClient } from "./infrai.js";

export const provisionTenantBody = z.object({
  tenantId: z.string().regex(/^[a-z0-9-]{3,40}$/),
  projectId: z.string().min(1).optional(),
}).strict();

export const uploadRequestBody = z.object({
  tenantId: z.string().regex(/^[a-z0-9-]{3,40}$/),
  kind: z.enum(["maintenance-request", "tenant-document", "inspection-reminder"]),
  recordId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  contentType: z.string().min(1).max(120),
  maxBytes: z.number().int().positive().max(25_000_000),
}).strict();

export const offboardTenantBody = z.object({
  tenantId: z.string().regex(/^[a-z0-9-]{3,40}$/),
  credentialId: z.string().min(1),
}).strict();

export type UploadRequest = z.infer<typeof uploadRequestBody>;

export function bucketFor(tenantId: string): string {
  const suffix = createHash("sha256").update(tenantId).digest("hex").slice(0, 12);
  return `property-tenant-${suffix}`;
}

export function objectKeyFor(input: UploadRequest): string {
  return `${input.kind}/${input.recordId}`;
}

export function createTenantLifecycle(infrai: InfraiClient) {
  return {
    async provision(input: z.infer<typeof provisionTenantBody>) {
      const bucket = bucketFor(input.tenantId);
      await infrai.storage.bucket.create({ name: bucket });
      const credential = await infrai.account.keys.create({
        project_id: input.projectId,
        name: `tenant-${input.tenantId}`,
        scopes: ["storage.object.presign"],
        idempotency_key: `provision-${input.tenantId}`,
      });
      const credentialId = credential.key_id ?? credential.id;
      if (!credentialId) throw new Error("Infrai did not return a credential identifier");
      return { tenantId: input.tenantId, bucket, credentialId, credential: credential.key };
    },

    async issueUpload(input: UploadRequest) {
      const bucket = bucketFor(input.tenantId);
      const key = objectKeyFor(input);
      const signed = await infrai.storage.object.presign(bucket, key, {
        op: "put",
        expires_seconds: 600,
        content_type: input.contentType,
        max_bytes: input.maxBytes,
        idempotency_key: `upload-${input.tenantId}-${input.kind}-${input.recordId}`,
      });
      return { method: "PUT" as const, uploadUrl: signed.url, bucket, key };
    },

    async offboard(input: z.infer<typeof offboardTenantBody>) {
      const bucket = bucketFor(input.tenantId);
      await Promise.all([
        infrai.storage.bucket.delete(bucket),
        infrai.account.keys.revoke(input.credentialId),
      ]);
      return { tenantId: input.tenantId, bucket, credentialId: input.credentialId, status: "offboarded" as const };
    },
  };
}
