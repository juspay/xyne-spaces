ALTER TABLE "public"."conversations" ADD COLUMN     "lastAgentActivityAt" TIMESTAMP(3),
ADD COLUMN     "title" TEXT;

ALTER TABLE "public"."user_preferences" ADD COLUMN     "showChannelAgentThreads" BOOLEAN NOT NULL DEFAULT false;
