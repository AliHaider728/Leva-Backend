import { Router, Request, Response } from 'express';
import { pool } from '../mysql-lib/db.js';
import { authenticateToken, requireAdmin } from '../middleware/auth.js';
import crypto from 'crypto';
import { BADGE_COLS, sanitizeBadge, normalizeBadgeRow, isBadgesMissing } from '../lib/badges.js';

const router = Router();

// All badge management is admin-only. The storefront never calls these routes —
// it receives a resolved `badge` object embedded in each product read.
router.use(authenticateToken, requireAdmin);

const NOT_MIGRATED = 'Badges are not enabled yet. Run migration 003_add_product_badges.sql.';

// GET all badges
router.get('/', async (_req: Request, res: Response) => {
  try {
    const [rows] = await pool.execute(`SELECT ${BADGE_COLS} FROM badges ORDER BY createdAt DESC`);
    res.json((rows as any[]).map(normalizeBadgeRow));
  } catch (e: any) {
    if (isBadgesMissing(e)) return res.json([]); // table not created yet → no badges
    res.status(500).json({ error: 'Could not load badges' });
  }
});

// GET one badge
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const [rows] = await pool.execute(`SELECT ${BADGE_COLS} FROM badges WHERE id = ?`, [req.params.id]);
    if ((rows as any[]).length === 0) return res.status(404).json({ error: 'Badge not found' });
    res.json(normalizeBadgeRow((rows as any[])[0]));
  } catch (e: any) {
    if (isBadgesMissing(e)) return res.status(404).json({ error: 'Badge not found' });
    res.status(500).json({ error: 'Could not load badge' });
  }
});

// POST create badge
router.post('/', async (req: Request, res: Response) => {
  try {
    const d = sanitizeBadge(req.body);
    const id = crypto.randomBytes(12).toString('hex');
    const now = new Date();
    await pool.execute(
      `INSERT INTO badges (id, name, text, subtext, style, bgColor, textColor, accentColor, animation, isActive, endsAt, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, d.name, d.text, d.subtext, d.style, d.bgColor, d.textColor, d.accentColor, d.animation, d.isActive ? 1 : 0, d.endsAt, now, now]
    );
    const [rows] = await pool.execute(`SELECT ${BADGE_COLS} FROM badges WHERE id = ?`, [id]);
    res.status(201).json(normalizeBadgeRow((rows as any[])[0]));
  } catch (e: any) {
    if (isBadgesMissing(e)) return res.status(503).json({ error: NOT_MIGRATED });
    res.status(400).json({ error: e?.message || 'Could not create badge' });
  }
});

// PUT update badge
router.put('/:id', async (req: Request, res: Response) => {
  try {
    const [existing] = await pool.execute(`SELECT ${BADGE_COLS} FROM badges WHERE id = ?`, [req.params.id]);
    if ((existing as any[]).length === 0) return res.status(404).json({ error: 'Badge not found' });
    const current = normalizeBadgeRow((existing as any[])[0]) as any;
    const d = sanitizeBadge(req.body, current);
    await pool.execute(
      `UPDATE badges SET name = ?, text = ?, subtext = ?, style = ?, bgColor = ?, textColor = ?, accentColor = ?, animation = ?, isActive = ?, endsAt = ?, updatedAt = ? WHERE id = ?`,
      [d.name, d.text, d.subtext, d.style, d.bgColor, d.textColor, d.accentColor, d.animation, d.isActive ? 1 : 0, d.endsAt, new Date(), req.params.id]
    );
    const [rows] = await pool.execute(`SELECT ${BADGE_COLS} FROM badges WHERE id = ?`, [req.params.id]);
    res.json(normalizeBadgeRow((rows as any[])[0]));
  } catch (e: any) {
    if (isBadgesMissing(e)) return res.status(503).json({ error: NOT_MIGRATED });
    res.status(400).json({ error: e?.message || 'Could not update badge' });
  }
});

// DELETE badge (products referencing it have badgeId set to NULL via FK)
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const [result] = await pool.execute('DELETE FROM badges WHERE id = ?', [req.params.id]);
    if ((result as any).affectedRows === 0) return res.status(404).json({ error: 'Badge not found' });
    res.json({ success: true });
  } catch (e: any) {
    if (isBadgesMissing(e)) return res.status(503).json({ error: NOT_MIGRATED });
    res.status(500).json({ error: 'Could not delete badge' });
  }
});

export default router;
