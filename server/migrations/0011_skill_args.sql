-- What the version can be given when it is run, as JSON:
-- [{"name", "type", "description"}] (server/src/models/skills/args.ts), or null when
-- it takes nothing, as every version from before this. The Worker before this
-- one does not write it.
ALTER TABLE skill_versions ADD COLUMN args TEXT;
