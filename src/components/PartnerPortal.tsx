import React, { useEffect, useRef, useState } from 'react';
import {
  ChefHat,
  Bike,
  Plus,
  RefreshCw,
  Navigation,
  Power,
  Play,
  Square,
  Check,
  X,
} from 'lucide-react';
import { apiRequest, formatInr, TomatoApiError } from '../lib/api';
import { DelhiMap } from './DelhiMap';
import type {
  AuthSession,
  MenuItem,
  Order,
  Restaurant,
  RiderOffer,
  RiderProfile,
} from '../types';

interface PartnerPortalProps {
  session: AuthSession | null;
  baseUrl: string;
  restaurants: Restaurant[];
  onRefreshRestaurants: () => void;
  onSessionRefresh: (s: AuthSession) => void;
  onRequireAuth: (mode?: 'login' | 'register' | 'eval') => void;
}

export const PartnerPortal: React.FC<PartnerPortalProps> = ({
  session,
  baseUrl,
  restaurants,
  onRefreshRestaurants,
  onSessionRefresh,
  onRequireAuth,
}) => {
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // ---------------- RESTAURANT STATE ----------------
  const [restName, setRestName] = useState('');
  const [restLat, setRestLat] = useState('28.6135');
  const [restLng, setRestLng] = useState('77.2090');
  const [restCuisine, setRestCuisine] = useState('Modern Kitchen');
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [newItemName, setNewItemName] = useState('');
  const [newItemPrice, setNewItemPrice] = useState('349');
  const [newItemCat, setNewItemCat] = useState('Mains');
  const [kitchenOrders, setKitchenOrders] = useState<Order[]>([]);

  // ---------------- RIDER STATE ----------------
  const [riderProfile, setRiderProfile] = useState<RiderProfile | null>(null);
  const [capacity, setCapacity] = useState(2);
  const [offers, setOffers] = useState<RiderOffer[]>([]);
  const [riderOrders, setRiderOrders] = useState<Order[]>([]);
  const [simLat, setSimLat] = useState(28.6145);
  const [simLng, setSimLng] = useState(77.2102);
  const [simulating, setSimulating] = useState(false);
  const simRef = useRef<{ lat: number; lng: number }>({ lat: 28.6145, lng: 77.2102 });
  const riderOrdersRef = useRef<Order[]>([]);
  useEffect(() => {
    riderOrdersRef.current = riderOrders;
  }, [riderOrders]);

  const loadRestaurantData = async () => {
    if (!session || session.role !== 'RESTAURANT') return;
    const mine = restaurants.find((r) => r.id === session.userId);
    if (mine) {
      setRestName(mine.name);
      setRestLat(String(mine.latitude));
      setRestLng(String(mine.longitude));
      if (mine.cuisine) setRestCuisine(mine.cuisine);
    }
    try {
      const items = await apiRequest<MenuItem[]>(`/api/restaurants/${session.userId}/menu?page=0&size=50`, {
        baseUrl,
      });
      setMenuItems(items);
    } catch {
      setMenuItems([]);
    }
    try {
      const ords = await apiRequest<Order[]>('/api/orders?page=0&size=30', {
        baseUrl,
        session,
        onSessionRefresh,
      });
      setKitchenOrders(ords);
    } catch {
      setKitchenOrders([]);
    }
  };

  const loadRiderData = async () => {
    if (!session || session.role !== 'RIDER') return;
    try {
      const profile = await apiRequest<RiderProfile>(`/api/riders/${session.userId}`, {
        baseUrl,
        session,
        onSessionRefresh,
      });
      setRiderProfile(profile);
      setCapacity(profile.capacity);
      if (profile.lastLocation) {
        setSimLat(profile.lastLocation.lat);
        setSimLng(profile.lastLocation.lng);
        simRef.current = { lat: profile.lastLocation.lat, lng: profile.lastLocation.lng };
      }
    } catch {
      setRiderProfile(null);
    }
    try {
      const offRes = await apiRequest<{ offers: RiderOffer[] }>(
        `/api/riders/${session.userId}/offers`,
        { baseUrl, session, onSessionRefresh }
      );
      setOffers(offRes.offers || []);
    } catch {
      setOffers([]);
    }
    try {
      const ords = await apiRequest<Order[]>('/api/orders?page=0&size=30', {
        baseUrl,
        session,
        onSessionRefresh,
      });
      setRiderOrders(ords);
    } catch {
      setRiderOrders([]);
    }
  };

  useEffect(() => {
    setNotice(null);
    setSimulating(false);
    if (session?.role === 'RESTAURANT') loadRestaurantData();
    if (session?.role === 'RIDER') loadRiderData();
  }, [session?.userId, session?.role, baseUrl]);

  // Poll rider offers every 2s so 30s expiry countdowns stay accurate
  useEffect(() => {
    if (!session || session.role !== 'RIDER') return;
    const t = setInterval(loadRiderData, 2000);
    return () => clearInterval(t);
  }, [session?.userId, session?.role, session?.accessToken, baseUrl]);

  // Auto-simulate rider GPS updates every 5s (mirrors SimulateRider in PDF)
  useEffect(() => {
    if (!simulating || !session || session.role !== 'RIDER') return;
    const sendTick = async () => {
      const active = riderOrdersRef.current.find((o) => o.status === 'READY' || o.status === 'PICKED_UP');
      let targetLat = 28.618;
      let targetLng = 77.213;
      if (active) {
        const rest = restaurants.find((r) => r.id === active.restaurantId);
        if (active.status === 'READY' && rest) {
          targetLat = rest.latitude;
          targetLng = rest.longitude;
        } else {
          targetLat = active.deliveryLat;
          targetLng = active.deliveryLng;
        }
      }
      const cur = simRef.current;
      const dLat = targetLat - cur.lat;
      const dLng = targetLng - cur.lng;
      const step = 0.25;
      const nextLat = Math.abs(dLat) < 0.0004 ? targetLat : cur.lat + dLat * step;
      const nextLng = Math.abs(dLng) < 0.0004 ? targetLng : cur.lng + dLng * step;
      const heading = Math.round(((Math.atan2(dLng, dLat) * 180) / Math.PI + 360) % 360);
      simRef.current = { lat: nextLat, lng: nextLng };
      setSimLat(nextLat);
      setSimLng(nextLng);

      try {
        await apiRequest(`/api/riders/${session.userId}/location`, {
          method: 'POST',
          baseUrl,
          session,
          onSessionRefresh,
          body: {
            lat: Number(nextLat.toFixed(6)),
            lng: Number(nextLng.toFixed(6)),
            accuracyMeters: 8,
            heading,
            speedMps: 6.8,
            recordedAt: new Date().toISOString(),
          },
        });
      } catch (err) {
        if (err instanceof TomatoApiError) {
          setNotice({ type: 'err', text: `${err.code}: ${err.message}` });
        }
      }
    };
    sendTick();
    const timer = setInterval(sendTick, 5000);
    return () => clearInterval(timer);
  }, [simulating, session?.userId, baseUrl, restaurants]);

  if (!session || (session.role !== 'RESTAURANT' && session.role !== 'RIDER')) {
    return (
      <div className="rounded-xl border border-[#E6E1DA] bg-white p-12 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#F3F1ED] text-[#171412]">
          {session?.role === 'CUSTOMER' ? <ChefHat className="h-6 w-6" /> : <Bike className="h-6 w-6" />}
        </div>
        <h2 className="mt-4 font-display text-2xl font-bold text-[#171412]">
          Partner & rider portals
        </h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-[#6B635B]">
          Sign in with a RESTAURANT account to manage menus and incoming orders, or a RIDER account
          to accept 30-second dispatch offers and stream GPS updates.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => onRequireAuth('register')}
            className="rounded-lg bg-[#DC2626] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#B91C1C]"
          >
            Register partner account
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

  // ---------------- RESTAURANT HANDLERS ----------------
  const saveRestaurantProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    try {
      await apiRequest('/api/restaurants/me', {
        method: 'PUT',
        baseUrl,
        session,
        onSessionRefresh,
        body: {
          name: restName,
          latitude: Number(restLat),
          longitude: Number(restLng),
          cuisine: restCuisine,
        },
      });
      setNotice({ type: 'ok', text: 'Restaurant profile saved.' });
      onRefreshRestaurants();
      loadRestaurantData();
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Save failed' });
    }
  };

  const addMenuItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    try {
      await apiRequest('/api/restaurants/me/menu', {
        method: 'POST',
        baseUrl,
        session,
        onSessionRefresh,
        body: {
          name: newItemName,
          price: Number(newItemPrice),
          available: true,
          category: newItemCat,
        },
      });
      setNewItemName('');
      setNotice({ type: 'ok', text: 'Menu item added.' });
      loadRestaurantData();
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Add failed' });
    }
  };

  const toggleItemAvailability = async (item: MenuItem) => {
    try {
      await apiRequest(`/api/restaurants/me/menu/${item.id}`, {
        method: 'PUT',
        baseUrl,
        session,
        onSessionRefresh,
        body: { name: item.name, price: item.price, available: !item.available },
      });
      loadRestaurantData();
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Update failed' });
    }
  };

  const updateOrderStatus = async (orderId: string, status: string) => {
    setNotice(null);
    try {
      await apiRequest(`/api/orders/${orderId}/status`, {
        method: 'POST',
        baseUrl,
        session,
        onSessionRefresh,
        body: { status },
      });
      setNotice({ type: 'ok', text: `Order ${orderId} updated to ${status}.` });
      if (session.role === 'RESTAURANT') loadRestaurantData();
      if (session.role === 'RIDER') loadRiderData();
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Transition failed',
      });
    }
  };

  // ---------------- RIDER HANDLERS ----------------
  const saveRiderProfile = async () => {
    setNotice(null);
    try {
      const res = await apiRequest<RiderProfile>(`/api/riders/${session.userId}`, {
        method: 'PUT',
        baseUrl,
        session,
        onSessionRefresh,
        body: { capacity },
      });
      setRiderProfile(res);
      setNotice({ type: 'ok', text: `Rider capacity saved (${res.capacity}).` });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Save failed' });
    }
  };

  const toggleOnline = async () => {
    if (!riderProfile) {
      await saveRiderProfile();
      return;
    }
    try {
      const res = await apiRequest<RiderProfile>(`/api/riders/${session.userId}/availability`, {
        method: 'PUT',
        baseUrl,
        session,
        onSessionRefresh,
        body: { online: !riderProfile.online },
      });
      setRiderProfile(res);
      if (!res.online) setSimulating(false);
      setNotice({ type: 'ok', text: `Rider is now ${res.online ? 'ONLINE' : 'OFFLINE'}.` });
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Toggle failed' });
    }
  };

  const acceptOffer = async (offerId: string) => {
    setNotice(null);
    try {
      await apiRequest(`/api/riders/${session.userId}/offers/${offerId}/accept`, {
        method: 'POST',
        baseUrl,
        session,
        onSessionRefresh,
      });
      setNotice({ type: 'ok', text: `Offer ${offerId} accepted. Order assigned to you.` });
      loadRiderData();
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Accept failed' });
    }
  };

  const declineOffer = async (offerId: string) => {
    setNotice(null);
    try {
      await apiRequest(`/api/riders/${session.userId}/offers/${offerId}/decline`, {
        method: 'POST',
        baseUrl,
        session,
        onSessionRefresh,
      });
      setNotice({ type: 'ok', text: `Offer ${offerId} declined. Dispatch advanced to next rider.` });
      loadRiderData();
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Decline failed' });
    }
  };

  const sendManualPing = async () => {
    setNotice(null);
    try {
      await apiRequest(`/api/riders/${session.userId}/location`, {
        method: 'POST',
        baseUrl,
        session,
        onSessionRefresh,
        body: {
          lat: simLat,
          lng: simLng,
          accuracyMeters: 10,
          heading: 90,
          speedMps: 5,
          recordedAt: new Date().toISOString(),
        },
      });
      setNotice({ type: 'ok', text: `GPS ping sent (${simLat.toFixed(4)}, ${simLng.toFixed(4)}).` });
      loadRiderData();
    } catch (err) {
      setNotice({ type: 'err', text: err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Ping failed' });
    }
  };

  // ---------------- RENDER RESTAURANT ----------------
  if (session.role === 'RESTAURANT') {
    return (
      <div className="space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E6E1DA] pb-4">
          <div>
            <p className="text-xs text-[#6B635B]">Restaurant console · {session.userId}</p>
            <h1 className="mt-1 font-display text-2xl font-bold text-[#171412]">
              Kitchen & menu management
            </h1>
          </div>
          <button
            type="button"
            onClick={loadRestaurantData}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E6E1DA] bg-white px-3.5 py-2 text-xs font-semibold text-[#171412] hover:border-[#171412]"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh orders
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

        {/* Incoming Kitchen Orders */}
        <section className="space-y-4">
          <h2 className="font-display text-lg font-bold text-[#171412]">
            Incoming orders ({kitchenOrders.length})
          </h2>
          {kitchenOrders.length === 0 ? (
            <div className="rounded-xl border border-[#E6E1DA] bg-white p-8 text-sm text-[#6B635B]">
              No orders yet for this kitchen. Place one from the Marketplace to see it arrive here.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#E6E1DA] bg-white">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#E6E1DA] bg-[#FAF9F7] text-xs font-medium text-[#6B635B]">
                  <tr>
                    <th className="px-4 py-3">Order</th>
                    <th className="px-4 py-3">Items</th>
                    <th className="px-4 py-3">Payment</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Total</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E1DA]">
                  {kitchenOrders.map((ord) => (
                    <tr key={ord.id} className="hover:bg-[#FAF9F7]">
                      <td className="px-4 py-3 font-mono text-xs text-[#171412]">{ord.id}</td>
                      <td className="px-4 py-3 text-xs text-[#6B635B]">
                        {ord.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium">
                        <span
                          className={
                            ord.paymentStatus === 'SUCCEEDED' ? 'text-[#15803D]' : 'text-[#B45309]'
                          }
                        >
                          {ord.paymentStatus || 'PENDING'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold text-[#171412]">{ord.status}</td>
                      <td className="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums">
                        {formatInr(ord.total)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          {ord.status === 'PLACED' && (
                            <button
                              type="button"
                              onClick={() => updateOrderStatus(ord.id, 'ACCEPTED')}
                              className="rounded-md bg-[#171412] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2E2925] whitespace-nowrap"
                            >
                              Accept
                            </button>
                          )}
                          {ord.status === 'ACCEPTED' && (
                            <button
                              type="button"
                              onClick={() => updateOrderStatus(ord.id, 'READY')}
                              className="rounded-md bg-[#DC2626] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#B91C1C] whitespace-nowrap"
                            >
                              Mark ready
                            </button>
                          )}
                          {(ord.status === 'PLACED' || ord.status === 'ACCEPTED' || ord.status === 'READY') && (
                            <button
                              type="button"
                              onClick={() => updateOrderStatus(ord.id, 'CANCELLED')}
                              className="rounded-md border border-[#E6E1DA] px-3 py-1.5 text-xs font-medium text-[#B91C1C] hover:border-[#B91C1C] whitespace-nowrap"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Profile + Menu Editor */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <form
            onSubmit={saveRestaurantProfile}
            className="space-y-4 rounded-xl border border-[#E6E1DA] bg-white p-6 lg:col-span-5"
          >
            <h2 className="font-display text-lg font-bold text-[#171412]">Kitchen profile</h2>
            <div>
              <label className="mb-1 block text-xs font-medium text-[#171412]">Name</label>
              <input
                type="text"
                required
                value={restName}
                onChange={(e) => setRestName(e.target.value)}
                placeholder="Spice Hub"
                className="w-full rounded-lg border border-[#E6E1DA] px-3 py-2 text-sm focus:border-[#171412] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[#171412]">Cuisine</label>
              <input
                type="text"
                value={restCuisine}
                onChange={(e) => setRestCuisine(e.target.value)}
                className="w-full rounded-lg border border-[#E6E1DA] px-3 py-2 text-sm focus:border-[#171412] focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[#171412]">Latitude</label>
                <input
                  type="number"
                  step="0.0001"
                  required
                  value={restLat}
                  onChange={(e) => setRestLat(e.target.value)}
                  className="w-full rounded-lg border border-[#E6E1DA] px-3 py-2 font-mono text-sm tabular-nums focus:border-[#171412] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[#171412]">Longitude</label>
                <input
                  type="number"
                  step="0.0001"
                  required
                  value={restLng}
                  onChange={(e) => setRestLng(e.target.value)}
                  className="w-full rounded-lg border border-[#E6E1DA] px-3 py-2 font-mono text-sm tabular-nums focus:border-[#171412] focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              className="w-full rounded-lg bg-[#171412] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#2E2925]"
            >
              Save kitchen profile
            </button>
          </form>

          <div className="space-y-4 rounded-xl border border-[#E6E1DA] bg-white p-6 lg:col-span-7">
            <h2 className="font-display text-lg font-bold text-[#171412]">Menu items</h2>
            <form onSubmit={addMenuItem} className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <input
                type="text"
                required
                value={newItemName}
                onChange={(e) => setNewItemName(e.target.value)}
                placeholder="Dish name"
                className="rounded-lg border border-[#E6E1DA] px-3 py-2 text-sm sm:col-span-5 focus:border-[#171412] focus:outline-none"
              />
              <input
                type="text"
                value={newItemCat}
                onChange={(e) => setNewItemCat(e.target.value)}
                placeholder="Category"
                className="rounded-lg border border-[#E6E1DA] px-3 py-2 text-sm sm:col-span-3 focus:border-[#171412] focus:outline-none"
              />
              <input
                type="number"
                required
                min="1"
                value={newItemPrice}
                onChange={(e) => setNewItemPrice(e.target.value)}
                placeholder="Price"
                className="rounded-lg border border-[#E6E1DA] px-3 py-2 font-mono text-sm tabular-nums sm:col-span-2 focus:border-[#171412] focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#DC2626] px-3 py-2 text-xs font-semibold text-white hover:bg-[#B91C1C] sm:col-span-2"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </form>

            <div className="divide-y divide-[#E6E1DA] border-t border-[#E6E1DA]">
              {menuItems.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#6B635B]">No dishes added yet.</p>
              ) : (
                menuItems.map((item) => (
                  <div key={item.id} className="flex items-center justify-between gap-4 py-3">
                    <div>
                      <p className="text-sm font-semibold text-[#171412]">{item.name}</p>
                      <p className="text-xs text-[#6B635B] font-mono tabular-nums">
                        {item.category || 'Mains'} · {formatInr(item.price)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleItemAvailability(item)}
                      className={`rounded-md border px-3 py-1 text-xs font-medium whitespace-nowrap ${
                        item.available
                          ? 'border-emerald-200 bg-emerald-50 text-[#15803D]'
                          : 'border-[#E6E1DA] bg-[#FAF9F7] text-[#6B635B]'
                      }`}
                    >
                      {item.available ? 'Available' : 'Sold out'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ---------------- RENDER RIDER ----------------
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E6E1DA] pb-4">
        <div>
          <p className="text-xs text-[#6B635B]">Rider console · {session.userId}</p>
          <h1 className="mt-1 font-display text-2xl font-bold text-[#171412]">
            Dispatch offers & live GPS
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleOnline}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap ${
              riderProfile?.online
                ? 'bg-[#15803D] text-white'
                : 'border border-[#E6E1DA] bg-white text-[#171412]'
            }`}
          >
            <Power className="h-3.5 w-3.5" />
            {riderProfile?.online ? 'Online' : 'Offline'}
          </button>
          <button
            type="button"
            onClick={() => setSimulating((s) => !s)}
            disabled={!riderProfile?.online}
            className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold whitespace-nowrap disabled:opacity-50 ${
              simulating
                ? 'bg-[#171412] text-white'
                : 'bg-[#DC2626] text-white hover:bg-[#B91C1C]'
            }`}
          >
            {simulating ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {simulating ? 'Stop GPS simulation' : 'Simulate rider (5s)'}
          </button>
        </div>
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

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-5">
          {/* Open 30s Offers */}
          <section className="rounded-xl border border-[#E6E1DA] bg-white p-5 space-y-4">
            <h2 className="font-display text-base font-bold text-[#171412]">
              Pending dispatch offers ({offers.length})
            </h2>
            {offers.length === 0 ? (
              <p className="text-xs text-[#6B635B]">
                No open offers right now. When a kitchen marks an order READY, an offer appears here
                for 30 seconds before advancing to the next rider.
              </p>
            ) : (
              <div className="space-y-3">
                {offers.map((off) => (
                  <div
                    key={off.offer_id}
                    className="rounded-lg border border-[#E6E1DA] bg-[#FAF9F7] p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-display text-sm font-semibold text-[#171412]">
                          {off.restaurantName || 'Pickup order'}
                        </p>
                        <p className="font-mono text-xs text-[#6B635B]">
                          {off.order_id} · {formatInr(off.total || 0)}
                        </p>
                      </div>
                      <span className="font-mono text-xs font-semibold text-[#B45309] tabular-nums">
                        {off.remainingSeconds ?? 30}s left
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E6E1DA]">
                      <div
                        className="h-full bg-[#DC2626] transition-all duration-1000"
                        style={{ width: `${Math.min(100, ((off.remainingSeconds ?? 0) / 30) * 100)}%` }}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => acceptOffer(off.offer_id)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#15803D] px-3 py-2 text-xs font-semibold text-white hover:bg-[#166534]"
                      >
                        <Check className="h-3.5 w-3.5" /> Accept
                      </button>
                      <button
                        type="button"
                        onClick={() => declineOffer(off.offer_id)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#E6E1DA] bg-white px-3 py-2 text-xs font-semibold text-[#171412] hover:border-[#171412]"
                      >
                        <X className="h-3.5 w-3.5" /> Decline
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Active Deliveries */}
          <section className="rounded-xl border border-[#E6E1DA] bg-white p-5 space-y-4">
            <h2 className="font-display text-base font-bold text-[#171412]">
              Assigned deliveries ({riderOrders.length})
            </h2>
            {riderOrders.length === 0 ? (
              <p className="text-xs text-[#6B635B]">Accepted deliveries appear here.</p>
            ) : (
              <div className="divide-y divide-[#E6E1DA]">
                {riderOrders.map((ord) => (
                  <div key={ord.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-semibold text-[#171412]">{ord.restaurantName}</p>
                        <p className="font-mono text-xs text-[#6B635B]">
                          {ord.id} · {ord.status}
                        </p>
                      </div>
                      <span className="font-mono text-xs font-semibold tabular-nums">
                        {formatInr(ord.total)}
                      </span>
                    </div>
                    <div className="flex gap-2">
                      {ord.status === 'READY' && (
                        <button
                          type="button"
                          onClick={() => updateOrderStatus(ord.id, 'PICKED_UP')}
                          className="rounded-md bg-[#171412] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2E2925]"
                        >
                          Mark picked up
                        </button>
                      )}
                      {ord.status === 'PICKED_UP' && (
                        <button
                          type="button"
                          onClick={() => updateOrderStatus(ord.id, 'DELIVERED')}
                          className="rounded-md bg-[#15803D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#166534]"
                        >
                          Mark delivered
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Capacity Profile */}
          <section className="rounded-xl border border-[#E6E1DA] bg-white p-5 space-y-3">
            <h2 className="font-display text-sm font-bold text-[#171412]">Rider capacity (1–5)</h2>
            <div className="flex items-center gap-3">
              <input
                type="number"
                min={1}
                max={5}
                value={capacity}
                onChange={(e) => setCapacity(Math.min(5, Math.max(1, Number(e.target.value))))}
                className="w-20 rounded-lg border border-[#E6E1DA] px-3 py-2 font-mono text-sm tabular-nums"
              />
              <button
                type="button"
                onClick={saveRiderProfile}
                className="rounded-lg bg-[#171412] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2E2925]"
              >
                Save capacity
              </button>
            </div>
          </section>
        </div>

        {/* Interactive GPS Transmitter Map */}
        <div className="space-y-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-[#171412]">
              Live rider position
            </h2>
            <button
              type="button"
              onClick={sendManualPing}
              disabled={!riderProfile?.online}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E6E1DA] bg-white px-3 py-1.5 text-xs font-semibold text-[#171412] hover:border-[#171412] disabled:opacity-50"
            >
              <Navigation className="h-3.5 w-3.5" /> Send single GPS ping
            </button>
          </div>
          <DelhiMap
            restaurants={restaurants}
            activeRiderLocation={{
              lat: simLat,
              lng: simLng,
              label: riderProfile?.name || session.userId,
            }}
            interactivePick
            onPickLocation={(lat, lng) => {
              setSimLat(lat);
              setSimLng(lng);
              simRef.current = { lat, lng };
            }}
            heightClass="h-[420px]"
          />
          <p className="text-xs text-[#6B635B]">
            Click anywhere on the map to reposition your rider, then click{' '}
            <strong className="text-[#171412]">Send single GPS ping</strong> or start the 5-second
            simulator to stream coordinates to subscribed customers.
          </p>
        </div>
      </div>
    </div>
  );
};
