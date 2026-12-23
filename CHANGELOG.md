# Changelog

## 1.1.0 (unreleased)

- Support the OpenCode 2.x server API while keeping the 1.x adapter. Execution events now drive busy, idle, interruption and error states on OpenCode 2.6.7. Thanks to [wesselOC](https://github.com/psinetron/opencode-visualiser/pull/8).
- Make `/visualizer` available in both generations of the terminal UI. Thanks to [boenkkk](https://github.com/psinetron/opencode-visualiser/pull/17).
- Document separate install and upgrade commands for each major version. Thanks to [antonvasilev52](https://github.com/psinetron/opencode-visualiser/pull/11).
- Keep the latest session state across reconnects and browser startup. Stop retries on unload and clean up partially initialized plugins.
- Test the published file layout, reconnection, command registration and agent transitions. Update development dependencies via [#18](https://github.com/psinetron/opencode-visualiser/pull/18) and [#20](https://github.com/psinetron/opencode-visualiser/pull/20).

The visualizer still requires local port 5173.
