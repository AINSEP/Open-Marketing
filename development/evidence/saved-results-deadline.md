# Saved-results deadline

The regression holds external discovery open and checks that loading saved results returns before discovery settles. The request has a 3-second abort deadline, discovery has an 8-second deadline, and the case has a 45-second outer limit for server boot and cleanup.

The latest 30 main test workflow runs reported success at the time of review. Case-level artifacts and logs were inaccessible from the review environment, so workflow success is the historical signal. Full server CI runs now expose the named case outcome directly in their summaries and fail the monitoring step if its result is missing, duplicated or anything other than passed.
