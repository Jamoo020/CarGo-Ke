-- AlterTable
ALTER TABLE "Inspection" ADD COLUMN     "odometerPhotoUrl" TEXT,
ALTER COLUMN "odometer" DROP NOT NULL;
