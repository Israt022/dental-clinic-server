-- CreateEnum
CREATE TYPE "PaymentOption" AS ENUM ('Deposit', 'PayAtClinic');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('NotRequired', 'Pending', 'Paid', 'Failed', 'Refunded');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AppointmentStatus" ADD VALUE 'PendingLock';
ALTER TYPE "AppointmentStatus" ADD VALUE 'FollowUp';

-- AlterTable
ALTER TABLE "appointment_services" ALTER COLUMN "bufferMins" SET DEFAULT 10;

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "appointmentEnd" TIMESTAMP(3),
ADD COLUMN     "branchId" TEXT,
ADD COLUMN     "chairId" TEXT,
ADD COLUMN     "depositAmount" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "hasMedicalAlert" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "lockExpiresAt" TIMESTAMP(3),
ADD COLUMN     "medicalAlertDetails" TEXT,
ADD COLUMN     "painScale" INTEGER,
ADD COLUMN     "paymentOption" "PaymentOption" NOT NULL DEFAULT 'PayAtClinic',
ADD COLUMN     "paymentReference" TEXT,
ADD COLUMN     "paymentStatus" "PaymentStatus" NOT NULL DEFAULT 'NotRequired',
ADD COLUMN     "totalAmount" DECIMAL(10,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "dental_services" ALTER COLUMN "bufferMins" SET DEFAULT 10;

-- CreateTable
CREATE TABLE "branches" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "phone" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Dhaka',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "branches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dentist_branches" (
    "id" TEXT NOT NULL,
    "dentistId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dentist_branches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dentist_schedules" (
    "id" TEXT NOT NULL,
    "dentistId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "dayOfWeek" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dentist_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dentist_schedule_breaks" (
    "id" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dentist_schedule_breaks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dentist_leaves" (
    "id" TEXT NOT NULL,
    "dentistId" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dentist_leaves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clinic_chairs" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clinic_chairs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "branches_slug_key" ON "branches"("slug");

-- CreateIndex
CREATE INDEX "branches_isActive_idx" ON "branches"("isActive");

-- CreateIndex
CREATE INDEX "dentist_branches_branchId_idx" ON "dentist_branches"("branchId");

-- CreateIndex
CREATE UNIQUE INDEX "dentist_branches_dentistId_branchId_key" ON "dentist_branches"("dentistId", "branchId");

-- CreateIndex
CREATE INDEX "dentist_schedules_dentistId_branchId_dayOfWeek_isActive_idx" ON "dentist_schedules"("dentistId", "branchId", "dayOfWeek", "isActive");

-- CreateIndex
CREATE INDEX "dentist_schedule_breaks_scheduleId_idx" ON "dentist_schedule_breaks"("scheduleId");

-- CreateIndex
CREATE INDEX "dentist_leaves_dentistId_startAt_endAt_idx" ON "dentist_leaves"("dentistId", "startAt", "endAt");

-- CreateIndex
CREATE INDEX "clinic_chairs_branchId_isActive_idx" ON "clinic_chairs"("branchId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "clinic_chairs_branchId_code_key" ON "clinic_chairs"("branchId", "code");

-- CreateIndex
CREATE INDEX "appointments_branchId_appointmentDate_idx" ON "appointments"("branchId", "appointmentDate");

-- CreateIndex
CREATE INDEX "appointments_chairId_appointmentDate_idx" ON "appointments"("chairId", "appointmentDate");

-- CreateIndex
CREATE INDEX "appointments_status_lockExpiresAt_idx" ON "appointments"("status", "lockExpiresAt");

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_chairId_fkey" FOREIGN KEY ("chairId") REFERENCES "clinic_chairs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dentist_branches" ADD CONSTRAINT "dentist_branches_dentistId_fkey" FOREIGN KEY ("dentistId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dentist_branches" ADD CONSTRAINT "dentist_branches_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dentist_schedules" ADD CONSTRAINT "dentist_schedules_dentistId_fkey" FOREIGN KEY ("dentistId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dentist_schedules" ADD CONSTRAINT "dentist_schedules_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dentist_schedule_breaks" ADD CONSTRAINT "dentist_schedule_breaks_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "dentist_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dentist_leaves" ADD CONSTRAINT "dentist_leaves_dentistId_fkey" FOREIGN KEY ("dentistId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clinic_chairs" ADD CONSTRAINT "clinic_chairs_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
