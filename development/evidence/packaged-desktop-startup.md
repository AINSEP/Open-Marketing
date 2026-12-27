# Packaged desktop startup

Run on a supported desktop host with its release build installed and the desktop display in use. From the repository root, run `node development/e2e/packaged-startup.mjs "$DESKTOP_EXECUTABLE"`, where the variable contains the absolute path to the executable inside the installed bundle. Run from a shell with the expected Node and workspace dependencies available.

Each measurement starts a new process with a fresh home and Chromium profile. The probe uses the package's bundled server, disables updater polling for the probe, and checks the keys form, Browser tab inventory and runtime picker in three separate launches. It records milliseconds from launch and from the connected workspace marker for each control. These are fresh-profile measurements with ordinary operating system caching. Repeat the complete run to characterize variation across launches.

The release packager supports macOS and Windows. A native package and supported host are still required for timing evidence. No native timing values were collected in the Linux validation environment.
