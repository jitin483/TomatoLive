import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

// ---------------------------------------------------------------------------
// Configuration & Ephemeral / Env-backed Secrets
// ---------------------------------------------------------------------------
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const PAYMENT_WEBHOOK_SECRET =
  process.env.PAYMENT_WEBHOOK_SECRET || crypto.randomBytes(32).toString('hex');
const EVAL_ACTORS_ENABLED = (process.env.EVAL_ACTORS_ENABLED ?? 'true').toLowerCase() !== 'false';
const ACCESS_TOKEN_TTL_SECONDS = 900; // 15 minutes
const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OFFER_TTL_MS = 30_000; // 30 seconds per PDF spec
const DATA_FILE = path.resolve(process.cwd(), '.data', 'tomato-live-state.json');

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type Role = 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN';
type OrderStatus = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';
type DispatchState = 'PENDING' | 'ASSIGNED' | 'FAILED' | 'CLOSED';
type PaymentStatus = 'PENDING' | 'SUCCEEDED';

interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  displayName?: string;
  createdAt: string;
}

interface RefreshTokenRecord {
  tokenHash: string;
  userId: string;
  expiresAt: number;
  used: boolean;
  revoked: boolean;
}

interface RestaurantRecord {
  id: string; // matches RESTAURANT userId
  name: string;
  latitude: number;
  longitude: number;
  cuisine?: string;
  description?: string;
  imageUrl?: string;
  prepMinutes?: number;
}

interface MenuItemRecord {
  id: string;
  restaurantId: string;
  name: string;
  price: number;
  available: boolean;
  category?: string;
  description?: string;
}

interface OrderItem {
  menuItemId: string;
  name: string;
  price: number;
  quantity: number;
}

interface OrderRecord {
  id: string;
  customerId: string;
  restaurantId: string;
  restaurantName: string;
  items: OrderItem[];
  total: number;
  status: OrderStatus;
  deliveryLat: number;
  deliveryLng: number;
  riderId: string | null;
  statusSince: string;
  createdAt: string;
  updatedAt: string;
  statusHistory: Array<{ status: OrderStatus; at: string; actorRole: Role }>;
}

interface PaymentRecord {
  orderId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  updatedAt: string;
  lastEventId?: string;
}

interface RiderLocation {
  lat: number;
  lng: number;
  accuracyMeters: number;
  heading: number;
  speedMps: number;
  recordedAt: string;
}

interface RiderRecord {
  id: string;
  name: string;
  capacity: number;
  online: boolean;
  lastLocation: RiderLocation | null;
  lastLocationServerTs: number;
  locationHistory: Array<{ lat: number; lng: number; recordedAt: string }>;
}

interface DispatchOffer {
  offerId: string;
  orderId: string;
  riderId: string;
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED';
  createdAt: number;
  expiresAt: number;
}

interface DispatchJob {
  orderId: string;
  state: DispatchState;
  riderId: string | null;
  attempts: number;
  triedRiderIds: string[];
  activeOfferId: string | null;
  lastFailureReason?: string;
  updatedAt: string;
}

interface IdempotencyEntry {
  key: string;
  customerId: string;
  bodyHash: string;
  orderId: string;
}

interface TrackingEventRecord {
  id: number;
  event: 'snapshot' | 'location' | 'eta' | 'status';
  data: Record<string, unknown>;
  createdAt: string;
}

interface PersistedState {
  users: UserRecord[];
  claimedAdmin: { email: string; passwordHash: string } | null;
  restaurants: RestaurantRecord[];
  menuItems: MenuItemRecord[];
  orders: OrderRecord[];
  payments: PaymentRecord[];
  processedWebhookEvents: string[];
  riders: RiderRecord[];
  dispatchJobs: DispatchJob[];
  dispatchOffers: DispatchOffer[];
  idempotency: IdempotencyEntry[];
  trackingSeq: number;
  trackingEvents: Record<string, TrackingEventRecord[]>;
}

// Extend Express Request
interface RawBodyRequest extends Request {
  rawBody?: string;
  authUser?: { id: string; role: Role; email: string };
  correlationId?: string;
}

// ---------------------------------------------------------------------------
// Crypto & Auth Helpers
// ---------------------------------------------------------------------------
function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function base64UrlDecode(input: string): string {
  const padLen = (4 - (input.length % 4)) % 4;
  const padded = input.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat(padLen);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function signJwt(payload: { sub: string; role: Role; email: string }): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(
    JSON.stringify({
      ...payload,
      iat: nowSec,
      exp: nowSec + ACCESS_TOKEN_TTL_SECONDS,
    })
  );
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest();
  return `${header}.${body}.${base64UrlEncode(sig)}`;
}

function verifyJwt(token: string): { sub: string; role: Role; email: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sigB64] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest()
  );
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(base64UrlDecode(body)) as {
      sub?: string;
      role?: Role;
      email?: string;
      exp?: number;
    };
    if (!parsed.sub || !parsed.role || !parsed.email || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { sub: parsed.sub, role: parsed.role, email: parsed.email };
  } catch {
    return null;
  }
}

function issueTokenPair(user: { id: string; role: Role; email: string }) {
  const accessToken = signJwt({ sub: user.id, role: user.role, email: user.email });
  const rawRefresh = crypto.randomBytes(32).toString('hex');
  refreshTokens.push({
    tokenHash: sha256Hex(rawRefresh),
    userId: user.id,
    expiresAt: Date.now() + REFRESH_TOKEN_TTL_MS,
    used: false,
    revoked: false,
  });
  return {
    userId: user.id,
    accessToken,
    refreshToken: rawRefresh,
    tokenType: 'Bearer',
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    role: user.role,
    email: user.email,
  };
}

function computeWebhookSignature(timestamp: string, rawBody: string): string {
  return crypto
    .createHmac('sha256', PAYMENT_WEBHOOK_SECRET)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
}

// ---------------------------------------------------------------------------
// Geo / ETA Helpers
// ---------------------------------------------------------------------------
function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeEtaForOrder(order: OrderRecord): {
  etaSeconds: number;
  estimatedArrivalAt: string;
  estimate: true;
} | null {
  if (order.status === 'DELIVERED' || order.status === 'CANCELLED') {
    return null;
  }
  const rest = state.restaurants.find((r) => r.id === order.restaurantId);
  const rider = order.riderId ? state.riders.find((r) => r.id === order.riderId) : null;

  let distanceMeters = 0;
  if (rider?.lastLocation) {
    if (order.status === 'PICKED_UP') {
      distanceMeters = haversineMeters(
        rider.lastLocation.lat,
        rider.lastLocation.lng,
        order.deliveryLat,
        order.deliveryLng
      );
    } else if (rest) {
      const toRest = haversineMeters(
        rider.lastLocation.lat,
        rider.lastLocation.lng,
        rest.latitude,
        rest.longitude
      );
      const restToCust = haversineMeters(
        rest.latitude,
        rest.longitude,
        order.deliveryLat,
        order.deliveryLng
      );
      distanceMeters = toRest + restToCust;
    }
  } else if (rest && (order.status === 'PLACED' || order.status === 'ACCEPTED' || order.status === 'READY')) {
    distanceMeters = haversineMeters(
      rest.latitude,
      rest.longitude,
      order.deliveryLat,
      order.deliveryLng
    );
  } else {
    return null;
  }

  // Average city courier speed ~7 m/s (~25 km/h) plus prep buffer
  const speedMps = rider?.lastLocation?.speedMps && rider.lastLocation.speedMps > 2
    ? Math.min(rider.lastLocation.speedMps, 14)
    : 7;
  const travelSeconds = Math.round(distanceMeters / speedMps);
  const prepBuffer =
    order.status === 'PLACED'
      ? 600
      : order.status === 'ACCEPTED'
        ? 420
        : order.status === 'READY'
          ? 120
          : 0;
  const etaSeconds = Math.max(60, travelSeconds + prepBuffer);
  return {
    etaSeconds,
    estimatedArrivalAt: new Date(Date.now() + etaSeconds * 1000).toISOString(),
    estimate: true,
  };
}

// ---------------------------------------------------------------------------
// Seed Data & Persistence
// ---------------------------------------------------------------------------
function buildInitialState(): PersistedState {
  const now = new Date().toISOString();

  const rest1Id = 'rest-spice-hub';
  const rest2Id = 'rest-forno-basil';
  const rest3Id = 'rest-kuro-ramen';
  const rest4Id = 'rest-greenhouse';
  const rider1Id = 'rider-arjun';
  const rider2Id = 'rider-meera';

  const makeSeedHash = () => hashPassword(crypto.randomBytes(24).toString('hex'));

  return {
    users: [
      { id: rest1Id, email: 'spicehub@tomato.local', passwordHash: makeSeedHash(), role: 'RESTAURANT', displayName: 'Spice Hub', createdAt: now },
      { id: rest2Id, email: 'fornobasil@tomato.local', passwordHash: makeSeedHash(), role: 'RESTAURANT', displayName: 'Forno & Basil', createdAt: now },
      { id: rest3Id, email: 'kuroramen@tomato.local', passwordHash: makeSeedHash(), role: 'RESTAURANT', displayName: 'Kuro Ramen House', createdAt: now },
      { id: rest4Id, email: 'greenhouse@tomato.local', passwordHash: makeSeedHash(), role: 'RESTAURANT', displayName: 'Greenhouse Bakery', createdAt: now },
      { id: rider1Id, email: 'arjun.rider@tomato.local', passwordHash: makeSeedHash(), role: 'RIDER', displayName: 'Arjun Patel', createdAt: now },
      { id: rider2Id, email: 'meera.rider@tomato.local', passwordHash: makeSeedHash(), role: 'RIDER', displayName: 'Meera Nair', createdAt: now },
    ],
    claimedAdmin: null,
    restaurants: [
      {
        id: rest1Id,
        name: 'Spice Hub',
        latitude: 28.6135,
        longitude: 77.209,
        cuisine: 'North Indian',
        description: 'Slow-simmered dals, copper-pot curries, and royal thalis prepared fresh for dispatch.',
        imageUrl: '/src/assets/images/rest_spice_hub_thali_1798365851359.jpg',
        prepMinutes: 22,
      },
      {
        id: rest2Id,
        name: 'Forno & Basil',
        latitude: 28.6188,
        longitude: 77.2165,
        cuisine: 'Wood-Fired Italian',
        description: '72-hour fermented sourdough Neapolitan pies baked at 450 degrees with San Marzano tomatoes.',
        imageUrl: '/src/assets/images/rest_neapolitan_pizza_1798365850770.jpg',
        prepMinutes: 18,
      },
      {
        id: rest3Id,
        name: 'Kuro Ramen House',
        latitude: 28.6085,
        longitude: 77.2035,
        cuisine: 'Japanese Noodles',
        description: 'Small-batch amber broths, springy alkaline noodles, and jammy marinated eggs packed separately.',
        imageUrl: '/src/assets/images/rest_asian_ramen_bowl_1798365851765.jpg',
        prepMinutes: 20,
      },
      {
        id: rest4Id,
        name: 'Greenhouse Bakery',
        latitude: 28.622,
        longitude: 77.2015,
        cuisine: 'Bakery & Bowls',
        description: 'Heirloom tomato tartines, roasted grain bowls, and single-origin espresso baked each morning.',
        imageUrl: '/src/assets/images/rest_fresh_bakery_bowl_1798365853059.jpg',
        prepMinutes: 14,
      },
    ],
    menuItems: [
      // Spice Hub
      { id: 'item-thali', restaurantId: rest1Id, name: 'Royal Thali', price: 349, available: true, category: 'Signature', description: 'Dal makhani, paneer tikka masala, jeera rice, raita, flaky paratha, and pickles.' },
      { id: 'item-butter-chicken', restaurantId: rest1Id, name: 'Old Delhi Butter Chicken', price: 420, available: true, category: 'Mains', description: 'Char-grilled chicken simmered in smoked tomato makhani gravy.' },
      { id: 'item-biryani', restaurantId: rest1Id, name: 'Saffron Dum Biryani', price: 380, available: true, category: 'Rice', description: 'Aged basmati layered with caramelized shallots, mint, and whole spices.' },
      { id: 'item-garlic-naan', restaurantId: rest1Id, name: 'Garlic Butter Naan (2 pcs)', price: 110, available: true, category: 'Breads', description: 'Tandoor-blistered flatbread brushed with roasted garlic ghee.' },
      // Forno & Basil
      { id: 'item-margherita', restaurantId: rest2Id, name: 'Buffalo Margherita', price: 460, available: true, category: 'Wood-Fired Pizza', description: 'Crushed San Marzano tomato, buffalo mozzarella, sweet basil, extra virgin olive oil.' },
      { id: 'item-diavola', restaurantId: rest2Id, name: 'Smoked Chili Diavola', price: 540, available: true, category: 'Wood-Fired Pizza', description: 'Spicy pepperoni, chili honey drizzle, roasted garlic, and aged pecorino.' },
      { id: 'item-burrata', restaurantId: rest2Id, name: 'Heirloom Tomato Burrata', price: 390, available: true, category: 'Small Plates', description: 'Creamy burrata, balsamic pearls, toasted pine nuts, sourdough crisps.' },
      { id: 'item-tiramisu', restaurantId: rest2Id, name: 'Espresso Tiramisu', price: 290, available: true, category: 'Desserts', description: 'Mascarpone zabaglione, espresso-soaked savoiardi, dark cocoa.' },
      // Kuro Ramen House
      { id: 'item-shoyu', restaurantId: rest3Id, name: 'Amber Shoyu Ramen', price: 490, available: true, category: 'Ramen', description: '14-hour aromatic broth, wood-ear mushrooms, bamboo shoots, ajitama egg, nori.' },
      { id: 'item-miso', restaurantId: rest3Id, name: 'Spicy Red Miso Ramen', price: 520, available: true, category: 'Ramen', description: 'Toasted chili sesame tare, seared corn, scallions, springy house noodles.' },
      { id: 'item-gyoza', restaurantId: rest3Id, name: 'Crispy Shiitake Gyoza', price: 280, available: true, category: 'Sides', description: 'Pan-seared dumplings with yuzu soy dipping sauce.' },
      // Greenhouse Bakery
      { id: 'item-tartine', restaurantId: rest4Id, name: 'Heirloom Tomato Tartine', price: 320, available: true, category: 'Bakery', description: 'Country sourdough, smashed avocado, heirloom tomatoes, microgreens, flaky salt.' },
      { id: 'item-harvest', restaurantId: rest4Id, name: 'Roasted Harvest Bowl', price: 360, available: true, category: 'Bowls', description: 'Farro, roasted sweet potato, crispy chickpeas, brussels sprouts, herbed tahini.' },
      { id: 'item-cortado', restaurantId: rest4Id, name: 'Oat Milk Cortado', price: 190, available: true, category: 'Coffee', description: 'Double espresso pulled dark over velvety steamed oat milk.' },
    ],
    orders: [],
    payments: [],
    processedWebhookEvents: [],
    riders: [
      {
        id: rider1Id,
        name: 'Arjun Patel',
        capacity: 2,
        online: true,
        lastLocation: { lat: 28.6152, lng: 77.2112, accuracyMeters: 8, heading: 225, speedMps: 6.5, recordedAt: now },
        lastLocationServerTs: Date.now(),
        locationHistory: [{ lat: 28.6152, lng: 77.2112, recordedAt: now }],
      },
      {
        id: rider2Id,
        name: 'Meera Nair',
        capacity: 3,
        online: true,
        lastLocation: { lat: 28.6112, lng: 77.206, accuracyMeters: 10, heading: 45, speedMps: 5.8, recordedAt: now },
        lastLocationServerTs: Date.now(),
        locationHistory: [{ lat: 28.6112, lng: 77.206, recordedAt: now }],
      },
    ],
    dispatchJobs: [],
    dispatchOffers: [],
    idempotency: [],
    trackingSeq: 1,
    trackingEvents: {},
  };
}

function loadState(): PersistedState {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) as PersistedState;
      if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.restaurants)) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Could not read persisted state, starting fresh:', err);
  }
  return buildInitialState();
}

const state: PersistedState = loadState();
const refreshTokens: RefreshTokenRecord[] = []; // held in memory for clean security

let persistTimer: NodeJS.Timeout | null = null;
function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      const dir = path.dirname(DATA_FILE);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2), 'utf8');
    } catch (err) {
      console.warn('Failed to persist state:', err);
    }
  }, 250);
}

// ---------------------------------------------------------------------------
// SSE Subscribers & Event Replay
// ---------------------------------------------------------------------------
const sseClients = new Map<string, Set<Response>>();

function writeSseFrame(res: Response, event: string, data: unknown, id?: number) {
  if (res.writableEnded) return;
  if (typeof id === 'number') {
    res.write(`id: ${id}\n`);
  }
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function recordAndBroadcastTrackingEvent(
  orderId: string,
  event: 'snapshot' | 'location' | 'eta' | 'status',
  data: Record<string, unknown>
) {
  const id = state.trackingSeq++;
  const rec: TrackingEventRecord = {
    id,
    event,
    data,
    createdAt: new Date().toISOString(),
  };
  if (!state.trackingEvents[orderId]) {
    state.trackingEvents[orderId] = [];
  }
  state.trackingEvents[orderId].push(rec);
  if (state.trackingEvents[orderId].length > 200) {
    state.trackingEvents[orderId].shift();
  }
  schedulePersist();

  const clients = sseClients.get(orderId);
  if (clients) {
    for (const res of clients) {
      writeSseFrame(res, event, data, id);
    }
  }
}

function buildOrderSnapshot(order: OrderRecord) {
  const rider = order.riderId ? state.riders.find((r) => r.id === order.riderId) : null;
  const location = rider?.lastLocation
    ? {
        lat: rider.lastLocation.lat,
        lng: rider.lastLocation.lng,
        heading: rider.lastLocation.heading,
        speedMps: rider.lastLocation.speedMps,
        recordedAt: rider.lastLocation.recordedAt,
      }
    : null;
  const eta = computeEtaForOrder(order);
  return {
    orderId: order.id,
    status: order.status,
    riderId: order.riderId,
    riderName: rider?.name ?? null,
    location,
    eta,
    statusSince: order.statusSince,
  };
}

// ---------------------------------------------------------------------------
// Dispatch Engine (30-second Expiring Offers)
// ---------------------------------------------------------------------------
function activeOrderCountForRider(riderId: string): number {
  return state.orders.filter(
    (o) =>
      o.riderId === riderId &&
      (o.status === 'READY' || o.status === 'PICKED_UP')
  ).length;
}

function eligibleRidersForOrder(order: OrderRecord, excludeIds: string[]): RiderRecord[] {
  const rest = state.restaurants.find((r) => r.id === order.restaurantId);
  const candidates = state.riders.filter((r) => {
    if (!r.online) return false;
    if (excludeIds.includes(r.id)) return false;
    if (activeOrderCountForRider(r.id) >= r.capacity) return false;
    // avoid riders currently holding another PENDING offer for the same order
    return true;
  });

  if (!rest) return candidates;
  return candidates.sort((a, b) => {
    const distA = a.lastLocation
      ? haversineMeters(a.lastLocation.lat, a.lastLocation.lng, rest.latitude, rest.longitude)
      : Number.MAX_SAFE_INTEGER;
    const distB = b.lastLocation
      ? haversineMeters(b.lastLocation.lat, b.lastLocation.lng, rest.latitude, rest.longitude)
      : Number.MAX_SAFE_INTEGER;
    return distA - distB;
  });
}

function offerNextRider(job: DispatchJob, order: OrderRecord) {
  if (order.riderId || order.status === 'CANCELLED' || order.status === 'DELIVERED') {
    job.state = order.status === 'DELIVERED' ? 'CLOSED' : job.state;
    job.activeOfferId = null;
    job.updatedAt = new Date().toISOString();
    schedulePersist();
    return;
  }

  const candidates = eligibleRidersForOrder(order, job.triedRiderIds);
  if (candidates.length === 0) {
    job.state = 'FAILED';
    job.activeOfferId = null;
    job.lastFailureReason = 'NO_RIDER_AVAILABLE';
    job.updatedAt = new Date().toISOString();
    schedulePersist();
    return;
  }

  const nextRider = candidates[0];
  const now = Date.now();
  const offer: DispatchOffer = {
    offerId: `offer-${crypto.randomUUID().slice(0, 8)}`,
    orderId: order.id,
    riderId: nextRider.id,
    status: 'PENDING',
    createdAt: now,
    expiresAt: now + OFFER_TTL_MS,
  };
  state.dispatchOffers.push(offer);
  job.state = 'PENDING';
  job.attempts += 1;
  job.triedRiderIds.push(nextRider.id);
  job.activeOfferId = offer.offerId;
  job.lastFailureReason = undefined;
  job.updatedAt = new Date().toISOString();
  schedulePersist();
}

function startDispatchForOrder(order: OrderRecord) {
  let job = state.dispatchJobs.find((j) => j.orderId === order.id);
  if (!job) {
    job = {
      orderId: order.id,
      state: 'PENDING',
      riderId: null,
      attempts: 0,
      triedRiderIds: [],
      activeOfferId: null,
      updatedAt: new Date().toISOString(),
    };
    state.dispatchJobs.push(job);
  } else {
    job.triedRiderIds = [];
    job.state = 'PENDING';
    job.riderId = null;
    job.lastFailureReason = undefined;
  }
  offerNextRider(job, order);
}

// Background sweep: expire 30s offers & send SSE heartbeats
setInterval(() => {
  const now = Date.now();
  for (const offer of state.dispatchOffers) {
    if (offer.status === 'PENDING' && now >= offer.expiresAt) {
      offer.status = 'EXPIRED';
      const job = state.dispatchJobs.find((j) => j.orderId === offer.orderId);
      const order = state.orders.find((o) => o.id === offer.orderId);
      if (job && order && job.activeOfferId === offer.offerId && !order.riderId) {
        job.lastFailureReason = 'DISPATCH_TIMEOUT';
        offerNextRider(job, order);
      }
      schedulePersist();
    }
  }
}, 1000);

setInterval(() => {
  const ts = new Date().toISOString();
  for (const clients of sseClients.values()) {
    for (const res of clients) {
      writeSseFrame(res, 'heartbeat', { timestamp: ts });
    }
  }
}, 15_000);

// ---------------------------------------------------------------------------
// Error Format & Rate Limiters
// ---------------------------------------------------------------------------
function sendError(
  res: Response,
  req: RawBodyRequest,
  status: number,
  code: string,
  message: string,
  details: string[] = []
) {
  res.status(status).json({
    timestamp: new Date().toISOString(),
    status,
    code,
    message,
    path: req.originalUrl,
    correlationId: req.correlationId || crypto.randomUUID(),
    details,
  });
}

const loginAttempts = new Map<string, number[]>();
const supportRequests = new Map<string, number[]>();

function isRateLimited(
  bucket: Map<string, number[]>,
  key: string,
  maxRequests: number,
  windowMs: number
): boolean {
  const now = Date.now();
  const timestamps = (bucket.get(key) || []).filter((t) => now - t < windowMs);
  if (timestamps.length >= maxRequests) {
    bucket.set(key, timestamps);
    return true;
  }
  timestamps.push(now);
  bucket.set(key, timestamps);
  return false;
}

// ---------------------------------------------------------------------------
// Express App & Middleware
// ---------------------------------------------------------------------------
const app = express();
app.set('trust proxy', 1);

app.use((req: RawBodyRequest, res: Response, next: NextFunction) => {
  req.correlationId =
    (typeof req.headers['x-correlation-id'] === 'string' && req.headers['x-correlation-id']) ||
    crypto.randomUUID();
  res.setHeader('X-Correlation-Id', req.correlationId);
  next();
});

app.use(
  express.json({
    limit: '1mb',
    verify: (req: RawBodyRequest, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

function requireAuth(req: RawBodyRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return sendError(res, req, 401, 'UNAUTHORIZED', 'Missing or invalid Bearer token');
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const decoded = verifyJwt(token);
  if (!decoded) {
    return sendError(res, req, 401, 'TOKEN_EXPIRED', 'Access token is invalid or expired');
  }
  req.authUser = { id: decoded.sub, role: decoded.role, email: decoded.email };
  next();
}

function requireRole(...roles: Role[]) {
  return (req: RawBodyRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return sendError(res, req, 401, 'UNAUTHORIZED', 'Authentication required');
    }
    if (!roles.includes(req.authUser.role)) {
      return sendError(
        res,
        req,
        403,
        'FORBIDDEN',
        `Requires role: ${roles.join(' or ')}`
      );
    }
    next();
  };
}

// Helper for resolving order visibility
function canViewOrder(user: { id: string; role: Role }, order: OrderRecord): boolean {
  if (user.role === 'ADMIN') return true;
  if (user.role === 'CUSTOMER' && order.customerId === user.id) return true;
  if (user.role === 'RESTAURANT' && order.restaurantId === user.id) return true;
  if (user.role === 'RIDER' && order.riderId === user.id) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Payment Webhook Processor (reused by both /webhook & /simulate-webhook)
// ---------------------------------------------------------------------------
function processPaymentWebhookEvent(
  rawBody: string,
  signatureHeader: string | undefined
): { status: number; body: Record<string, unknown>; errorCode?: string; message?: string } {
  if (!signatureHeader) {
    return {
      status: 401,
      errorCode: 'INVALID_SIGNATURE',
      message: 'Missing X-Signature header',
      body: {},
    };
  }
  const parts = Object.fromEntries(
    signatureHeader
      .split(',')
      .map((s) => s.trim().split('='))
      .filter((pair) => pair.length === 2)
  );
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1 || !/^\d+$/.test(t)) {
    return {
      status: 401,
      errorCode: 'INVALID_SIGNATURE',
      message: 'Malformed X-Signature header',
      body: {},
    };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - Number(t)) > 300) {
    return {
      status: 401,
      errorCode: 'INVALID_SIGNATURE',
      message: 'Webhook timestamp outside 300-second window',
      body: {},
    };
  }
  const expected = computeWebhookSignature(t, rawBody);
  const expectedBuf = Buffer.from(expected, 'hex');
  const providedBuf = /^[0-9a-fA-F]+$/.test(v1) ? Buffer.from(v1, 'hex') : Buffer.alloc(0);
  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return {
      status: 401,
      errorCode: 'INVALID_SIGNATURE',
      message: 'Signature mismatch',
      body: {},
    };
  }

  let payload: {
    id?: string;
    type?: string;
    data?: { order_id?: string; amount?: number; currency?: string };
  };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return {
      status: 400,
      errorCode: 'INVALID_PAYLOAD',
      message: 'Body is not valid JSON',
      body: {},
    };
  }

  if (!payload || typeof payload.id !== 'string' || typeof payload.type !== 'string') {
    return {
      status: 400,
      errorCode: 'INVALID_PAYLOAD',
      message: 'Webhook event id and type are required',
      body: {},
    };
  }

  if (state.processedWebhookEvents.includes(payload.id)) {
    return { status: 200, body: { status: 'duplicate' } };
  }

  if (payload.type !== 'payment.succeeded') {
    state.processedWebhookEvents.push(payload.id);
    schedulePersist();
    return { status: 200, body: { status: 'ignored' } };
  }

  const orderId = payload.data?.order_id;
  const amount = payload.data?.amount;
  const currency = payload.data?.currency ?? 'INR';
  if (!orderId || typeof amount !== 'number') {
    return {
      status: 400,
      errorCode: 'INVALID_PAYLOAD',
      message: 'data.order_id and numeric data.amount are required',
      body: {},
    };
  }

  const payment = state.payments.find((p) => p.orderId === orderId);
  if (!payment) {
    return {
      status: 503,
      errorCode: 'PAYMENT_INTENT_NOT_READY',
      message: 'Payment intent not ready yet; retry webhook',
      body: {},
    };
  }

  if (currency.toUpperCase() !== payment.currency.toUpperCase()) {
    return {
      status: 422,
      errorCode: 'CURRENCY_MISMATCH',
      message: `Expected ${payment.currency}, received ${currency}`,
      body: {},
    };
  }

  if (Math.abs(amount - payment.amount) > 0.01) {
    return {
      status: 422,
      errorCode: 'AMOUNT_MISMATCH',
      message: `Expected ${payment.amount}, received ${amount}`,
      body: {},
    };
  }

  payment.status = 'SUCCEEDED';
  payment.lastEventId = payload.id;
  payment.updatedAt = new Date().toISOString();
  state.processedWebhookEvents.push(payload.id);
  schedulePersist();

  const order = state.orders.find((o) => o.id === orderId);
  if (order) {
    recordAndBroadcastTrackingEvent(orderId, 'snapshot', buildOrderSnapshot(order));
  }

  return { status: 200, body: { status: 'processed' } };
}

// ---------------------------------------------------------------------------
// 1. Authentication Routes
// ---------------------------------------------------------------------------
app.get('/api/auth/admin-status', (_req: RawBodyRequest, res: Response) => {
  const envManaged = Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length >= 6);
  res.json({
    configured: envManaged || Boolean(state.claimedAdmin),
    envManaged,
    adminEmail: envManaged ? process.env.ADMIN_EMAIL || 'admin@tomato.local' : state.claimedAdmin?.email ?? null,
  });
});

app.post('/api/auth/admin-claim', (req: RawBodyRequest, res: Response) => {
  if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length >= 6) {
    return sendError(res, req, 403, 'ADMIN_ENV_MANAGED', 'Admin credentials are managed via environment variables');
  }
  if (state.claimedAdmin) {
    return sendError(res, req, 409, 'ADMIN_ALREADY_CLAIMED', 'Admin account has already been claimed');
  }
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email.includes('@') || password.length < 8) {
    return sendError(res, req, 400, 'VALIDATION_ERROR', 'Provide a valid email and password of at least 8 characters');
  }
  state.claimedAdmin = { email, passwordHash: hashPassword(password) };
  schedulePersist();
  const tokens = issueTokenPair({ id: 'admin-root', role: 'ADMIN', email });
  res.status(201).json(tokens);
});

app.post('/api/auth/register', (req: RawBodyRequest, res: Response) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = typeof req.body?.role === 'string' ? req.body.role.toUpperCase() : '';
  const displayName =
    typeof req.body?.name === 'string' && req.body.name.trim()
      ? req.body.name.trim().slice(0, 80)
      : email.split('@')[0];

  if (!email || !email.includes('@') || password.length < 8 || !role) {
    return sendError(
      res,
      req,
      400,
      'VALIDATION_ERROR',
      'Valid email, password (min 8 chars), and role are required'
    );
  }
  if (role === 'ADMIN') {
    return sendError(res, req, 403, 'FORBIDDEN_ROLE', 'ADMIN accounts cannot be self-registered');
  }
  if (role !== 'CUSTOMER' && role !== 'RESTAURANT' && role !== 'RIDER') {
    return sendError(res, req, 400, 'INVALID_ROLE', 'Role must be CUSTOMER, RESTAURANT, or RIDER');
  }
  if (state.users.some((u) => u.email === email)) {
    return sendError(res, req, 409, 'EMAIL_EXISTS', 'An account with this email already exists');
  }

  const user: UserRecord = {
    id: `${role.toLowerCase().slice(0, 4)}-${crypto.randomUUID().slice(0, 8)}`,
    email,
    passwordHash: hashPassword(password),
    role: role as Role,
    displayName,
    createdAt: new Date().toISOString(),
  };
  state.users.push(user);
  schedulePersist();

  res.status(201).json(issueTokenPair(user));
});

app.post('/api/auth/login', (req: RawBodyRequest, res: Response) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const rateKey = `${req.ip}:${email}`;

  if (isRateLimited(loginAttempts, rateKey, 12, 60_000)) {
    return sendError(res, req, 429, 'RATE_LIMITED', 'Too many login attempts. Try again shortly.');
  }
  if (!email || !password) {
    return sendError(res, req, 401, 'INVALID_CREDENTIALS', 'Wrong email or password');
  }

  // Check env-managed admin first (always overrides claimed fallback)
  const envAdminPass = process.env.ADMIN_PASSWORD;
  const envAdminEmail = (process.env.ADMIN_EMAIL || 'admin@tomato.local').trim().toLowerCase();
  if (envAdminPass && email === envAdminEmail) {
    const a = Buffer.from(password);
    const b = Buffer.from(envAdminPass);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return res.json(issueTokenPair({ id: 'admin-root', role: 'ADMIN', email: envAdminEmail }));
    }
    return sendError(res, req, 401, 'INVALID_CREDENTIALS', 'Wrong email or password');
  }

  // Check claimed admin fallback
  if (!envAdminPass && state.claimedAdmin && email === state.claimedAdmin.email) {
    if (verifyPassword(password, state.claimedAdmin.passwordHash)) {
      return res.json(
        issueTokenPair({ id: 'admin-root', role: 'ADMIN', email: state.claimedAdmin.email })
      );
    }
    return sendError(res, req, 401, 'INVALID_CREDENTIALS', 'Wrong email or password');
  }

  const user = state.users.find((u) => u.email === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return sendError(res, req, 401, 'INVALID_CREDENTIALS', 'Wrong email or password');
  }
  res.json(issueTokenPair(user));
});

app.post('/api/auth/refresh', (req: RawBodyRequest, res: Response) => {
  const refreshToken =
    typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
  if (!refreshToken) {
    return sendError(res, req, 401, 'INVALID_REFRESH_TOKEN', 'Refresh token required');
  }
  const tokenHash = sha256Hex(refreshToken);
  const record = refreshTokens.find((t) => t.tokenHash === tokenHash);
  if (!record || record.revoked || record.used || record.expiresAt < Date.now()) {
    return sendError(res, req, 401, 'INVALID_REFRESH_TOKEN', 'Refresh token invalid, used, or expired');
  }
  // Single-use rotation
  record.used = true;

  if (record.userId === 'admin-root') {
    const email = process.env.ADMIN_EMAIL || state.claimedAdmin?.email || 'admin@tomato.local';
    return res.json(issueTokenPair({ id: 'admin-root', role: 'ADMIN', email }));
  }

  const user = state.users.find((u) => u.id === record.userId);
  if (!user) {
    return sendError(res, req, 401, 'USER_NOT_FOUND', 'User account no longer exists');
  }
  res.json(issueTokenPair(user));
});

app.post('/api/auth/logout', (req: RawBodyRequest, res: Response) => {
  const refreshToken =
    typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
  if (refreshToken) {
    const tokenHash = sha256Hex(refreshToken);
    const record = refreshTokens.find((t) => t.tokenHash === tokenHash);
    if (record) record.revoked = true;
  }
  res.status(204).end();
});

app.get('/api/auth/me', requireAuth, (req: RawBodyRequest, res: Response) => {
  const user = req.authUser!;
  res.json({
    id: user.id,
    email: user.email,
    roles: [user.role],
  });
});

// ---------------------------------------------------------------------------
// 2. Restaurant Routes
// ---------------------------------------------------------------------------
app.put('/api/restaurants/me', requireAuth, requireRole('RESTAURANT'), (req: RawBodyRequest, res: Response) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  const cuisine = typeof req.body?.cuisine === 'string' ? req.body.cuisine.trim() : 'Kitchen';
  const description =
    typeof req.body?.description === 'string'
      ? req.body.description.trim()
      : 'Freshly prepared dishes available for immediate dispatch.';

  if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return sendError(res, req, 400, 'VALIDATION_ERROR', 'name, latitude, and longitude are required');
  }

  const userId = req.authUser!.id;
  let rest = state.restaurants.find((r) => r.id === userId);
  if (!rest) {
    rest = {
      id: userId,
      name,
      latitude,
      longitude,
      cuisine,
      description,
      imageUrl: '/src/assets/images/hero_indian_feast_1798365847229.jpg',
      prepMinutes: 20,
    };
    state.restaurants.push(rest);
  } else {
    rest.name = name;
    rest.latitude = latitude;
    rest.longitude = longitude;
    if (req.body?.cuisine) rest.cuisine = cuisine;
    if (req.body?.description) rest.description = description;
  }
  schedulePersist();
  res.json(rest);
});

// Public browsing allowed on the storefront; also works with any Bearer token
app.get('/api/restaurants', (req: RawBodyRequest, res: Response) => {
  const page = Math.max(0, Number.parseInt(String(req.query.page ?? '0'), 10) || 0);
  const size = Math.min(100, Math.max(1, Number.parseInt(String(req.query.size ?? '20'), 10) || 20));
  const slice = state.restaurants.slice(page * size, page * size + size);
  res.json(slice);
});

app.post('/api/restaurants/me/menu', requireAuth, requireRole('RESTAURANT'), (req: RawBodyRequest, res: Response) => {
  const userId = req.authUser!.id;
  const rest = state.restaurants.find((r) => r.id === userId);
  if (!rest) {
    return sendError(res, req, 404, 'RESTAURANT_NOT_FOUND', 'Create your restaurant profile first via PUT /api/restaurants/me');
  }
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const price = Number(req.body?.price);
  const available = req.body?.available !== false;
  const category = typeof req.body?.category === 'string' ? req.body.category.trim() : 'Mains';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';

  if (!name || !Number.isFinite(price) || price <= 0) {
    return sendError(res, req, 400, 'VALIDATION_ERROR', 'Item name and positive price are required');
  }

  const item: MenuItemRecord = {
    id: `item-${crypto.randomUUID().slice(0, 8)}`,
    restaurantId: userId,
    name,
    price: Number(price.toFixed(2)),
    available,
    category,
    description,
  };
  state.menuItems.push(item);
  schedulePersist();
  res.status(201).json(item);
});

app.put('/api/restaurants/me/menu/:itemId', requireAuth, requireRole('RESTAURANT'), (req: RawBodyRequest, res: Response) => {
  const userId = req.authUser!.id;
  const item = state.menuItems.find(
    (i) => i.id === req.params.itemId && i.restaurantId === userId
  );
  if (!item) {
    return sendError(res, req, 404, 'ITEM_NOT_FOUND', 'Menu item not found');
  }
  if (typeof req.body?.name === 'string' && req.body.name.trim()) {
    item.name = req.body.name.trim();
  }
  if (typeof req.body?.price === 'number' && Number.isFinite(req.body.price) && req.body.price > 0) {
    item.price = Number(req.body.price.toFixed(2));
  }
  if (typeof req.body?.available === 'boolean') {
    item.available = req.body.available;
  }
  if (typeof req.body?.category === 'string') {
    item.category = req.body.category.trim();
  }
  if (typeof req.body?.description === 'string') {
    item.description = req.body.description.trim();
  }
  schedulePersist();
  res.json(item);
});

app.get('/api/restaurants/:id/menu', (req: RawBodyRequest, res: Response) => {
  const page = Math.max(0, Number.parseInt(String(req.query.page ?? '0'), 10) || 0);
  const size = Math.min(100, Math.max(1, Number.parseInt(String(req.query.size ?? '20'), 10) || 20));
  const items = state.menuItems.filter((i) => i.restaurantId === req.params.id);
  res.json(items.slice(page * size, page * size + size));
});

app.post('/api/restaurants/:id/quote', (req: RawBodyRequest, res: Response) => {
  const rest = state.restaurants.find((r) => r.id === req.params.id);
  if (!rest) {
    return sendError(res, req, 404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
  }
  const itemIds = Array.isArray(req.body?.itemIds) ? req.body.itemIds : [];
  if (itemIds.length === 0) {
    return sendError(res, req, 400, 'VALIDATION_ERROR', 'itemIds array is required');
  }
  const quotedItems: Array<{ itemId: string; price: number; name: string }> = [];
  for (const id of itemIds) {
    const item = state.menuItems.find((i) => i.id === id && i.restaurantId === rest.id);
    if (!item || !item.available) {
      return sendError(
        res,
        req,
        422,
        'ITEM_UNAVAILABLE',
        `Menu item ${String(id)} is unavailable`,
        [String(id)]
      );
    }
    quotedItems.push({ itemId: item.id, price: item.price, name: item.name });
  }
  res.json({
    latitude: rest.latitude,
    longitude: rest.longitude,
    items: quotedItems,
  });
});

// ---------------------------------------------------------------------------
// 3. Orders Routes
// ---------------------------------------------------------------------------
app.post('/api/orders', requireAuth, requireRole('CUSTOMER'), (req: RawBodyRequest, res: Response) => {
  const idempotencyKey =
    typeof req.headers['idempotency-key'] === 'string'
      ? req.headers['idempotency-key'].trim()
      : '';
  if (!idempotencyKey) {
    return sendError(res, req, 400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required');
  }

  const restaurantId = typeof req.body?.restaurantId === 'string' ? req.body.restaurantId : '';
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  const deliveryLat = Number(req.body?.deliveryLat);
  const deliveryLng = Number(req.body?.deliveryLng);

  if (
    !restaurantId ||
    rawItems.length === 0 ||
    !Number.isFinite(deliveryLat) ||
    !Number.isFinite(deliveryLng)
  ) {
    return sendError(
      res,
      req,
      400,
      'VALIDATION_ERROR',
      'restaurantId, non-empty items, deliveryLat, and deliveryLng are required'
    );
  }

  const bodyHash = sha256Hex(JSON.stringify({ restaurantId, items: rawItems, deliveryLat, deliveryLng }));
  const existingKey = state.idempotency.find(
    (entry) => entry.customerId === req.authUser!.id && entry.key === idempotencyKey
  );
  if (existingKey) {
    if (existingKey.bodyHash !== bodyHash) {
      return sendError(
        res,
        req,
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'Idempotency-Key was already used with a different request payload'
      );
    }
    const existingOrder = state.orders.find((o) => o.id === existingKey.orderId);
    if (existingOrder) {
      return res.status(200).json(existingOrder);
    }
  }

  const rest = state.restaurants.find((r) => r.id === restaurantId);
  if (!rest) {
    return sendError(res, req, 404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
  }

  const orderItems: OrderItem[] = [];
  let total = 0;
  for (const raw of rawItems) {
    const menuItemId = typeof raw?.menuItemId === 'string' ? raw.menuItemId : '';
    const quantity = Number(raw?.quantity);
    if (!menuItemId || !Number.isInteger(quantity) || quantity <= 0 || quantity > 50) {
      return sendError(res, req, 400, 'VALIDATION_ERROR', 'Each item needs valid menuItemId and positive integer quantity');
    }
    const menuItem = state.menuItems.find(
      (m) => m.id === menuItemId && m.restaurantId === rest.id
    );
    if (!menuItem || !menuItem.available) {
      return sendError(res, req, 422, 'ITEM_UNAVAILABLE', `Item ${menuItemId} is currently unavailable`);
    }
    orderItems.push({
      menuItemId: menuItem.id,
      name: menuItem.name,
      price: menuItem.price,
      quantity,
    });
    total += menuItem.price * quantity;
  }

  const now = new Date().toISOString();
  const order: OrderRecord = {
    id: `order-${crypto.randomUUID().slice(0, 8)}`,
    customerId: req.authUser!.id,
    restaurantId: rest.id,
    restaurantName: rest.name,
    items: orderItems,
    total: Number(total.toFixed(2)),
    status: 'PLACED',
    deliveryLat,
    deliveryLng,
    riderId: null,
    statusSince: now,
    createdAt: now,
    updatedAt: now,
    statusHistory: [{ status: 'PLACED', at: now, actorRole: 'CUSTOMER' }],
  };

  state.orders.unshift(order);
  state.payments.push({
    orderId: order.id,
    amount: order.total,
    currency: 'INR',
    status: 'PENDING',
    updatedAt: now,
  });
  state.idempotency.push({
    key: idempotencyKey,
    customerId: req.authUser!.id,
    bodyHash,
    orderId: order.id,
  });
  recordAndBroadcastTrackingEvent(order.id, 'status', { status: 'PLACED', orderId: order.id, at: now });
  schedulePersist();

  res.status(201).json(order);
});

app.get('/api/orders', requireAuth, (req: RawBodyRequest, res: Response) => {
  const user = req.authUser!;
  const page = Math.max(0, Number.parseInt(String(req.query.page ?? '0'), 10) || 0);
  const size = Math.min(100, Math.max(1, Number.parseInt(String(req.query.size ?? '20'), 10) || 20));

  const visible = state.orders.filter((o) => canViewOrder(user, o));
  const enriched = visible.slice(page * size, page * size + size).map((o) => {
    const payment = state.payments.find((p) => p.orderId === o.id);
    const dispatch = state.dispatchJobs.find((d) => d.orderId === o.id);
    return {
      ...o,
      paymentStatus: payment?.status ?? 'PENDING',
      dispatchState: dispatch?.state ?? null,
    };
  });
  res.json(enriched);
});

app.get('/api/orders/:id', requireAuth, (req: RawBodyRequest, res: Response) => {
  const order = state.orders.find((o) => o.id === req.params.id);
  if (!order || !canViewOrder(req.authUser!, order)) {
    return sendError(res, req, 404, 'ORDER_NOT_FOUND', 'Order not found');
  }
  const payment = state.payments.find((p) => p.orderId === order.id);
  const dispatch = state.dispatchJobs.find((d) => d.orderId === order.id);
  res.json({
    ...order,
    paymentStatus: payment?.status ?? 'PENDING',
    dispatchState: dispatch?.state ?? null,
  });
});

app.post('/api/orders/:id/status', requireAuth, (req: RawBodyRequest, res: Response) => {
  const order = state.orders.find((o) => o.id === req.params.id);
  if (!order || !canViewOrder(req.authUser!, order)) {
    return sendError(res, req, 404, 'ORDER_NOT_FOUND', 'Order not found');
  }

  const nextStatus = typeof req.body?.status === 'string' ? req.body.status.toUpperCase() : '';
  const validStatuses: OrderStatus[] = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];
  if (!validStatuses.includes(nextStatus as OrderStatus)) {
    return sendError(res, req, 400, 'INVALID_STATUS', 'Unknown order status');
  }

  const role = req.authUser!.role;
  const payment = state.payments.find((p) => p.orderId === order.id);
  const target = nextStatus as OrderStatus;

  if (target === 'CANCELLED') {
    if (role === 'CUSTOMER' && order.status === 'PLACED') {
      // allowed
    } else if (
      (role === 'RESTAURANT' || role === 'ADMIN') &&
      (order.status === 'PLACED' || order.status === 'ACCEPTED' || order.status === 'READY')
    ) {
      // allowed
    } else {
      return sendError(res, req, 409, 'INVALID_TRANSITION', 'Order cannot be cancelled at this stage');
    }
  } else if (target === 'ACCEPTED') {
    if ((role !== 'RESTAURANT' && role !== 'ADMIN') || order.status !== 'PLACED') {
      return sendError(res, req, 409, 'INVALID_TRANSITION', 'Only restaurant or admin can accept a PLACED order');
    }
    if (!payment || payment.status !== 'SUCCEEDED') {
      return sendError(
        res,
        req,
        409,
        'INVALID_TRANSITION',
        'Payment is not verified yet. Send payment webhook before accepting.'
      );
    }
  } else if (target === 'READY') {
    if ((role !== 'RESTAURANT' && role !== 'ADMIN') || order.status !== 'ACCEPTED') {
      return sendError(res, req, 409, 'INVALID_TRANSITION', 'Only ACCEPTED orders can be marked READY');
    }
  } else if (target === 'PICKED_UP') {
    if ((role !== 'RIDER' && role !== 'ADMIN') || order.status !== 'READY' || !order.riderId) {
      return sendError(res, req, 409, 'INVALID_TRANSITION', 'Order must be READY and assigned to a rider before pickup');
    }
  } else if (target === 'DELIVERED') {
    if ((role !== 'RIDER' && role !== 'ADMIN') || order.status !== 'PICKED_UP') {
      return sendError(res, req, 409, 'INVALID_TRANSITION', 'Only PICKED_UP orders can be marked DELIVERED');
    }
  } else {
    return sendError(res, req, 409, 'INVALID_TRANSITION', `Transition to ${target} is not allowed`);
  }

  const now = new Date().toISOString();
  order.status = target;
  order.statusSince = now;
  order.updatedAt = now;
  order.statusHistory.push({ status: target, at: now, actorRole: role });

  if (target === 'READY') {
    startDispatchForOrder(order);
  }
  if (target === 'DELIVERED' || target === 'CANCELLED') {
    const job = state.dispatchJobs.find((j) => j.orderId === order.id);
    if (job) {
      job.state = 'CLOSED';
      job.activeOfferId = null;
      job.updatedAt = now;
    }
    for (const offer of state.dispatchOffers) {
      if (offer.orderId === order.id && offer.status === 'PENDING') {
        offer.status = 'EXPIRED';
      }
    }
  }

  recordAndBroadcastTrackingEvent(order.id, 'status', {
    status: target,
    orderId: order.id,
    riderId: order.riderId,
    at: now,
  });
  const eta = computeEtaForOrder(order);
  if (eta) {
    recordAndBroadcastTrackingEvent(order.id, 'eta', eta);
  }
  schedulePersist();

  res.json({
    ...order,
    paymentStatus: payment?.status ?? 'PENDING',
  });
});

// ---------------------------------------------------------------------------
// 4. Payments Routes
// ---------------------------------------------------------------------------
app.post('/api/payments/webhook', (req: RawBodyRequest, res: Response) => {
  const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
  const sig =
    typeof req.headers['x-signature'] === 'string' ? req.headers['x-signature'] : undefined;
  const result = processPaymentWebhookEvent(rawBody, sig);
  if (result.errorCode) {
    return sendError(res, req, result.status, result.errorCode, result.message || 'Webhook rejected');
  }
  res.status(result.status).json(result.body);
});

app.get('/api/payments/:orderId', requireAuth, (req: RawBodyRequest, res: Response) => {
  const order = state.orders.find((o) => o.id === req.params.orderId);
  if (!order || !canViewOrder(req.authUser!, order)) {
    return sendError(res, req, 404, 'PAYMENT_NOT_FOUND', 'Payment not found');
  }
  const payment = state.payments.find((p) => p.orderId === order.id);
  if (!payment) {
    return sendError(res, req, 404, 'PAYMENT_NOT_FOUND', 'Payment not found');
  }
  res.json({
    orderId: payment.orderId,
    amount: payment.amount,
    currency: payment.currency,
    status: payment.status,
    updatedAt: payment.updatedAt,
    lastEventId: payment.lastEventId,
  });
});

// Server-side helper matching SendTestPayment (signs with server secret; never leaks secret)
app.post('/api/payments/:orderId/simulate-webhook', requireAuth, (req: RawBodyRequest, res: Response) => {
  const order = state.orders.find((o) => o.id === req.params.orderId);
  if (!order || !canViewOrder(req.authUser!, order)) {
    return sendError(res, req, 404, 'ORDER_NOT_FOUND', 'Order not found');
  }
  const payment = state.payments.find((p) => p.orderId === order.id);
  if (!payment) {
    return sendError(res, req, 404, 'PAYMENT_NOT_FOUND', 'Payment not found');
  }
  const eventId =
    typeof req.body?.eventId === 'string' && req.body.eventId.trim()
      ? req.body.eventId.trim()
      : `evt_${crypto.randomUUID().slice(0, 10)}`;
  const rawBody = JSON.stringify({
    id: eventId,
    type: 'payment.succeeded',
    data: {
      order_id: order.id,
      amount: typeof req.body?.amount === 'number' ? req.body.amount : payment.amount,
      currency: typeof req.body?.currency === 'string' ? req.body.currency : payment.currency,
    },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sigHex = computeWebhookSignature(ts, rawBody);
  const result = processPaymentWebhookEvent(rawBody, `t=${ts},v1=${sigHex}`);
  if (result.errorCode) {
    return sendError(res, req, result.status, result.errorCode, result.message || 'Webhook rejected');
  }
  res.status(result.status).json({
    ...result.body,
    eventId,
    signedWith: 'HMAC-SHA256',
    timestamp: Number(ts),
  });
});

// ---------------------------------------------------------------------------
// 5. Riders Routes
// ---------------------------------------------------------------------------
app.put('/api/riders/:id', requireAuth, requireRole('RIDER'), (req: RawBodyRequest, res: Response) => {
  if (req.params.id !== req.authUser!.id) {
    return sendError(res, req, 403, 'FORBIDDEN', 'A rider can only update their own profile');
  }
  const capacity = Number(req.body?.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 5) {
    return sendError(res, req, 400, 'VALIDATION_ERROR', 'capacity must be an integer between 1 and 5');
  }
  let rider = state.riders.find((r) => r.id === req.params.id);
  const user = state.users.find((u) => u.id === req.params.id);
  if (!rider) {
    rider = {
      id: req.params.id,
      name: user?.displayName || req.authUser!.email.split('@')[0],
      capacity,
      online: true,
      lastLocation: null,
      lastLocationServerTs: 0,
      locationHistory: [],
    };
    state.riders.push(rider);
  } else {
    rider.capacity = capacity;
  }
  schedulePersist();
  res.json({ id: rider.id, capacity: rider.capacity, online: rider.online, name: rider.name });
});

app.get('/api/riders/:id', requireAuth, requireRole('RIDER', 'ADMIN'), (req: RawBodyRequest, res: Response) => {
  if (req.authUser!.role === 'RIDER' && req.params.id !== req.authUser!.id) {
    return sendError(res, req, 403, 'FORBIDDEN', 'A rider can only read their own profile');
  }
  const rider = state.riders.find((r) => r.id === req.params.id);
  if (!rider) {
    return sendError(res, req, 404, 'RIDER_NOT_FOUND', 'Rider profile not found');
  }
  res.json({
    id: rider.id,
    name: rider.name,
    capacity: rider.capacity,
    online: rider.online,
    activeOrders: activeOrderCountForRider(rider.id),
    lastLocation: rider.lastLocation,
  });
});

app.put('/api/riders/:id/availability', requireAuth, requireRole('RIDER'), (req: RawBodyRequest, res: Response) => {
  if (req.params.id !== req.authUser!.id) {
    return sendError(res, req, 403, 'FORBIDDEN', 'A rider can only change their own availability');
  }
  const rider = state.riders.find((r) => r.id === req.params.id);
  if (!rider) {
    return sendError(res, req, 404, 'RIDER_NOT_FOUND', 'Create the rider profile first');
  }
  if (typeof req.body?.online !== 'boolean') {
    return sendError(res, req, 400, 'VALIDATION_ERROR', 'online boolean is required');
  }
  rider.online = req.body.online;
  schedulePersist();
  res.json({ id: rider.id, capacity: rider.capacity, online: rider.online });
});

app.post('/api/riders/:id/location', requireAuth, requireRole('RIDER'), (req: RawBodyRequest, res: Response) => {
  if (req.params.id !== req.authUser!.id) {
    return sendError(res, req, 403, 'FORBIDDEN', 'A rider can only update their own location');
  }
  const rider = state.riders.find((r) => r.id === req.params.id);
  if (!rider) {
    return sendError(res, req, 404, 'RIDER_NOT_FOUND', 'Create the rider profile first');
  }
  if (!rider.online) {
    return sendError(res, req, 409, 'RIDER_OFFLINE', 'Rider must be online to send GPS updates');
  }
  const now = Date.now();
  if (rider.lastLocationServerTs && now - rider.lastLocationServerTs < 1000) {
    return sendError(res, req, 429, 'RATE_LIMITED', 'Location updates must be spaced at least 1 second apart');
  }

  const lat = Number(req.body?.lat);
  const lng = Number(req.body?.lng);
  const accuracyMeters = Number(req.body?.accuracyMeters ?? 10);
  const heading = Number(req.body?.heading ?? 0);
  const speedMps = Number(req.body?.speedMps ?? 0);
  const recordedAt = typeof req.body?.recordedAt === 'string' ? req.body.recordedAt : '';
  const recordedMs = Date.parse(recordedAt);

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Number.isNaN(recordedMs)) {
    return sendError(res, req, 400, 'VALIDATION_ERROR', 'lat, lng, and ISO UTC recordedAt are required');
  }
  if (now - recordedMs > 60_000) {
    return sendError(res, req, 422, 'STALE_LOCATION', 'GPS sample is older than 60 seconds');
  }
  if (rider.lastLocation && recordedMs < Date.parse(rider.lastLocation.recordedAt)) {
    return sendError(res, req, 409, 'OUT_OF_ORDER', 'GPS recordedAt is older than the previous location');
  }

  rider.lastLocation = { lat, lng, accuracyMeters, heading, speedMps, recordedAt };
  rider.lastLocationServerTs = now;
  rider.locationHistory.push({ lat, lng, recordedAt });
  if (rider.locationHistory.length > 40) rider.locationHistory.shift();

  // Broadcast live location & recalculated ETA to every order assigned to this rider
  const activeOrders = state.orders.filter(
    (o) => o.riderId === rider.id && (o.status === 'READY' || o.status === 'PICKED_UP')
  );
  for (const order of activeOrders) {
    recordAndBroadcastTrackingEvent(order.id, 'location', {
      lat,
      lng,
      heading,
      speedMps,
      recordedAt,
    });
    const eta = computeEtaForOrder(order);
    if (eta) {
      recordAndBroadcastTrackingEvent(order.id, 'eta', eta);
    }
  }
  schedulePersist();
  res.status(202).end();
});

// ---------------------------------------------------------------------------
// 6. Dispatch Routes
// ---------------------------------------------------------------------------
app.get('/api/riders/:id/offers', requireAuth, requireRole('RIDER'), (req: RawBodyRequest, res: Response) => {
  if (req.params.id !== req.authUser!.id) {
    return sendError(res, req, 403, 'FORBIDDEN', 'A rider can only view their own offers');
  }
  const now = Date.now();
  const offers = state.dispatchOffers
    .filter((o) => o.riderId === req.params.id && o.status === 'PENDING' && o.expiresAt > now)
    .map((o) => {
      const order = state.orders.find((ord) => ord.id === o.orderId);
      const rest = order ? state.restaurants.find((r) => r.id === order.restaurantId) : null;
      return {
        offer_id: o.offerId,
        order_id: o.orderId,
        expiresAt: new Date(o.expiresAt).toISOString(),
        remainingSeconds: Math.max(0, Math.ceil((o.expiresAt - now) / 1000)),
        restaurantName: order?.restaurantName ?? 'Restaurant',
        restaurantLat: rest?.latitude,
        restaurantLng: rest?.longitude,
        deliveryLat: order?.deliveryLat,
        deliveryLng: order?.deliveryLng,
        total: order?.total ?? 0,
      };
    });
  res.json({ offers });
});

app.post(
  '/api/riders/:id/offers/:offerId/accept',
  requireAuth,
  requireRole('RIDER'),
  (req: RawBodyRequest, res: Response) => {
    if (req.params.id !== req.authUser!.id) {
      return sendError(res, req, 403, 'FORBIDDEN', 'Not your rider id');
    }
    const offer = state.dispatchOffers.find(
      (o) => o.offerId === req.params.offerId && o.riderId === req.params.id
    );
    if (!offer) {
      return sendError(res, req, 404, 'OFFER_NOT_FOUND', 'Offer not found');
    }
    if (offer.status === 'EXPIRED' || Date.now() >= offer.expiresAt) {
      offer.status = 'EXPIRED';
      return sendError(res, req, 409, 'OFFER_EXPIRED', 'Offer cannot be accepted after 30s expiry');
    }
    if (offer.status !== 'PENDING') {
      return sendError(res, req, 409, 'OFFER_NOT_AVAILABLE', 'Offer is no longer pending');
    }
    const order = state.orders.find((o) => o.id === offer.orderId);
    if (!order || order.status === 'CANCELLED' || order.status === 'DELIVERED') {
      return sendError(res, req, 409, 'OFFER_NOT_AVAILABLE', 'Order is no longer active');
    }
    if (order.riderId) {
      return sendError(res, req, 409, 'ORDER_ALREADY_ASSIGNED', 'Order has already been assigned to another rider');
    }
    const rider = state.riders.find((r) => r.id === req.params.id);
    if (!rider || activeOrderCountForRider(rider.id) >= rider.capacity) {
      return sendError(res, req, 409, 'NO_CAPACITY', 'Rider is at maximum active delivery capacity');
    }

    offer.status = 'ACCEPTED';
    order.riderId = rider.id;
    order.updatedAt = new Date().toISOString();

    const job = state.dispatchJobs.find((j) => j.orderId === order.id);
    if (job) {
      job.state = 'ASSIGNED';
      job.riderId = rider.id;
      job.activeOfferId = null;
      job.updatedAt = order.updatedAt;
    }

    recordAndBroadcastTrackingEvent(order.id, 'snapshot', buildOrderSnapshot(order));
    const eta = computeEtaForOrder(order);
    if (eta) recordAndBroadcastTrackingEvent(order.id, 'eta', eta);
    schedulePersist();

    res.json({ offer_id: offer.offerId, status: 'ASSIGNED', orderId: order.id });
  }
);

app.post(
  '/api/riders/:id/offers/:offerId/decline',
  requireAuth,
  requireRole('RIDER'),
  (req: RawBodyRequest, res: Response) => {
    if (req.params.id !== req.authUser!.id) {
      return sendError(res, req, 403, 'FORBIDDEN', 'Not your rider id');
    }
    const offer = state.dispatchOffers.find(
      (o) => o.offerId === req.params.offerId && o.riderId === req.params.id
    );
    if (!offer || offer.status !== 'PENDING') {
      return sendError(res, req, 409, 'OFFER_NOT_AVAILABLE', 'Offer is not available to decline');
    }
    offer.status = 'DECLINED';
    const job = state.dispatchJobs.find((j) => j.orderId === offer.orderId);
    const order = state.orders.find((o) => o.id === offer.orderId);
    if (job && order && !order.riderId) {
      offerNextRider(job, order);
    }
    schedulePersist();
    res.status(204).end();
  }
);

app.get('/api/dispatch/orders/:orderId', requireAuth, (req: RawBodyRequest, res: Response) => {
  const order = state.orders.find((o) => o.id === req.params.orderId);
  if (!order || !canViewOrder(req.authUser!, order)) {
    return sendError(res, req, 404, 'DISPATCH_NOT_FOUND', 'Order dispatch not found');
  }
  const job = state.dispatchJobs.find((j) => j.orderId === order.id);
  if (!job) {
    return sendError(res, req, 404, 'DISPATCH_NOT_FOUND', 'Dispatch has not started for this order');
  }
  const activeOffer = job.activeOfferId
    ? state.dispatchOffers.find((o) => o.offerId === job.activeOfferId && o.status === 'PENDING')
    : null;
  res.json({
    orderId: job.orderId,
    state: job.state,
    riderId: job.riderId,
    attempts: job.attempts,
    lastFailureReason: job.lastFailureReason ?? null,
    activeOfferExpiresAt: activeOffer ? new Date(activeOffer.expiresAt).toISOString() : null,
  });
});

app.post('/api/dispatch/orders/:orderId/retry', requireAuth, requireRole('ADMIN'), (req: RawBodyRequest, res: Response) => {
  const job = state.dispatchJobs.find((j) => j.orderId === req.params.orderId);
  const order = state.orders.find((o) => o.id === req.params.orderId);
  if (!job || !order) {
    return sendError(res, req, 404, 'DISPATCH_NOT_FOUND', 'Dispatch job not found');
  }
  if (job.state !== 'FAILED') {
    return sendError(res, req, 409, 'NOT_FAILED', 'Only FAILED dispatch jobs can be retried');
  }
  job.triedRiderIds = [];
  job.lastFailureReason = undefined;
  offerNextRider(job, order);
  res.status(202).end();
});

// ---------------------------------------------------------------------------
// 7. Tracking Routes (SSE + Snapshot + ETA)
// ---------------------------------------------------------------------------
app.get('/api/orders/:id/track', requireAuth, (req: RawBodyRequest, res: Response) => {
  const order = state.orders.find((o) => o.id === req.params.id);
  if (!order || !canViewOrder(req.authUser!, order)) {
    return sendError(res, req, 404, 'ORDER_NOT_FOUND', 'Order not found');
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  // Replay missed events when Last-Event-ID is provided
  const lastEventIdHeader = req.headers['last-event-id'];
  const lastEventId =
    typeof lastEventIdHeader === 'string' && /^\d+$/.test(lastEventIdHeader)
      ? Number(lastEventIdHeader)
      : null;

  writeSseFrame(res, 'snapshot', buildOrderSnapshot(order));

  if (lastEventId !== null) {
    const history = state.trackingEvents[order.id] || [];
    for (const evt of history) {
      if (evt.id > lastEventId) {
        writeSseFrame(res, evt.event, evt.data, evt.id);
      }
    }
  }

  if (!sseClients.has(order.id)) sseClients.set(order.id, new Set());
  sseClients.get(order.id)!.add(res);

  req.on('close', () => {
    const set = sseClients.get(order.id);
    if (set) {
      set.delete(res);
      if (set.size === 0) sseClients.delete(order.id);
    }
  });
});

app.get('/api/orders/:id/snapshot', requireAuth, (req: RawBodyRequest, res: Response) => {
  const order = state.orders.find((o) => o.id === req.params.id);
  if (!order || !canViewOrder(req.authUser!, order)) {
    return sendError(res, req, 404, 'ORDER_NOT_FOUND', 'Order not found');
  }
  res.json(buildOrderSnapshot(order));
});

app.get('/api/orders/:id/eta', requireAuth, (req: RawBodyRequest, res: Response) => {
  const order = state.orders.find((o) => o.id === req.params.id);
  if (!order || !canViewOrder(req.authUser!, order)) {
    return sendError(res, req, 404, 'ORDER_NOT_FOUND', 'Order not found');
  }
  const eta = computeEtaForOrder(order);
  if (!eta) {
    return sendError(res, req, 404, 'ETA_UNAVAILABLE', 'ETA is unavailable for this order');
  }
  res.json(eta);
});

// ---------------------------------------------------------------------------
// 8. Rule-Based Support Route (No AI key required)
// ---------------------------------------------------------------------------
app.post('/api/support/ask', requireAuth, requireRole('CUSTOMER'), (req: RawBodyRequest, res: Response) => {
  const userId = req.authUser!.id;
  if (isRateLimited(supportRequests, userId, 25, 60_000)) {
    return sendError(res, req, 429, 'RATE_LIMITED', 'Too many support requests. Please wait a moment.');
  }

  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  const requestedOrderId =
    typeof req.body?.orderId === 'string' && req.body.orderId.trim()
      ? req.body.orderId.trim()
      : null;

  if (!question) {
    return sendError(res, req, 400, 'VALIDATION_ERROR', 'question is required');
  }

  let order: OrderRecord | undefined;
  if (requestedOrderId) {
    order = state.orders.find((o) => o.id === requestedOrderId && o.customerId === userId);
  } else {
    const active = state.orders.filter(
      (o) => o.customerId === userId && o.status !== 'DELIVERED' && o.status !== 'CANCELLED'
    );
    order = active[0] ?? state.orders.find((o) => o.customerId === userId);
  }

  if (!order) {
    return sendError(res, req, 404, 'ORDER_NOT_FOUND', 'No matching order found for your account');
  }

  const payment = state.payments.find((p) => p.orderId === order.id);
  const job = state.dispatchJobs.find((j) => j.orderId === order.id);
  const rider = order.riderId ? state.riders.find((r) => r.id === order.riderId) : null;
  const eta = computeEtaForOrder(order);
  const q = question.toLowerCase();

  let delayReason = 'NONE';
  let answer = '';

  const riderStale =
    rider?.lastLocation && Date.now() - Date.parse(rider.lastLocation.recordedAt) > 60_000;

  if (order.status === 'DELIVERED') {
    delayReason = 'DELIVERED';
    answer = `Order ${order.id} from ${order.restaurantName} was delivered on ${new Date(order.statusSince).toLocaleTimeString()}.`;
  } else if (order.status === 'CANCELLED') {
    delayReason = 'CANCELLED';
    answer = `Order ${order.id} has been cancelled. Payment state is ${payment?.status ?? 'PENDING'}.`;
  } else if (payment?.status !== 'SUCCEEDED') {
    delayReason = 'PAYMENT_PENDING';
    answer = `Your order is ${order.status}, awaiting payment verification. Complete the signed payment webhook so ${order.restaurantName} can accept it.`;
  } else if (order.status === 'PLACED') {
    delayReason = 'AWAITING_RESTAURANT';
    answer = `Payment is verified (INR ${order.total.toFixed(2)}). Waiting for ${order.restaurantName} to accept your order.`;
  } else if (order.status === 'ACCEPTED') {
    delayReason = 'PREPARING';
    answer = `${order.restaurantName} accepted your order and is preparing it now. Estimated arrival: ${eta ? Math.round(eta.etaSeconds / 60) + ' min' : 'pending dispatch'}.`;
  } else if (order.status === 'READY' && !order.riderId) {
    if (job?.state === 'FAILED') {
      delayReason = job.lastFailureReason || 'NO_RIDER_AVAILABLE';
      answer = `Your order is READY. Likely cause: ${delayReason}. No rider accepted within the dispatch window. An admin can retry dispatch.`;
    } else if (job?.lastFailureReason === 'DISPATCH_TIMEOUT') {
      delayReason = 'DISPATCH_TIMEOUT';
      answer = `Your order is READY. Likely cause: DISPATCH_TIMEOUT. Dispatch is offering your order to the next available rider (attempt ${job.attempts}).`;
    } else {
      delayReason = 'DISPATCH_PENDING';
      answer = `Your order is READY at ${order.restaurantName}. Dispatch is currently finding a nearby rider (attempt ${job?.attempts ?? 1}).`;
    }
  } else if (riderStale) {
    delayReason = 'STALE_RIDER_GPS';
    answer = `Your order is ${order.status} with rider ${rider?.name ?? order.riderId}, but their GPS signal is older than 60 seconds. Last ETA is unavailable until location resumes.`;
  } else {
    const mins = eta ? Math.max(1, Math.round(eta.etaSeconds / 60)) : null;
    if (q.includes('pay') || q.includes('refund') || q.includes('charge')) {
      answer = `Payment for ${order.id} is ${payment?.status} (INR ${payment?.amount.toFixed(2)}).`;
    } else if (q.includes('cancel')) {
      answer = `Because your order is ${order.status}, self-cancellation is closed (customers may only cancel while PLACED).`;
    } else {
      answer = `Your order is ${order.status}${rider ? ` with ${rider.name}` : ''}. ${mins ? `Estimated arrival in about ${mins} min (estimate, not a guarantee).` : 'An ETA is currently unavailable.'}`;
    }
  }

  res.json({
    orderId: order.id,
    answer,
    delayReason,
  });
});

// ---------------------------------------------------------------------------
// 9. Evaluator / Actor Provisioning Route
// ---------------------------------------------------------------------------
app.post('/api/eval/actors', (req: RawBodyRequest, res: Response) => {
  if (!EVAL_ACTORS_ENABLED) {
    return sendError(res, req, 404, 'NOT_FOUND', 'Eval actor provisioning is disabled');
  }

  const riderCount = Math.min(5, Math.max(0, Number(req.body?.riders ?? 1)));
  const restCount = Math.min(3, Math.max(0, Number(req.body?.restaurants ?? 1)));
  const custCount = Math.min(5, Math.max(0, Number(req.body?.customers ?? 1)));
  const nearLat = Number(req.body?.near?.lat ?? 28.6139);
  const nearLng = Number(req.body?.near?.lng ?? 77.209);
  const riderCapacity = Math.min(5, Math.max(1, Number(req.body?.rider_capacity ?? 2)));
  const now = new Date().toISOString();

  const riders: Array<{ id: string; email: string; token: string; refreshToken: string; capacity: number; name: string }> = [];
  for (let i = 0; i < riderCount; i++) {
    const tag = crypto.randomUUID().slice(0, 6);
    const id = `rider-${tag}`;
    const email = `rider.${tag}@eval.local`;
    const name = `Fleet Rider ${tag.toUpperCase()}`;
    state.users.push({ id, email, passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')), role: 'RIDER', displayName: name, createdAt: now });
    state.riders.push({
      id,
      name,
      capacity: riderCapacity,
      online: true,
      lastLocation: {
        lat: nearLat + (Math.random() - 0.5) * 0.01,
        lng: nearLng + (Math.random() - 0.5) * 0.01,
        accuracyMeters: 8,
        heading: Math.floor(Math.random() * 360),
        speedMps: 5,
        recordedAt: now,
      },
      lastLocationServerTs: Date.now(),
      locationHistory: [],
    });
    const tokens = issueTokenPair({ id, role: 'RIDER', email });
    riders.push({ id, email, token: tokens.accessToken, refreshToken: tokens.refreshToken, capacity: riderCapacity, name });
  }

  const restaurants: Array<{ id: string; email: string; token: string; refreshToken: string; name: string }> = [];
  for (let i = 0; i < restCount; i++) {
    const tag = crypto.randomUUID().slice(0, 6);
    const id = `rest-${tag}`;
    const email = `rest.${tag}@eval.local`;
    const name = `Kitchen ${tag.toUpperCase()}`;
    state.users.push({ id, email, passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')), role: 'RESTAURANT', displayName: name, createdAt: now });
    state.restaurants.push({
      id,
      name,
      latitude: nearLat + (Math.random() - 0.5) * 0.01,
      longitude: nearLng + (Math.random() - 0.5) * 0.01,
      cuisine: 'Chef Special',
      description: 'Test kitchen provisioned via /api/eval/actors.',
      imageUrl: '/src/assets/images/hero_indian_feast_1798365847229.jpg',
      prepMinutes: 15,
    });
    state.menuItems.push({
      id: `item-${tag}-1`,
      restaurantId: id,
      name: 'Signature Bowl',
      price: 349,
      available: true,
      category: 'Mains',
      description: 'Provisioned menu item ready for instant quoting and ordering.',
    });
    const tokens = issueTokenPair({ id, role: 'RESTAURANT', email });
    restaurants.push({ id, email, token: tokens.accessToken, refreshToken: tokens.refreshToken, name });
  }

  const customers: Array<{ id: string; email: string; token: string; refreshToken: string; name: string }> = [];
  for (let i = 0; i < custCount; i++) {
    const tag = crypto.randomUUID().slice(0, 6);
    const id = `cust-${tag}`;
    const email = `cust.${tag}@eval.local`;
    const name = `Customer ${tag.toUpperCase()}`;
    state.users.push({ id, email, passwordHash: hashPassword(crypto.randomBytes(16).toString('hex')), role: 'CUSTOMER', displayName: name, createdAt: now });
    const tokens = issueTokenPair({ id, role: 'CUSTOMER', email });
    customers.push({ id, email, token: tokens.accessToken, refreshToken: tokens.refreshToken, name });
  }

  schedulePersist();
  res.json({ riders, restaurants, customers });
});

// ---------------------------------------------------------------------------
// 10. Admin Operations Helper Routes
// ---------------------------------------------------------------------------
app.get('/api/admin/overview', requireAuth, requireRole('ADMIN'), (_req: RawBodyRequest, res: Response) => {
  res.json({
    counts: {
      restaurants: state.restaurants.length,
      ridersOnline: state.riders.filter((r) => r.online).length,
      ridersTotal: state.riders.length,
      ordersTotal: state.orders.length,
      ordersActive: state.orders.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED').length,
      paymentsSucceeded: state.payments.filter((p) => p.status === 'SUCCEEDED').length,
      dispatchFailed: state.dispatchJobs.filter((d) => d.state === 'FAILED').length,
    },
    restaurants: state.restaurants,
    riders: state.riders.map((r) => ({
      ...r,
      activeOrders: activeOrderCountForRider(r.id),
    })),
    dispatchJobs: state.dispatchJobs,
    payments: state.payments,
  });
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', evalActorsEnabled: EVAL_ACTORS_ENABLED });
});

// Catch-all for unknown /api routes with PDF error schema
app.use('/api', (req: RawBodyRequest, res: Response) => {
  sendError(res, req, 404, 'ENDPOINT_NOT_FOUND', `No API route matches ${req.method} ${req.originalUrl}`);
});

// ---------------------------------------------------------------------------
// Dev (Vite middleware) / Prod (Static dist) Mounting
// ---------------------------------------------------------------------------
async function bootstrap() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Tomato Live running at http://localhost:${PORT}`);
  });
}

bootstrap();
