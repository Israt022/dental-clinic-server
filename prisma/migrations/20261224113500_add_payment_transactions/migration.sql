-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "gateway" TEXT NOT NULL DEFAULT 'SSLCommerz',
    "tranId" TEXT NOT NULL,
    "valId" TEXT,
    "bankTranId" TEXT,
    "sessionKey" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BDT',
    "status" "PaymentStatus" NOT NULL DEFAULT 'Pending',
    "cardType" TEXT,
    "cardIssuer" TEXT,
    "rawPayload" JSONB,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_tranId_key" ON "payment_transactions"("tranId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_valId_key" ON "payment_transactions"("valId");

-- CreateIndex
CREATE INDEX "payment_transactions_appointmentId_status_idx" ON "payment_transactions"("appointmentId", "status");

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
