-- CreateTable
CREATE TABLE "dental_services" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "shortDescription" TEXT NOT NULL,
    "overview" TEXT NOT NULL,
    "anesthesiaNote" TEXT,
    "durationMins" INTEGER NOT NULL,
    "bufferMins" INTEGER NOT NULL DEFAULT 0,
    "basePrice" DECIMAL(10,2) NOT NULL,
    "depositAmount" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "iconName" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isCalculatorEnabled" BOOLEAN NOT NULL DEFAULT true,
    "symptoms" JSONB NOT NULL,
    "steps" JSONB NOT NULL,
    "faqs" JSONB NOT NULL,
    "contraindications" JSONB NOT NULL,
    "calculatorMeta" JSONB,
    "postOpSummary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dental_services_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dental_services_slug_key" ON "dental_services"("slug");

-- CreateIndex
CREATE INDEX "dental_services_category_isActive_idx" ON "dental_services"("category", "isActive");

-- CreateIndex
CREATE INDEX "dental_services_isActive_isCalculatorEnabled_idx" ON "dental_services"("isActive", "isCalculatorEnabled");
