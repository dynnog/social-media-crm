export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  /** Case-insensitive. */
  header(name: string): string | null;
  /** Parsed JSON, or `null` if the body was not JSON. */
  body: unknown;
}

/** Everything that talks to a platform goes through this, so tests can replace it. */
export type HttpClient = (request: HttpRequest) => Promise<HttpResponse>;

/** No usable answer arrived. The request may or may not have been carried out. */
export class HttpNetworkError extends Error {
  override readonly name = 'HttpNetworkError';

  /** Takes the host only: full URLs can contain access tokens. */
  constructor(readonly host: string) {
    super(`No response from ${host}`);
  }
}

export function createFetchClient(options: { timeoutMs?: number } = {}): HttpClient {
  return async ({ method, url, headers, body }) => {
    try {
      const response = await fetch(url, {
        method,
        ...(headers && { headers }),
        ...(body !== undefined && { body }),
        // Following a redirect could hand credentials to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Left as null: gateways answer errors with HTML.
      }
      return {
        status: response.status,
        header: (name) => response.headers.get(name),
        body: parsed,
      };
    } catch {
      // The original error is dropped on purpose, because it can quote the URL.
      throw new HttpNetworkError(new URL(url).host);
    }
  };
}

export type Params = Record<string, string | number | undefined>;

/** Encodes spaces as `%20`, which every platform accepts; X does not accept `+`. */
export function encodeParams(params: Params): string {
  return Object.entries(params)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
}

export function withQuery(url: string, params: Params): string {
  const query = encodeParams(params);
  return query ? `${url}?${query}` : url;
}

export const FORM_HEADERS = { 'content-type': 'application/x-www-form-urlencoded' };
