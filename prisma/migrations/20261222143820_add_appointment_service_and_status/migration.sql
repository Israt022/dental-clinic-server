-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AppointmentStatus" ADD VALUE 'CheckedIn';
ALTER TYPE "AppointmentStatus" ADD VALUE 'InProgress';

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "serviceId" TEXT;

-- CreateIndex
CREATE INDEX "appointments_serviceId_idx" ON "appointments"("serviceId");

-- CreateIndex
CREATE INDEX "appointments_status_appointmentDate_idx" ON "appointments"("status", "appointmentDate");

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "dental_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;
