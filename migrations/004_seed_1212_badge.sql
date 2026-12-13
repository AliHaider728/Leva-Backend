-- Seed ONE reusable "12.12 Sale" badge into the badge library.
-- OPTIONAL and ADDITIVE. Requires 003_add_product_badges.sql to have run first.
-- Idempotent: inserts only when no badge named "12.12 Sale" already exists, so it
-- is safe to run more than once. It does NOT assign the badge to any product.
-- Run ONCE after 003. Back up the database first. Do not edit the originals.

INSERT INTO `badges`
  (id, name, text, subtext, style, bgColor, textColor, accentColor, animation, isActive, endsAt, createdAt, updatedAt)
SELECT
  'badge_1212_sale',          -- id (fixed, so re-running never duplicates)
  '12.12 Sale',               -- name (admin label)
  '12.12 SALE',               -- text (shown on the storefront badge)
  NULL,                       -- subtext (single-line, matches BEST SELLER / NEW height)
  'pill',                     -- style
  '#f7a8c4',                  -- bgColor  (rose)
  '#7a1b38',                  -- textColor (burgundy)
  '#ffd9e7',                  -- accentColor (light rose — shimmer sweep)
  'shimmer',                  -- animation
  1,                          -- isActive
  '2026-12-20 23:59:59',      -- endsAt (matches the sale end; +05:00 store time)
  NOW(),
  NOW()
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `badges` WHERE name = '12.12 Sale');
