// Shared helpers for custom product badges: column list, sanitiser, row
// normaliser, and the migration-safe routine that attaches a resolved badge to
// enriched products. Everything here tolerates the table/column not existing yet
// (before migration 003 is applied) so existing product reads keep working.

export const BADGE_COLS =
  'id, name, text, subtext, style, bgColor, textColor, accentColor, animation, isActive, endsAt, createdAt, updatedAt';

export const BADGE_STYLES = ['tag', 'ribbon', 'pill'] as const;
export const BADGE_ANIMATIONS = ['none', 'swing', 'shimmer', 'pulse'] as const;

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const cleanText = (v: unknown, max: number) =>
  String(v ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const hex = (v: unknown, fallback: string) =>
  typeof v === 'string' && HEX.test(v.trim()) ? v.trim().toLowerCase() : fallback;

/** True when the error means the badges table / products.badgeId column is absent. */
export const isBadgesMissing = (e: any) =>
  ['ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE'].includes(e?.code);

/** Validate + coerce a badge payload. Throws ClientError-style Error on invalid input. */
export function sanitizeBadge(body: Record<string, any>, current: Record<string, any> = {}) {
  const m = { ...current, ...body };
  const name = cleanText(m.name, 120);
  const text = cleanText(m.text, 40);
  if (!name) throw new Error('Badge name is required');
  if (!text) throw new Error('Badge text is required');
  const subtext = cleanText(m.subtext, 60) || null;
  const style = (BADGE_STYLES as readonly string[]).includes(m.style) ? m.style : 'tag';
  const animation = (BADGE_ANIMATIONS as readonly string[]).includes(m.animation) ? m.animation : 'none';
  const bgColor = hex(m.bgColor, '#7a1b38');
  const textColor = hex(m.textColor, '#ffffff');
  const accentColor = hex(m.accentColor, '#f4a7bd');
  const isActive = !(m.isActive === false || m.isActive === 0 || m.isActive === 'false');
  let endsAt: Date | null = null;
  if (m.endsAt != null && String(m.endsAt).trim() !== '') {
    const s = String(m.endsAt).trim();
    if (!Number.isNaN(Date.parse(s))) endsAt = new Date(s);
  }
  return { name, text, subtext, style, bgColor, textColor, accentColor, animation, isActive, endsAt };
}

/** Convert a DB row into the JSON shape the storefront + admin expect. */
export function normalizeBadgeRow(r: any) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    text: r.text,
    subtext: r.subtext ?? null,
    style: r.style,
    bgColor: r.bgColor,
    textColor: r.textColor,
    accentColor: r.accentColor,
    animation: r.animation,
    isActive: !!r.isActive,
    endsAt: r.endsAt ? new Date(r.endsAt).toISOString() : null,
    createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
    updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
  };
}

/**
 * Attach `badgeId` + resolved `badge` to each enriched product.
 * - storefront reads (storefront=true): only an active, non-expired badge is returned.
 * - admin reads (storefront=false): the badge is returned regardless, so the admin
 *   select + preview can show it.
 * Missing table/column → every product gets `badge: null` (no throw).
 */
export async function attachBadges(conn: any, products: any[], storefront: boolean) {
  if (!products || products.length === 0) return products;

  const badgeIdByProduct = new Map<string, string>();
  try {
    const ids = products.map(p => p.id);
    const ph = ids.map(() => '?').join(',');
    const [rows] = await conn.execute(`SELECT id, badgeId FROM products WHERE id IN (${ph})`, ids);
    (rows as any[]).forEach(r => { if (r.badgeId) badgeIdByProduct.set(r.id, r.badgeId); });
  } catch (e) {
    if (isBadgesMissing(e)) return products.map(p => ({ ...p, badgeId: null, badge: null }));
    throw e;
  }

  const badgeIds = [...new Set(badgeIdByProduct.values())];
  const byId = new Map<string, any>();
  if (badgeIds.length) {
    try {
      const ph = badgeIds.map(() => '?').join(',');
      const activeSQL = storefront ? 'AND isActive = 1 AND (endsAt IS NULL OR endsAt > NOW())' : '';
      const [rows] = await conn.execute(`SELECT ${BADGE_COLS} FROM badges WHERE id IN (${ph}) ${activeSQL}`, badgeIds);
      (rows as any[]).forEach(b => byId.set(b.id, normalizeBadgeRow(b)));
    } catch (e) {
      if (!isBadgesMissing(e)) throw e;
    }
  }

  return products.map(p => {
    const bid = badgeIdByProduct.get(p.id) || null;
    return { ...p, badgeId: bid, badge: bid ? (byId.get(bid) || null) : null };
  });
}

/**
 * Apply a product's badgeId outside the main write transaction so a missing
 * column (pre-migration) or an invalid/removed badge never blocks the save.
 */
export async function applyBadgeId(conn: any, productId: string, body: Record<string, any>) {
  return applyBadgeIdToTable(conn, 'products', productId, body);
}

/**
 * Generic version of applyBadgeId for any table that has a nullable `badgeId`
 * column (e.g. `bundles`). Migration-safe: a missing column/table or an FK to a
 * removed badge never blocks the save.
 */
export async function applyBadgeIdToTable(conn: any, table: 'products' | 'bundles', rowId: string, body: Record<string, any>) {
  if (!('badgeId' in body)) return;
  const raw = body.badgeId;
  const badgeId = raw === null || raw === '' || raw === undefined ? null : String(raw).slice(0, 255);
  try {
    await conn.execute(`UPDATE \`${table}\` SET badgeId = ? WHERE id = ?`, [badgeId, rowId]);
  } catch (e: any) {
    // Tolerate: column/table missing, or FK to a non-existent badge.
    if (!isBadgesMissing(e) && !['ER_NO_REFERENCED_ROW', 'ER_NO_REFERENCED_ROW_2'].includes(e?.code)) throw e;
  }
}

/**
 * Resolve a set of badgeIds to normalized badge objects, keyed by id.
 * storefront=true returns only active, non-expired badges. Missing table/column
 * → empty map (no throw), so reads keep working before migration 003/005.
 */
export async function resolveBadges(conn: any, badgeIds: (string | null | undefined)[], storefront: boolean) {
  const ids = [...new Set(badgeIds.filter((x): x is string => !!x))];
  const byId = new Map<string, any>();
  if (ids.length === 0) return byId;
  try {
    const ph = ids.map(() => '?').join(',');
    const activeSQL = storefront ? 'AND isActive = 1 AND (endsAt IS NULL OR endsAt > NOW())' : '';
    const [rows] = await conn.execute(`SELECT ${BADGE_COLS} FROM badges WHERE id IN (${ph}) ${activeSQL}`, ids);
    (rows as any[]).forEach(b => byId.set(b.id, normalizeBadgeRow(b)));
  } catch (e: any) {
    if (!isBadgesMissing(e)) throw e;
  }
  return byId;
}
