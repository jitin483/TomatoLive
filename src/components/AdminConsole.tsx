import React, { useEffect, useState } from 'react';
import { RefreshCw, RotateCcw, Shield, Users } from 'lucide-react';
import { apiRequest, formatInr, formatShortTime, TomatoApiError } from '../lib/api';
import { DelhiMap } from './DelhiMap';
import type { AdminOverview, AuthSession, Order } from '../types';

interface AdminConsoleProps {
  session: AuthSession | null;
  baseUrl: string;
  onSessionRefresh: (s: AuthSession) => void;
  onRequireAuth: (mode?: 'login' | 'admin' | 'eval') => void;
}

export const AdminConsole: React.FC<AdminConsoleProps> = ({
  session,
  baseUrl,
  onSessionRefresh,
  onRequireAuth,
}) => {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadAll = async () => {
    if (!session || session.role !== 'ADMIN') return;
    setLoading(true);
    try {
      const [ov, ordList] = await Promise.all([
        apiRequest<AdminOverview>('/api/admin/overview', { baseUrl, session, onSessionRefresh }),
        apiRequest<Order[]>('/api/orders?page=0&size=50', { baseUrl, session, onSessionRefresh }),
      ]);
      setOverview(ov);
      setOrders(ordList);
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Failed to load admin overview.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [session?.userId, session?.role, baseUrl]);

  const handleRetryDispatch = async (orderId: string) => {
    if (!session) return;
    setNotice(null);
    try {
      await apiRequest(`/api/dispatch/orders/${orderId}/retry`, {
        method: 'POST',
        baseUrl,
        session,
        onSessionRefresh,
      });
      setNotice({ type: 'ok', text: `Dispatch retried for ${orderId}.` });
      loadAll();
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Retry failed.',
      });
    }
  };

  if (!session || session.role !== 'ADMIN') {
    return (
      <div className="rounded-xl border border-[#E6E1DA] bg-white p-12 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#F3F1ED] text-[#171412]">
          <Shield className="h-6 w-6" />
        </div>
        <h2 className="mt-4 font-display text-2xl font-bold text-[#171412]">Operations console</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-[#6B635B]">
          Admin access gives you global visibility across orders, payment verification, live rider
          positions, and one-click failed dispatch retries.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => onRequireAuth('admin')}
            className="rounded-lg bg-[#DC2626] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#B91C1C]"
          >
            Admin sign in / setup
          </button>
          <button
            type="button"
            onClick={() => onRequireAuth('eval')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E6E1DA] bg-white px-5 py-2.5 text-sm font-semibold text-[#171412] hover:border-[#171412]"
          >
            <Users className="h-4 w-4" /> Provision test actors
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E6E1DA] pb-4">
        <div>
          <p className="text-xs text-[#6B635B]">Administrator · {session.email}</p>
          <h1 className="mt-1 font-display text-2xl font-bold text-[#171412]">
            Operations & fleet dispatch
          </h1>
        </div>
        <button
          type="button"
          onClick={loadAll}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E6E1DA] bg-white px-3.5 py-2 text-xs font-semibold text-[#171412] hover:border-[#171412]"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh overview
        </button>
      </div>

      {notice && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs ${
            notice.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-[#15803D]'
              : 'border-red-200 bg-red-50 text-[#B91C1C]'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Key Operational Metrics */}
      {overview && (
        <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="rounded-xl border border-[#E6E1DA] bg-white p-5">
            <p className="text-xs text-[#6B635B]">Active orders</p>
            <p className="mt-1 font-mono text-2xl font-bold text-[#171412] tabular-nums">
              {overview.counts.ordersActive}
            </p>
          </div>
          <div className="rounded-xl border border-[#E6E1DA] bg-white p-5">
            <p className="text-xs text-[#6B635B]">Riders online</p>
            <p className="mt-1 font-mono text-2xl font-bold text-[#15803D] tabular-nums">
              {overview.counts.ridersOnline} / {overview.counts.ridersTotal}
            </p>
          </div>
          <div className="rounded-xl border border-[#E6E1DA] bg-white p-5">
            <p className="text-xs text-[#6B635B]">Verified payments</p>
            <p className="mt-1 font-mono text-2xl font-bold text-[#171412] tabular-nums">
              {overview.counts.paymentsSucceeded}
            </p>
          </div>
          <div className="rounded-xl border border-[#E6E1DA] bg-white p-5">
            <p className="text-xs text-[#6B635B]">Failed dispatches</p>
            <p
              className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                overview.counts.dispatchFailed > 0 ? 'text-[#B91C1C]' : 'text-[#171412]'
              }`}
            >
              {overview.counts.dispatchFailed}
            </p>
          </div>
        </section>
      )}

      {/* Fleet Map */}
      {overview && (
        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-[#171412]">Live fleet & kitchens</h2>
          <DelhiMap
            restaurants={overview.restaurants}
            riders={overview.riders}
            heightClass="h-[360px]"
          />
        </section>
      )}

      {/* Dispatch Jobs Table */}
      {overview && (
        <section className="space-y-3">
          <h2 className="font-display text-lg font-bold text-[#171412]">
            Dispatch queue ({overview.dispatchJobs.length})
          </h2>
          {overview.dispatchJobs.length === 0 ? (
            <div className="rounded-xl border border-[#E6E1DA] bg-white p-6 text-sm text-[#6B635B]">
              No dispatch jobs started yet. Dispatch begins automatically when a kitchen marks an order READY.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#E6E1DA] bg-white">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#E6E1DA] bg-[#FAF9F7] text-xs font-medium text-[#6B635B]">
                  <tr>
                    <th className="px-4 py-3">Order</th>
                    <th className="px-4 py-3">State</th>
                    <th className="px-4 py-3">Rider</th>
                    <th className="px-4 py-3 text-right">Attempts</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E1DA]">
                  {overview.dispatchJobs.map((job) => (
                    <tr key={job.orderId}>
                      <td className="px-4 py-3 font-mono text-xs text-[#171412]">{job.orderId}</td>
                      <td className="px-4 py-3 text-xs font-semibold">
                        <span
                          className={
                            job.state === 'FAILED'
                              ? 'text-[#B91C1C]'
                              : job.state === 'ASSIGNED'
                                ? 'text-[#15803D]'
                                : 'text-[#171412]'
                          }
                        >
                          {job.state}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-[#6B635B]">
                        {job.riderId || '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                        {job.attempts}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {job.state === 'FAILED' ? (
                          <button
                            type="button"
                            onClick={() => handleRetryDispatch(job.orderId)}
                            className="inline-flex items-center gap-1 rounded-md bg-[#DC2626] px-3 py-1 text-xs font-semibold text-white hover:bg-[#B91C1C]"
                          >
                            <RotateCcw className="h-3 w-3" /> Retry
                          </button>
                        ) : (
                          <span className="text-xs text-[#6B635B]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Global Orders Table */}
      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold text-[#171412]">
          All platform orders ({orders.length})
        </h2>
        {orders.length === 0 ? (
          <div className="rounded-xl border border-[#E6E1DA] bg-white p-6 text-sm text-[#6B635B]">
            No orders recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#E6E1DA] bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#E6E1DA] bg-[#FAF9F7] text-xs font-medium text-[#6B635B]">
                <tr>
                  <th className="px-4 py-3">Order</th>
                  <th className="px-4 py-3">Kitchen</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Payment</th>
                  <th className="px-4 py-3">Updated</th>
                  <th className="px-4 py-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E6E1DA]">
                {orders.map((ord) => (
                  <tr key={ord.id} className="hover:bg-[#FAF9F7]">
                    <td className="px-4 py-3 font-mono text-xs text-[#171412]">{ord.id}</td>
                    <td className="px-4 py-3 text-xs text-[#171412]">{ord.restaurantName}</td>
                    <td className="px-4 py-3 text-xs font-semibold text-[#171412]">{ord.status}</td>
                    <td className="px-4 py-3 text-xs font-medium">
                      <span
                        className={
                          ord.paymentStatus === 'SUCCEEDED' ? 'text-[#15803D]' : 'text-[#B45309]'
                        }
                      >
                        {ord.paymentStatus || 'PENDING'}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#6B635B] tabular-nums">
                      {formatShortTime(ord.updatedAt)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums">
                      {formatInr(ord.total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
