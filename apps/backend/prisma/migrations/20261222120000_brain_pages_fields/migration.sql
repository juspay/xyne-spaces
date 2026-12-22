-- Brain pages: the fields generated sections are built from when a page is opened, so that reads rows and never
-- page files (review R-7). `title`, `oneLiner` and `taskText` hold workspace ciphertext (sealed: the backend
-- stores them without reading them); the rest is plain.
ALTER TABLE "non_zero"."brain_pages"
    ADD COLUMN "title" TEXT,
    ADD COLUMN "oneLiner" TEXT,
    ADD COLUMN "taskText" TEXT,
    ADD COLUMN "state" TEXT,
    ADD COLUMN "owner" TEXT,
    ADD COLUMN "taskFor" TEXT,
    ADD COLUMN "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "pageUpdatedAt" TEXT,
    ADD COLUMN "due" TEXT,
    ADD COLUMN "ticket" TEXT,
    ADD COLUMN "createdFrom" TEXT,
    ADD COLUMN "firstSourceId" TEXT,
    ADD COLUMN "lastDate" TEXT,
    ADD COLUMN "participantKeys" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Opening a page reads only the rows that bear on it, however large the Brain. The table is new and small, so plain
-- index builds hold no lock that matters.
CREATE INDEX "brain_pages_ownerUserId_type_date_idx" ON "non_zero"."brain_pages"("ownerUserId", "type", "date" DESC);
CREATE INDEX "brain_pages_pageId_idx" ON "non_zero"."brain_pages"("pageId");
CREATE INDEX "brain_pages_affects_idx" ON "non_zero"."brain_pages" USING GIN ("affects");
CREATE INDEX "brain_pages_causedBy_idx" ON "non_zero"."brain_pages" USING GIN ("causedBy");
CREATE INDEX "brain_pages_supersedes_idx" ON "non_zero"."brain_pages" USING GIN ("supersedes");
CREATE INDEX "brain_pages_participantKeys_idx" ON "non_zero"."brain_pages" USING GIN ("participantKeys");
