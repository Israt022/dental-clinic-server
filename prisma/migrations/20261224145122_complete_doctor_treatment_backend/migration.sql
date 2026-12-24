-- CreateTable
CREATE TABLE "treatment_plan_payments" (
    "id" TEXT NOT NULL,
    "treatmentPlanId" TEXT NOT NULL,
    "gateway" TEXT NOT NULL DEFAULT 'SSLCommerz',
    "tranId" TEXT NOT NULL,
    "valId" TEXT,
    "bankTranId" TEXT,
    "sessionKey" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "status" "PaymentStatus" NOT NULL DEFAULT 'Pending',
    "rawPayload" JSONB,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "treatment_plan_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_op_templates" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "procedure" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "category" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "post_op_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "treatment_plan_payments_tranId_key" ON "treatment_plan_payments"("tranId");

-- CreateIndex
CREATE UNIQUE INDEX "treatment_plan_payments_valId_key" ON "treatment_plan_payments"("valId");

-- CreateIndex
CREATE INDEX "treatment_plan_payments_treatmentPlanId_status_idx" ON "treatment_plan_payments"("treatmentPlanId", "status");

-- CreateIndex
CREATE INDEX "post_op_templates_isActive_category_idx" ON "post_op_templates"("isActive", "category");

-- AddForeignKey
ALTER TABLE "treatment_plan_payments" ADD CONSTRAINT "treatment_plan_payments_treatmentPlanId_fkey" FOREIGN KEY ("treatmentPlanId") REFERENCES "treatment_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
