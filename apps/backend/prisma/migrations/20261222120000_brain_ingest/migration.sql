-- Brain ingest: what waits to be built into a person's Brain (brain_inbox), and one row per page or task of it (brain_pages).

-- CreateTable
CREATE TABLE "non_zero"."brain_inbox" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fileId" TEXT,
    "versionNumber" INTEGER,
    "sourceId" TEXT,
    "callId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "runId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brain_inbox_pkey" PRIMARY KEY ("id")
);

-- "title", "oneLiner" and "taskText" hold workspace ciphertext: the backend stores them without reading them.
-- CreateTable
CREATE TABLE "non_zero"."brain_pages" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "fileVersion" INTEGER NOT NULL DEFAULT 0,
    "type" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "date" TEXT,
    "partOf" TEXT,
    "affects" TEXT[],
    "causedBy" TEXT[],
    "supersedes" TEXT[],
    "links" TEXT[],
    "sourceIds" TEXT[],
    "participants" TEXT[],
    "participantKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "title" TEXT,
    "oneLiner" TEXT,
    "taskText" TEXT,
    "state" TEXT,
    "owner" TEXT,
    "taskFor" TEXT,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "pageUpdatedAt" TEXT,
    "due" TEXT,
    "ticket" TEXT,
    "createdFrom" TEXT,
    "firstSourceId" TEXT,
    "lastDate" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brain_pages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "brain_inbox_ownerUserId_itemKey_key" ON "non_zero"."brain_inbox"("ownerUserId", "itemKey");

-- CreateIndex
CREATE INDEX "brain_inbox_ownerUserId_status_idx" ON "non_zero"."brain_inbox"("ownerUserId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "brain_pages_ownerUserId_slug_key" ON "non_zero"."brain_pages"("ownerUserId", "slug");

-- CreateIndex
CREATE INDEX "brain_pages_ownerUserId_fileId_idx" ON "non_zero"."brain_pages"("ownerUserId", "fileId");

-- CreateIndex
CREATE INDEX "brain_pages_ownerUserId_partOf_idx" ON "non_zero"."brain_pages"("ownerUserId", "partOf");

-- Opening a page reads only the rows that bear on it, however large the Brain (services/brain/brainRelated.ts).
-- CreateIndex
CREATE INDEX "brain_pages_ownerUserId_type_date_idx" ON "non_zero"."brain_pages"("ownerUserId", "type", "date" DESC);

-- CreateIndex
CREATE INDEX "brain_pages_pageId_idx" ON "non_zero"."brain_pages"("pageId");

-- The person's id comes first in each, so a page name or a person many Brains have is found in this one alone. GIN
-- holds a plain text column only with this extension.
CREATE EXTENSION IF NOT EXISTS btree_gin;

-- CreateIndex
CREATE INDEX "brain_pages_ownerUserId_affects_idx" ON "non_zero"."brain_pages" USING GIN ("ownerUserId", "affects");

-- CreateIndex
CREATE INDEX "brain_pages_ownerUserId_causedBy_idx" ON "non_zero"."brain_pages" USING GIN ("ownerUserId", "causedBy");

-- CreateIndex
CREATE INDEX "brain_pages_ownerUserId_supersedes_idx" ON "non_zero"."brain_pages" USING GIN ("ownerUserId", "supersedes");

-- CreateIndex
CREATE INDEX "brain_pages_ownerUserId_participantKeys_idx" ON "non_zero"."brain_pages" USING GIN ("ownerUserId", "participantKeys");
