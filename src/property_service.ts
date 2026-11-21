import { createServer, type ServerResponse } from "node:http";
import { ZodError } from "zod";
import { createInfraiClient, InfraiError } from "./infrai.js";
import {
  createTenantLifecycle,
  offboardTenantBody,
  provisionTenantBody,
  uploadRequestBody,
} from "./tenant_lifecycle.js";

const apiKey = process.env.INFRAI_API_KEY;
if (!apiKey) throw new Error("Set INFRAI_API_KEY before starting the service");

const infrai = createInfraiClient({ apiKey, baseUrl: process.env.INFRAI_BASE_URL });
const lifecycle = createTenantLifecycle(infrai);

async function readJson(request: AsyncIterable<Uint8Array>): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

const server = createServer(async (request, response) => {
  try {
    if (request.method === "POST" && request.url === "/tenants") {
      return send(response, 201, await lifecycle.provision(provisionTenantBody.parse(await readJson(request))));
    }
    if (request.method === "POST" && request.url === "/uploads") {
      return send(response, 200, await lifecycle.issueUpload(uploadRequestBody.parse(await readJson(request))));
    }
    if (request.method === "POST" && request.url === "/offboarding") {
      return send(response, 200, await lifecycle.offboard(offboardTenantBody.parse(await readJson(request))));
    }
    return send(response, 404, { error: "route_not_found" });
  } catch (error) {
    if (error instanceof ZodError) return send(response, 400, { error: "invalid_request", issues: error.issues });
    if (error instanceof InfraiError) {
      const status = error.status >= 400 && error.status < 500 ? error.status : 502;
      return send(response, status, { error: error.code, message: error.message });
    }
    return send(response, 500, { error: "service_error" });
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => console.log(`Property service listening on http://localhost:${port}`));
