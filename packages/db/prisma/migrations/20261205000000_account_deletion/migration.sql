ALTER TABLE "github_user" ALTER COLUMN "createdById" DROP NOT NULL;

CREATE INDEX "github_user_createdById_idx" ON "github_user"("createdById");
