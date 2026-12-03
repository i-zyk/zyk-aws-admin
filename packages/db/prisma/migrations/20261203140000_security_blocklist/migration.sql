-- CreateTable
CREATE TABLE "security_counter" (
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "windowStartMs" BIGINT NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "security_counter_pkey" PRIMARY KEY ("kind","key")
);

-- CreateTable
CREATE TABLE "blocked_ip" (
    "ip" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "blockedUntil" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blocked_ip_pkey" PRIMARY KEY ("ip")
);

-- CreateIndex
CREATE INDEX "security_counter_windowStartMs_idx" ON "security_counter"("windowStartMs");
