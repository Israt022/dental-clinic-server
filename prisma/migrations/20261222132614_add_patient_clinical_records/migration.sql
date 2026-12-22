-- CreateEnum
CREATE TYPE "DentalRecordType" AS ENUM ('XRay', 'CBCT', 'ClinicalReport', 'IntraoralPhoto', 'Other');

-- CreateEnum
CREATE TYPE "ToothConditionStatus" AS ENUM ('Healthy', 'Caries', 'Filling', 'Crown', 'RootCanal', 'Missing', 'Implant', 'AttentionNeeded');

-- CreateEnum
CREATE TYPE "ToothSurface" AS ENUM ('Mesial', 'Distal', 'Occlusal', 'Buccal', 'Lingual');

-- CreateEnum
CREATE TYPE "TreatmentPlanStatus" AS ENUM ('Draft', 'PendingConsent', 'Active', 'Completed', 'Cancelled');

-- CreateEnum
CREATE TYPE "TreatmentConsentStatus" AS ENUM ('Pending', 'Accepted', 'Declined');

-- CreateEnum
CREATE TYPE "TreatmentPlanItemStatus" AS ENUM ('Planned', 'InProgress', 'Completed', 'Skipped');

-- CreateTable
CREATE TABLE "dental_records" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "appointmentId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "recordType" "DentalRecordType" NOT NULL,
    "originalFileName" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSizeBytes" INTEGER,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dental_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tooth_conditions" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "dentistId" TEXT,
    "toothNumber" INTEGER NOT NULL,
    "condition" "ToothConditionStatus" NOT NULL,
    "treatmentDate" TIMESTAMP(3),
    "notes" TEXT,
    "materialUsed" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tooth_conditions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tooth_condition_history" (
    "id" TEXT NOT NULL,
    "toothConditionId" TEXT NOT NULL,
    "dentistId" TEXT NOT NULL,
    "previousCondition" "ToothConditionStatus",
    "condition" "ToothConditionStatus" NOT NULL,
    "surface" "ToothSurface",
    "notes" TEXT,
    "materialUsed" TEXT,
    "treatmentDate" TIMESTAMP(3),
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tooth_condition_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treatment_plans" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "dentistId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "diagnosis" TEXT,
    "notes" TEXT,
    "status" "TreatmentPlanStatus" NOT NULL DEFAULT 'Draft',
    "consentStatus" "TreatmentConsentStatus" NOT NULL DEFAULT 'Pending',
    "totalCost" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "depositAmount" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "consentedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "treatment_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "treatment_plan_items" (
    "id" TEXT NOT NULL,
    "treatmentPlanId" TEXT NOT NULL,
    "serviceId" TEXT,
    "procedureName" TEXT NOT NULL,
    "toothNumber" INTEGER,
    "surface" "ToothSurface",
    "visitNumber" INTEGER NOT NULL DEFAULT 1,
    "price" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "status" "TreatmentPlanItemStatus" NOT NULL DEFAULT 'Planned',
    "notes" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "treatment_plan_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dental_records_storageKey_key" ON "dental_records"("storageKey");

-- CreateIndex
CREATE INDEX "dental_records_patientId_recordedAt_idx" ON "dental_records"("patientId", "recordedAt");

-- CreateIndex
CREATE INDEX "dental_records_uploadedById_idx" ON "dental_records"("uploadedById");

-- CreateIndex
CREATE INDEX "dental_records_appointmentId_idx" ON "dental_records"("appointmentId");

-- CreateIndex
CREATE INDEX "tooth_conditions_dentistId_idx" ON "tooth_conditions"("dentistId");

-- CreateIndex
CREATE UNIQUE INDEX "tooth_conditions_patientId_toothNumber_key" ON "tooth_conditions"("patientId", "toothNumber");

-- CreateIndex
CREATE INDEX "tooth_condition_history_toothConditionId_recordedAt_idx" ON "tooth_condition_history"("toothConditionId", "recordedAt");

-- CreateIndex
CREATE INDEX "tooth_condition_history_dentistId_idx" ON "tooth_condition_history"("dentistId");

-- CreateIndex
CREATE INDEX "treatment_plans_patientId_status_idx" ON "treatment_plans"("patientId", "status");

-- CreateIndex
CREATE INDEX "treatment_plans_dentistId_idx" ON "treatment_plans"("dentistId");

-- CreateIndex
CREATE INDEX "treatment_plan_items_treatmentPlanId_visitNumber_idx" ON "treatment_plan_items"("treatmentPlanId", "visitNumber");

-- CreateIndex
CREATE INDEX "treatment_plan_items_serviceId_idx" ON "treatment_plan_items"("serviceId");

-- AddForeignKey
ALTER TABLE "dental_records" ADD CONSTRAINT "dental_records_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dental_records" ADD CONSTRAINT "dental_records_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dental_records" ADD CONSTRAINT "dental_records_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tooth_conditions" ADD CONSTRAINT "tooth_conditions_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tooth_conditions" ADD CONSTRAINT "tooth_conditions_dentistId_fkey" FOREIGN KEY ("dentistId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tooth_condition_history" ADD CONSTRAINT "tooth_condition_history_toothConditionId_fkey" FOREIGN KEY ("toothConditionId") REFERENCES "tooth_conditions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tooth_condition_history" ADD CONSTRAINT "tooth_condition_history_dentistId_fkey" FOREIGN KEY ("dentistId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treatment_plans" ADD CONSTRAINT "treatment_plans_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treatment_plans" ADD CONSTRAINT "treatment_plans_dentistId_fkey" FOREIGN KEY ("dentistId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treatment_plan_items" ADD CONSTRAINT "treatment_plan_items_treatmentPlanId_fkey" FOREIGN KEY ("treatmentPlanId") REFERENCES "treatment_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treatment_plan_items" ADD CONSTRAINT "treatment_plan_items_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "dental_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;
