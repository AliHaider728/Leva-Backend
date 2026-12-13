-- Adds admin-managed configuration for the floating 12.12 sale widget.
-- ADDITIVE and NULLABLE only: existing rows get NULL and the storefront falls
-- back to its bundled default (leva-next/src/config/sale.ts) until configured.
--
-- Safe to apply to a live database. Run ONCE. Back up the `settings` table first.
-- MySQL 5.7 / 8.0 compatible. (ADD COLUMN IF NOT EXISTS is not used because it is
-- unsupported on older MySQL; do not re-run this migration.)

ALTER TABLE `settings` ADD COLUMN `saleWidget` JSON NULL;
