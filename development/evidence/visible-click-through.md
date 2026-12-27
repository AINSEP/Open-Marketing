# Visible click-through

The light and dark route sweeps and the enabled-control case passed in headed Chromium 156 on Linux. Each ran in a new local workspace with a fresh browser profile. Both route sweeps returned empty visual finding lists. The enabled-control run recorded zero external contacts and zero assistant runs.

| Surface | Reproduction steps | Observed |
| --- | --- | --- |
| Media | Click Media, then Trash, then Library. | Trash became selected and hid Upload media. Library made Upload media visible again. |
| Leads | Click Activity. | Leads opened as the selected tab. |
| Setup | In Activity, click Alerts, then Launch setup twice. | The queue was visible. The first click displayed the empty account message, and the second hid it. |
| Browser | Open Browser, wait for Open tabs, then click Stop all browser actions. | The status changed to Stopped and the Resume browser actions control appeared. |
| First-use routes | Run the light sweep at 1440 × 900 and the dark sweep at 1024 × 768. | Both sweeps passed their route, contrast and action checks. The dark sweep also checked focus return after closing the keys and chat settings dialogs. |

## Reproduction ledger

No enabled-control failure was reproduced in these runs. The initial sweeps stopped before opening a route because the fixture server build was still in progress. After the build and plugin preparation completed, both sweeps passed. The scheduled-text-post home remains a documented navigation gap. Connected accounts, live model actions and a native desktop installer require separate evidence.

From the built repository on a machine with a display, run:

```sh
for scenario in 36 37 98-controls; do
  node development/e2e/run.mjs --scenario "$scenario" --surface web --headed || exit
done
```
