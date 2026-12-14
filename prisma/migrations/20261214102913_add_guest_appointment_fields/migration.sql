-- DropForeignKey
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_patientId_fkey";

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "guestEmail" TEXT,
ADD COLUMN     "guestName" TEXT,
ADD COLUMN     "guestPhone" TEXT,
ALTER COLUMN "patientId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "appointments_guestPhone_idx" ON "appointments"("guestPhone");

-- CreateIndex
CREATE INDEX "appointments_guestEmail_idx" ON "appointments"("guestEmail");

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
