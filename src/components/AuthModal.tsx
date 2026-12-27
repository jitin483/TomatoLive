import React, { useEffect, useState } from 'react';
import { X, Users, Shield, ArrowRight } from 'lucide-react';
import { apiRequest, TomatoApiError } from '../lib/api';
import type { AuthSession, EvalActorsResponse, Role } from '../types';

interface AuthModalProps {
  open: boolean;
  initialMode?: 'login' | 'register' | 'admin' | 'eval';
  baseUrl: string;
  onClose: () => void;
  onAuthenticated: (session: AuthSession) => void;
  onEvalActorsProvisioned: (sessions: AuthSession[]) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  initialMode = 'login',
  baseUrl,
  onClose,
  onAuthenticated,
  onEvalActorsProvisioned,
}) => {
  const [mode, setMode] = useState<'login' | 'register' | 'admin' | 'eval'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'CUSTOMER' | 'RESTAURANT' | 'RIDER'>('CUSTOMER');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adminStatus, setAdminStatus] = useState<{
    configured: boolean;
    envManaged: boolean;
    adminEmail: string | null;
  } | null>(null);

  useEffect(() => {
    setMode(initialMode);
    setError(null);
  }, [initialMode, open]);

  useEffect(() => {
    if (!open || mode !== 'admin') return;
    apiRequest<{ configured: boolean; envManaged: boolean; adminEmail: string | null }>(
      '/api/auth/admin-status',
      { baseUrl }
    )
      .then((res) => {
        setAdminStatus(res);
        if (res.adminEmail && !email) setEmail(res.adminEmail);
      })
      .catch(() => setAdminStatus(null));
  }, [open, mode, baseUrl]);

  if (!open) return null;

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      if (mode === 'register') {
        const res = await apiRequest<{
          userId: string;
          accessToken: string;
          refreshToken: string;
          expiresIn: number;
          role: Role;
          email: string;
        }>('/api/auth/register', {
          method: 'POST',
          baseUrl,
          body: { email, password, role, name },
        });
        onAuthenticated({
          userId: res.userId,
          email: res.email || email,
          role: res.role || role,
          accessToken: res.accessToken,
          refreshToken: res.refreshToken,
          expiresAt: Date.now() + res.expiresIn * 1000,
          label: name || email.split('@')[0],
        });
        onClose();
      } else if (mode === 'admin' && adminStatus && !adminStatus.configured) {
        const res = await apiRequest<{
          userId: string;
          accessToken: string;
          refreshToken: string;
          expiresIn: number;
          role: Role;
          email: string;
        }>('/api/auth/admin-claim', {
          method: 'POST',
          baseUrl,
          body: { email, password },
        });
        onAuthenticated({
          userId: res.userId,
          email: res.email || email,
          role: 'ADMIN',
          accessToken: res.accessToken,
          refreshToken: res.refreshToken,
          expiresAt: Date.now() + res.expiresIn * 1000,
          label: 'Admin',
        });
        onClose();
      } else {
        const res = await apiRequest<{
          userId: string;
          accessToken: string;
          refreshToken: string;
          expiresIn: number;
          role?: Role;
          email?: string;
        }>('/api/auth/login', {
          method: 'POST',
          baseUrl,
          body: { email, password },
        });
        let resolvedRole: Role = res.role || 'CUSTOMER';
        if (!res.role) {
          const me = await apiRequest<{ id: string; roles: Role[] }>('/api/auth/me', {
            baseUrl,
            headers: { Authorization: `Bearer ${res.accessToken}` },
          });
          resolvedRole = me.roles[0] || 'CUSTOMER';
        }
        onAuthenticated({
          userId: res.userId,
          email: res.email || email,
          role: resolvedRole,
          accessToken: res.accessToken,
          refreshToken: res.refreshToken,
          expiresAt: Date.now() + res.expiresIn * 1000,
          label: email.split('@')[0],
        });
        onClose();
      }
    } catch (err) {
      if (err instanceof TomatoApiError) {
        setError(`${err.code}: ${err.message}`);
      } else {
        setError('Unable to reach server. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleProvisionActors = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<EvalActorsResponse>('/api/eval/actors', {
        method: 'POST',
        baseUrl,
        body: {
          riders: 1,
          restaurants: 1,
          customers: 1,
          near: { lat: 28.6139, lng: 77.209 },
          rider_capacity: 2,
        },
      });
      const sessions: AuthSession[] = [];
      for (const c of data.customers) {
        sessions.push({
          userId: c.id,
          email: c.email || `${c.id}@eval.local`,
          role: 'CUSTOMER',
          accessToken: c.token,
          refreshToken: c.refreshToken || '',
          expiresAt: Date.now() + 900_000,
          label: c.name || c.id,
        });
      }
      for (const r of data.restaurants) {
        sessions.push({
          userId: r.id,
          email: r.email || `${r.id}@eval.local`,
          role: 'RESTAURANT',
          accessToken: r.token,
          refreshToken: r.refreshToken || '',
          expiresAt: Date.now() + 900_000,
          label: r.name || r.id,
        });
      }
      for (const d of data.riders) {
        sessions.push({
          userId: d.id,
          email: d.email || `${d.id}@eval.local`,
          role: 'RIDER',
          accessToken: d.token,
          refreshToken: d.refreshToken || '',
          expiresAt: Date.now() + 900_000,
          label: d.name || d.id,
        });
      }
      onEvalActorsProvisioned(sessions);
      onClose();
    } catch (err) {
      if (err instanceof TomatoApiError) {
        setError(`${err.code}: ${err.message}`);
      } else {
        setError('Could not provision test actors.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-[#E6E1DA] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#E6E1DA] px-6 py-4">
          <h2 id="auth-modal-title" className="font-display text-lg font-bold text-[#171412]">
            {mode === 'login' && 'Sign in to Tomato Live'}
            {mode === 'register' && 'Create an account'}
            {mode === 'admin' && 'Admin access'}
            {mode === 'eval' && 'Generate test actors'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#6B635B] hover:bg-[#F3F1ED] hover:text-[#171412]"
            aria-label="Close sign in dialog"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-[#E6E1DA] bg-[#FAF9F7] px-4 py-2">
          <div className="flex items-center gap-1">
            {(['login', 'register', 'admin', 'eval'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  setMode(tab);
                  setError(null);
                }}
                className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  mode === tab
                    ? 'bg-white text-[#171412] shadow-sm'
                    : 'text-[#6B635B] hover:text-[#171412]'
                }`}
              >
                {tab === 'login' && 'Sign in'}
                {tab === 'register' && 'Register'}
                {tab === 'admin' && 'Admin'}
                {tab === 'eval' && 'Test actors'}
              </button>
            ))}
          </div>
        </div>

        <div className="p-6">
          {error && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-[#B91C1C]">
              {error}
            </div>
          )}

          {mode === 'eval' ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <div className="rounded-lg bg-[#F3F1ED] p-2.5 text-[#171412]">
                  <Users className="h-5 w-5" />
                </div>
                <div className="text-sm text-[#6B635B]">
                  Calls <span className="font-mono text-xs text-[#171412]">POST /api/eval/actors</span> to
                  create a paired Customer, Restaurant (with menu), and online Rider near New Delhi
                  (<span className="font-mono text-xs">28.6139, 77.209</span>) so you can run the full
                  order lifecycle and switch roles seamlessly.
                </div>
              </div>
              <button
                type="button"
                onClick={handleProvisionActors}
                disabled={loading}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#DC2626] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#B91C1C] disabled:opacity-60"
              >
                {loading ? 'Provisioning...' : 'Provision Customer, Kitchen & Rider'}
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <form onSubmit={handleAuthSubmit} className="space-y-4">
              {mode === 'admin' && adminStatus && !adminStatus.configured && (
                <div className="flex items-start gap-2.5 rounded-lg border border-[#E6E1DA] bg-[#FAF9F7] px-3.5 py-3 text-xs text-[#6B635B]">
                  <Shield className="mt-0.5 h-4 w-4 shrink-0 text-[#171412]" />
                  <span>
                    First-run setup: choose your Admin email and password below to claim operator access.
                    This setup route locks automatically once saved.
                  </span>
                </div>
              )}

              {mode === 'register' && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-[#171412]">Account role</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['CUSTOMER', 'RESTAURANT', 'RIDER'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRole(r)}
                        className={`rounded-lg border px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                          role === r
                            ? 'border-[#171412] bg-[#171412] text-white'
                            : 'border-[#E6E1DA] bg-white text-[#6B635B] hover:border-[#171412]'
                        }`}
                      >
                        {r.charAt(0) + r.slice(1).toLowerCase()}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {mode === 'register' && (
                <div>
                  <label htmlFor="auth-name" className="mb-1.5 block text-xs font-medium text-[#171412]">
                    Display name
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={role === 'RESTAURANT' ? 'e.g. Spice Hub' : 'Your name'}
                    className="w-full rounded-lg border border-[#E6E1DA] bg-white px-3.5 py-2 text-sm text-[#171412] focus:border-[#171412] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="mb-1.5 block text-xs font-medium text-[#171412]">
                  Email address
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full rounded-lg border border-[#E6E1DA] bg-white px-3.5 py-2 text-sm text-[#171412] focus:border-[#171412] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="auth-password" className="mb-1.5 block text-xs font-medium text-[#171412]">
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="w-full rounded-lg border border-[#E6E1DA] bg-white px-3.5 py-2 text-sm text-[#171412] focus:border-[#171412] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-[#DC2626] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#B91C1C] disabled:opacity-60"
              >
                {loading
                  ? 'Working...'
                  : mode === 'register'
                    ? 'Create account'
                    : mode === 'admin' && adminStatus && !adminStatus.configured
                      ? 'Claim admin account'
                      : 'Sign in'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
