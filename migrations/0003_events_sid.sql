-- Visitor session id for platform events (Studio's data view reads it);
-- the table predates the column, so it arrives as an ALTER.
ALTER TABLE shipsite_events ADD COLUMN sid TEXT;
