-- AlterTable
ALTER TABLE "SocialPost" ADD COLUMN     "captionEdited" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "newArrival" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "SocialSettings" ADD COLUMN     "hashtags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "SocialSkip" (
    "storeId" TEXT NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "bookId" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SocialSkip_pkey" PRIMARY KEY ("storeId","platform","bookId")
);

-- CreateIndex
CREATE INDEX "SocialSkip_bookId_idx" ON "SocialSkip"("bookId");

-- AddForeignKey
ALTER TABLE "SocialSkip" ADD CONSTRAINT "SocialSkip_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SocialSkip" ADD CONSTRAINT "SocialSkip_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Data: posts the owner skipped before this change (they never went out)
-- free their slot now, so the planner fills it again — with a priced book,
-- since books without a price are no longer planned. No cooldown is set for
-- them: the reason was the missing price.
DELETE FROM "SocialPost" WHERE "status" = 'skipped' AND "error" = 'تخطاه المالك' AND "remoteId" IS NULL;

-- Data: keep the «وصل حديثاً» wording of posts already planned as new arrivals.
UPDATE "SocialPost" SET "newArrival" = true WHERE "caption" LIKE '🆕 وصل حديثاً%';
