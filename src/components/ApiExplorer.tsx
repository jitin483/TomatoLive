import React, { useState } from 'react';
import { Play, Server } from 'lucide-react';
import type { AuthSession } from '../types';

interface ApiSpec {
  group: string;
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  access: string;
  sampleBody?: string;
}

const API_CATALOG: ApiSpec[] = [
  { group: 'Authentication', method: 'POST', path: '/api/auth/register', access: 'Public', sampleBody: '{"email":"cust@test.com","password":"password12345","role":"CUSTOMER"}' },
  { group: 'Authentication', method: 'POST', path: '/api/auth/login', access: 'Public', sampleBody: '{"email":"cust@test.com","password":"password12345"}' },
  { group: 'Authentication', method: 'POST', path: '/api/auth/refresh', access: 'Public', sampleBody: '{"refreshToken":"<refresh-token>"}' },
  { group: 'Authentication', method: 'POST', path: '/api/auth/logout', access: 'Public', sampleBody: '{"refreshToken":"<refresh-token>"}' },
  { group: 'Authentication', method: 'GET', path: '/api/auth/me', access: 'Any role' },
  { group: 'Restaurant', method: 'PUT', path: '/api/restaurants/me', access: 'RESTAURANT', sampleBody: '{"name":"Spice Hub","latitude":28.61,"longitude":77.2}' },
  { group: 'Restaurant', method: 'GET', path: '/api/restaurants?page=0&size=20', access: 'Any role' },
  { group: 'Restaurant', method: 'POST', path: '/api/restaurants/me/menu', access: 'RESTAURANT', sampleBody: '{"name":"Thali","price":349.0,"available":true}' },
  { group: 'Restaurant', method: 'PUT', path: '/api/restaurants/me/menu/{itemId}', access: 'RESTAURANT', sampleBody: '{"name":"Thali","price":349.0,"available":false}' },
  { group: 'Restaurant', method: 'GET', path: '/api/restaurants/rest-spice-hub/menu?page=0&size=20', access: 'Any role' },
  { group: 'Restaurant', method: 'POST', path: '/api/restaurants/rest-spice-hub/quote', access: 'Any role', sampleBody: '{"itemIds":["item-thali"]}' },
  { group: 'Orders', method: 'POST', path: '/api/orders', access: 'CUSTOMER', sampleBody: '{"restaurantId":"rest-spice-hub","items":[{"menuItemId":"item-thali","quantity":1}],"deliveryLat":28.62,"deliveryLng":77.21}' },
  { group: 'Orders', method: 'GET', path: '/api/orders?page=0&size=20', access: 'CUSTOMER, RESTAURANT, ADMIN' },
  { group: 'Orders', method: 'GET', path: '/api/orders/{id}', access: 'Owner, assigned rider, ADMIN' },
  { group: 'Orders', method: 'POST', path: '/api/orders/{id}/status', access: 'RESTAURANT, RIDER, CUSTOMER, ADMIN', sampleBody: '{"status":"ACCEPTED"}' },
  { group: 'Payments', method: 'POST', path: '/api/payments/webhook', access: 'Public, signed', sampleBody: '{"id":"evt_1","type":"payment.succeeded","data":{"order_id":"order-1","amount":349.0}}' },
  { group: 'Payments', method: 'GET', path: '/api/payments/{orderId}', access: 'Order owner, ADMIN' },
  { group: 'Riders', method: 'PUT', path: '/api/riders/{id}', access: 'RIDER', sampleBody: '{"capacity":2}' },
  { group: 'Riders', method: 'GET', path: '/api/riders/{id}', access: 'RIDER' },
  { group: 'Riders', method: 'PUT', path: '/api/riders/{id}/availability', access: 'RIDER', sampleBody: '{"online":true}' },
  { group: 'Riders', method: 'POST', path: '/api/riders/{id}/location', access: 'RIDER', sampleBody: '{"lat":28.61,"lng":77.2,"accuracyMeters":10,"heading":90,"speedMps":5,"recordedAt":"2026-12-27T10:00:00Z"}' },
  { group: 'Dispatch', method: 'GET', path: '/api/riders/{id}/offers', access: 'RIDER' },
  { group: 'Dispatch', method: 'POST', path: '/api/riders/{id}/offers/{offerId}/accept', access: 'RIDER' },
  { group: 'Dispatch', method: 'POST', path: '/api/riders/{id}/offers/{offerId}/decline', access: 'RIDER' },
  { group: 'Dispatch', method: 'GET', path: '/api/dispatch/orders/{orderId}', access: 'Owner, assigned rider, ADMIN' },
  { group: 'Dispatch', method: 'POST', path: '/api/dispatch/orders/{orderId}/retry', access: 'ADMIN' },
  { group: 'Tracking', method: 'GET', path: '/api/orders/{id}/track', access: 'Order owner, ADMIN (SSE)' },
  { group: 'Tracking', method: 'GET', path: '/api/orders/{id}/snapshot', access: 'Order owner, ADMIN' },
  { group: 'Tracking', method: 'GET', path: '/api/orders/{id}/eta', access: 'Order owner, ADMIN' },
  { group: 'Support', method: 'POST', path: '/api/support/ask', access: 'CUSTOMER', sampleBody: '{"question":"Why is my order late?"}' },
  { group: 'Evaluator', method: 'POST', path: '/api/eval/actors', access: 'Public (test only)', sampleBody: '{"riders":1,"restaurants":1,"customers":1,"near":{"lat":28.6139,"lng":77.209},"rider_capacity":2}' },
];

interface ApiExplorerProps {
  baseUrl: string;
  onChangeBaseUrl: (next: string) => void;
  session: AuthSession | null;
}

export const ApiExplorer: React.FC<ApiExplorerProps> = ({
  baseUrl,
  onChangeBaseUrl,
  session,
}) => {
  const [selected, setSelected] = useState<ApiSpec>(API_CATALOG[6]);
  const [customPath, setCustomPath] = useState(selected.path);
  const [bodyText, setBodyText] = useState(selected.sampleBody || '');
  const [idempotency, setIdempotency] = useState('');
  const [responseText, setResponseText] = useState('');
  const [responseMeta, setResponseMeta] = useState<{ status: number; correlationId?: string; ms: number } | null>(null);
  const [running, setRunning] = useState(false);

  const pickSpec = (spec: ApiSpec) => {
    setSelected(spec);
    setCustomPath(spec.path.replace('{id}', session?.userId || 'order-1'));
    setBodyText(spec.sampleBody || '');
    setResponseText('');
    setResponseMeta(null);
  };

  const runRequest = async () => {
    setRunning(true);
    const start = performance.now();
    try {
      const cleanBase = baseUrl.trim().replace(/\/$/, '');
      const headers: Record<string, string> = {};
      if (session?.accessToken) headers['Authorization'] = `Bearer ${session.accessToken}`;
      if (selected.method !== 'GET' && bodyText.trim()) headers['Content-Type'] = 'application/json';
      if (idempotency.trim()) headers['Idempotency-Key'] = idempotency.trim();

      const res = await fetch(`${cleanBase}${customPath}`, {
        method: selected.method,
        headers,
        body: selected.method !== 'GET' && bodyText.trim() ? bodyText : undefined,
      });
      const text = await res.text();
      let formatted = text;
      try {
        formatted = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // plain text or SSE
      }
      setResponseMeta({
        status: res.status,
        correlationId: res.headers.get('x-correlation-id') || undefined,
        ms: Math.round(performance.now() - start),
      });
      setResponseText(formatted || '(empty body)');
    } catch (err) {
      setResponseMeta({ status: 0, ms: Math.round(performance.now() - start) });
      setResponseText(err instanceof Error ? err.message : 'Network request failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-[#E6E1DA] pb-4 md:flex-row md:items-end">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#171412]">API reference & tester</h1>
          <p className="mt-1 text-sm text-[#6B635B]">
            All {API_CATALOG.length} endpoints from the Tomato Live API Guide, live against the built-in server or your local gateway.
          </p>
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-[#E6E1DA] bg-white px-3 py-1.5">
          <Server className="h-4 w-4 text-[#6B635B] shrink-0" />
          <label htmlFor="gateway-url" className="text-xs font-medium text-[#6B635B] whitespace-nowrap">
            Gateway:
          </label>
          <input
            id="gateway-url"
            type="text"
            value={baseUrl}
            onChange={(e) => onChangeBaseUrl(e.target.value)}
            placeholder="Built-in (/api)"
            className="w-44 bg-transparent font-mono text-xs text-[#171412] focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Endpoint Directory */}
        <div className="max-h-[620px] overflow-y-auto rounded-xl border border-[#E6E1DA] bg-white lg:col-span-5">
          <div className="divide-y divide-[#E6E1DA]">
            {API_CATALOG.map((spec) => {
              const active = spec.path === selected.path && spec.method === selected.method;
              return (
                <button
                  key={`${spec.method}-${spec.path}`}
                  type="button"
                  onClick={() => pickSpec(spec)}
                  className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors ${
                    active ? 'bg-[#FAF9F7]' : 'hover:bg-[#FAF9F7]'
                  }`}
                >
                  <span
                    className={`mt-0.5 w-11 shrink-0 font-mono text-[11px] font-bold ${
                      spec.method === 'GET'
                        ? 'text-[#15803D]'
                        : spec.method === 'POST'
                          ? 'text-[#DC2626]'
                          : 'text-[#B45309]'
                    }`}
                  >
                    {spec.method}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs font-medium text-[#171412]">
                      {spec.path}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#6B635B]">
                      {spec.group} · {spec.access}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Interactive Request Runner */}
        <div className="space-y-4 rounded-xl border border-[#E6E1DA] bg-white p-6 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs text-[#6B635B]">
                {selected.group} · {selected.access}
              </p>
              <h2 className="mt-0.5 font-mono text-sm font-bold text-[#171412]">
                {selected.method} {selected.path}
              </h2>
            </div>
            <button
              type="button"
              onClick={runRequest}
              disabled={running}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#DC2626] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" /> {running ? 'Sending...' : 'Send request'}
            </button>
          </div>

          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-[#171412]">Request path</label>
              <input
                type="text"
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                className="w-full rounded-lg border border-[#E6E1DA] bg-[#FAF9F7] px-3 py-2 font-mono text-xs focus:border-[#171412] focus:outline-none"
              />
            </div>

            {selected.path === '/api/orders' && selected.method === 'POST' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-[#171412]">
                  Idempotency-Key header
                </label>
                <input
                  type="text"
                  value={idempotency}
                  onChange={(e) => setIdempotency(e.target.value)}
                  placeholder="unique-order-key-1"
                  className="w-full rounded-lg border border-[#E6E1DA] bg-[#FAF9F7] px-3 py-2 font-mono text-xs focus:border-[#171412] focus:outline-none"
                />
              </div>
            )}

            {selected.method !== 'GET' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-[#171412]">JSON body</label>
                <textarea
                  rows={5}
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  className="w-full rounded-lg border border-[#E6E1DA] bg-[#FAF9F7] p-3 font-mono text-xs focus:border-[#171412] focus:outline-none"
                />
              </div>
            )}
          </div>

          <div className="border-t border-[#E6E1DA] pt-4">
            <div className="mb-2 flex items-center justify-between text-xs text-[#6B635B]">
              <span className="font-medium text-[#171412]">Response</span>
              {responseMeta && (
                <span className="font-mono tabular-nums">
                  HTTP {responseMeta.status} · {responseMeta.ms}ms
                  {responseMeta.correlationId ? ` · ${responseMeta.correlationId.slice(0, 8)}` : ''}
                </span>
              )}
            </div>
            <pre className="max-h-72 overflow-auto rounded-lg border border-[#E6E1DA] bg-[#171412] p-4 font-mono text-xs text-[#FAF9F7]">
              {responseText || 'Click "Send request" to inspect live server output.'}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
