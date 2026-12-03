### v1.7.0 (10700) - 2026-12-03
`ACC: dev-2025-06-06`

WebUI 🎛️ ->
- Added `Temperature Thresholds` section to control charging as per battery temps.
- Added `Backup & Restore` section to export and import custom configs.
- Added indicators for 🟢 `resume_temp`, 🟡 `max_temp` (pause), and 🔴 `shutdown_temp` in module description.
- Added a PID badge in `Daemon` to show the PID of the `accd` process.
- Added a `Process Info Modal` that shows details of the `accd` process. It opens on clicking the PID badge.
- Added per-section reset buttons that restore only that section's defaults.
- Added Ukrainian translations.
- Added French translations.
- `Idle Apps` list now uses the new `pm` package API (`kernelsu` v3.3.0), with a fallback to the older API on root managers that don't support it yet.
- Renamed `Charging Thresholds` to `Capacity Thresholds` to remove ambiguity.
- Fixed the `Manual Override` description to accurately explain that manual switches are locked and when ACC falls back to automatic detection.
- Fixed switch names in the `Working Switches` dropdown breaking mid-word.
- Fixed `Apply Manual` staying enabled after the switch was already applied, and a switch typed with a trailing -- and no space not being locked.
- Fixed layout issues with long translations: toolbars, selectors and toggles no longer overflow their cards, and section header icons no longer shrink when a title wraps.
- Fixed a brief dark flash when opening the `Logs` viewer.
- Fixed `Logs` export sometimes failing due to low `exec` timeout.
- Fixed daemon process detection and cgroup assignment to target only the main daemon process, reducing the time required to start or restart the daemon via the Action button/WebUI.
- Fixed delayed UI updates during daemon start/stop operations.
- Fixed premature daemon status badge color flashing on daemon status change.
- Fixed premature `Daemon` buttons re-enabling on daemon status change.
- Fixed unwanted long-press highlighting of `Idle Apps Modal` items in *WebUI X: Portable (WXP)* while preserving selected item styling.
- Reduced module zip size by 31% through the exclusion of unused README files.
- Updated npm dependencies.

