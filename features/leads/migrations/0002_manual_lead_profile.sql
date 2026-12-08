-- Lead profile data is mutable projection only and is cleared during subject erasure.
ALTER TABLE lead ADD COLUMN manual_profile TEXT CHECK(manual_profile IS NULL OR (length(manual_profile)<=4096 AND source_kind='manual' AND erased=0));
