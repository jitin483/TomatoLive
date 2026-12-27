import React, { useEffect, useRef, useState } from 'react';
import {
  Send,
  RefreshCw,
  CreditCard,
  XCircle,
  MessageSquare,
  Radio,
  Clock,
  Truck,
} from 'lucide-react';
import {
  apiRequest,
  formatEta,
  formatInr,
  formatShortTime,
  subscribeOrderTracking,
  TomatoApiError,
} from '../lib/api';
import { DelhiMap } from './DelhiMap';
import type {
  AuthSession,
  DispatchInfo,
  Order,
  OrderStatus,
  PaymentInfo,
  Restaurant,
  SupportResponse,
  TrackingEventLog,
  TrackingSnapshot,
} from '../types';

interface OrderTrackingViewProps {
  session: AuthSession | null;
  baseUrl: string;
  restaurants: Restaurant[];
  selectedOrderId: string | null;
  onSelectOrder: (id: string) => void;
  onSessionRefresh: (s: AuthSession) => void;
  onRequireAuth: (mode?: 'login' | 'register' | 'eval') => void;
}

const FLOW_STEPS: OrderStatus[] = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];

export const OrderTrackingView: React.FC<OrderTrackingViewProps> = ({
  session,
  baseUrl,
  restaurants,
  selectedOrderId,
  onSelectOrder,
  onSessionRefresh,
  onRequireAuth,
}) => {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(false);
  const [snapshot, setSnapshot] = useState<TrackingSnapshot | null>(null);
  const [payment, setPayment] = useState<PaymentInfo | null>(null);
  const [dispatch, setDispatch] = useState<DispatchInfo | null>(null);
  const [sseState, setSseState] = useState<'connecting' | 'live' | 'closed' | 'error'>('closed');
  const [eventLog, setEventLog] = useState<TrackingEventLog[]>([]);
  const [riderTrail, setRiderTrail] = useState<Array<{ lat: number; lng: number }>>([]);
  const [actionMsg, setActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [question, setQuestion] = useState('');
  const [supportThread, setSupportThread] = useState<
    Array<{ from: 'user' | 'support'; text: string; delayReason?: string }>
  >([]);
  const [asking, setAsking] = useState(false);
  const lastEventIdRef = useRef<string | null>(null);

  const loadOrders = async () => {
    if (!session) return;
    setLoading(true);
    try {
      const list = await apiRequest<Order[]>('/api/orders?page=0&size=30', {
        baseUrl,
        session,
        onSessionRefresh,
      });
      setOrders(list);
      if (!selectedOrderId && list.length > 0) {
        onSelectOrder(list[0].id);
      }
    } catch {
      setOrders([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOrders();
  }, [session?.userId, session?.accessToken, baseUrl]);

  const activeOrder = orders.find((o) => o.id === selectedOrderId) || null;
  const activeRestaurant = activeOrder
    ? restaurants.find((r) => r.id === activeOrder.restaurantId) || null
    : null;

  const loadOrderDetails = async (orderId: string) => {
    if (!session) return;
    try {
      const snap = await apiRequest<TrackingSnapshot>(`/api/orders/${orderId}/snapshot`, {
        baseUrl,
        session,
        onSessionRefresh,
      });
      setSnapshot(snap);
      if (snap.location) {
        setRiderTrail([{ lat: snap.location.lat, lng: snap.location.lng }]);
      }
    } catch {
      setSnapshot(null);
    }

    try {
      const pay = await apiRequest<PaymentInfo>(`/api/payments/${orderId}`, {
        baseUrl,
        session,
        onSessionRefresh,
      });
      setPayment(pay);
    } catch {
      setPayment(null);
    }

    try {
      const disp = await apiRequest<DispatchInfo>(`/api/dispatch/orders/${orderId}`, {
        baseUrl,
        session,
        onSessionRefresh,
      });
      setDispatch(disp);
    } catch {
      setDispatch(null);
    }
  };

  useEffect(() => {
    if (!session || !selectedOrderId) return;
    setEventLog([]);
    setRiderTrail([]);
    setActionMsg(null);
    setSupportThread([]);
    lastEventIdRef.current = null;
    loadOrderDetails(selectedOrderId);

    const stop = subscribeOrderTracking({
      orderId: selectedOrderId,
      baseUrl,
      accessToken: session.accessToken,
      onStateChange: setSseState,
      onEvent: (evt) => {
        if (evt.id) lastEventIdRef.current = evt.id;
        setEventLog((prev) => [evt, ...prev].slice(0, 30));

        if (evt.event === 'snapshot' && evt.data && typeof evt.data === 'object') {
          const snap = evt.data as TrackingSnapshot;
          setSnapshot(snap);
          if (snap.location) {
            setRiderTrail((prev) => [...prev.slice(-24), { lat: snap.location!.lat, lng: snap.location!.lng }]);
          }
          loadOrders();
          apiRequest<PaymentInfo>(`/api/payments/${selectedOrderId}`, {
            baseUrl,
            session,
            onSessionRefresh,
          })
            .then(setPayment)
            .catch(() => {});
          apiRequest<DispatchInfo>(`/api/dispatch/orders/${selectedOrderId}`, {
            baseUrl,
            session,
            onSessionRefresh,
          })
            .then(setDispatch)
            .catch(() => {});
        } else if (evt.event === 'location' && evt.data && typeof evt.data === 'object') {
          const loc = evt.data as { lat: number; lng: number; recordedAt: string; heading?: number; speedMps?: number };
          setSnapshot((prev) => (prev ? { ...prev, location: loc } : prev));
          setRiderTrail((prev) => [...prev.slice(-24), { lat: loc.lat, lng: loc.lng }]);
        } else if (evt.event === 'eta' && evt.data && typeof evt.data === 'object') {
          const eta = evt.data as TrackingSnapshot['eta'];
          setSnapshot((prev) => (prev ? { ...prev, eta } : prev));
        } else if (evt.event === 'status' && evt.data && typeof evt.data === 'object') {
          const st = evt.data as { status: OrderStatus; riderId?: string | null; at?: string };
          setSnapshot((prev) =>
            prev
              ? {
                  ...prev,
                  status: st.status,
                  riderId: st.riderId !== undefined ? st.riderId : prev.riderId,
                  statusSince: st.at || prev.statusSince,
                }
              : prev
          );
          setOrders((prev) =>
            prev.map((o) => (o.id === selectedOrderId ? { ...o, status: st.status } : o))
          );
          apiRequest<DispatchInfo>(`/api/dispatch/orders/${selectedOrderId}`, {
            baseUrl,
            session,
            onSessionRefresh,
          })
            .then(setDispatch)
            .catch(() => {});
        }
      },
    });

    return stop;
  }, [selectedOrderId, session?.accessToken, baseUrl]);

  const handleSimulatePayment = async () => {
    if (!session || !activeOrder) return;
    setActionMsg(null);
    try {
      const res = await apiRequest<{ status: string; eventId: string }>(
        `/api/payments/${activeOrder.id}/simulate-webhook`,
        {
          method: 'POST',
          baseUrl,
          session,
          onSessionRefresh,
          body: {},
        }
      );
      setActionMsg({
        type: 'ok',
        text: `Signed HMAC-SHA256 webhook ${res.eventId} processed (${res.status}).`,
      });
      loadOrderDetails(activeOrder.id);
      loadOrders();
    } catch (err) {
      setActionMsg({
        type: 'err',
        text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Webhook failed.',
      });
    }
  };

  const handleCancelOrder = async () => {
    if (!session || !activeOrder) return;
    setActionMsg(null);
    try {
      await apiRequest(`/api/orders/${activeOrder.id}/status`, {
        method: 'POST',
        baseUrl,
        session,
        onSessionRefresh,
        body: { status: 'CANCELLED' },
      });
      setActionMsg({ type: 'ok', text: `Order ${activeOrder.id} cancelled.` });
      loadOrders();
      loadOrderDetails(activeOrder.id);
    } catch (err) {
      setActionMsg({
        type: 'err',
        text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Cancel failed.',
      });
    }
  };

  const handleAskSupport = async (promptText?: string) => {
    const q = (promptText ?? question).trim();
    if (!session || !q || !activeOrder) return;
    setSupportThread((prev) => [...prev, { from: 'user', text: q }]);
    if (!promptText) setQuestion('');
    setAsking(true);
    try {
      const res = await apiRequest<SupportResponse>('/api/support/ask', {
        method: 'POST',
        baseUrl,
        session,
        onSessionRefresh,
        body: { question: q, orderId: activeOrder.id },
      });
      setSupportThread((prev) => [
        ...prev,
        { from: 'support', text: res.answer, delayReason: res.delayReason },
      ]);
    } catch (err) {
      setSupportThread((prev) => [
        ...prev,
        {
          from: 'support',
          text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Support request failed.',
        },
      ]);
    } finally {
      setAsking(false);
    }
  };

  if (!session) {
    return (
      <div className="rounded-xl border border-[#E6E1DA] bg-white p-12 text-center">
        <h2 className="font-display text-2xl font-bold text-[#171412]">Track your live orders</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-[#6B635B]">
          Sign in or provision test actors to inspect Server-Sent Events tracking, payment webhooks,
          and rule-based support diagnostics.
        </p>
        <div className="mt-6 flex justify-center gap-3">
          <button
            type="button"
            onClick={() => onRequireAuth('login')}
            className="rounded-lg bg-[#DC2626] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#B91C1C]"
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => onRequireAuth('eval')}
            className="rounded-lg border border-[#E6E1DA] bg-white px-5 py-2.5 text-sm font-semibold text-[#171412] hover:border-[#171412]"
          >
            Provision test actors
          </button>
        </div>
      </div>
    );
  }

  const currentStatus: OrderStatus = snapshot?.status || activeOrder?.status || 'PLACED';
  const currentStepIdx = FLOW_STEPS.indexOf(currentStatus);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E6E1DA] pb-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-[#171412]">
            Orders & live tracking
          </h1>
          <p className="mt-1 text-sm text-[#6B635B]">
            Real-time SSE stream, signed payment state, dispatch progress, and rule-based support.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            loadOrders();
            if (selectedOrderId) loadOrderDetails(selectedOrderId);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E6E1DA] bg-white px-3.5 py-2 text-xs font-semibold text-[#171412] hover:border-[#171412] whitespace-nowrap"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Order History Sidebar */}
        <aside className="overflow-hidden rounded-xl border border-[#E6E1DA] bg-white lg:col-span-4">
          <div className="border-b border-[#E6E1DA] px-4 py-3">
            <h2 className="font-display text-sm font-semibold text-[#171412]">
              Your orders ({orders.length})
            </h2>
          </div>
          {loading ? (
            <div className="p-6 text-center text-sm text-[#6B635B]">Loading orders...</div>
          ) : orders.length === 0 ? (
            <div className="p-6 text-center text-sm text-[#6B635B]">
              No orders yet for {session.email}. Place one from the Marketplace.
            </div>
          ) : (
            <div className="divide-y divide-[#E6E1DA]">
              {orders.map((ord) => {
                const selected = ord.id === selectedOrderId;
                return (
                  <button
                    key={ord.id}
                    type="button"
                    onClick={() => onSelectOrder(ord.id)}
                    className={`w-full px-4 py-3.5 text-left transition-colors ${
                      selected ? 'bg-[#FAF9F7]' : 'bg-white hover:bg-[#FAF9F7]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-sm font-semibold text-[#171412] truncate">
                        {ord.restaurantName}
                      </span>
                      <span className="font-mono text-xs font-semibold text-[#171412] tabular-nums shrink-0">
                        {formatInr(ord.total)}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-xs text-[#6B635B]">
                      <span className="font-mono">{ord.id}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          ord.status === 'DELIVERED'
                            ? 'font-medium text-[#15803D]'
                            : ord.status === 'CANCELLED'
                              ? 'font-medium text-[#B91C1C]'
                              : 'font-medium text-[#171412]'
                        }
                      >
                        {ord.status}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Live Tracking Detail */}
        <section className="space-y-6 lg:col-span-8">
          {!activeOrder ? (
            <div className="rounded-xl border border-[#E6E1DA] bg-white p-10 text-center text-sm text-[#6B635B]">
              Select an order to open its live tracking stream.
            </div>
          ) : (
            <>
              {/* Header + Stepper */}
              <div className="rounded-xl border border-[#E6E1DA] bg-white p-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-[#6B635B]">
                      <span className="font-mono">{activeOrder.id}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Radio className={`h-3 w-3 ${sseState === 'live' ? 'text-[#15803D]' : 'text-[#6B635B]'}`} />
                        Stream {sseState}
                      </span>
                    </div>
                    <h2 className="mt-1 font-display text-xl font-bold text-[#171412]">
                      {activeOrder.restaurantName} — {currentStatus}
                    </h2>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {payment?.status !== 'SUCCEEDED' && currentStatus !== 'CANCELLED' && (
                      <button
                        type="button"
                        onClick={handleSimulatePayment}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#DC2626] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B91C1C] whitespace-nowrap"
                      >
                        <CreditCard className="h-3.5 w-3.5" /> Verify payment webhook
                      </button>
                    )}
                    {session.role === 'CUSTOMER' && currentStatus === 'PLACED' && (
                      <button
                        type="button"
                        onClick={handleCancelOrder}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#E6E1DA] bg-white px-3.5 py-2 text-xs font-semibold text-[#B91C1C] hover:border-[#B91C1C] whitespace-nowrap"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Cancel order
                      </button>
                    )}
                  </div>
                </div>

                {actionMsg && (
                  <div
                    className={`rounded-lg border px-3.5 py-2 text-xs ${
                      actionMsg.type === 'ok'
                        ? 'border-emerald-200 bg-emerald-50 text-[#15803D]'
                        : 'border-red-200 bg-red-50 text-[#B91C1C]'
                    }`}
                  >
                    {actionMsg.text}
                  </div>
                )}

                {/* Progress Bar */}
                {currentStatus !== 'CANCELLED' ? (
                  <div className="grid grid-cols-5 gap-2">
                    {FLOW_STEPS.map((step, idx) => {
                      const done = currentStepIdx >= idx;
                      return (
                        <div key={step} className="space-y-1.5">
                          <div
                            className={`h-1.5 rounded-full transition-colors ${
                              done ? 'bg-[#171412]' : 'bg-[#EAE6E1]'
                            }`}
                          />
                          <p
                            className={`text-[11px] font-medium truncate ${
                              done ? 'text-[#171412]' : 'text-[#6B635B]'
                            }`}
                          >
                            {step.replace('_', ' ')}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-sm font-medium text-[#B91C1C]">This order has been cancelled.</p>
                )}

                {/* Quiet summary row */}
                <div className="grid grid-cols-2 gap-4 border-t border-[#E6E1DA] pt-4 sm:grid-cols-4">
                  <div>
                    <p className="text-xs text-[#6B635B]">Payment</p>
                    <p
                      className={`mt-0.5 text-sm font-semibold ${
                        payment?.status === 'SUCCEEDED' ? 'text-[#15803D]' : 'text-[#B45309]'
                      }`}
                    >
                      {payment?.status || 'PENDING'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#6B635B]">Dispatch</p>
                    <p className="mt-0.5 text-sm font-semibold text-[#171412]">
                      {dispatch?.state || 'Not started'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#6B635B] inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" /> ETA (estimate)
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-[#171412] tabular-nums">
                      {formatEta(snapshot?.eta?.etaSeconds)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#6B635B] inline-flex items-center gap-1">
                      <Truck className="h-3 w-3" /> Rider
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-[#171412] truncate">
                      {snapshot?.riderName || snapshot?.riderId || 'Unassigned'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Live Coordinate Map */}
              <DelhiMap
                focusRestaurant={
                  activeRestaurant
                    ? {
                        lat: activeRestaurant.latitude,
                        lng: activeRestaurant.longitude,
                        name: activeRestaurant.name,
                      }
                    : null
                }
                deliveryPin={{ lat: activeOrder.deliveryLat, lng: activeOrder.deliveryLng }}
                activeRiderLocation={
                  snapshot?.location
                    ? {
                        lat: snapshot.location.lat,
                        lng: snapshot.location.lng,
                        heading: snapshot.location.heading,
                        label: snapshot.riderName || snapshot.riderId || 'Rider',
                      }
                    : null
                }
                riderTrail={riderTrail}
                heightClass="h-[320px]"
              />

              {/* Rule-based Support + SSE Log */}
              <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                {/* Support Panel */}
                <div className="flex flex-col overflow-hidden rounded-xl border border-[#E6E1DA] bg-white">
                  <div className="flex items-center gap-2 border-b border-[#E6E1DA] px-4 py-3">
                    <MessageSquare className="h-4 w-4 text-[#171412]" />
                    <h3 className="font-display text-sm font-semibold text-[#171412]">
                      Order support
                    </h3>
                  </div>
                  <div className="flex-1 space-y-3 p-4">
                    <div className="flex flex-wrap gap-1.5">
                      {['Why is my order late?', 'When will it arrive?', 'Payment status'].map(
                        (prompt) => (
                          <button
                            key={prompt}
                            type="button"
                            onClick={() => handleAskSupport(prompt)}
                            disabled={session.role !== 'CUSTOMER' || asking}
                            className="rounded-md border border-[#E6E1DA] bg-[#FAF9F7] px-2.5 py-1 text-xs text-[#171412] hover:border-[#171412] disabled:opacity-50"
                          >
                            {prompt}
                          </button>
                        )
                      )}
                    </div>

                    <div className="max-h-48 space-y-2 overflow-y-auto">
                      {supportThread.length === 0 ? (
                        <p className="py-4 text-xs text-[#6B635B]">
                          {session.role === 'CUSTOMER'
                            ? 'Ask a question to get a rule-based answer from live payment, dispatch, and GPS state.'
                            : 'Support diagnostics are available when signed in as a CUSTOMER.'}
                        </p>
                      ) : (
                        supportThread.map((msg, idx) => (
                          <div
                            key={idx}
                            className={`rounded-lg px-3 py-2 text-xs ${
                              msg.from === 'user'
                                ? 'ml-6 bg-[#171412] text-white'
                                : 'mr-6 border border-[#E6E1DA] bg-[#FAF9F7] text-[#171412]'
                            }`}
                          >
                            <p>{msg.text}</p>
                            {msg.delayReason && (
                              <p className="mt-1 font-mono text-[10px] text-[#6B635B]">
                                delayReason: {msg.delayReason}
                              </p>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                  {session.role === 'CUSTOMER' && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleAskSupport();
                      }}
                      className="flex items-center gap-2 border-t border-[#E6E1DA] p-3"
                    >
                      <input
                        type="text"
                        value={question}
                        onChange={(e) => setQuestion(e.target.value)}
                        placeholder="Ask about your order..."
                        className="min-w-0 flex-1 rounded-lg border border-[#E6E1DA] bg-[#FAF9F7] px-3 py-1.5 text-xs text-[#171412] focus:border-[#171412] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={asking || !question.trim()}
                        className="rounded-lg bg-[#171412] p-2 text-white hover:bg-[#2F2A26] disabled:opacity-50"
                        aria-label="Send support question"
                      >
                        <Send className="h-3.5 w-3.5" />
                      </button>
                    </form>
                  )}
                </div>

                {/* Live SSE Event Log */}
                <div className="overflow-hidden rounded-xl border border-[#E6E1DA] bg-white">
                  <div className="flex items-center justify-between border-b border-[#E6E1DA] px-4 py-3">
                    <h3 className="font-display text-sm font-semibold text-[#171412]">
                      Streamed events
                    </h3>
                    <span className="font-mono text-[11px] text-[#6B635B] tabular-nums">
                      Last-Event-ID: {lastEventIdRef.current ?? '—'}
                    </span>
                  </div>
                  <div className="max-h-64 divide-y divide-[#E6E1DA] overflow-y-auto">
                    {eventLog.length === 0 ? (
                      <p className="p-4 text-xs text-[#6B635B]">Waiting for live tracking events...</p>
                    ) : (
                      eventLog.map((evt, idx) => (
                        <div key={`${evt.id ?? idx}-${evt.receivedAt}`} className="px-4 py-2.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-mono font-semibold text-[#171412]">
                              {evt.event} {evt.id ? `#${evt.id}` : ''}
                            </span>
                            <span className="font-mono text-[#6B635B] tabular-nums">
                              {formatShortTime(evt.receivedAt)}
                            </span>
                          </div>
                          <pre className="mt-1 overflow-x-auto font-mono text-[10px] text-[#6B635B]">
                            {JSON.stringify(evt.data)}
                          </pre>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
};
