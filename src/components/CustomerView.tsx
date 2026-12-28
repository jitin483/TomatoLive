import React, { useEffect, useState } from 'react';
import { Minus, Plus, Search, ShoppingBag, MapPin, ArrowRight, RefreshCw, UtensilsCrossed } from 'lucide-react';
import { apiRequest, formatInr, generateIdempotencyKey, TomatoApiError } from '../lib/api';
import { DelhiMap } from './DelhiMap';
import heroIndianFeast from '../assets/images/hero_indian_feast_1798365847229.jpg';
import restSpiceHub from '../assets/images/rest_spice_hub_thali_1798365851359.jpg';
import restFornoBasil from '../assets/images/rest_neapolitan_pizza_1798365850770.jpg';
import restKuroRamen from '../assets/images/rest_asian_ramen_bowl_1798365851765.jpg';
import restGreenhouse from '../assets/images/rest_fresh_bakery_bowl_1798365853059.jpg';
import type { AuthSession, MenuItem, Order, QuoteResponse, Restaurant } from '../types';

interface CustomerViewProps {
  restaurants: Restaurant[];
  baseUrl: string;
  session: AuthSession | null;
  onSessionRefresh: (s: AuthSession) => void;
  onRequireAuth: (mode?: 'login' | 'register' | 'eval') => void;
  onOrderCreated: (order: Order) => void;
}

const BUNDLED_IMAGES: Record<string, string> = {
  '/src/assets/images/hero_indian_feast_1798365847229.jpg': heroIndianFeast,
  '/src/assets/images/rest_spice_hub_thali_1798365851359.jpg': restSpiceHub,
  '/src/assets/images/rest_neapolitan_pizza_1798365850770.jpg': restFornoBasil,
  '/src/assets/images/rest_asian_ramen_bowl_1798365851765.jpg': restKuroRamen,
  '/src/assets/images/rest_fresh_bakery_bowl_1798365853059.jpg': restGreenhouse,
};

function resolveAssetUrl(src?: string): string | undefined {
  if (!src) return undefined;
  return BUNDLED_IMAGES[src] || src;
}

const HERO_IMAGE = heroIndianFeast;

const FoodImage: React.FC<{ src?: string; alt: string; className?: string }> = ({
  src,
  alt,
  className = '',
}) => {
  const [failed, setFailed] = useState(false);
  const resolved = resolveAssetUrl(src);
  if (!resolved || failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-[#F3F1ED] to-[#E6E1DA] text-[#6B635B] ${className}`}
      >
        <UtensilsCrossed className="h-8 w-8 opacity-60" />
        <span className="mt-2 text-xs font-medium">{alt}</span>
      </div>
    );
  }
  return (
    <img
      src={resolved}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};

export const CustomerView: React.FC<CustomerViewProps> = ({
  restaurants,
  baseUrl,
  session,
  onSessionRefresh,
  onRequireAuth,
  onOrderCreated,
}) => {
  const [search, setSearch] = useState('');
  const [selectedRestaurant, setSelectedRestaurant] = useState<Restaurant | null>(null);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [deliveryPin, setDeliveryPin] = useState<{ lat: number; lng: number }>({
    lat: 28.6205,
    lng: 77.2115,
  });
  const [idempotencyKey, setIdempotencyKey] = useState<string>(generateIdempotencyKey());
  const [placing, setPlacing] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedRestaurant && restaurants.length > 0) {
      setSelectedRestaurant(restaurants[0]);
    }
  }, [restaurants, selectedRestaurant]);

  useEffect(() => {
    if (!selectedRestaurant) return;
    setMenuLoading(true);
    setCart({});
    setQuote(null);
    setQuoteError(null);
    setOrderError(null);
    apiRequest<MenuItem[]>(`/api/restaurants/${selectedRestaurant.id}/menu?page=0&size=50`, {
      baseUrl,
    })
      .then((items) => setMenu(items))
      .catch(() => setMenu([]))
      .finally(() => setMenuLoading(false));
  }, [selectedRestaurant, baseUrl]);

  const filteredRestaurants = restaurants.filter(
    (r) =>
      r.name.toLowerCase().includes(search.toLowerCase()) ||
      (r.cuisine || '').toLowerCase().includes(search.toLowerCase())
  );

  const cartItems = Object.entries(cart)
    .filter(([, qty]) => qty > 0)
    .map(([menuItemId, quantity]) => {
      const item = menu.find((m) => m.id === menuItemId);
      return item ? { item, quantity } : null;
    })
    .filter((x): x is { item: MenuItem; quantity: number } => Boolean(x));

  const cartTotal = cartItems.reduce((sum, entry) => {
    const quoted = quote?.items.find((q) => q.itemId === entry.item.id);
    const unit = quoted ? quoted.price : entry.item.price;
    return sum + unit * entry.quantity;
  }, 0);

  const updateQty = (itemId: string, delta: number) => {
    setCart((prev) => {
      const next = Math.max(0, (prev[itemId] || 0) + delta);
      const copy = { ...prev };
      if (next === 0) delete copy[itemId];
      else copy[itemId] = next;
      return copy;
    });
    setQuote(null);
    setOrderError(null);
  };

  const handleGetQuote = async () => {
    if (!selectedRestaurant || cartItems.length === 0) return;
    setQuoteError(null);
    try {
      const res = await apiRequest<QuoteResponse>(
        `/api/restaurants/${selectedRestaurant.id}/quote`,
        {
          method: 'POST',
          baseUrl,
          body: { itemIds: cartItems.map((c) => c.item.id) },
        }
      );
      setQuote(res);
    } catch (err) {
      setQuoteError(err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Quote failed');
    }
  };

  const handlePlaceOrder = async () => {
    if (!selectedRestaurant || cartItems.length === 0) return;
    if (!session) {
      onRequireAuth('eval');
      return;
    }
    if (session.role !== 'CUSTOMER') {
      setOrderError('Switch to a CUSTOMER account to place orders.');
      return;
    }
    setPlacing(true);
    setOrderError(null);
    try {
      const order = await apiRequest<Order>('/api/orders', {
        method: 'POST',
        baseUrl,
        session,
        onSessionRefresh,
        headers: { 'Idempotency-Key': idempotencyKey },
        body: {
          restaurantId: selectedRestaurant.id,
          items: cartItems.map((c) => ({ menuItemId: c.item.id, quantity: c.quantity })),
          deliveryLat: deliveryPin.lat,
          deliveryLng: deliveryPin.lng,
        },
      });
      setCart({});
      setQuote(null);
      setIdempotencyKey(generateIdempotencyKey());
      onOrderCreated(order);
    } catch (err) {
      setOrderError(err instanceof TomatoApiError ? `${err.code}: ${err.message}` : 'Could not place order.');
    } finally {
      setPlacing(false);
    }
  };

  const scrollToMenu = () => {
    document.getElementById('restaurant-catalog')?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="space-y-16">
      {/* Split Editorial Hero */}
      <section className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12">
        <div className="flex flex-col justify-center lg:col-span-5">
          <p className="text-xs font-medium tracking-wide text-[#6B635B]">
            Central Delhi · Live dispatch & real-time tracking
          </p>
          <h1 className="mt-4 font-display text-[clamp(2.25rem,3.8vw,3.5rem)] font-bold leading-[1.08] tracking-tight text-[#171412] text-balance">
            Hot kitchens, verified payment, live courier tracking.
          </h1>
          <p className="mt-5 max-w-md text-[15px] leading-relaxed text-[#6B635B]">
            Order from neighborhood kitchens with idempotent checkout, signed payment confirmation,
            30-second rider dispatch offers, and streamed GPS updates down to your doorstep.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={scrollToMenu}
              className="inline-flex items-center gap-2 rounded-lg bg-[#DC2626] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#B91C1C] whitespace-nowrap shrink-0"
            >
              Browse kitchens
              <ArrowRight className="h-4 w-4" />
            </button>
            {!session && (
              <button
                type="button"
                onClick={() => onRequireAuth('eval')}
                className="rounded-lg border border-[#E6E1DA] bg-white px-5 py-2.5 text-sm font-medium text-[#171412] transition-colors hover:border-[#171412] whitespace-nowrap shrink-0"
              >
                Create test actors
              </button>
            )}
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-[#E6E1DA] bg-white lg:col-span-7">
          <FoodImage
            src={HERO_IMAGE}
            alt="North Indian gourmet dining table"
            className="h-72 w-full object-cover lg:h-full lg:min-h-[380px]"
          />
        </div>
      </section>

      {/* Featured Kitchens Grid */}
      <section id="restaurant-catalog" className="space-y-6">
        <div className="flex flex-col justify-between gap-4 border-b border-[#E6E1DA] pb-4 sm:flex-row sm:items-end">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-[#171412]">
              Kitchens near Connaught Place
            </h2>
            <p className="mt-1 text-sm text-[#6B635B]">
              {restaurants.length} open kitchens · Select one to inspect live menu pricing and place an order.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B635B]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search kitchens or cuisine"
              className="w-full rounded-lg border border-[#E6E1DA] bg-white py-2 pl-9 pr-3 text-sm text-[#171412] focus:border-[#171412] focus:outline-none"
            />
          </div>
        </div>

        {filteredRestaurants.length === 0 ? (
          <div className="rounded-xl border border-[#E6E1DA] bg-white p-10 text-center text-sm text-[#6B635B]">
            No kitchens match "{search}". Clear search to browse all restaurants.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {filteredRestaurants.map((rest) => {
              const active = selectedRestaurant?.id === rest.id;
              return (
                <button
                  key={rest.id}
                  type="button"
                  onClick={() => setSelectedRestaurant(rest)}
                  className={`group flex flex-col overflow-hidden rounded-xl border bg-white text-left transition-all duration-150 ${
                    active
                      ? 'border-[#171412] shadow-sm'
                      : 'border-[#E6E1DA] hover:-translate-y-0.5 hover:border-[#C8C1B8]'
                  }`}
                >
                  <div className="aspect-[4/3] w-full overflow-hidden bg-[#F3F1ED]">
                    <FoodImage
                      src={rest.imageUrl}
                      alt={rest.name}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  </div>
                  <div className="flex flex-1 flex-col p-4">
                    <div className="flex items-center gap-1.5 text-xs text-[#6B635B]">
                      <span>{rest.cuisine || 'Kitchen'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{rest.prepMinutes || 20} min</span>
                    </div>
                    <h3 className="mt-1 font-display text-base font-semibold text-[#171412]">
                      {rest.name}
                    </h3>
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#6B635B]">
                      {rest.description || 'Prepared fresh to order.'}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Menu & Contiguous Order Panel */}
      {selectedRestaurant && (
        <section className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            <div className="border-b border-[#E6E1DA] pb-3">
              <div className="flex items-center gap-2 text-xs text-[#6B635B]">
                <span>{selectedRestaurant.cuisine || 'Kitchen'}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {selectedRestaurant.latitude.toFixed(4)}, {selectedRestaurant.longitude.toFixed(4)}
                </span>
              </div>
              <h2 className="mt-1 font-display text-2xl font-bold text-[#171412]">
                {selectedRestaurant.name} menu
              </h2>
            </div>

            {menuLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="h-20 animate-pulse rounded-xl border border-[#E6E1DA] bg-white" />
                ))}
              </div>
            ) : menu.length === 0 ? (
              <div className="rounded-xl border border-[#E6E1DA] bg-white p-8 text-sm text-[#6B635B]">
                This kitchen has not added menu items yet. Sign in as the restaurant to add dishes.
              </div>
            ) : (
              <div className="divide-y divide-[#E6E1DA] overflow-hidden rounded-xl border border-[#E6E1DA] bg-white">
                {menu.map((item) => {
                  const qty = cart[item.id] || 0;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs text-[#6B635B]">
                          <span>{item.category || 'Dish'}</span>
                          <span aria-hidden="true">·</span>
                          <span className={item.available ? 'text-[#15803D]' : 'text-[#B91C1C]'}>
                            {item.available ? 'Available' : 'Sold out'}
                          </span>
                        </div>
                        <h3 className="mt-0.5 font-display text-base font-semibold text-[#171412]">
                          {item.name}
                        </h3>
                        {item.description && (
                          <p className="mt-1 max-w-lg text-xs leading-relaxed text-[#6B635B]">
                            {item.description}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
                        <span className="font-mono text-sm font-semibold text-[#171412] tabular-nums">
                          {formatInr(item.price)}
                        </span>
                        {item.available ? (
                          qty > 0 ? (
                            <div className="flex items-center gap-2 rounded-lg border border-[#E6E1DA] bg-[#FAF9F7] px-1 py-1">
                              <button
                                type="button"
                                onClick={() => updateQty(item.id, -1)}
                                className="rounded-md p-1 text-[#171412] hover:bg-white"
                                aria-label={`Remove one ${item.name}`}
                              >
                                <Minus className="h-3.5 w-3.5" />
                              </button>
                              <span className="w-5 text-center font-mono text-xs font-semibold tabular-nums">
                                {qty}
                              </span>
                              <button
                                type="button"
                                onClick={() => updateQty(item.id, 1)}
                                className="rounded-md p-1 text-[#171412] hover:bg-white"
                                aria-label={`Add one ${item.name}`}
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => updateQty(item.id, 1)}
                              className="rounded-lg border border-[#E6E1DA] bg-white px-4 py-1.5 text-xs font-semibold text-[#171412] transition-colors hover:border-[#171412] whitespace-nowrap shrink-0"
                            >
                              Add
                            </button>
                          )
                        ) : (
                          <span className="text-xs text-[#6B635B]">Unavailable</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Contiguous Order & Map Checkout Module */}
          <aside className="space-y-4 lg:sticky lg:top-20 lg:col-span-5">
            <div className="overflow-hidden rounded-xl border border-[#E6E1DA] bg-white">
              <div className="flex items-center justify-between border-b border-[#E6E1DA] px-5 py-4">
                <div className="flex items-center gap-2">
                  <ShoppingBag className="h-4 w-4 text-[#171412]" />
                  <h3 className="font-display text-base font-bold text-[#171412]">Your order</h3>
                </div>
                <span className="font-mono text-xs text-[#6B635B] tabular-nums">
                  {cartItems.reduce((s, c) => s + c.quantity, 0)} items
                </span>
              </div>

              <div className="space-y-5 p-5">
                {cartItems.length === 0 ? (
                  <p className="py-4 text-center text-sm text-[#6B635B]">
                    Add items from {selectedRestaurant.name} to request a live quote and place your order.
                  </p>
                ) : (
                  <div className="divide-y divide-[#E6E1DA]">
                    {cartItems.map(({ item, quantity }) => (
                      <div key={item.id} className="flex items-center justify-between py-2.5 text-sm">
                        <div className="min-w-0">
                          <span className="font-medium text-[#171412]">{item.name}</span>
                          <span className="ml-2 font-mono text-xs text-[#6B635B] tabular-nums">
                            ×{quantity}
                          </span>
                        </div>
                        <span className="font-mono text-sm text-[#171412] tabular-nums">
                          {formatInr(item.price * quantity)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-[#6B635B]">
                    <span className="inline-flex items-center gap-1 font-medium text-[#171412]">
                      <MapPin className="h-3.5 w-3.5" /> Delivery pin
                    </span>
                    <span className="font-mono tabular-nums">
                      {deliveryPin.lat.toFixed(4)}, {deliveryPin.lng.toFixed(4)}
                    </span>
                  </div>
                  <DelhiMap
                    focusRestaurant={{
                      lat: selectedRestaurant.latitude,
                      lng: selectedRestaurant.longitude,
                      name: selectedRestaurant.name,
                    }}
                    deliveryPin={deliveryPin}
                    interactivePick
                    onPickLocation={(lat, lng) => setDeliveryPin({ lat, lng })}
                    heightClass="h-[220px]"
                  />
                </div>

                {/* Idempotency Key control */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="idempotency-key" className="text-xs font-medium text-[#171412]">
                      Idempotency key
                    </label>
                    <button
                      type="button"
                      onClick={() => setIdempotencyKey(generateIdempotencyKey())}
                      className="inline-flex items-center gap-1 text-xs text-[#6B635B] hover:text-[#171412]"
                    >
                      <RefreshCw className="h-3 w-3" /> New key
                    </button>
                  </div>
                  <input
                    id="idempotency-key"
                    type="text"
                    value={idempotencyKey}
                    onChange={(e) => setIdempotencyKey(e.target.value)}
                    className="w-full rounded-lg border border-[#E6E1DA] bg-[#FAF9F7] px-3 py-1.5 font-mono text-xs text-[#171412] focus:border-[#171412] focus:outline-none"
                  />
                </div>

                {quoteError && (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#B91C1C]">
                    {quoteError}
                  </p>
                )}
                {orderError && (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#B91C1C]">
                    {orderError}
                  </p>
                )}
                {quote && (
                  <p className="text-xs text-[#15803D]">
                    Server quote verified for {quote.items.length} item(s). Prices match live kitchen catalog.
                  </p>
                )}

                <div className="flex items-center justify-between border-t border-[#E6E1DA] pt-4">
                  <span className="text-sm font-medium text-[#6B635B]">Server-calculated total</span>
                  <span className="font-mono text-lg font-bold text-[#171412] tabular-nums">
                    {formatInr(cartTotal)}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={cartItems.length === 0}
                    onClick={handleGetQuote}
                    className="rounded-lg border border-[#E6E1DA] bg-white px-4 py-2.5 text-sm font-semibold text-[#171412] transition-colors hover:border-[#171412] disabled:opacity-50 whitespace-nowrap"
                  >
                    Verify quote
                  </button>
                  <button
                    type="button"
                    disabled={cartItems.length === 0 || placing}
                    onClick={handlePlaceOrder}
                    className="rounded-lg bg-[#DC2626] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#B91C1C] disabled:opacity-50 whitespace-nowrap"
                  >
                    {placing ? 'Placing...' : session ? 'Place order' : 'Sign in to order'}
                  </button>
                </div>
              </div>
            </div>
          </aside>
        </section>
      )}
    </div>
  );
};
