# CI waste rules 1–3 (owner, 2026-12-19)

Every OM session and cloud brief follows these. GitHub Actions minutes and queue slots are shared by all six AINSEP repos.

1. **Drop replaced runs.** Every workflow uses
   `concurrency: {group: ${{ github.workflow }}-${{ github.head_ref || github.ref_name }}, cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}}`.
   A newer push cancels the older run on the same branch. Runs on main are never cancelled.
2. **No CI on draft PRs.** Jobs skip while `github.event.pull_request.draft == true`. `ready_for_review` is among the pull_request types, so CI runs as soon as the PR is marked ready.
   Cloud jobs open a **draft** PR, push each unit of work, and run `gh pr ready` when finished.
3. **Don't run the same checks twice.** Workflows trigger on `pull_request` and on `push` to main only, never on pushes to every branch. Heavy jobs (desktop build, e2e, nightly) run only on a ready PR or on main.

A new workflow must follow all three. `desktop-release` (tags) and `savant-task` (manual dispatch) are exempt because they never run on branch pushes.
