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
    ADD COLUMN "lastDate" TEXT;
