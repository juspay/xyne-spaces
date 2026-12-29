-- Each org has its own card per widget: the key names the org.
DROP INDEX IF EXISTS "agent_widget_bindings_kind_screenId_key";
CREATE UNIQUE INDEX "agent_widget_bindings_orgId_kind_screenId_key" ON "agent_widget_bindings"("orgId", "kind", "screenId");
