CREATE UNIQUE INDEX "github_user_createdById_githubId_key"
    ON "github_user"("createdById", "githubId");

DROP INDEX "github_user_githubId_key";
DROP INDEX "github_user_createdById_idx";
