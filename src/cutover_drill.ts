import { createInfraiClient } from "./infrai.js";
import { createTenantLifecycle } from "./tenant_lifecycle.js";

const apiKey = process.env.INFRAI_API_KEY;
if (!apiKey) throw new Error("Set INFRAI_API_KEY before running the drill");

const lifecycle = createTenantLifecycle(createInfraiClient({
  apiKey,
  baseUrl: process.env.INFRAI_BASE_URL,
}));

const tenantId = `cutover-${Date.now()}`;
const provisioned = await lifecycle.provision({ tenantId });
console.log(JSON.stringify({ event: "tenant.provisioned", ...provisioned }, null, 2));

const upload = await lifecycle.issueUpload({
  tenantId,
  kind: "inspection-reminder",
  recordId: "annual-fire-alarm",
  contentType: "application/pdf",
  maxBytes: 2_000_000,
});
console.log(JSON.stringify({ event: "upload.authorized", ...upload }, null, 2));

const offboarded = await lifecycle.offboard({ tenantId, credentialId: provisioned.credentialId });
console.log(JSON.stringify({ event: "tenant.offboarded", ...offboarded }, null, 2));
