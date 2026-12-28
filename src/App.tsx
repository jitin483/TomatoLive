import React, { useEffect, useState } from 'react';
import { LogOut, User } from 'lucide-react';
import { apiRequest } from './lib/api';
import { AuthModal } from './components/AuthModal';
import { CustomerView } from './components/CustomerView';
import { OrderTrackingView } from './components/OrderTrackingView';
import { PartnerPortal } from './components/PartnerPortal';
import { AdminConsole } from './components/AdminConsole';
import { ApiExplorer } from './components/ApiExplorer';
import type { AppTab, AuthSession, Order, Restaurant } from './types';

export default function App() {
  const [tab, setTab] = useState<AppTab>('marketplace');
  const [baseUrl, setBaseUrl] = useState<string>(''); // default = built-in /api server
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [apiUnavailable, setApiUnavailable] = useState<boolean>(false);
  const [sessions, setSessions] = useState<AuthSession[]>([]);
  const [activeUserId, setActiveUserId] = useState<string | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [authModal, setAuthModal] = useState<{
    open: boolean;
    mode: 'login' | 'register' | 'admin' | 'eval';
  }>({ open: false, mode: 'login' });

  const activeSession = sessions.find((s) => s.userId === activeUserId) || null;

  const loadRestaurants = async () => {
    try {
      const list = await apiRequest<Restaurant[]>('/api/restaurants?page=0&size=50', { baseUrl });
      if (Array.isArray(list)) {
        setRestaurants(list);
        setApiUnavailable(false);
      } else {
        setRestaurants([]);
        setApiUnavailable(true);
      }
    } catch {
      setRestaurants([]);
      setApiUnavailable(true);
    }
  };

  useEffect(() => {
    loadRestaurants();
  }, [baseUrl]);

  const upsertSession = (session: AuthSession) => {
    setSessions((prev) => {
      const idx = prev.findIndex((s) => s.userId === session.userId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = session;
        return copy;
      }
      return [...prev, session];
    });
    setActiveUserId(session.userId);
  };

  const handleEvalActorsProvisioned = (created: AuthSession[]) => {
    setSessions((prev) => {
      const merged = [...prev];
      for (const s of created) {
        if (!merged.some((existing) => existing.userId === s.userId)) {
          merged.push(s);
        }
      }
      return merged;
    });
    const firstCustomer = created.find((s) => s.role === 'CUSTOMER');
    if (firstCustomer) setActiveUserId(firstCustomer.userId);
    loadRestaurants();
  };

  const handleLogout = async () => {
    if (!activeSession) return;
    try {
      if (activeSession.refreshToken) {
        await apiRequest('/api/auth/logout', {
          method: 'POST',
          baseUrl,
          body: { refreshToken: activeSession.refreshToken },
        });
      }
    } catch {
      // ignore logout network errors
    }
    setSessions((prev) => {
      const remaining = prev.filter((s) => s.userId !== activeSession.userId);
      setActiveUserId(remaining[0]?.userId ?? null);
      return remaining;
    });
  };

  const handleOrderCreated = (order: Order) => {
    setSelectedOrderId(order.id);
    setTab('orders');
  };

  const navItems: Array<{ id: AppTab; label: string }> = [
    { id: 'marketplace', label: 'Marketplace' },
    { id: 'orders', label: 'Orders' },
    { id: 'partner', label: 'Partner' },
    { id: 'operations', label: 'Operations' },
    { id: 'api', label: 'API Docs' },
  ];

  return (
    <div className="flex min-h-screen flex-col bg-[#FAF9F7] text-[#171412]">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-[#E6E1DA] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          {/* Zone 1: Single-element Brand Wordmark */}
          <button
            type="button"
            onClick={() => setTab('marketplace')}
            className="font-display text-lg font-extrabold tracking-tight text-[#171412] whitespace-nowrap shrink-0"
          >
            Tomato Live
          </button>

          {/* Zone 2: 5 single-line text nav links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#6B635B]">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`whitespace-nowrap shrink-0 border-b-2 py-1 transition-colors ${
                  tab === item.id
                    ? 'border-[#171412] text-[#171412]'
                    : 'border-transparent hover:text-[#171412]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="shrink-0">
            {activeSession ? (
              <button
                type="button"
                onClick={() => setAuthModal({ open: true, mode: 'login' })}
                className="inline-flex items-center gap-2 rounded-lg border border-[#E6E1DA] bg-white px-3.5 py-2 text-xs font-semibold text-[#171412] transition-colors hover:border-[#171412] whitespace-nowrap shrink-0"
              >
                <User className="h-3.5 w-3.5" />
                <span className="max-w-[120px] truncate">{activeSession.label || activeSession.role}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModal({ open: true, mode: 'login' })}
                className="rounded-lg bg-[#DC2626] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#B91C1C] whitespace-nowrap shrink-0"
              >
                Sign in
              </button>
            )}
          </div>
        </div>

        {/* Mobile navigation row */}
        <div className="flex items-center gap-4 overflow-x-auto border-t border-[#E6E1DA] px-4 py-2 md:hidden">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                tab === item.id ? 'text-[#171412] underline underline-offset-4' : 'text-[#6B635B]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      {/* Active Actor Switcher toolbar (appears below header only when signed in) */}
      {activeSession && (
        <div className="border-b border-[#E6E1DA] bg-[#F3F1ED]">
          <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-[#6B635B]">Active account:</span>
              {sessions.map((s) => (
                <button
                  key={s.userId}
                  type="button"
                  onClick={() => {
                    setActiveUserId(s.userId);
                    if (s.role === 'RESTAURANT' || s.role === 'RIDER') setTab('partner');
                    if (s.role === 'ADMIN') setTab('operations');
                    if (s.role === 'CUSTOMER' && tab === 'partner') setTab('orders');
                  }}
                  className={`rounded-md px-2.5 py-1 font-medium whitespace-nowrap transition-colors ${
                    s.userId === activeSession.userId
                      ? 'bg-white text-[#171412] shadow-sm'
                      : 'text-[#6B635B] hover:text-[#171412]'
                  }`}
                >
                  {s.role.charAt(0) + s.role.slice(1).toLowerCase()} · {s.label || s.userId}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setAuthModal({ open: true, mode: 'eval' })}
                className="px-2 py-1 text-xs font-medium text-[#6B635B] underline underline-offset-2 hover:text-[#171412] whitespace-nowrap"
              >
                + Add actor
              </button>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#6B635B] hover:text-[#171412] whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" /> Sign out
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-10 sm:px-6 lg:px-8">
        {apiUnavailable && tab !== 'api' && (
          <div className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E6E1DA] bg-white px-5 py-3.5 text-sm text-[#6B635B]">
            <span>
              No live API backend responded at{' '}
              <span className="font-mono text-xs text-[#171412]">{baseUrl || '/api'}</span>.
              GitHub Pages serves static files only — connect a running Tomato Live server to load live kitchens and orders.
            </span>
            <button
              type="button"
              onClick={() => setTab('api')}
              className="rounded-lg bg-[#171412] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#2E2925] whitespace-nowrap shrink-0"
            >
              Configure Gateway
            </button>
          </div>
        )}
        {tab === 'marketplace' && (
          <CustomerView
            restaurants={restaurants}
            baseUrl={baseUrl}
            session={activeSession}
            onSessionRefresh={upsertSession}
            onRequireAuth={(mode = 'login') => setAuthModal({ open: true, mode })}
            onOrderCreated={handleOrderCreated}
          />
        )}
        {tab === 'orders' && (
          <OrderTrackingView
            session={activeSession}
            baseUrl={baseUrl}
            restaurants={restaurants}
            selectedOrderId={selectedOrderId}
            onSelectOrder={setSelectedOrderId}
            onSessionRefresh={upsertSession}
            onRequireAuth={(mode = 'login') => setAuthModal({ open: true, mode })}
          />
        )}
        {tab === 'partner' && (
          <PartnerPortal
            session={activeSession}
            baseUrl={baseUrl}
            restaurants={restaurants}
            onRefreshRestaurants={loadRestaurants}
            onSessionRefresh={upsertSession}
            onRequireAuth={(mode = 'login') => setAuthModal({ open: true, mode })}
          />
        )}
        {tab === 'operations' && (
          <AdminConsole
            session={activeSession}
            baseUrl={baseUrl}
            onSessionRefresh={upsertSession}
            onRequireAuth={(mode = 'admin') => setAuthModal({ open: true, mode })}
          />
        )}
        {tab === 'api' && (
          <ApiExplorer
            baseUrl={baseUrl}
            onChangeBaseUrl={setBaseUrl}
            session={activeSession}
          />
        )}
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-[#E6E1DA] bg-white">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-4 py-6 text-xs text-[#6B635B] sm:px-6 lg:px-8">
          <span>Tomato Live · Central Delhi Delivery Network</span>
          <div className="flex items-center gap-4">
            <button type="button" onClick={() => setTab('api')} className="hover:text-[#171412]">
              API Reference
            </button>
            <button
              type="button"
              onClick={() => setAuthModal({ open: true, mode: 'admin' })}
              className="hover:text-[#171412]"
            >
              Admin Access
            </button>
          </div>
        </div>
      </footer>

      <AuthModal
        open={authModal.open}
        initialMode={authModal.mode}
        baseUrl={baseUrl}
        onClose={() => setAuthModal((m) => ({ ...m, open: false }))}
        onAuthenticated={(s) => {
          upsertSession(s);
          if (s.role === 'RESTAURANT' || s.role === 'RIDER') setTab('partner');
          if (s.role === 'ADMIN') setTab('operations');
        }}
        onEvalActorsProvisioned={handleEvalActorsProvisioned}
      />
    </div>
  );
}
