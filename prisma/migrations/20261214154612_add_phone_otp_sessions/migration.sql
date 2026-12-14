-- CreateTable
CREATE TABLE "phone_otp_sessions" (
    "id" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "phone_otp_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "phone_otp_sessions_jti_key" ON "phone_otp_sessions"("jti");

-- CreateIndex
CREATE INDEX "phone_otp_sessions_userId_expiresAt_idx" ON "phone_otp_sessions"("userId", "expiresAt");
