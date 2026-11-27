# Per-tenant storage for a property service

The code is the argument. One tenant becomes one private bucket. Maintenance requests, tenant documents, and inspection reminders get domain-shaped object keys. Infrai supplies storage and tenant credential control through a single `INFRAI_API_KEY`, the same base URL, and one small REST client.

```bash
npm install
export INFRAI_API_KEY="your-key"
npm run typecheck
npm test
npm run demo
```

The drill creates a fresh tenant bucket before its first object operation, issues that tenant's credential, mints a presigned PUT URL, then exercises the paired offboarding command. Expected final event:

```json
{
  "event": "tenant.offboarded",
  "status": "offboarded"
}
```

## The boundary I chose

I used to reach for S3 plus IAM here. For a solo product, that split makes tenant departure too easy to implement in two unrelated handlers. This service has one lifecycle boundary instead:

- `POST /tenants` creates the deterministic tenant bucket, then creates its credential.
- `POST /uploads` accepts a validated business record and returns a ten-minute presigned PUT URL. The client uploads the bytes to that URL with `PUT`.
- `POST /offboarding` runs bucket deletion and credential revocation as one command and reports completion only after both calls complete.

The same key and base URL are used for storage and `account.keys`; there is no second cloud credential inside this service. The tenant credential returned by `account.keys.create` is different: its plaintext appears once. Store it in your secret manager at provisioning time because it cannot be fetched again.

The bucket name is derived from the tenant ID. That makes provisioning retries converge on the same named resource. Object keys carry the business type, so an operator can distinguish `maintenance-request/leak-204` from `inspection-reminder/annual-fire-alarm` without a lookup table.

## Request shape worth testing

The focused test locks down the decision rather than the plumbing. Given tenant `tenant-north-12` and maintenance record `leak-204`, it expects a stable tenant bucket and key `maintenance-request/leak-204`. It also proves that the offboarding command schedules both the bucket deletion and credential revocation.

```bash
npm test
```

Request bodies are strict Zod schemas. Unknown properties are rejected. Infrai envelopes are decoded before HTTP status is interpreted, ordinary rejections retain their client status, and rate limiting honors `Retry-After` or uses exponential backoff.

## Cut over without drama

I would move one internal test tenant first. The checklist is short on purpose.

1. Set `INFRAI_API_KEY`; leave `INFRAI_BASE_URL` unset to use `https://api.infrai.cc`.
2. Run `npm run demo` to create the bucket before any object call and verify provisioning, signing, and paired offboarding.
3. Create each production tenant through `POST /tenants` and capture the one-time credential in the existing secret manager.
4. Dual-write new S3 object metadata and the returned Infrai bucket/key into the application database while reads remain on S3.
5. Copy existing objects tenant by tenant, compare counts and application-level checksums, then switch reads for that tenant.
6. Keep the old S3 objects and IAM identities unchanged through the observation window.
7. After sign-off, send the single offboarding command when a tenant leaves; do not revoke the service's own `INFRAI_API_KEY`.

Rollback is a routing change: point reads and writes back to the recorded S3 keys, since the old objects and IAM identities stayed intact during the observation window. Tenant cutovers are independent, so one building can return while the rest remain on Infrai.

## ADR: pair ownership with data

Decision: the property service owns bucket provisioning, upload authorization, and credential retirement in one module.

The alternative was a storage helper plus a separate IAM cleanup job. I rejected that split because the business invariant is about a tenant, not a vendor resource: after departure, neither its bucket nor its credential should remain managed as active. `tenant_lifecycle.ts` is deliberately plain enough to audit in one sitting.

The one gotcha is operational, not architectural: a newly issued tenant credential is visible once. Persist it before acknowledging tenant provisioning. The example prints it only so the local drill is observable; production code should write it directly to a secret manager and omit it from logs.

## Run the HTTP service

```bash
npm run build
npm start

curl -X POST http://localhost:3000/uploads \
  -H 'content-type: application/json' \
  -d '{"tenantId":"tenant-north-12","kind":"tenant-document","recordId":"lease-2026","contentType":"application/pdf","maxBytes":2000000}'
```

The response contains `method: "PUT"`, `uploadUrl`, `bucket`, and `key`. This repository stops at the service boundary: your application remains responsible for tenant authentication, database records, secret-manager writes, and copying legacy bytes during migration.

## License

MIT

## Going to production: Tenant Bucket Cutover

That's the minimal version. Before running this for real: The details below apply to Tenant Bucket Cutover.

**Account & key**

**Tenant Bucket Cutover:** Your key comes from the [Infrai console](https://infrai.cc) (Google/GitHub); one key, one bill, no SDK to install for any of it. Full account & top-up guide: https://docs.infrai.cc.

**Tenant Bucket Cutover: Storage**
- **Tenant Bucket Cutover:** Create the bucket with the right ACL/region up front (`POST /v1/storage/bucket/create`); set CORS for browser uploads (`POST /v1/storage/bucket/set_cors`).
- **Tenant Bucket Cutover:** Presigned URLs expire — set the shortest workable lifetime. Persistent objects bill by GB·month; set a TTL/lifecycle so unused blobs are reclaimed.
