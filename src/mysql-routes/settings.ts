import { requireFeature } from '../middleware/features.js';
import { Router, Request, Response } from 'express';
import { pool } from '../mysql-lib/db.js';
import { authenticateToken, requireAdmin, requireSuperAdmin } from '../middleware/auth.js';
import {
  DEFAULT_HOMEPAGE_SECTIONS,
  DEFAULT_STOREFRONT_NAVIGATION,
  normalizeStoredHomepageSections,
  normalizeStoredNavigation,
  validateAppearanceInput
} from '../config/storeAppearance.js';
import crypto from 'crypto';
import { getRoutineSettings, saveRoutineSettings } from '../mysql-lib/routineSettings.js';
import { DEFAULT_ROUTINE_DISCOUNT, validateRoutineSettings } from '../lib/routineDiscount.js';

const SETTINGS_COLS = 'id, storeName, email, phone, address, currency, freeShippingThreshold, standardShippingFee, taxRate, defaultMetaTitle, defaultMetaDescription, storefrontNavigation, homepageSections, socialLinks, createdAt, updatedAt';

const router = Router();

const cleanText = (value: unknown, maxLength: number) =>
  String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);

const finiteNumber = (value: unknown, field: string, maximum: number) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > maximum) {
    throw new Error(`${field} must be between 0 and ${maximum}`);
  }
  return number;
};

const jsonValue = (value: unknown, fallback: unknown) => {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); }
  catch { return fallback; }
};

// ─── Sale widget (12.12) ────────────────────────────────────────────────────
// Authoritative server-side configuration for the floating promotional widget.
// The storefront keeps its own fallback default (leva-next/src/config/sale.ts);
// this backend value always wins when present.
const DEFAULT_SALE_WIDGET = {
  enabled: true,
  preText: 'SPECIAL SALE ON',
  discountValue: 'EVERYTHING',
  suffix: '',
  title: '12.12',
  subtitle: 'SALE',
  tagline: 'Limited Time Only',
  showCountdown: true,
  endsAt: '2026-12-20T23:59:59+05:00',
  countdownLabels: { days: 'Days', hours: 'Hours', minutes: 'Mins', seconds: 'Secs' },
  ctaText: 'Shop Now',
  ctaLink: '/shop',
  colors: { background: '#fcdfe7', text: '#7a1b38', accent: '#9e2146', button: '#7a1b38', buttonText: '#ffffff' },
};

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

class SaleWidgetStorageError extends Error {}

const saleText = (value: unknown, fallback: string, maxLength: number) =>
  cleanText(value, maxLength) || fallback;

const saleColor = (value: unknown, fallback: string) =>
  typeof value === 'string' && HEX_COLOR_RE.test(value.trim()) ? value.trim().toLowerCase() : fallback;

const saleLink = (value: unknown, fallback: string) => {
  const raw = String(value ?? '').trim();
  // Same-site relative path only: starts with a single "/", no control chars,
  // not a protocol-relative "//", and never into the admin area.
  if (
    /^\/(?!\/)[\w\-./?=&%+#,]*$/.test(raw) &&
    raw.length <= 200 &&
    !/^\/admin(?:\/|$)/i.test(raw) &&
    !/\.\.(?:\/|$)/.test(raw)
  ) return raw;
  return fallback;
};

const saleDate = (value: unknown, fallback: string) => {
  const raw = String(value ?? '').trim();
  return raw && !Number.isNaN(Date.parse(raw)) ? raw.slice(0, 40) : fallback;
};

const sanitizeSaleWidget = (raw: unknown) => {
  const d = DEFAULT_SALE_WIDGET;
  const input = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, any>;
  const labels = (input.countdownLabels && typeof input.countdownLabels === 'object' ? input.countdownLabels : {}) as Record<string, any>;
  const colors = (input.colors && typeof input.colors === 'object' ? input.colors : {}) as Record<string, any>;
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : d.enabled,
    preText: saleText(input.preText, d.preText, 24),
    discountValue: saleText(input.discountValue, d.discountValue, 12),
    suffix: saleText(input.suffix, d.suffix, 12),
    title: saleText(input.title, d.title, 24),
    subtitle: saleText(input.subtitle, d.subtitle, 40),
    tagline: saleText(input.tagline, d.tagline, 120),
    showCountdown: typeof input.showCountdown === 'boolean' ? input.showCountdown : d.showCountdown,
    endsAt: saleDate(input.endsAt, d.endsAt),
    countdownLabels: {
      days: saleText(labels.days, d.countdownLabels.days, 16),
      hours: saleText(labels.hours, d.countdownLabels.hours, 16),
      minutes: saleText(labels.minutes, d.countdownLabels.minutes, 16),
      seconds: saleText(labels.seconds, d.countdownLabels.seconds, 16),
    },
    ctaText: saleText(input.ctaText, d.ctaText, 32),
    ctaLink: saleLink(input.ctaLink, d.ctaLink),
    colors: {
      background: saleColor(colors.background, d.colors.background),
      text: saleColor(colors.text, d.colors.text),
      accent: saleColor(colors.accent, d.colors.accent),
      button: saleColor(colors.button, d.colors.button),
      buttonText: saleColor(colors.buttonText, d.colors.buttonText),
    },
  };
};

// Best-effort read; returns null when the column has not been migrated yet or
// the stored value is missing/malformed so the storefront uses its default.
const readSaleWidget = async () => {
  try {
    const [rows] = await pool.execute('SELECT saleWidget FROM settings LIMIT 1');
    const raw = (rows as any[])[0]?.saleWidget;
    if (raw === null || raw === undefined) return null;
    return sanitizeSaleWidget(typeof raw === 'string' ? JSON.parse(raw) : raw);
  } catch (error: any) {
    if (error?.code === 'ER_BAD_FIELD_ERROR') return null;
    return null;
  }
};

// Persist a sanitized value. Throws SaleWidgetStorageError when the column is
// absent so callers can tell the admin to run the migration.
const persistSaleWidget = async (raw: unknown, settingsId: string) => {
  const value = sanitizeSaleWidget(raw);
  try {
    await pool.execute('UPDATE settings SET saleWidget = ? WHERE id = ?', [JSON.stringify(value), settingsId]);
  } catch (error: any) {
    if (error?.code === 'ER_BAD_FIELD_ERROR') {
      throw new SaleWidgetStorageError('Sale widget storage is not ready. Run the 002_add_sale_widget migration first.');
    }
    throw error;
  }
  return value;
};

const getSettings = async () => {
  const [rows] = await pool.execute(`SELECT ${SETTINGS_COLS} FROM settings LIMIT 1`);
  let settings = (rows as any[])[0];
  
  if (!settings) {
    // Insert defaults if missing
    const id = crypto.randomBytes(12).toString('hex');
    const now = new Date();
    await pool.execute(
      `INSERT INTO settings (id, storeName, email, phone, address, currency, freeShippingThreshold, standardShippingFee, taxRate, defaultMetaTitle, defaultMetaDescription, storefrontNavigation, homepageSections, socialLinks, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, process.env.STORE_NAME?.trim() || 'LEVA', process.env.SUPPORT_EMAIL || '', process.env.SUPPORT_PHONE || '', '', 'Rs.', 5000, 250, 0, '', '',
        JSON.stringify(DEFAULT_STOREFRONT_NAVIGATION),
        JSON.stringify(DEFAULT_HOMEPAGE_SECTIONS),
        JSON.stringify(jsonValue(process.env.STORE_SOCIAL_LINKS, {})),
        now, now
      ]
    );
    const [newRows] = await pool.execute(`SELECT ${SETTINGS_COLS} FROM settings LIMIT 1`);
    settings = (newRows as any[])[0];
  }
  return settings;
};

const resolvePublicNavigation = async (settings: any) => {
  const navigation = normalizeStoredNavigation(
    jsonValue(settings.storefrontNavigation, [])
  );
  
  // Note: 'status' in MySQL replaces isActive boolean, usually 'Active'/'Inactive'
  const [catRows] = await pool.execute('SELECT id, name, slug FROM categories WHERE status != "inactive" AND status != "Inactive" ORDER BY displayOrder ASC, name ASC');
  const categories = catRows as any[];
  
  const byId = new Map(categories.map(category => [category.id, category]));
  
  const resolved = navigation.flatMap((item: any) => {
    if (item.linkType !== 'category') return [{ ...item }];
    const category = byId.get(String(item.categoryId || ''));
    if (!category) return [];
    
    // In our new schema, showInNavigation, desktopVisible, etc., were not explicitly created.
    // They might be in a JSON column or derived. Assuming defaults for now.
    return [{
      ...item,
      label: item.label || category.name, // navigationLabel wasn't strictly migrated to column
      path: `/category/${category.slug}`,
      visible: item.visible,
      showOnDesktop: item.showOnDesktop,
      showOnMobile: item.showOnMobile
    }];
  });
  
  return resolved.map(({ isSystemItem: _internal, ...item }) => item);
};

const toPublicSettings = async (settings: any) => {
  const socialLinks = jsonValue(settings?.socialLinks, {});
  const homepageSections = jsonValue(settings?.homepageSections, []);

  let routineDiscount: any;
  try {
    routineDiscount = await getRoutineSettings();
  } catch {
    routineDiscount = validateRoutineSettings(DEFAULT_ROUTINE_DISCOUNT);
  }

  let storefrontNavigation: any;
  try {
    storefrontNavigation = await resolvePublicNavigation(settings);
  } catch {
    storefrontNavigation = normalizeStoredNavigation(DEFAULT_STOREFRONT_NAVIGATION);
  }

  const saleWidget = await readSaleWidget();

  return {
    saleWidget,
    storeName: settings?.storeName || process.env.STORE_NAME?.trim() || 'LEVA',
    routineDiscount,
    email: settings?.email || process.env.SUPPORT_EMAIL || 'care@leva.pk',
    phone: settings?.phone || process.env.SUPPORT_PHONE || '',
    address: settings?.address || '',
    currency: settings?.currency || 'Rs.',
    freeShippingThreshold: Number(settings?.freeShippingThreshold) || 3500,
    standardShippingFee: Number(settings?.standardShippingFee) || 250,
    taxRate: Number(settings?.taxRate) || 0,
    metaTitle: settings?.defaultMetaTitle || 'LEVA - Clean Skincare',
    metaDescription: settings?.defaultMetaDescription || 'Science-backed skincare rituals for healthy, glowing skin.',
    storefrontNavigation,
    homepageSections: normalizeStoredHomepageSections(homepageSections || []),
    socialLinks: {
      instagram: socialLinks.instagram || '',
      facebook: socialLinks.facebook || '',
      youtube: socialLinks.youtube || '',
      tiktok: socialLinks.tiktok || ''
    }
  };
};

// GET safe storefront settings (Public)
router.get('/', async (_req: Request, res: Response) => {
  try {
    res.set('Cache-Control', 'no-store, max-age=0');
    res.json(await toPublicSettings(await getSettings()));
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ error: 'Could not load store settings' });
  }
});

router.get('/routine', requireFeature('routineBuilder'), async (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getRoutineSettings());
  } catch {
    res.status(503).json({ error: 'Could not load routine discounts. Please try again.' });
  }
});

router.put('/routine', requireFeature('routineBuilder'), authenticateToken, requireAdmin, async (req, res) => {
  let settings;
  try { settings = validateRoutineSettings(req.body); }
  catch (error) { return res.status(400).json({ error: 'Invalid routine discounts' }); }
  try { res.json(await saveRoutineSettings(settings)); }
  catch { res.status(500).json({ error: 'Could not save routine discounts. Please try again.' }); }
});

// PUT base store settings (Admin and Super Admin)
router.put('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  try {
    const settings = await getSettings();
    const storeName = cleanText(req.body.storeName, 100);
    const email = cleanText(req.body.email, 160).toLowerCase();
    const phone = cleanText(req.body.phone, 60);
    const address = cleanText(req.body.address, 240);
    const currency = cleanText(req.body.currency, 12);
    const defaultMetaTitle = cleanText(req.body.metaTitle ?? req.body.defaultMetaTitle, 70);
    const defaultMetaDescription = cleanText(req.body.metaDescription ?? req.body.defaultMetaDescription, 180);
    
    if (!storeName || !email || !phone || !address || !currency) {
      return res.status(400).json({ error: 'Complete all required store settings' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Enter a valid support email address' });
    }
    
    const now = new Date();
    await pool.execute(
      `UPDATE settings SET 
        storeName = ?, email = ?, phone = ?, address = ?, currency = ?, 
        freeShippingThreshold = ?, standardShippingFee = ?, taxRate = ?, 
        defaultMetaTitle = ?, defaultMetaDescription = ?, updatedAt = ?
       WHERE id = ?`,
      [
        storeName, email, phone, address, currency,
        finiteNumber(req.body.freeShippingThreshold, 'Free shipping threshold', 10000000),
        finiteNumber(req.body.standardShippingFee, 'Standard shipping fee', 1000000),
        finiteNumber(req.body.taxRate, 'Tax rate', 1),
        defaultMetaTitle, defaultMetaDescription, now, settings.id
      ]
    );

    // Explicitly handle the sale widget here too (the base UPDATE above ignores
    // unknown fields). Guarded so a missing column does not break base settings.
    if (req.body.saleWidget !== undefined) {
      await persistSaleWidget(req.body.saleWidget, settings.id);
    }

    const updated = await getSettings();
    res.json(await toPublicSettings(updated));
  } catch (error) {
    if (error instanceof SaleWidgetStorageError) {
      return res.status(503).json({ error: error.message });
    }
    res.status(400).json({ error: 'Invalid store settings' });
  }
});

// PUT sale widget only (Admin) — used by the admin "Sale Widget" panel so it
// does not have to resubmit the entire store profile. Mirrors /social and /routine.
router.put('/sale-widget', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  try {
    const settings = await getSettings();
    const saved = await persistSaleWidget(req.body?.saleWidget ?? req.body, settings.id);
    res.json({ saleWidget: saved });
  } catch (error) {
    if (error instanceof SaleWidgetStorageError) {
      return res.status(503).json({ error: error.message });
    }
    res.status(400).json({ error: 'Could not save the sale widget.' });
  }
});

// PUT storefront appearance (Super Admin only)
// Adding a simple PUT /social endpoint just for testing the JSON logic safely
router.put('/social', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  try {
    const settings = await getSettings();
    const currentSocial = typeof settings.socialLinks === 'string' ? JSON.parse(settings.socialLinks) : (settings.socialLinks || {});
    
    const newSocial = { ...currentSocial, ...req.body.socialLinks };
    
    await pool.execute('UPDATE settings SET socialLinks = ? WHERE id = ?', [JSON.stringify(newSocial), settings.id]);
    
    const updated = await getSettings();
    res.json(await toPublicSettings(updated));
  } catch (error) {
    res.status(400).json({ error: 'Failed to update social links' });
  }
});

export default router;
