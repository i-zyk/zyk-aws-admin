CREATE TABLE "support_request" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "support_request_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "support_request_createdAt_idx" ON "support_request"("createdAt");
