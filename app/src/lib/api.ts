// HTTP client with token persistence and transparent access-token refresh.

// 127.0.0.1 (not localhost): the server binds IPv4; localhost can resolve to ::1.
const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://127.0.0.1:8787";

let accessToken = localStorage.getItem("accessToken");
let refreshToken = localStorage.getItem("refreshToken");
let onUnauthenticated: () => void = () => {};

export function setTokens(access: string, refresh: string): void {
  accessToken = access;
  refreshToken = refresh;
  localStorage.setItem("accessToken", access);
  localStorage.setItem("refreshToken", refresh);
}

export function clearTokens(): void {
  accessToken = null;
  refreshToken = null;
  localStorage.removeItem("accessToken");
  localStorage.removeItem("refreshToken");
}

export function hasSession(): boolean {
  return refreshToken !== null;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function getRefreshToken(): string | null {
  return refreshToken;
}

/** Called when a refresh fails — the session is over. Set by the auth store. */
export function setUnauthenticatedHandler(fn: () => void): void {
  onUnauthenticated = fn;
}

export function wsUrl(): string {
  const url = new URL("/ws", BASE);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (accessToken) url.searchParams.set("token", accessToken);
  return url.toString();
}

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

let refreshInFlight: Promise<boolean> | null = null;

/** Single-flight refresh so parallel 401s don't burn multiple refresh tokens. */
export function tryRefresh(): Promise<boolean> {
  refreshInFlight ??= (async () => {
    try {
      if (!refreshToken) return false;
      const res = await fetch(`${BASE}/auth/refresh`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { accessToken: string; refreshToken: string };
      setTokens(data.accessToken, data.refreshToken);
      return true;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

async function doFetch(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${BASE}${path}`, {
    method,
    headers: {
      // Only with a body — Fastify 400s on bodyless requests typed as JSON.
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res = await doFetch(method, path, body);
  if (res.status === 401 && refreshToken) {
    if (await tryRefresh()) {
      res = await doFetch(method, path, body);
    } else {
      clearTokens();
      onUnauthenticated();
    }
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiRequestError(res.status, data.error ?? `request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

function authHeaders(): Record<string, string> {
  return accessToken ? { authorization: `Bearer ${accessToken}` } : {};
}

/** POST raw binary (attachment upload) with refresh-on-401. */
export async function apiUpload<T>(path: string, bytes: ArrayBuffer): Promise<T> {
  const send = () =>
    fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", ...authHeaders() },
      body: bytes,
    });
  let res = await send();
  if (res.status === 401 && refreshToken && (await tryRefresh())) res = await send();
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiRequestError(res.status, data.error ?? `upload failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

/** GET binary (attachment download) as a Blob, with refresh-on-401. */
export async function apiBlob(path: string): Promise<Blob> {
  const send = () => fetch(`${BASE}${path}`, { headers: authHeaders() });
  let res = await send();
  if (res.status === 401 && refreshToken && (await tryRefresh())) res = await send();
  if (!res.ok) throw new ApiRequestError(res.status, `download failed (${res.status})`);
  return res.blob();
}
