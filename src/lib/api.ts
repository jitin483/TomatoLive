import type { ApiErrorShape, AuthSession, TrackingEventLog } from '../types';

export class TomatoApiError extends Error {
  status: number;
  code: string;
  correlationId?: string;
  details: string[];

  constructor(payload: Partial<ApiErrorShape> & { status: number; message: string }) {
    super(payload.message);
    this.name = 'TomatoApiError';
    this.status = payload.status;
    this.code = payload.code || 'API_ERROR';
    this.correlationId = payload.correlationId;
    this.details = Array.isArray(payload.details) ? payload.details : [];
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  baseUrl?: string;
  session?: AuthSession | null;
  onSessionRefresh?: (updated: AuthSession) => void;
}

function normalizeUrl(baseUrl: string | undefined, path: string): string {
  const cleanBase = (baseUrl || '').trim().replace(/\/$/, '');
  return `${cleanBase}${path}`;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, headers = {}, baseUrl, session, onSessionRefresh } = options;

  const exec = async (token?: string) => {
    const reqHeaders: Record<string, string> = { ...headers };
    if (body !== undefined) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (token) {
      reqHeaders['Authorization'] = `Bearer ${token}`;
    }
    return fetch(normalizeUrl(baseUrl, path), {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  };

  let res = await exec(session?.accessToken);

  // Automatic single-use refresh token rotation on 401
  if (res.status === 401 && session?.refreshToken && onSessionRefresh && !path.startsWith('/api/auth/')) {
    const refreshRes = await fetch(normalizeUrl(baseUrl, '/api/auth/refresh'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: session.refreshToken }),
    });
    if (refreshRes.ok) {
      const refreshed = (await refreshRes.json()) as {
        userId: string;
        accessToken: string;
        refreshToken: string;
        expiresIn: number;
      };
      const updatedSession: AuthSession = {
        ...session,
        userId: refreshed.userId || session.userId,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        expiresAt: Date.now() + (refreshed.expiresIn || 900) * 1000,
      };
      onSessionRefresh(updatedSession);
      res = await exec(updatedSession.accessToken);
    }
  }

  if (res.status === 204 || res.status === 202) {
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return undefined as T;
    }
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    if (data && typeof data === 'object') {
      const err = data as Partial<ApiErrorShape>;
      throw new TomatoApiError({
        status: res.status,
        code: err.code || `HTTP_${res.status}`,
        message: err.message || `Request failed with status ${res.status}`,
        correlationId: err.correlationId,
        details: err.details,
      });
    }
    throw new TomatoApiError({
      status: res.status,
      code: `HTTP_${res.status}`,
      message: typeof data === 'string' && data ? data : `Request failed with status ${res.status}`,
    });
  }

  return data as T;
}

/**
 * Bearer-authenticated SSE client using fetch ReadableStream so access tokens
 * stay in the Authorization header (never exposed in URL query strings).
 */
export function subscribeOrderTracking(params: {
  orderId: string;
  baseUrl?: string;
  accessToken: string;
  lastEventId?: string | null;
  onEvent: (evt: TrackingEventLog) => void;
  onStateChange: (state: 'connecting' | 'live' | 'closed' | 'error') => void;
}): () => void {
  const controller = new AbortController();
  const { orderId, baseUrl, accessToken, lastEventId, onEvent, onStateChange } = params;

  onStateChange('connecting');

  (async () => {
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'text/event-stream',
      };
      if (lastEventId) {
        headers['Last-Event-ID'] = lastEventId;
      }
      const res = await fetch(normalizeUrl(baseUrl, `/api/orders/${orderId}/track`), {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        onStateChange('error');
        return;
      }
      onStateChange('live');

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          if (!frame.trim() || frame.startsWith(':')) continue;
          let eventName = 'message';
          let eventId: string | undefined;
          const dataLines: string[] = [];

          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('id:')) {
              eventId = line.slice(3).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }

          if (dataLines.length === 0) continue;
          const rawData = dataLines.join('\n');
          let parsed: unknown = rawData;
          try {
            parsed = JSON.parse(rawData);
          } catch {
            // keep string
          }
          onEvent({
            id: eventId,
            event: eventName,
            data: parsed,
            receivedAt: new Date().toISOString(),
          });
        }
      }
      if (!controller.signal.aborted) {
        onStateChange('closed');
      }
    } catch {
      if (!controller.signal.aborted) {
        onStateChange('error');
      }
    }
  })();

  return () => {
    controller.abort();
  };
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);
}

export function formatEta(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return 'Unavailable';
  const mins = Math.max(1, Math.round(seconds / 60));
  return `${mins} min`;
}

export function formatShortTime(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function generateIdempotencyKey(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return 'ord-' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
