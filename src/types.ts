export type Role = 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN';
export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';
export type DispatchState = 'PENDING' | 'ASSIGNED' | 'FAILED' | 'CLOSED';
export type PaymentStatus = 'PENDING' | 'SUCCEEDED';

export interface AuthSession {
  userId: string;
  email: string;
  role: Role;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  label?: string;
}

export interface ApiErrorShape {
  timestamp: string;
  status: number;
  code: string;
  message: string;
  path: string;
  correlationId: string;
  details: string[];
}

export interface Restaurant {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  cuisine?: string;
  description?: string;
  imageUrl?: string;
  prepMinutes?: number;
}

export interface MenuItem {
  id: string;
  restaurantId: string;
  name: string;
  price: number;
  available: boolean;
  category?: string;
  description?: string;
}

export interface QuoteResponse {
  latitude: number;
  longitude: number;
  items: Array<{ itemId: string; price: number; name?: string }>;
}

export interface OrderItem {
  menuItemId: string;
  name: string;
  price: number;
  quantity: number;
}

export interface Order {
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
  paymentStatus?: PaymentStatus;
  dispatchState?: DispatchState | null;
  statusHistory?: Array<{ status: OrderStatus; at: string; actorRole: Role }>;
}

export interface PaymentInfo {
  orderId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  updatedAt?: string;
  lastEventId?: string;
}

export interface RiderLocation {
  lat: number;
  lng: number;
  accuracyMeters?: number;
  heading?: number;
  speedMps?: number;
  recordedAt: string;
}

export interface RiderProfile {
  id: string;
  name?: string;
  capacity: number;
  online: boolean;
  activeOrders?: number;
  lastLocation?: RiderLocation | null;
}

export interface RiderOffer {
  offer_id: string;
  order_id: string;
  expiresAt?: string;
  remainingSeconds?: number;
  restaurantName?: string;
  restaurantLat?: number;
  restaurantLng?: number;
  deliveryLat?: number;
  deliveryLng?: number;
  total?: number;
}

export interface DispatchInfo {
  orderId: string;
  state: DispatchState;
  riderId: string | null;
  attempts: number;
  lastFailureReason?: string | null;
  activeOfferExpiresAt?: string | null;
}

export interface EtaInfo {
  etaSeconds: number;
  estimatedArrivalAt: string;
  estimate: true;
}

export interface TrackingSnapshot {
  orderId: string;
  status: OrderStatus;
  riderId: string | null;
  riderName?: string | null;
  location: RiderLocation | null;
  eta: EtaInfo | null;
  statusSince: string;
}

export interface TrackingEventLog {
  id?: string;
  event: string;
  data: unknown;
  receivedAt: string;
}

export interface SupportResponse {
  orderId: string;
  answer: string;
  delayReason: string;
}

export interface AdminOverview {
  counts: {
    restaurants: number;
    ridersOnline: number;
    ridersTotal: number;
    ordersTotal: number;
    ordersActive: number;
    paymentsSucceeded: number;
    dispatchFailed: number;
  };
  restaurants: Restaurant[];
  riders: RiderProfile[];
  dispatchJobs: DispatchInfo[];
  payments: PaymentInfo[];
}

export interface EvalActorsResponse {
  riders: Array<{ id: string; email?: string; token: string; refreshToken?: string; capacity: number; name?: string }>;
  restaurants: Array<{ id: string; email?: string; token: string; refreshToken?: string; name?: string }>;
  customers: Array<{ id: string; email?: string; token: string; refreshToken?: string; name?: string }>;
}

export type AppTab = 'marketplace' | 'orders' | 'partner' | 'operations' | 'api';
