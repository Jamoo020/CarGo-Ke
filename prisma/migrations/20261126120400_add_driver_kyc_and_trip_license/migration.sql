-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "tripLicensePhotoUrl" TEXT;

-- CreateIndex
CREATE INDEX "Trip_driverId_status_idx" ON "Trip"("driverId", "status");
