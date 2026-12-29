# Workspace navigation review

| Surface | Current route and behavior | Evidence |
| --- | --- | --- |
| Media | Create → Media opens Library. Trash is a sibling tab. The active tab is stored in the URL, so a shared link restores the tab. | The shell interaction suite switches both tabs and checks the selected tab, panel label and URL. |
| Leads | Activity → Leads is the default Activity tab. Alerts and job history are sibling tabs. The Inbox has separate actions for social comments and messages. | The shell mounts the lead list under the first Activity tab. |
| Scheduled posts | Create → Calendar shows entries from the calendar plugin. Drafts and reviews lists image review entries. The publishing scheduler can list, move and cancel scheduled posts through its existing tools. | The publishing scenario exercises the scheduler with a future fixture post. The Calendar page reads calendar plugin events. |

A scheduled text post has no dedicated workspace list today. Calendar is the natural home for a read-only projection of the scheduler’s records. That projection belongs in the calendar plugin and needs an explicit mapping from scheduler state to calendar entries before the workspace can expose it. The scheduler should remain the source of truth for post status and timing.
