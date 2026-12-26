// Fixed exit status shared by the plain server and its desktop launcher.
export const newerDatabaseExitCode = 78;
export const newerDatabaseMessage = 'Your data was written by a newer version of the app. Update the app to open it. '
    + 'To restore a daily backup instead, quit the app and stop its server. In the local data folder, move om.sqlite and any matching '
    + '-wal, -shm and -journal files together into a recovery folder. Copy a compatible daily backup from database-backups into the local '
    + 'data folder as om.sqlite, then restart the app.';
