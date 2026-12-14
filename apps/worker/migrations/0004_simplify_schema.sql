-- Simplify schema: drop legacy export-profile delete/validation triggers and source_import_runs audit table.
DROP TRIGGER IF EXISTS restrict_exported_rule_delete;
DROP TRIGGER IF EXISTS restrict_exported_remote_set_delete;
DROP TRIGGER IF EXISTS validate_profile_rules_on_insert;
DROP TRIGGER IF EXISTS validate_profile_rules_on_update;

DROP TABLE IF EXISTS source_import_runs;
