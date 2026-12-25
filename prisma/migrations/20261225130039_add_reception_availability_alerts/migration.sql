-- CreateTable
CREATE TABLE "ReceptionAlert" (
    "id" TEXT NOT NULL,
    "branchId" TEXT,
    "dentistId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "appointmentIds" JSONB NOT NULL,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReceptionAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReceptionAlert_branchId_isRead_createdAt_idx" ON "ReceptionAlert"("branchId", "isRead", "createdAt");

-- CreateIndex
CREATE INDEX "ReceptionAlert_dentistId_createdAt_idx" ON "ReceptionAlert"("dentistId", "createdAt");
