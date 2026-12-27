# Test quality follow-up

The existing unit and plugin workflows retain per-file and per-case Vitest JSON with their coverage artifacts. Vitest outcomes describe cases reported by the runner. A failed leaf can include a hook failure, so its status alone cannot establish that the test body ran.

## Audit reconciliation

| Finding | Current coverage |
| --- | --- |
| Final authority expiry | Stored SQL confirmations now run against SQL reservations with an injected clock at the two expiry boundaries. |
| Erasure during dispatch | An integration test holds delivery at the dispatch barrier, checks that erasure cannot commit there, then checks suppression, cancellation and a fresh claim. |
| Invalid credential row | The invalid-status case restores the owner to the valid scope before asserting rejection. |
| Reservation conservation | The property test computes the amount from the original request keyed by operation ID, checks each returned amount, and rejects unknown or repeated identities. |
| Restatement lineage | The decoder test checks the actual input and the decoded lineage. Persistence remains covered by the repository contract. |
| Gateway call count | The admission test counts calls on the injected gateway and checks the typed denial. |
| Cleanup | The sampled reservation and confirmation fixtures now close in cleanup, and concurrent work is released before cleanup waits on it. |

## Policy mutation pilot

Node 24.2.0, Vitest 4.1.12 and StrykerJS 10.2.0 ran on a single mutation worker. The 67 baseline cases in the dispatch suite passed. The suite reaches the instrumented policy dispatch source through the feature entry point. The selected mutation target is that source file alone. Ordinary unit coverage uses the existing scope.

| Generated | Killed | Survived | No coverage | Timed out | Compile errors | Runtime errors |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 90 | 87 | 0 | 0 | 0 | 0 | 3 |

All three runtime errors occurred while initializing the action schema. One mutant changed its discriminator key, and two emptied a discriminated variant. They are recorded separately from assertion kills. The workflow retains the baseline case report, raw mutation report and mutation log when it runs on main or an eligible ready pull request. Additional mutation targets in authority and jobs remain outside this pilot.
