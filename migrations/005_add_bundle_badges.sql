-- Optional per-bundle custom badge, reusing the existing `badges` library.
-- ADDITIVE only. Safe to apply to a live database. Run ONCE. Back up the
-- database (at least the `bundles` table) first. Requires 003_add_product_badges.sql.
-- MySQL 5.7 / 8.0 compatible. `ADD COLUMN IF NOT EXISTS` is intentionally NOT used
-- (unsupported on older MySQL); do not re-run this migration.

-- Nullable link from a bundle to a badge; clearing the badge sets this to NULL.
ALTER TABLE `bundles` ADD COLUMN `badgeId` VARCHAR(255) NULL;
ALTER TABLE `bundles`
  ADD CONSTRAINT `fk_bundles_badge`
  FOREIGN KEY (`badgeId`) REFERENCES `badges` (`id`) ON DELETE SET NULL;
