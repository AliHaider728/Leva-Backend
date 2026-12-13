-- Custom product badges: a reusable badge library plus an optional per-product link.
-- ADDITIVE only. Safe to apply to a live database. Run ONCE. Back up the database
-- (at least the `products` table) first.
-- MySQL 5.7 / 8.0 compatible. `ADD COLUMN IF NOT EXISTS` is intentionally NOT used
-- (unsupported on older MySQL); do not re-run this migration.

CREATE TABLE IF NOT EXISTS `badges` (
  id VARCHAR(255) NOT NULL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  text VARCHAR(40) NOT NULL,
  subtext VARCHAR(60) NULL,
  style VARCHAR(20) NOT NULL DEFAULT 'tag',
  bgColor VARCHAR(7) NOT NULL DEFAULT '#7a1b38',
  textColor VARCHAR(7) NOT NULL DEFAULT '#ffffff',
  accentColor VARCHAR(7) NOT NULL DEFAULT '#f4a7bd',
  animation VARCHAR(20) NOT NULL DEFAULT 'none',
  isActive TINYINT(1) NOT NULL DEFAULT 1,
  endsAt DATETIME NULL,
  createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
  updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Nullable link from a product to a badge; clearing the badge sets this to NULL.
ALTER TABLE `products` ADD COLUMN `badgeId` VARCHAR(255) NULL;
ALTER TABLE `products`
  ADD CONSTRAINT `fk_products_badge`
  FOREIGN KEY (`badgeId`) REFERENCES `badges` (`id`) ON DELETE SET NULL;
