const DEFAULT_BASE_URL = "https://api.infrai.cc";

type Method = "GET" | "POST" | "DELETE";

type InfraiEnvelope<T> = {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string; hint?: string };
  metadata?: unknown;
};

export class InfraiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: InfraiEnvelope<unknown>["error"];

  constructor(
    code: string,
    status: number,
    details?: InfraiEnvelope<unknown>["error"],
  ) {
    super(details?.hint ?? details?.message ?? code);
    this.name = "InfraiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export type FetchLike = typeof fetch;

export function createInfraiClient(options: {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
  sleep?: (milliseconds: number) => Promise<void>;
}) {
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds)));

  async function call<T>(method: Method, path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      let envelope: InfraiEnvelope<T>;
      try {
        envelope = (await response.json()) as InfraiEnvelope<T>;
      } catch {
        throw new InfraiError("INVALID_RESPONSE", response.status);
      }

      if (response.status === 429 && attempt < 3) {
        const retryAfter = Number(response.headers.get("retry-after"));
        const delay = Number.isFinite(retryAfter) && retryAfter >= 0
          ? retryAfter * 1_000
          : 250 * 2 ** attempt;
        await sleep(delay);
        continue;
      }

      if (!envelope.ok) {
        throw new InfraiError(envelope.error?.code ?? "INFRAI_REJECTED", response.status, envelope.error);
      }
      if (response.status >= 500) {
        throw new InfraiError("UPSTREAM_RESPONSE", response.status);
      }
      return envelope.data as T;
    }
    throw new InfraiError("RETRY_LIMIT", 429);
  }

  return {
    storage: {
      bucket: {
        create: (body: { name: string }) =>
          call<unknown>("POST", "/v1/storage/bucket/create", body),
        delete: (bucket: string) =>
          call<unknown>("DELETE", `/v1/storage/bucket/delete/${encodeURIComponent(bucket)}`),
      },
      object: {
        presign: (
          bucket: string,
          key: string,
          body: {
            op: "get" | "put";
            expires_seconds?: number;
            content_type?: string;
            max_bytes?: number;
            response_disposition?: string;
            idempotency_key?: string;
          },
        ) => call<{ url: string }>(
          "POST",
          `/v1/storage/object/presign/${encodeURIComponent(bucket)}/${encodeURIComponent(key)}`,
          body,
        ),
      },
    },
    account: {
      keys: {
        create: (body: { project_id?: string; name?: string; scopes?: string[]; idempotency_key?: string }) =>
          call<{ key_id?: string; id?: string; key: string }>("POST", "/v1/account/keys/create", body),
        revoke: (id: string) =>
          call<unknown>("DELETE", `/v1/account/keys/revoke/${encodeURIComponent(id)}`),
      },
    },
  };
}

export type InfraiClient = ReturnType<typeof createInfraiClient>;
