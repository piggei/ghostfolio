/** Q06: validate Questrade provenance before the shared restore remaps IDs.
 * This is not a replacement for ledger, order or output fingerprint validation.
 * The original report is absent from backups, so source hashes are opaque.
 */
const HASH = /^[a-f0-9]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)?$/;

function invalid(): never {
  throw new Error('Invalid Questrade backup provenance.');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function hash(value: unknown): string {
  if (typeof value !== 'string' || !HASH.test(value)) invalid();
  return value;
}

function date(value: unknown): string {
  if (typeof value !== 'string' || !DATE.test(value) || value < '1900-01-01')
    invalid();
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    invalid();
  return value;
}

function timestamp(value: unknown, day: string): void {
  if (typeof value !== 'string' || TIMESTAMP.exec(value)?.[1] !== day)
    invalid();
}

// Exact cents, bounded to the source parser's magnitude. No Float conversion.
function cents(value: unknown): bigint {
  if (
    typeof value !== 'string' ||
    !/^-?(?:0|[1-9]\d{0,19})(?:\.\d{1,2})?$/.test(value)
  )
    invalid();
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  return (
    (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))) *
    (value.startsWith('-') ? -1n : 1n)
  );
}

export interface QuestradeBackupLinks {
  currency: string | null;
  orderIds: ReadonlySet<string>;
  events: readonly {
    importReference?: string | null;
    orderId?: string | null;
  }[];
}

/** Validate only ROW_HASH records. Legacy records remain the shared validator's
 * responsibility. Call once per included account, sharing seenKeys across all
 * included accounts. The caller must still check conflicts in the destination.
 */
export function validateQuestradeBackupProvenance(
  records: readonly unknown[],
  links: QuestradeBackupLinks,
  seenKeys: Set<string>
): void {
  const pending = new Set<string>();
  const orderCounts = new Map<string, number>();
  const references = new Map<string, number>();
  for (const raw of records) {
    const record = object(raw);
    if (typeof record.orderId === 'string')
      orderCounts.set(
        record.orderId,
        (orderCounts.get(record.orderId) ?? 0) + 1
      );
    if (typeof record.cashReference === 'string')
      references.set(
        record.cashReference,
        (references.get(record.cashReference) ?? 0) + 1
      );
  }
  const events = new Map<string, (typeof links.events)[number][]>();
  for (const event of links.events) {
    if (!event.importReference) continue;
    const group = events.get(event.importReference) ?? [];
    group.push(event);
    events.set(event.importReference, group);
  }
  for (const raw of records) {
    const record = object(raw);
    const details = object(record.details);
    if (details.identitySource !== 'ROW_HASH') continue;
    const key = hash(record.key);
    hash(record.fingerprint);
    hash(details.outputFingerprint);
    if (
      seenKeys.has(key) ||
      pending.has(key) ||
      details.orderIdentity !== '' ||
      record.cashReference !== `broker:${key}` ||
      references.get(record.cashReference) !== 1
    )
      invalid();
    if (
      typeof record.orderId !== 'string' ||
      !record.orderId ||
      !links.orderIds.has(record.orderId) ||
      orderCounts.get(record.orderId) !== 1
    )
      invalid();
    const linked = events.get(record.cashReference) ?? [];
    if (linked.length !== 1 || linked[0].orderId !== record.orderId) invalid();
    const operation = date(details.operationDate);
    const settlement = date(details.valueDate);
    if (settlement < operation) invalid();
    timestamp(details.sourceTimestamp, operation);
    timestamp(details.settlementTimestamp, settlement);
    if (
      (details.currency !== 'CAD' && details.currency !== 'USD') ||
      details.currency !== links.currency ||
      details.originalAmount !== '0'
    )
      invalid();
    const gross = cents(details.amount);
    const commission = cents(details.commission);
    const net = cents(details.netAmount);
    if (
      commission > 0n ||
      gross + commission !== net ||
      (details.sourceType === 'Buy'
        ? gross >= 0n
        : details.sourceType === 'Sell'
          ? gross <= 0n
          : true)
    )
      invalid();
    pending.add(key);
  }
  // No partially accepted keys if validation of a later record fails.
  for (const key of pending) seenKeys.add(key);
}
