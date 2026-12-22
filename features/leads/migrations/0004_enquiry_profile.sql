-- A call or booking added by hand keeps the same profile as a manual lead; SQLite cannot alter a CHECK in place.
ALTER TABLE lead RENAME COLUMN manual_profile TO manual_profile_old;
ALTER TABLE lead ADD COLUMN manual_profile TEXT CHECK(manual_profile IS NULL OR (length(manual_profile)<=4096 AND source_kind<>'form' AND erased=0));
UPDATE lead SET manual_profile=manual_profile_old;
ALTER TABLE lead DROP COLUMN manual_profile_old;
