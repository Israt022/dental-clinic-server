-- AlterTable
ALTER TABLE "medical_intakes" ADD COLUMN     "bloodThinners" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "chronicConditions" TEXT,
ADD COLUMN     "dentalAnxietyLevel" TEXT;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "address" TEXT,
ADD COLUMN     "bloodGroup" TEXT,
ADD COLUMN     "emergencyContactName" TEXT,
ADD COLUMN     "emergencyContactPhone" TEXT,
ADD COLUMN     "insurancePolicyId" TEXT,
ADD COLUMN     "insuranceProvider" TEXT,
ADD COLUMN     "reminderEmail" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "reminderSms" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "reminderWhatsapp" BOOLEAN NOT NULL DEFAULT true;
