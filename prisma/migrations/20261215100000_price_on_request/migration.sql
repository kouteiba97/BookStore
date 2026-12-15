-- Price on request: a store-wide switch, a per-book override, and the quote
-- step on orders. Additive only; no price data is changed.
-- Reverse with down.sql in this folder.

CREATE TYPE "PriceVisibility" AS ENUM ('inherit', 'show', 'hide');

ALTER TABLE "Store" ADD COLUMN "showPrices" BOOLEAN NOT NULL DEFAULT false,
                    ADD COLUMN "whatsappNumber" TEXT;

ALTER TABLE "Book" ADD COLUMN "priceVisibility" "PriceVisibility" NOT NULL DEFAULT 'inherit';

ALTER TABLE "Order" ADD COLUMN "priceOnRequest" BOOLEAN NOT NULL DEFAULT false,
                    ADD COLUMN "quotedAt" TIMESTAMP(3);
