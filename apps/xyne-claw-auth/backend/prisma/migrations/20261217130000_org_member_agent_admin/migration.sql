-- An org member who may run all of the org's agents without being an org admin; set by an org admin.
ALTER TABLE "org_members" ADD COLUMN "agentAdmin" BOOLEAN NOT NULL DEFAULT false;
