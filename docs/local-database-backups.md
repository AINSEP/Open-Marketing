# Local database backups

In **Settings → Database backups**, choose whether to take a daily copy and how many daily copies to keep. The default is three. The server checks for a new UTC day at startup and hourly while running. The settings panel shows the latest backup date and any skip due to insufficient space. Turning backups off stops new copies and leaves existing recovery points in place.

Verified copies are in the `database-backups` folder inside the active local data directory. Each filename ends in its UTC backup date. A copy contains the SQLite database, including committed writes in its write-ahead log at the time of the snapshot. Keep external media and the credentials needed to read restored records separately.

## Restore on the same machine

1. Quit the app and stop its local server. Keep both stopped throughout the restore.
2. In the local data directory, move the current `om.sqlite` and its `-wal`, `-shm`, and `-journal` sidecars if present into a separate recovery folder. Keep them together.
3. Copy the chosen `backup-YYYY-MM-DD.sqlite` from `database-backups` into the data directory. Name the copy `om.sqlite`.
4. Leave the existing credential files in place. Restart the app and check that the records you need are present.

The restored database reflects the chosen backup date. If the restore fails, stop the app and server again and put the original database and its matching sidecars back together.
