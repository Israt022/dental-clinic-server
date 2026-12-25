-- CreateEnum
CREATE TYPE "CaseModerationStatus" AS ENUM ('Pending', 'Approved', 'Rejected');

-- CreateTable
CREATE TABLE "before_after_cases" (
    "id" TEXT NOT NULL,
    "dentistId" TEXT NOT NULL,
    "serviceId" TEXT,
    "title" TEXT NOT NULL,
    "diagnosis" TEXT,
    "treatmentDuration" TEXT,
    "beforeImageUrl" TEXT NOT NULL,
    "beforePublicId" TEXT,
    "afterImageUrl" TEXT NOT NULL,
    "afterPublicId" TEXT,
    "consentRefId" TEXT NOT NULL,
    "consentVerified" BOOLEAN NOT NULL DEFAULT false,
    "procedureTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "CaseModerationStatus" NOT NULL DEFAULT 'Pending',
    "moderationFeedback" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "before_after_cases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "before_after_cases_dentistId_status_idx" ON "before_after_cases"("dentistId", "status");

-- CreateIndex
CREATE INDEX "before_after_cases_status_createdAt_idx" ON "before_after_cases"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "before_after_cases" ADD CONSTRAINT "before_after_cases_dentistId_fkey" FOREIGN KEY ("dentistId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "before_after_cases" ADD CONSTRAINT "before_after_cases_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "dental_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;
