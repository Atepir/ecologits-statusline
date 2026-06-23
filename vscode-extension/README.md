# EcoLogits Status Bar (VSCode)

Shows the [EcoLogits](https://ecologits.ai) environmental-impact bar of your
**active Claude Code session** directly in VSCode's native status bar:

```
🍃 🔥 173 gCO₂eq | 💧 1.64 L | ⚡️ 361 Wh
```

## Why this extension exists

The Claude Code VSCode extension does **not** render Claude Code's custom
`statusLine` in its panel — the status line is a terminal/TUI feature, so the
`${ECOLOGITS_LINE}` snippet you paste into `statusline.sh` is invisible inside
VSCode. This companion extension reproduces the same data path the status line
uses and renders the result in VSCode's own status bar instead.

It does **not** replace `ecologits-bar.sh` — it drives it. Install the bar first
(see the [repo README](../README.md)), then this extension reads your active
session's transcript, feeds the same JSON to `~/.claude/ecologits-bar.sh`, and
displays its output.

## How it works

1. Finds the workspace folder owning the active editor.
2. Locates that workspace's active Claude Code transcript under
   `~/.claude/projects/<encoded-path>/*.jsonl` (newest by mtime; falls back to
   matching the transcript's recorded `cwd`).
3. Synthesises the same JSON Claude Code hands a status line
   (`session_id`, `transcript_path`, `model.id`, `workspace.current_dir`) and
   pipes it to `ecologits-bar.sh`.
4. Strips ANSI colours and renders the line as a status-bar item (click to
   refresh; re-runs every 15 s and on window focus).

All estimation, caching and the (token-growth-only) API calls stay inside
`ecologits-bar.sh` — this extension never calls the EcoLogits API itself.

## Requirements

- `ecologits-bar.sh` installed at `~/.claude/ecologits-bar.sh`
  (`./install.sh` from the repo root), plus its deps: `bash`, `jq`, `curl`.
- Claude Code used in this workspace (so a transcript exists).

## Install

```bash
cd vscode-extension
npm run package          # produces ecologits-statusbar-<version>.vsix
code --install-extension ecologits-statusbar-*.vsix
```

Then reload VSCode (**Developer: Reload Window**).

## Settings

| Setting                            | Default                    | Description                                            |
| ---------------------------------- | -------------------------- | ------------------------------------------------------ |
| `ecologits.barScriptPath`          | `~/.claude/ecologits-bar.sh` | Path to the impact-bar script (`~` expanded).        |
| `ecologits.refreshIntervalSeconds` | `15`                       | How often to re-run the bar.                           |
| `ecologits.alignment`              | `right`                    | Which side of the status bar to use.                   |
| `ecologits.priority`               | `100`                      | Status-bar ordering priority.                          |

Configure what the bar shows (metrics, model, zone) in
`~/.claude/ecologits.config.sh` as usual — this extension inherits it.

## License

MIT — see [LICENSE](LICENSE).
