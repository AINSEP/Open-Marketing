-- Settled keys and latest charge remain addressable for replay/corrections. The journal is the immutable audit trail.
CREATE TABLE safety_paid_sending_settled (
    scope_key TEXT NOT NULL REFERENCES safety_state(scope_key),
    reservation_id TEXT NOT NULL,
    dispatch_day TEXT NOT NULL,
    actual BIGINT NOT NULL CHECK (actual >= 0),
    observation_id TEXT NOT NULL,
    PRIMARY KEY (scope_key, reservation_id)
);
CREATE INDEX safety_paid_sending_dispatch_day ON safety_paid_sending_settled(scope_key, dispatch_day);
CREATE UNIQUE INDEX safety_paid_sending_observation ON safety_journal(
    scope_key, json_extract(payload, '$.evidence.settlement.observationId')
) WHERE kind = 'paid_sending_settle';

INSERT INTO safety_paid_sending_settled (scope_key, reservation_id, dispatch_day, actual, observation_id)
SELECT scope_key, json_extract(r.value, '$.reservation.reservationId'), json_extract(r.value, '$.reservation.dispatchDay'),
    json_extract(r.value, '$.actual.minorUnits'), json_extract(r.value, '$.latestObservation')
FROM safety_state, json_each(payload, '$.reservations') AS r
WHERE json_array_length(scope_key) = 3 AND json_extract(scope_key, '$[0]') = 'paid-sending' AND json_type(r.value, '$.actual') = 'object';

UPDATE safety_state SET payload = json_remove(json_set(payload, '$.reservations', json((
    SELECT json_group_array(json(r.value)) FROM json_each(payload, '$.reservations') AS r
    WHERE json_type(r.value, '$.actual') = 'null'
))), '$.observations')
WHERE json_array_length(scope_key) = 3 AND json_extract(scope_key, '$[0]') = 'paid-sending';
