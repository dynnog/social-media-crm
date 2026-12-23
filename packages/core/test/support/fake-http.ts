import type { HttpClient, HttpRequest, HttpResponse } from '../../src/index.js';

export interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface SeenRequest extends HttpRequest {
  path: string;
  /** From the query string and, for forms and JSON, the body. */
  params: Record<string, unknown>;
}

function readParams(request: HttpRequest): Record<string, unknown> {
  const query = Object.fromEntries(new URL(request.url).searchParams);
  if (!request.body) return query;
  const isJson = request.headers?.['content-type'] === 'application/json';
  const body = isJson
    ? (JSON.parse(request.body) as Record<string, unknown>)
    : Object.fromEntries(new URLSearchParams(request.body));
  return { ...query, ...body };
}

/** An `HttpClient` answered by `handler`, which may throw to simulate a network failure. */
export function fakeHttp(handler: (request: SeenRequest) => FakeReply) {
  const requests: SeenRequest[] = [];
  const http: HttpClient = async (request): Promise<HttpResponse> => {
    const { host, pathname } = new URL(request.url);
    const seen = { ...request, path: `${host}${pathname}`, params: readParams(request) };
    requests.push(seen);
    const { status = 200, headers = {}, body = null } = handler(seen);
    return { status, header: (name) => headers[name.toLowerCase()] ?? null, body };
  };
  return { http, requests };
}
