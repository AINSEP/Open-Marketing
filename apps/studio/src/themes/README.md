# Open Marketing theme packs

In **Appearance**, choose **Install theme pack** and select a UTF-8 JSON file. Installation adds a theme choice on this device. Select it to use it. Removing the active pack restores your previous built-in theme.

A pack is a JSON object with these fields:

| Field | Format |
| --- | --- |
| `id` | Stable, unique slug using lowercase letters, digits and single hyphens. Maximum 64 characters. |
| `name`, `version`, `author` | Nonempty display strings, up to 80 characters each. |
| `schemes` | An object with `light` and `dark`. Each contains the complete color palette listed below. |
| `fonts` | Optional `body` and `heading` font stacks, plus optional `mono`. Defaults to system fonts. |
| `radius` | Optional `0` or a nonnegative length in `px`, `rem` or `em`. |
| `density` | Optional number from 0.5 to 2. |
| `css` | Optional semicolon-separated CSS custom property declarations scoped to the active pack, up to 4,096 characters. |

Both palettes require `primary`, `primaryInk`, `bg`, `surface`, `text`, `muted`, `border`, `danger`, `success` and `warning`. Use concrete CSS colors such as `#334455`. Check that text, muted text and links achieve 4.5:1 contrast on their backgrounds and that `primaryInk` achieves 4.5:1 on `primary`.

For example, `"css": "--jini-radius-sm: 9px; --jini-space-panel: 24px;"` sets two tokens. Use a lowercase custom property name and literal values made of letters, digits, spaces and these characters: `- _ # . , % + /`. The pack rejects selectors, ordinary properties, at-rules, functions, duplicate declarations and external stylesheets.

Studio accepts up to eight packs and files up to 16 KiB. To replace a pack with the same ID, remove the old one and install the new file. Chat uses `om_appearance_theme_pack` with `{"action":"install","json":"<file contents>"}` or `{"action":"remove","id":"<pack-id>"}` through an active Studio session. Each chat change needs the owner's approval.
