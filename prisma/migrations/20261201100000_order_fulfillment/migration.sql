-- CreateEnum
CREATE TYPE "Fulfillment" AS ENUM ('delivery', 'pickup');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "fulfillment" "Fulfillment" NOT NULL DEFAULT 'delivery';

