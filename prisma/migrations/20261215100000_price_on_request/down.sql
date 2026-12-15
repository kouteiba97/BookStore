-- Reverses migration.sql. Run by hand, then delete this migration's row from
-- "_prisma_migrations". Prices themselves were never touched.
ALTER TABLE "Order" DROP COLUMN "quotedAt", DROP COLUMN "priceOnRequest";
ALTER TABLE "Book" DROP COLUMN "priceVisibility";
ALTER TABLE "Store" DROP COLUMN "whatsappNumber", DROP COLUMN "showPrices";
DROP TYPE "PriceVisibility";
