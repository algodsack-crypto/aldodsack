export const CAPABILITIES = [
  'catalog.read', 'orders.read', 'stock.read', 'stock.write', 'price.read', 'price.write',
  'listing.create', 'listing.edit', 'shipping.read', 'returns.read', 'payments.read', 'payments.refund',
] as const;

export type ProviderCapability = typeof CAPABILITIES[number];
export type ProviderName = 'ML' | 'Shopee' | 'MP';
export type ProviderErrorKind = 'permanent' | 'retryable' | 'auth' | 'rate_limit';

export type CapabilityConfiguration = {
  provider: ProviderName | string;
  country: string;
  contractVersion: string;
  approved: boolean;
  capabilities: readonly string[];
};

export type CapabilityState = {
  provider: string;
  country: string;
  contractVersion: string;
  enabled: ProviderCapability[];
  unavailable: Partial<Record<ProviderCapability, 'approval_required' | 'not_granted'>>;
};

export type ProviderPage<T> = { items: T[]; cursor: string | null };
export type OrderStatus='pending'|'processing'|'paid'|'shipped'|'delivered'|'cancelled'|'review_required';
export type PaymentStatus='pending'|'authorized'|'captured'|'cancelled'|'failed'|'partially_refunded'|'refunded';
export type ShipmentStatus='pending'|'ready'|'shipped'|'delivered'|'delayed'|'failed'|'returned';
export type ReturnStatus='requested'|'authorized'|'in_transit'|'received'|'inspected'|'accepted'|'rejected';
export type NormalizedConnection = { provider: ProviderName; accountId: string; country: string;
  contractVersion: string; status: 'unconfigured' | 'connecting' | 'active' | 'refresh_required' | 'degraded' | 'disconnected';
  capabilities: ProviderCapability[]; scopes: string[]; lastSyncAt: string | null };
export type NormalizedCatalogListing = { id: string; title?: string; status: string; updatedAt: string | null;
  priceMinor?:number;currency?:string;merchantSku?:string|null;providerProductId?:string|null;tags?:string[];
  variations?: Array<{ id: string; sku: string | null;providerProductId?:string|null }> };
export type NormalizedPayment={id:string;status:PaymentStatus;amountMinor:number;currency:string;occurredAt:string|null;method?:string|null};
export type NormalizedRefund = { id: string; paymentId: string; amountMinor: number; currency: string; occurredAt: string | null };
export type NormalizedShipment = { id: string; orderId: string | null; status: ShipmentStatus|null; substatus: string | null;
  tracking: string | null; carrier: string | null; updatedAt: string | null;providerStatus:string|null;reviewRequired:boolean;
  reviewReason?:string };
export type NormalizedReturn = { id: string; orderId: string; status: ReturnStatus|null; reason: string | null;
  createdAt: string | null; updatedAt: string | null;
  lines: Array<{ listingId: string; variationId: string; quantity: number }>;providerStatus:string|null;reviewRequired:boolean;
  reviewReason?:string };
export type NormalizedOrder = { id: string; status: OrderStatus; updatedAt: string | null; currency: string;
  lines: Array<{ listingId: string; variationId: string; quantity: number; unitPriceMinor?: number }>;
  payments:NormalizedPayment[];refunds:NormalizedRefund[];shipment:NormalizedShipment|null;
  providerStatus?:string;reviewRequired?:boolean };
export type NormalizedStock={variationId:string;available:number;providerVersion:string|null};
export type NormalizedPrice={variationId:string;amountMinor:number;currency:string;originalMinor?:number;currentMinor?:number};
export type ListingCommand=
 |{kind:'price';listingId:string;variationId:string;priceMinor:number;idempotencyKey:string}
 |{kind:'status';listingId:string;status:'active'|'paused';idempotencyKey:string}
 |{kind:'edit';listingId:string;title:string;description:string;attributes:Record<string,string>;idempotencyKey:string}
 |{kind:'create';listingId:'';payload:Record<string,unknown>;idempotencyKey:string};
export interface MarketplaceProviderContract {
  capabilities():CapabilityState;
  catalog(cursor?:string):Promise<ProviderPage<NormalizedCatalogListing>>;
  listing(listingId:string):Promise<NormalizedCatalogListing>;
  orders(query:{id?:string;timeFrom?:number;timeTo?:number;cursor?:string}):Promise<ProviderPage<NormalizedOrder>>;
  stockSnapshot(listingId:string):Promise<NormalizedStock[]>;
  priceSnapshot(listingId:string):Promise<NormalizedPrice[]>;
  shipment(id:string):Promise<NormalizedShipment>;
  returns(query:{id?:string;pageNo?:number;pageSize?:number}):Promise<ProviderPage<NormalizedReturn>>;
  execute(command:ListingCommand):Promise<void>;
}

export class ProviderFailure extends Error {
  override readonly name = 'ProviderFailure';
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly status?: number;
  readonly retryAfter?: number;
  constructor(
    kind: ProviderErrorKind,
    retryable: boolean,
    status?: number,
    retryAfter?: number,
    code = 'provider_error',
  ) {
    super(code);
    this.kind = kind;
    this.retryable = retryable;
    this.status = status;
    this.retryAfter = retryAfter;
  }
  toJSON() {
    return { name: this.name, message: this.message, kind: this.kind, retryable: this.retryable,
      ...(this.status === undefined ? {} : { status: this.status }),
      ...(this.retryAfter === undefined ? {} : { retryAfter: this.retryAfter }) };
  }
}

export function capabilities(configuration: CapabilityConfiguration): CapabilityState {
  const granted = new Set(configuration.capabilities.filter((value): value is ProviderCapability =>
    (CAPABILITIES as readonly string[]).includes(value)));
  const enabled = configuration.approved ? CAPABILITIES.filter(value => granted.has(value)) : [];
  const unavailable: CapabilityState['unavailable'] = {};
  for (const capability of CAPABILITIES) {
    if (!enabled.includes(capability)) unavailable[capability] = configuration.approved ? 'not_granted' : 'approval_required';
  }
  return { provider: configuration.provider, country: configuration.country,
    contractVersion: configuration.contractVersion, enabled: [...enabled], unavailable };
}

export function requireCapability(state: CapabilityState, capability: ProviderCapability) {
  if (state.enabled.includes(capability)) return;
  throw Error(state.unavailable[capability] === 'approval_required' ? 'approval_required' : 'capability_unavailable');
}

export function failureFromResponse(status: number, _unsafeBody?: unknown, retryAfter?: string | null) {
  const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined;
  if (status === 429) return new ProviderFailure('rate_limit', true, status, seconds, 'rate_limited');
  if (status === 401 || status === 403) return new ProviderFailure('auth', false, status, undefined, 'reauthorization_required');
  if (status === 408 || status >= 500) return new ProviderFailure('retryable', true, status, seconds);
  return new ProviderFailure('permanent', false, status);
}

export function integerMinor(value: unknown, field = 'invalid_money') {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) throw Error(field);
  return Math.round(number * 100);
}

export function isoFromSeconds(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? new Date(value * 1000).toISOString() : null;
}
