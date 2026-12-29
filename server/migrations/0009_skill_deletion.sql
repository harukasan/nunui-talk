-- When the skill was deleted, or null. A deleted skill keeps its versions, so
-- that its owner can restore it in the dashboard. Milliseconds since the epoch.
-- The Worker before this one does not read it, and takes a deleted skill as
-- one that is there.
ALTER TABLE skills ADD COLUMN deleted_at INTEGER;
