// ==============================================================================
// LockaCourt (AratReserve) — HitPay Sandbox Shared Payment Helper
// File: supabase/functions/_shared/hitpay.ts
//
// Runtime: Compatible with both Supabase Edge Functions (Deno) and Node.js (tsx).
// Stage 2 Restriction: Strictly restricted to HitPay Sandbox environment.
// Live credentials, endpoints, and checkout URLs are explicitly rejected.
// ==============================================================================

export const HITPAY_SANDBOX_API_BASE = 'https://api.sandbox.hit-pay.com';
export const HITPAY_LIVE_API_BASE = 'https://api.hit-pay.com';
export const HITPAY_DEFAULT_TIMEOUT_MS = 12_000;

export interface HitPaySandboxConfig {
  environment: 'sandbox';
  baseUrl: string;
  apiKey: string;
  webhookSalt: string;
  isConfigured: boolean;
  timeoutMs: number;
}

export class HitPayConfigError extends Error {
  readonly code = 'HITPAY_CONFIG_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'HitPayConfigError';
  }
}

export class HitPayNotConfiguredError extends Error {
  readonly code = 'provider_not_configured';
  constructor(
    message: string = 'provider_not_configured: HitPay sandbox credentials are not configured.'
  ) {
    super(message);
    this.name = 'HitPayNotConfiguredError';
  }
}

export class HitPayValidationError extends Error {
  readonly code = 'HITPAY_VALIDATION_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'HitPayValidationError';
  }
}

export class HitPayReconciliationError extends Error {
  readonly code = 'HITPAY_RECONCILIATION_REQUIRED';
  readonly reconciliationRequired = true;
  readonly referenceCode: string;

  constructor(message: string, referenceCode: string) {
    super(message);
    this.name = 'HitPayReconciliationError';
    this.referenceCode = referenceCode;
  }
}

export interface HitPayFetchLike {
  (input: string | URL | Request, init?: RequestInit): Promise<Response>;
}

export interface HitPayNormalizedEvent {
  providerName: 'hitpay';
  providerEventId: string;
  eventType: string;
  eventTimestamp: string;
  providerPaymentId?: string;
  checkoutSessionId?: string;
  refundId?: string;
  referenceNumber?: string;
  capturedAmount?: number;
  capturedAmountCentavos?: number;
  currency?: string;
  status: 'paid' | 'failed' | 'refunded' | 'unknown';
  rawPayload: Record<string, unknown>;
}

export interface HitPayPaymentRequestRecord {
  id: string;
  url: string;
  status: string;
  amount: string | number | null;
  currency: string | null;
  reference_number?: string;
  payment_methods?: string[];
  payments?: Array<Record<string, unknown>>;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface HitPayChargeRecord {
  id: string;
  payment_request_id?: string;
  status?: string;
  amount?: string | number | null;
  captured_amount?: string | number | null;
  currency?: string | null;
  reference_number?: string;
  payment_method?: string;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface HitPayPaymentRequestSnapshot {
  requestId: string;
  requestStatus: string;
  url: string;
  currency: string;
  amount: number | null;
  amountCentavos: number | null;
  paymentId?: string;
  paymentStatus?: string;
  referenceNumber: string;
  paidAt?: string;
}

export interface HitPayRefundRecord {
  id: string;
  payment_id?: string;
  charge_id?: string;
  status?: string;
  amount_refunded?: string | number;
  refunded_amount?: string | number;
  amount?: string | number;
  currency?: string;
  reference_number?: string;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export function resolveHitPaySandboxConfig(
  env: Record<string, string | undefined>,
  overrides?: { apiKey?: string; webhookSalt?: string; baseUrl?: string; timeoutMs?: number }
): HitPaySandboxConfig {
  const rawMode = (env.HITPAY_ENV || env.HITPAY_MODE || 'sandbox').trim().toLowerCase();
  if (rawMode !== 'sandbox' && rawMode !== 'test') {
    throw new HitPayConfigError(
      `HitPay environment "${rawMode}" is prohibited in Stage 2. Only sandbox mode is permitted.`
    );
  }

  if (env.HITPAY_ALLOW_LIVE === 'true' || env.HITPAY_LIVE_API_KEY || env.HITPAY_LIVE_WEBHOOK_SALT) {
    throw new HitPayConfigError(
      'Live HitPay credentials or live-mode flags are strictly prohibited in Stage 2 sandbox mode.'
    );
  }

  const configuredBase = (
    overrides?.baseUrl ||
    env.HITPAY_SANDBOX_API_URL ||
    env.HITPAY_API_BASE_URL ||
    env.HITPAY_BASE_URL ||
    HITPAY_SANDBOX_API_BASE
  )
    .trim()
    .replace(/\/+$/, '');

  if (configuredBase !== HITPAY_SANDBOX_API_BASE) {
    throw new HitPayConfigError(
      `Invalid HitPay API base URL "${configuredBase}". Stage 2 strictly requires sandbox endpoint "${HITPAY_SANDBOX_API_BASE}".`
    );
  }

  const apiKey = (
    overrides?.apiKey ||
    env.HITPAY_SANDBOX_API_KEY ||
    env.HITPAY_API_KEY ||
    ''
  ).trim();

  const webhookSalt = (
    overrides?.webhookSalt ||
    env.HITPAY_SANDBOX_WEBHOOK_SALT ||
    env.HITPAY_WEBHOOK_SALT ||
    ''
  ).trim();

  // Reject keys visibly marked as live
  if (/^(live_|hp_live_|sk_live_)/i.test(apiKey) || /^(live_|hp_live_)/i.test(webhookSalt)) {
    throw new HitPayConfigError(
      'Live-prefixed HitPay credentials are strictly rejected in sandbox mode.'
    );
  }

  const parsedTimeout = Number(overrides?.timeoutMs || env.HITPAY_TIMEOUT_MS || HITPAY_DEFAULT_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout >= 1000 && parsedTimeout <= 60_000
      ? parsedTimeout
      : HITPAY_DEFAULT_TIMEOUT_MS;

  return {
    environment: 'sandbox',
    baseUrl: configuredBase,
    apiKey,
    webhookSalt,
    isConfigured: Boolean(apiKey && webhookSalt),
    timeoutMs,
  };
}

export function isHitPaySandboxConfigured(config: HitPaySandboxConfig): boolean {
  return Boolean(config.apiKey && config.webhookSalt);
}

export function assertHitPaySandboxConfigured(config: HitPaySandboxConfig): void {
  if (!config.apiKey || !config.webhookSalt) {
    throw new HitPayNotConfiguredError(
      'provider_not_configured: HitPay sandbox API key and webhook signing secret are not configured.'
    );
  }
}

export function assertHitPayPhpCurrency(currency: string): 'PHP' {
  const trimmed = String(currency || '').trim().toUpperCase();
  if (trimmed === 'PHP' || trimmed === '₱') {
    return 'PHP';
  }
  throw new HitPayValidationError(
    `Unsupported HitPay currency "${currency || 'empty'}". LockaCourt requires PHP.`
  );
}

export function formatCentavosToHitPayDecimal(amountCentavos: number): string {
  if (!Number.isFinite(amountCentavos) || !Number.isInteger(amountCentavos) || amountCentavos <= 0) {
    throw new HitPayValidationError(
      `Invalid HitPay centavos amount "${amountCentavos}". Expected a strictly positive integer.`
    );
  }
  return (amountCentavos / 100).toFixed(2);
}

/**
 * Parses a HitPay decimal money representation (e.g. "1,050.00", "1050", 1050, 1050.5)
 * into an exact strictly-positive integer count of centavos without binary float drift.
 * Rejects zero, negative, non-numeric, malformed comma groupings, and non-zero sub-centavo precision.
 */
export function parseHitPayAmountToCentavos(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;

  let text: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    // Reject sub-centavo drift beyond 6 decimals cleanly
    text = raw.toFixed(6);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.includes(',')) {
      if (!/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(trimmed)) return null;
      text = trimmed.replace(/,/g, '');
    } else {
      if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
      text = trimmed;
    }
  } else {
    return null;
  }

  const parts = text.split('.');
  if (parts.length > 2) return null;

  const wholeStr = parts[0];
  const fracRaw = parts[1] ?? '';

  // Reject any non-zero digit past 2 decimal places (sub-centavo ambiguity)
  if (fracRaw.length > 2 && !/^0+$/.test(fracRaw.slice(2))) {
    return null;
  }

  const fracPadded = (fracRaw.slice(0, 2) + '00').slice(0, 2);
  const whole = Number(wholeStr);
  const frac = Number(fracPadded);
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return null;

  const total = whole * 100 + frac;
  if (!Number.isSafeInteger(total) || total <= 0) return null;
  return total;
}

export function centavosToDecimalAmount(centavos: number): number {
  if (!Number.isSafeInteger(centavos) || centavos < 0) {
    throw new HitPayValidationError(
      `Invalid centavos integer "${centavos}". Expected a non-negative safe integer.`
    );
  }
  return Number((centavos / 100).toFixed(2));
}

export function amountsEqualCentavos(
  a: number | null | undefined,
  b: number | null | undefined
): boolean {
  return (
    typeof a === 'number' &&
    typeof b === 'number' &&
    Number.isSafeInteger(a) &&
    Number.isSafeInteger(b) &&
    a === b
  );
}

export function parseHitPayDecimalAmount(raw: unknown): number | null {
  const centavos = parseHitPayAmountToCentavos(raw);
  return centavos === null ? null : centavosToDecimalAmount(centavos);
}

export function isHitPaySandboxCheckoutUrl(urlStr: string): boolean {
  if (!urlStr || typeof urlStr !== 'string') return false;
  try {
    const parsed = new URL(urlStr.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'sandbox.hit-pay.com' || host.endsWith('.sandbox.hit-pay.com');
  } catch {
    return false;
  }
}

export function assertHitPaySandboxPayload(payload: Record<string, unknown>): {
  valid: boolean;
  error?: string;
} {
  if (payload.livemode === true || payload.is_sandbox === false) {
    return { valid: false, error: 'Environment mismatch: live HitPay webhook event rejected in sandbox mode.' };
  }

  const mode = String(payload.mode || payload.environment || '').trim().toLowerCase();
  if (mode === 'live' || mode === 'production') {
    return { valid: false, error: 'Environment mismatch: production/live HitPay payload rejected in sandbox mode.' };
  }

  if (typeof payload.url === 'string' && payload.url.trim().length > 0) {
    if (!isHitPaySandboxCheckoutUrl(payload.url)) {
      return { valid: false, error: 'Environment mismatch: non-sandbox HitPay URL rejected in sandbox mode.' };
    }
  }

  return { valid: true };
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length || aBytes.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

export async function verifyHitPayWebhookSignatureAsync(
  rawBody: string,
  signatureHeader: string,
  webhookSalt: string
): Promise<{ isValid: boolean; error?: string }> {
  if (!rawBody || !signatureHeader || !webhookSalt) {
    return { isValid: false, error: 'Missing rawBody, Hitpay-Signature header, or webhook salt.' };
  }

  const normalizedHeader = signatureHeader.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedHeader)) {
    return { isValid: false, error: 'Malformed Hitpay-Signature header format (expected 64-char hex digest).' };
  }

  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(webhookSalt),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signatureBuffer = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(rawBody));
  const computedHex = Array.from(new Uint8Array(signatureBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  if (!timingSafeEqualStrings(computedHex, normalizedHeader)) {
    return { isValid: false, error: 'Hitpay-Signature HMAC-SHA256 verification failed.' };
  }

  return { isValid: true };
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function firstNonEmptyString(...candidates: Array<unknown>): string {
  for (const val of candidates) {
    if (typeof val === 'string' || typeof val === 'number') {
      const trimmed = String(val).trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return '';
}

function firstValidAmount(...candidates: Array<unknown>): number | undefined {
  for (const val of candidates) {
    const parsed = parseHitPayDecimalAmount(val);
    if (parsed !== null) return parsed;
  }
  return undefined;
}

const HITPAY_PAID_PAYMENT_STATUSES = new Set([
  'succeeded',
  'completed',
  'paid',
  'captured',
]);

function pickPreferredEmbeddedPayment(
  candidates: Array<Record<string, unknown>>,
  preferredPaymentId?: string
): Record<string, unknown> | null {
  if (candidates.length === 0) return null;
  const cleanPref = (preferredPaymentId || '').trim();
  if (cleanPref) {
    const exact = candidates.find((p) => firstNonEmptyString(p.id, p.payment_id) === cleanPref);
    if (exact) return exact;
  }
  const paidMatch = candidates.find((p) =>
    HITPAY_PAID_PAYMENT_STATUSES.has(firstNonEmptyString(p.status).toLowerCase())
  );
  return paidMatch || candidates[0];
}

function firstValidAmountCentavos(...candidates: Array<unknown>): number | null {
  for (const val of candidates) {
    const parsed = parseHitPayAmountToCentavos(val);
    if (parsed !== null) return parsed;
  }
  return null;
}

function normalizeIsoTimestamp(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
}

function unwrapHitPayApiRecord(
  json: unknown,
  wrapperKeys: string[],
  maxDepth: number = 3
): Record<string, unknown> | null {
  let current = asRecord(json);
  for (let depth = 0; depth < maxDepth && current; depth++) {
    if (typeof current.id === 'string' && current.id.trim().length > 0) {
      return current;
    }
    let next: Record<string, unknown> | null = null;
    for (const key of wrapperKeys) {
      const candidate = asRecord(current[key]);
      if (candidate) {
        next = candidate;
        break;
      }
    }
    if (!next) break;
    current = next;
  }
  return current;
}

export function resolveHitPayPaymentRequestSnapshot(
  remote: HitPayPaymentRequestRecord,
  preferredPaymentId?: string
): HitPayPaymentRequestSnapshot {
  const rec =
    unwrapHitPayApiRecord(remote, ['payment_request', 'data', 'object']) ||
    (remote as Record<string, unknown>);
  const paymentCandidates = Array.isArray(rec.payments)
    ? (rec.payments.map(asRecord).filter(Boolean) as Array<Record<string, unknown>>)
    : [];
  const nestedPaymentObj = asRecord(rec.payment) || asRecord(rec.charge);
  if (nestedPaymentObj) {
    paymentCandidates.push(nestedPaymentObj);
  }

  const matchedPayment = pickPreferredEmbeddedPayment(paymentCandidates, preferredPaymentId);
  const paymentId =
    firstNonEmptyString(matchedPayment?.id, matchedPayment?.payment_id, rec.payment_id) || undefined;
  const paymentStatus = firstNonEmptyString(matchedPayment?.status).toLowerCase() || undefined;

  const amountCentavos = firstValidAmountCentavos(
    rec.amount,
    rec.captured_amount,
    matchedPayment?.amount,
    matchedPayment?.captured_amount
  );
  const amount = amountCentavos === null ? null : centavosToDecimalAmount(amountCentavos);

  const currency = firstNonEmptyString(rec.currency, matchedPayment?.currency).toUpperCase();
  const referenceNumber = firstNonEmptyString(
    rec.reference_number,
    matchedPayment?.reference_number
  );
  const requestStatus = firstNonEmptyString(rec.status).toLowerCase();
  const matchedPaymentIsPaid =
    paymentStatus !== undefined && HITPAY_PAID_PAYMENT_STATUSES.has(paymentStatus);
  const paidAt = matchedPaymentIsPaid
    ? normalizeIsoTimestamp(matchedPayment?.updated_at ?? matchedPayment?.created_at)
    : requestStatus === 'completed'
    ? normalizeIsoTimestamp(rec.updated_at)
    : undefined;

  return {
    requestId: firstNonEmptyString(rec.id),
    requestStatus,
    url: firstNonEmptyString(rec.url),
    currency,
    amount,
    amountCentavos,
    paymentId,
    paymentStatus,
    referenceNumber,
    paidAt,
  };
}

export function normalizeHitPayWebhook(
  payload: Record<string, unknown>,
  headers?: { eventType?: string; eventObject?: string }
): HitPayNormalizedEvent {
  const headerEventType = (headers?.eventType || '').trim().toLowerCase();
  const headerEventObject = (headers?.eventObject || '').trim().toLowerCase();

  const dataEnvelope = asRecord(payload.data);
  const envelopeObject = asRecord(dataEnvelope?.object) || dataEnvelope;
  const paymentRequestObj =
    asRecord(payload.payment_request) ||
    asRecord(envelopeObject?.payment_request) ||
    (headerEventObject === 'payment_request' ? envelopeObject : null);
  const chargeObj =
    asRecord(payload.charge) ||
    asRecord(payload.payment) ||
    asRecord(envelopeObject?.charge) ||
    asRecord(envelopeObject?.payment) ||
    (headerEventObject === 'charge' ? envelopeObject : null);

  let eventType = firstNonEmptyString(
    payload.event_type,
    payload.event,
    payload.type,
    dataEnvelope?.event_type,
    dataEnvelope?.event,
    dataEnvelope?.type
  ).toLowerCase();
  if (!eventType) {
    if (headerEventObject && headerEventType) {
      eventType = `${headerEventObject}.${headerEventType}`;
    } else if (headerEventType) {
      eventType = headerEventType;
    }
  }

  // Canonicalize bare header values like eventType='completed' & eventObject='payment_request'
  if (eventType === 'completed' && headerEventObject === 'payment_request') {
    eventType = 'payment_request.completed';
  } else if (eventType === 'created' && headerEventObject === 'charge') {
    eventType = 'charge.created';
  }

  const rawPaymentsSource = Array.isArray(payload.payments)
    ? payload.payments
    : Array.isArray(envelopeObject?.payments)
    ? envelopeObject.payments
    : Array.isArray(paymentRequestObj?.payments)
    ? paymentRequestObj.payments
    : [];
  const embeddedPayments = rawPaymentsSource
    .map(asRecord)
    .filter(Boolean) as Array<Record<string, unknown>>;
  const preferredPayment = pickPreferredEmbeddedPayment(embeddedPayments);

  const rawId = firstNonEmptyString(
    chargeObj?.id,
    envelopeObject?.id,
    payload.id,
    paymentRequestObj?.id
  );
  const rawPaymentRequestId = firstNonEmptyString(
    payload.payment_request_id,
    envelopeObject?.payment_request_id,
    chargeObj?.payment_request_id,
    paymentRequestObj?.id,
    preferredPayment?.payment_request_id,
    payload.target_type === 'payment_request' ? payload.target_id : undefined,
    chargeObj?.target_type === 'payment_request' ? chargeObj.target_id : undefined
  );

  // Distinguish payment_request webhook vs charge webhook
  const isChargeEvent =
    eventType.startsWith('charge.') ||
    headerEventObject === 'charge' ||
    (chargeObj !== null && !eventType.startsWith('payment_request.')) ||
    (rawPaymentRequestId.length > 0 && rawId.length > 0 && rawPaymentRequestId !== rawId);

  const inferredStatus = firstNonEmptyString(
    payload.status,
    chargeObj?.status,
    envelopeObject?.status,
    paymentRequestObj?.status,
    preferredPayment?.status
  ).toLowerCase();

  if (!eventType) {
    if (HITPAY_PAID_PAYMENT_STATUSES.has(inferredStatus)) {
      eventType = isChargeEvent ? 'charge.created' : 'payment_request.completed';
    } else if (inferredStatus === 'refunded' || inferredStatus === 'partially_refunded') {
      eventType = 'charge.updated';
    } else if (
      inferredStatus === 'failed' ||
      inferredStatus === 'canceled' ||
      inferredStatus === 'cancelled' ||
      inferredStatus === 'expired'
    ) {
      eventType = isChargeEvent ? 'charge.failed' : 'payment_request.failed';
    } else {
      eventType = 'unknown';
    }
  }

  const checkoutSessionId =
    rawPaymentRequestId ||
    (!isChargeEvent ? firstNonEmptyString(paymentRequestObj?.id, envelopeObject?.id, payload.id) : '') ||
    undefined;

  const explicitPaymentId = firstNonEmptyString(
    payload.payment_id,
    payload.charge_id,
    payload.provider_payment_id,
    envelopeObject?.payment_id,
    envelopeObject?.charge_id,
    envelopeObject?.provider_payment_id,
    chargeObj?.id,
    preferredPayment?.id,
    preferredPayment?.payment_id
  );

  const providerPaymentId =
    explicitPaymentId ||
    (isChargeEvent && rawId ? rawId : undefined) ||
    (rawId && checkoutSessionId && rawId !== checkoutSessionId ? rawId : undefined) ||
    (!checkoutSessionId && rawId ? rawId : undefined);

  let status: 'paid' | 'failed' | 'refunded' | 'unknown' = 'unknown';

  if (
    inferredStatus === 'refunded' ||
    inferredStatus === 'partially_refunded' ||
    eventType.includes('refund')
  ) {
    status = 'refunded';
  } else if (
    inferredStatus === 'failed' ||
    inferredStatus === 'canceled' ||
    inferredStatus === 'cancelled' ||
    inferredStatus === 'expired' ||
    eventType.endsWith('.failed') ||
    eventType.endsWith('.canceled') ||
    eventType.endsWith('.cancelled') ||
    eventType.endsWith('.expired')
  ) {
    status = 'failed';
  } else if (
    eventType === 'payment_request.completed' ||
    eventType === 'charge.created' ||
    HITPAY_PAID_PAYMENT_STATUSES.has(inferredStatus)
  ) {
    status = 'paid';
  }

  const capturedAmountCentavos =
    firstValidAmountCentavos(
      payload.captured_amount,
      payload.amount,
      chargeObj?.captured_amount,
      chargeObj?.amount,
      envelopeObject?.captured_amount,
      envelopeObject?.amount,
      preferredPayment?.amount,
      paymentRequestObj?.amount
    ) ?? undefined;
  const capturedAmount =
    capturedAmountCentavos !== undefined
      ? centavosToDecimalAmount(capturedAmountCentavos)
      : undefined;

  const currency =
    firstNonEmptyString(
      payload.currency,
      chargeObj?.currency,
      envelopeObject?.currency,
      preferredPayment?.currency,
      paymentRequestObj?.currency
    ).toUpperCase() || undefined;

  const referenceNumber =
    firstNonEmptyString(
      payload.reference_number,
      paymentRequestObj?.reference_number,
      envelopeObject?.reference_number,
      chargeObj?.reference_number,
      preferredPayment?.reference_number
    ) || undefined;

  const refundObj = asRecord(payload.refund) || asRecord(envelopeObject?.refund);
  const refundId =
    firstNonEmptyString(
      payload.refund_id,
      payload.provider_refund_id,
      envelopeObject?.refund_id,
      refundObj?.id
    ) || undefined;

  const eventTimestamp =
    firstNonEmptyString(
      payload.updated_at,
      payload.created_at,
      envelopeObject?.updated_at,
      envelopeObject?.created_at
    ) || new Date().toISOString();

  const explicitEventId = firstNonEmptyString(payload.event_id, dataEnvelope?.event_id);
  const providerEventId =
    explicitEventId ||
    (status === 'refunded' && refundId
      ? `hp_ref_${refundId}_${eventType}`
      : isChargeEvent && (providerPaymentId || rawId)
      ? `hp_chg_${providerPaymentId || rawId}_${eventType}`
      : checkoutSessionId
      ? `hp_pr_${checkoutSessionId}_${eventType}`
      : `hp_evt_${Date.now()}`);

  return {
    providerName: 'hitpay',
    providerEventId,
    eventType,
    eventTimestamp,
    providerPaymentId,
    checkoutSessionId,
    refundId,
    referenceNumber,
    capturedAmount,
    capturedAmountCentavos,
    currency,
    status,
    rawPayload: payload,
  };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchFn: HitPayFetchLike
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function getHitPayPaymentRequestStatus(
  paymentRequestId: string,
  config: HitPaySandboxConfig,
  fetchFn: HitPayFetchLike = globalThis.fetch
): Promise<{ ok: boolean; statusCode: number; data?: HitPayPaymentRequestRecord; error?: string }> {
  const cleanId = (paymentRequestId || '').trim();
  if (!cleanId) {
    return { ok: false, statusCode: 400, error: 'Missing HitPay payment request ID.' };
  }
  if (!isHitPaySandboxConfigured(config)) {
    return {
      ok: false,
      statusCode: 503,
      error:
        'provider_not_configured: HitPay sandbox API key and webhook signing secret are required.',
    };
  }

  try {
    const res = await fetchWithTimeout(
      `${config.baseUrl}/v1/payment-requests/${encodeURIComponent(cleanId)}`,
      {
        method: 'GET',
        headers: {
          'X-BUSINESS-API-KEY': config.apiKey,
          'X-Requested-With': 'XMLHttpRequest',
        },
      },
      config.timeoutMs,
      fetchFn
    );

    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const unwrapped = unwrapHitPayApiRecord(json, ['payment_request', 'data', 'object']) as unknown as
      | HitPayPaymentRequestRecord
      | null;
    if (!res.ok || !unwrapped || typeof unwrapped !== 'object') {
      return {
        ok: false,
        statusCode: res.status,
        error: `HitPay payment request lookup failed with status ${res.status}.`,
      };
    }

    return { ok: true, statusCode: res.status, data: unwrapped };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'HitPay status request failed';
    return { ok: false, statusCode: 503, error: msg };
  }
}

export async function getHitPayChargeStatus(
  chargeId: string,
  config: HitPaySandboxConfig,
  fetchFn: HitPayFetchLike = globalThis.fetch
): Promise<{ ok: boolean; statusCode: number; data?: HitPayChargeRecord; error?: string }> {
  const cleanId = (chargeId || '').trim();
  if (!cleanId) {
    return { ok: false, statusCode: 400, error: 'Missing HitPay charge ID.' };
  }
  if (!isHitPaySandboxConfigured(config)) {
    return {
      ok: false,
      statusCode: 503,
      error:
        'provider_not_configured: HitPay sandbox API key and webhook signing secret are required.',
    };
  }

  try {
    const res = await fetchWithTimeout(
      `${config.baseUrl}/v1/charges/${encodeURIComponent(cleanId)}`,
      {
        method: 'GET',
        headers: {
          'X-BUSINESS-API-KEY': config.apiKey,
          'X-Requested-With': 'XMLHttpRequest',
        },
      },
      config.timeoutMs,
      fetchFn
    );

    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const unwrapped = unwrapHitPayApiRecord(json, [
      'charge',
      'payment',
      'data',
      'object',
    ]) as unknown as HitPayChargeRecord | null;
    if (!res.ok || !unwrapped || typeof unwrapped !== 'object') {
      return {
        ok: false,
        statusCode: res.status,
        error: `HitPay charge lookup failed with status ${res.status}.`,
      };
    }

    return { ok: true, statusCode: res.status, data: unwrapped };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'HitPay charge lookup failed';
    return { ok: false, statusCode: 503, error: msg };
  }
}

export async function getHitPayRefundStatus(
  refundId: string,
  config: HitPaySandboxConfig,
  fetchFn: HitPayFetchLike = globalThis.fetch
): Promise<{ ok: boolean; statusCode: number; data?: HitPayRefundRecord; error?: string }> {
  const cleanId = (refundId || '').trim();
  if (!cleanId) {
    return { ok: false, statusCode: 400, error: 'Missing HitPay refund ID.' };
  }
  if (!isHitPaySandboxConfigured(config)) {
    return {
      ok: false,
      statusCode: 503,
      error:
        'provider_not_configured: HitPay sandbox API key and webhook signing secret are required.',
    };
  }

  try {
    const res = await fetchWithTimeout(
      `${config.baseUrl}/v1/refund/${encodeURIComponent(cleanId)}`,
      {
        method: 'GET',
        headers: {
          'X-BUSINESS-API-KEY': config.apiKey,
          'X-Requested-With': 'XMLHttpRequest',
        },
      },
      config.timeoutMs,
      fetchFn
    );

    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const unwrapped = unwrapHitPayApiRecord(json, ['refund', 'data', 'object']) as unknown as
      | HitPayRefundRecord
      | null;
    if (!res.ok || !unwrapped || typeof unwrapped !== 'object') {
      return {
        ok: false,
        statusCode: res.status,
        error: `HitPay refund lookup failed with status ${res.status}.`,
      };
    }

    return { ok: true, statusCode: res.status, data: unwrapped };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'HitPay refund lookup failed';
    return { ok: false, statusCode: 503, error: msg };
  }
}

export async function findHitPayPaymentRequestByReference(
  referenceCode: string,
  expectedAmountCentavos: number,
  config: HitPaySandboxConfig,
  existingRequestId?: string,
  fetchFn: HitPayFetchLike = globalThis.fetch
): Promise<HitPayPaymentRequestRecord | null> {
  const isMatchingActiveRecord = (rec: unknown): rec is HitPayPaymentRequestRecord => {
    if (!rec || typeof rec !== 'object') return false;
    const r = rec as Record<string, unknown>;
    const recRef = String(r.reference_number || '').trim();
    const recId = String(r.id || '').trim();
    const recUrl = String(r.url || '').trim();
    const recStatus = String(r.status || '').trim().toLowerCase();
    const recCurrency = String(r.currency || '').trim().toUpperCase();
    const recAmountCentavos = parseHitPayAmountToCentavos(r.amount);

    return (
      recId.length > 0 &&
      recRef === referenceCode &&
      recCurrency === 'PHP' &&
      amountsEqualCentavos(recAmountCentavos, expectedAmountCentavos) &&
      (recStatus === 'pending' || recStatus === 'completed') &&
      isHitPaySandboxCheckoutUrl(recUrl)
    );
  };

  if (existingRequestId && !existingRequestId.startsWith('cs_pending_')) {
    const direct = await getHitPayPaymentRequestStatus(existingRequestId, config, fetchFn);
    if (direct.ok && isMatchingActiveRecord(direct.data)) {
      return direct.data;
    }
  }

  try {
    const res = await fetchWithTimeout(
      `${config.baseUrl}/v1/payment-requests?search=${encodeURIComponent(referenceCode)}`,
      {
        method: 'GET',
        headers: {
          'X-BUSINESS-API-KEY': config.apiKey,
          'X-Requested-With': 'XMLHttpRequest',
        },
      },
      config.timeoutMs,
      fetchFn
    );

    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
    const items = Array.isArray(body)
      ? body
      : body && Array.isArray(body.data)
      ? body.data
      : [];

    for (const item of items) {
      if (isMatchingActiveRecord(item)) {
        return item;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export interface CreateHitPayRequestInput {
  amountCentavos: number;
  currency: string;
  description: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  referenceCode: string;
  successUrl: string;
  webhookUrl?: string;
  expiresAt?: string;
  paymentMethods?: string[];
  isIdempotentReplay?: boolean;
  existingRequestId?: string;
}

export async function createHitPaySandboxPaymentRequest(
  params: CreateHitPayRequestInput,
  config: HitPaySandboxConfig,
  fetchFn: HitPayFetchLike = globalThis.fetch
): Promise<{
  providerCheckoutId: string;
  checkoutUrl: string;
  isSimulated: false;
  recovered: boolean;
  rawResponse: Record<string, unknown>;
}> {
  assertHitPaySandboxConfigured(config);

  const currency = assertHitPayPhpCurrency(params.currency);
  const decimalAmount = formatCentavosToHitPayDecimal(params.amountCentavos);

  // On idempotent replay, ONLY recover existing active request; never issue a duplicate POST.
  if (params.isIdempotentReplay) {
    const existing = await findHitPayPaymentRequestByReference(
      params.referenceCode,
      params.amountCentavos,
      config,
      params.existingRequestId,
      fetchFn
    );
    if (existing) {
      return {
        providerCheckoutId: existing.id,
        checkoutUrl: existing.url,
        isSimulated: false,
        recovered: true,
        rawResponse: existing,
      };
    }
    throw new HitPayReconciliationError(
      'Checkout session recovery failed or no active HitPay sandbox request found. Booking marked for reconciliation; refusing to create a duplicate payable session.',
      params.referenceCode
    );
  }

  const formParams = new URLSearchParams();
  formParams.set('amount', decimalAmount);
  formParams.set('currency', currency);
  formParams.set('reference_number', params.referenceCode);
  formParams.set('purpose', params.description);
  formParams.set('name', params.customerName);
  formParams.set('redirect_url', params.successUrl);
  formParams.set('allow_repeated_payments', 'false');
  formParams.set('send_sms', 'false');
  formParams.set('send_email', params.customerEmail ? 'true' : 'false');

  if (params.customerEmail) formParams.set('email', params.customerEmail);
  if (params.customerPhone) formParams.set('phone', params.customerPhone);
  if (params.webhookUrl) formParams.set('webhook', params.webhookUrl);
  if (params.expiresAt) formParams.set('expiry_date', params.expiresAt);
  if (params.paymentMethods && params.paymentMethods.length > 0) {
    for (const method of params.paymentMethods) {
      const cleanMethod = String(method || '').trim();
      if (cleanMethod) {
        formParams.append('payment_methods[]', cleanMethod);
      }
    }
  }

  let response: Response;
  try {
    response = await fetchWithTimeout(
      `${config.baseUrl}/v1/payment-requests`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-BUSINESS-API-KEY': config.apiKey,
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: formParams.toString(),
      },
      config.timeoutMs,
      fetchFn
    );
  } catch {
    // Ambiguous network error or timeout: attempt safe read-only recovery before failing closed
    const recovered = await findHitPayPaymentRequestByReference(
      params.referenceCode,
      params.amountCentavos,
      config,
      params.existingRequestId,
      fetchFn
    );
    if (recovered) {
      return {
        providerCheckoutId: recovered.id,
        checkoutUrl: recovered.url,
        isSimulated: false,
        recovered: true,
        rawResponse: recovered,
      };
    }
    throw new HitPayReconciliationError(
      'HitPay sandbox request timed out or encountered an ambiguous network failure. Booking marked for reconciliation.',
      params.referenceCode
    );
  }

  if (response.status >= 500) {
    const recovered = await findHitPayPaymentRequestByReference(
      params.referenceCode,
      params.amountCentavos,
      config,
      params.existingRequestId,
      fetchFn
    );
    if (recovered) {
      return {
        providerCheckoutId: recovered.id,
        checkoutUrl: recovered.url,
        isSimulated: false,
        recovered: true,
        rawResponse: recovered,
      };
    }
    throw new HitPayReconciliationError(
      `HitPay sandbox returned server error (${response.status}). Booking marked for reconciliation.`,
      params.referenceCode
    );
  }

  const rawJson = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !rawJson) {
    throw new Error(`HitPay Payment Request API failed with status ${response.status}.`);
  }

  const providerCheckoutId = String(rawJson.id || '').trim();
  const checkoutUrl = String(rawJson.url || '').trim();

  if (!providerCheckoutId || !checkoutUrl) {
    throw new Error('HitPay API response missing payment request ID or checkout URL.');
  }

  if (!isHitPaySandboxCheckoutUrl(checkoutUrl)) {
    throw new HitPayConfigError(
      `HitPay returned non-sandbox checkout URL "${checkoutUrl}" while running in Stage 2 sandbox mode.`
    );
  }

  const responseCurrency = String(rawJson.currency || 'PHP').trim().toUpperCase();
  if (responseCurrency !== 'PHP') {
    throw new HitPayValidationError(
      `HitPay returned unexpected currency "${responseCurrency}" instead of PHP.`
    );
  }

  return {
    providerCheckoutId,
    checkoutUrl,
    isSimulated: false,
    recovered: false,
    rawResponse: rawJson,
  };
}

// ==============================================================================
// Authoritative Capture Verification Helper (Shared by Webhook & Reconciliation)
// ==============================================================================

const HITPAY_TERMINAL_UNPAID_STATUSES = new Set([
  'expired',
  'failed',
  'canceled',
  'cancelled',
  'voided',
  'deleted',
]);

async function sleepMsInternal(ms: number): Promise<void> {
  if (!Number.isFinite(ms) || ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export type HitPayCaptureVerificationClassification =
  | 'verified_captured'
  | 'still_pending'
  | 'terminal_unpaid'
  | 'transient_error'
  | 'mismatch_or_ambiguous';

export interface VerifyHitPayCaptureInput {
  checkoutSessionId?: string;
  webhookPaymentId?: string;
  webhookAmountCentavos?: number;
  webhookReferenceNumber?: string;
  eventType?: string;
  retryDelaysMs?: number[];
  /** When true (scheduled reconciliation), do not spin-wait on 'pending' requests. */
  isScheduledReconciliation?: boolean;
}

export interface HitPayCaptureVerificationResult {
  classification: HitPayCaptureVerificationClassification;
  httpStatus: number;
  retryable: boolean;
  error?: string;
  code?: string;
  checkoutSessionId?: string;
  providerPaymentId?: string;
  verifiedAmount?: number;
  verifiedAmountCentavos?: number;
  currency?: 'PHP';
  referenceNumber?: string;
  requestStatus?: string;
  paidAt?: string;
  snapshot?: HitPayPaymentRequestSnapshot;
  rawPaymentRequest?: HitPayPaymentRequestRecord;
  rawCharge?: HitPayChargeRecord | null;
}

/**
 * Independently verifies capture state against the authenticated HitPay Sandbox API
 * (`GET /v1/payment-requests/{id}` + `GET /v1/charges/{id}` fallback).
 *
 * Strictly compares all amounts in integer centavos. Never substitutes booking totals
 * or webhook amounts when provider verification evidence is missing or ambiguous.
 */
export async function verifyHitPayCaptureWithApi(
  input: VerifyHitPayCaptureInput,
  config: HitPaySandboxConfig,
  fetchFn: HitPayFetchLike = globalThis.fetch
): Promise<HitPayCaptureVerificationResult> {
  const retryDelays = Array.isArray(input.retryDelaysMs) ? input.retryDelaysMs : [400, 800, 1500];
  let checkoutSessionId = (input.checkoutSessionId || '').trim();
  const webhookPaymentId = (input.webhookPaymentId || '').trim();
  const webhookAmountCentavos = input.webhookAmountCentavos;
  const eventType = (input.eventType || 'payment_request.completed').trim().toLowerCase();

  let prefetchedCharge: HitPayChargeRecord | null = null;
  let prefetchTransient = false;

  if (!checkoutSessionId && eventType === 'charge.created' && webhookPaymentId) {
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      const chargeLookup = await getHitPayChargeStatus(webhookPaymentId, config, fetchFn);
      if (chargeLookup.ok && chargeLookup.data) {
        prefetchedCharge = chargeLookup.data;
        checkoutSessionId = String(
          chargeLookup.data.payment_request_id ||
            (chargeLookup.data.target_type === 'payment_request' ? chargeLookup.data.target_id : '') ||
            ''
        ).trim();
        if (checkoutSessionId || attempt >= retryDelays.length) break;
      } else {
        const isTransient = chargeLookup.statusCode === 429 || chargeLookup.statusCode >= 500;
        prefetchTransient = isTransient;
        if (!isTransient || attempt >= retryDelays.length) break;
      }
      await sleepMsInternal(retryDelays[attempt] ?? 0);
    }
  }

  if (!checkoutSessionId) {
    if (prefetchTransient) {
      return {
        classification: 'transient_error',
        httpStatus: 503,
        retryable: true,
        error: 'Unable to resolve payment request identity from HitPay charge API (transient error).',
      };
    }
    return {
      classification: 'mismatch_or_ambiguous',
      httpStatus: 400,
      retryable: false,
      error:
        'HitPay capture webhook payload missing mandatory payment request identity, payment identity, or positive amount.',
    };
  }

  let recheck = await getHitPayPaymentRequestStatus(checkoutSessionId, config, fetchFn);
  let snapshot =
    recheck.ok && recheck.data
      ? resolveHitPayPaymentRequestSnapshot(recheck.data, webhookPaymentId)
      : null;

  for (let attempt = 0; attempt < retryDelays.length; attempt++) {
    const transientHttpError =
      !recheck.ok && (recheck.statusCode === 429 || recheck.statusCode >= 500);
    const pendingPropagationLag =
      !input.isScheduledReconciliation &&
      recheck.ok &&
      snapshot !== null &&
      (snapshot.requestStatus === 'pending' ||
        (snapshot.requestStatus === 'completed' &&
          snapshot.amountCentavos === null &&
          !snapshot.paymentId &&
          !webhookPaymentId));

    if (!transientHttpError && !pendingPropagationLag) {
      break;
    }

    await sleepMsInternal(retryDelays[attempt] ?? 0);
    recheck = await getHitPayPaymentRequestStatus(checkoutSessionId, config, fetchFn);
    snapshot =
      recheck.ok && recheck.data
        ? resolveHitPayPaymentRequestSnapshot(recheck.data, webhookPaymentId)
        : null;
  }

  if (!recheck.ok || !recheck.data || !snapshot) {
    const isTransient = recheck.statusCode === 429 || recheck.statusCode >= 500;
    return {
      classification: isTransient ? 'transient_error' : 'mismatch_or_ambiguous',
      httpStatus: isTransient ? 503 : 502,
      retryable: isTransient || recheck.statusCode === 404,
      checkoutSessionId,
      error: recheck.error || 'Unable to verify payment request status with HitPay sandbox API.',
    };
  }

  if (snapshot.requestId !== checkoutSessionId) {
    return {
      classification: 'mismatch_or_ambiguous',
      httpStatus: 400,
      retryable: false,
      checkoutSessionId,
      snapshot,
      error: 'Authoritative HitPay API returned mismatched payment request ID.',
    };
  }

  if (snapshot.url && !isHitPaySandboxCheckoutUrl(snapshot.url)) {
    return {
      classification: 'mismatch_or_ambiguous',
      httpStatus: 400,
      retryable: false,
      checkoutSessionId,
      snapshot,
      error: 'Environment mismatch: HitPay API returned non-sandbox checkout URL.',
    };
  }

  const candidateChargeId =
    webhookPaymentId ||
    (snapshot.paymentId && snapshot.paymentId !== checkoutSessionId ? snapshot.paymentId : '');

  let verifiedCharge: HitPayChargeRecord | null = prefetchedCharge;
  let chargeFetchTransientFailure = false;

  if (
    !verifiedCharge &&
    candidateChargeId &&
    candidateChargeId !== checkoutSessionId &&
    (snapshot.amountCentavos === null || !snapshot.currency || snapshot.requestStatus !== 'completed')
  ) {
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      const chargeRecheck = await getHitPayChargeStatus(candidateChargeId, config, fetchFn);
      if (chargeRecheck.ok && chargeRecheck.data) {
        verifiedCharge = chargeRecheck.data;
        chargeFetchTransientFailure = false;
        break;
      }
      const isTransient = chargeRecheck.statusCode === 429 || chargeRecheck.statusCode >= 500;
      chargeFetchTransientFailure = isTransient;
      if (!isTransient || attempt >= retryDelays.length) {
        break;
      }
      await sleepMsInternal(retryDelays[attempt] ?? 0);
    }
  }

  let chargeAmountCentavos: number | null = null;
  let chargeCurrency = '';
  let chargeVerifiedCompleted = false;
  let chargePaidAt: string | undefined;

  if (verifiedCharge) {
    const remoteChargeId = String(verifiedCharge.id || '').trim();
    const remoteChargeReqId = String(
      verifiedCharge.payment_request_id ||
        (verifiedCharge.target_type === 'payment_request' ? verifiedCharge.target_id : '') ||
        ''
    ).trim();
    const remoteChargeStatus = String(verifiedCharge.status || '').trim().toLowerCase();
    const parsedChargeAmtCentavos = firstValidAmountCentavos(
      verifiedCharge.amount,
      verifiedCharge.captured_amount
    );
    const parsedChargeCurr = String(verifiedCharge.currency || '').trim().toUpperCase();

    if (remoteChargeId && remoteChargeId !== candidateChargeId) {
      return {
        classification: 'mismatch_or_ambiguous',
        httpStatus: 400,
        retryable: false,
        checkoutSessionId,
        snapshot,
        error: 'Authoritative HitPay charge API returned mismatched charge ID.',
      };
    }
    if (remoteChargeReqId && remoteChargeReqId !== checkoutSessionId) {
      return {
        classification: 'mismatch_or_ambiguous',
        httpStatus: 400,
        retryable: false,
        checkoutSessionId,
        snapshot,
        error: 'Authoritative HitPay charge API returned mismatched payment request ID.',
      };
    }

    if (HITPAY_PAID_PAYMENT_STATUSES.has(remoteChargeStatus)) {
      chargeAmountCentavos = parsedChargeAmtCentavos;
      chargeCurrency = parsedChargeCurr;
      chargePaidAt = normalizeIsoTimestamp(verifiedCharge.updated_at ?? verifiedCharge.created_at);
      chargeVerifiedCompleted = Boolean(
        remoteChargeId === candidateChargeId &&
          (!remoteChargeReqId || remoteChargeReqId === checkoutSessionId) &&
          parsedChargeAmtCentavos !== null &&
          parsedChargeCurr === 'PHP'
      );
    }
  }

  if (snapshot.requestStatus !== 'completed' && !chargeVerifiedCompleted) {
    if (HITPAY_TERMINAL_UNPAID_STATUSES.has(snapshot.requestStatus) && !chargeFetchTransientFailure) {
      return {
        classification: 'terminal_unpaid',
        httpStatus: 400,
        retryable: false,
        checkoutSessionId,
        requestStatus: snapshot.requestStatus,
        snapshot,
        rawPaymentRequest: recheck.data,
        rawCharge: verifiedCharge,
        error: `Authoritative HitPay status is "${snapshot.requestStatus}", expected "completed".`,
      };
    }

    return {
      classification: chargeFetchTransientFailure ? 'transient_error' : 'still_pending',
      httpStatus: chargeFetchTransientFailure ? 503 : 400,
      retryable: true,
      checkoutSessionId,
      requestStatus: snapshot.requestStatus || 'missing',
      snapshot,
      rawPaymentRequest: recheck.data,
      rawCharge: verifiedCharge,
      error: `Authoritative HitPay status is "${snapshot.requestStatus || 'missing'}", expected "completed".`,
    };
  }

  const remoteCurrency = snapshot.currency || chargeCurrency;
  let currency: 'PHP';
  try {
    currency = assertHitPayPhpCurrency(remoteCurrency || '');
  } catch {
    return {
      classification: 'mismatch_or_ambiguous',
      httpStatus: 400,
      retryable: !remoteCurrency,
      checkoutSessionId,
      requestStatus: snapshot.requestStatus,
      snapshot,
      error: `Authoritative HitPay currency "${remoteCurrency || 'missing'}" is not PHP.`,
    };
  }

  if (
    snapshot.amountCentavos !== null &&
    chargeAmountCentavos !== null &&
    !amountsEqualCentavos(snapshot.amountCentavos, chargeAmountCentavos)
  ) {
    return {
      classification: 'mismatch_or_ambiguous',
      httpStatus: 400,
      retryable: false,
      checkoutSessionId,
      requestStatus: snapshot.requestStatus,
      snapshot,
      error: `Amount mismatch between HitPay payment request (${centavosToDecimalAmount(snapshot.amountCentavos)}) and charge (${centavosToDecimalAmount(chargeAmountCentavos)}).`,
    };
  }

  const remoteAmountCentavos = snapshot.amountCentavos ?? chargeAmountCentavos;
  const expectedWebhookLabel =
    webhookAmountCentavos !== undefined ? centavosToDecimalAmount(webhookAmountCentavos) : 'null';

  if (remoteAmountCentavos === null) {
    // Missing provider verification amount is ALWAYS unresolved — never substitute webhook or booking total.
    return {
      classification: chargeFetchTransientFailure ? 'transient_error' : 'mismatch_or_ambiguous',
      httpStatus: chargeFetchTransientFailure ? 503 : 400,
      retryable: true,
      checkoutSessionId,
      requestStatus: snapshot.requestStatus,
      snapshot,
      rawPaymentRequest: recheck.data,
      rawCharge: verifiedCharge,
      error: `Amount mismatch between webhook (${expectedWebhookLabel}) and HitPay API (null).`,
    };
  }

  if (
    webhookAmountCentavos !== undefined &&
    !amountsEqualCentavos(remoteAmountCentavos, webhookAmountCentavos)
  ) {
    return {
      classification: 'mismatch_or_ambiguous',
      httpStatus: 400,
      retryable: false,
      checkoutSessionId,
      requestStatus: snapshot.requestStatus,
      snapshot,
      error: `Amount mismatch between webhook (${expectedWebhookLabel}) and HitPay API (${centavosToDecimalAmount(remoteAmountCentavos)}).`,
    };
  }

  const verifiedAmount = centavosToDecimalAmount(remoteAmountCentavos);
  const providerPaymentId =
    webhookPaymentId ||
    snapshot.paymentId ||
    (eventType === 'payment_request.completed' ? checkoutSessionId : '');

  if (!providerPaymentId || remoteAmountCentavos <= 0) {
    return {
      classification: 'mismatch_or_ambiguous',
      httpStatus: 400,
      retryable: !providerPaymentId,
      checkoutSessionId,
      requestStatus: snapshot.requestStatus,
      snapshot,
      error:
        'HitPay capture webhook payload missing mandatory payment request identity, payment identity, or positive amount.',
    };
  }

  const remoteRef =
    snapshot.referenceNumber || String(verifiedCharge?.reference_number || '').trim();
  if (!remoteRef) {
    return {
      classification: 'mismatch_or_ambiguous',
      httpStatus: 400,
      retryable: false,
      checkoutSessionId,
      requestStatus: snapshot.requestStatus,
      snapshot,
      error: 'Authoritative HitPay payment request is missing reference_number.',
    };
  }

  if (input.webhookReferenceNumber && input.webhookReferenceNumber !== remoteRef) {
    return {
      classification: 'mismatch_or_ambiguous',
      httpStatus: 400,
      retryable: false,
      checkoutSessionId,
      requestStatus: snapshot.requestStatus,
      snapshot,
      error: `Reference number mismatch between webhook ("${input.webhookReferenceNumber}") and HitPay API ("${remoteRef}").`,
    };
  }

  return {
    classification: 'verified_captured',
    httpStatus: 200,
    retryable: false,
    checkoutSessionId,
    providerPaymentId,
    verifiedAmount,
    verifiedAmountCentavos: remoteAmountCentavos,
    currency,
    referenceNumber: remoteRef,
    requestStatus: snapshot.requestStatus,
    paidAt: chargePaidAt || snapshot.paidAt,
    snapshot,
    rawPaymentRequest: recheck.data,
    rawCharge: verifiedCharge,
  };
}

