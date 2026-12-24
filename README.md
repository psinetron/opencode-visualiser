# 👾 psinetron-opencode-visualizer

[![MIT License](https://img.shields.io/github/license/psinetron/opencode-visualiser)](https://github.com/psinetron/opencode-visualiser/blob/main/LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/psinetron/opencode-visualiser.svg)](https://github.com/psinetron/opencode-visualiser/stargazers)
[![NPM Version](https://img.shields.io/npm/v/psinetron-opencode-visualizer.svg)](https://www.npmjs.com/package/psinetron-opencode-visualizer)

**Turning raw OpenCode terminal logs into cozy 2D pixel office chaos.** Watch your agents work, idle, and celebrate success in a bustling virtual office.

---

## 🔥 Witness the Chaos

<img src="images/cover.png" width="100%" alt="OpenCode Visualizer" />

---

## ✨ Features

- **Real-time Visualization:** Watch your OpenCode agents move around their office as they execute tools, search files, and write code.
- **Cozy Pixel Art Aesthetic:** A calming, gamified view of complex AI orchestration.
- **Multi-Agent Support:** Visualizes multiple agents (Explore, Scout, etc.) simultaneously in the same shared office space.
- **Customization (Skins):** Each agent has a custom skin saved in `.opencode/viz-skin.json`.
- **Unique Agent Animations:** Each of the 5 characters has its own set of unique idle, walk, work, and reaction animations.
- **Zero Friction Launch:** No dependencies to install — runs on the Bun runtime bundled with OpenCode. Launches a cross-platform, isolated Chrome "app" window using native OS calls. No heavy Electron needed.

---

## 🚀 Installation

Version 1.1.0 and later support OpenCode 1.x (1.16+) and 2.x. Earlier releases of the visualizer only support OpenCode 1.x. OpenCode bundles the runtime needed to run the plugin.

### OpenCode 2.x

```sh
opencode plugin add psinetron-opencode-visualizer
```

This adds the package to your global configuration. To configure one project manually, add the following to its `opencode.json`.

```json
{
  "plugins": ["psinetron-opencode-visualizer"]
}
```

### OpenCode 1.x

```sh
opencode plugin psinetron-opencode-visualizer
```

Add `--global` to install across projects. For manual configuration, use the singular key in `opencode.json`.

```json
{
  "plugin": ["psinetron-opencode-visualizer"]
}
```

For the optional `/visualizer` command on 1.x, also enable the package in the `plugin` array of `tui.json`.

### After installation

Restart OpenCode. The visualizer opens a browser window automatically. Type `/visualizer` to see the current URL. The command reports when no server is running.

### Port selection (1.2.0 and later)

The plugin looks for an existing visualizer on `127.0.0.1` before starting one. By default it checks ports `5173` through `5192`. If another app uses port `5173`, the visualizer tries the next available port. An existing visualizer takes priority even when an earlier port becomes free.

To change the starting port, set `OPENCODE_VISUALIZER_PORT` to an integer from `1` to `65535` before launching OpenCode. The search covers up to 20 consecutive ports and stops at 65535. Use the same setting in every OpenCode process that should share an office.

```sh
OPENCODE_VISUALIZER_PORT=6200 opencode
```

If the range is full, free a port or choose another range. The plugin retries up to five times with increasing delays. After that, restart OpenCode. Invalid port settings require correction and a restart. See `.opencode/ocv-debug.log` for details.

When upgrading from 1.1.0, restart all OpenCode processes. Older servers lack the discovery endpoint and may keep a separate office on port 5173.

Each plugin instance has a character. When the host exits, a surviving instance takes over and the office reconnects. See [SECURITY.md](https://github.com/psinetron/opencode-visualiser/blob/main/SECURITY.md) for the local data the plugin shares.

## 🔄 Updating

On OpenCode 2.x, check for updates and upgrade the configured package.

```sh
opencode plugin check
opencode plugin update psinetron-opencode-visualizer
```

On OpenCode 1.x, reinstall with `--force`. Include `--global` if you originally installed globally.

```sh
opencode plugin psinetron-opencode-visualizer --force
```

Restart OpenCode. If 2.x reports that the plugin must export an ID and a setup function, check for an older pinned version or a second local copy of the visualizer.

---

## 🎨 Customization (Skins)

The plugin automatically assigns a random pixel art skin to each agent and saves it to `.opencode/viz-skin.json` in your project folder. You can manually edit this file to change skins.

Available skins: `person1`, `person2`, `person3`, `person4`, `person5`.

---

## Support the project

If the plugin helps streamline your workflow, consider supporting the project. There are several ways you can help:

**1. Give it a Star**
The easiest way to support OpenCode Visualizer is to click the **Star** 🌟 button at the top of this repository. It helps more developers discover the tool and encourages further development.

**2. Direct Sponsorship**
Click the **Sponsor** button at the top of this repository (next to the Star button) to open the sponsorship dialog and choose how you'd like to support the development directly.

**3. OpenCode GO Subscription**
The visualizer runs inside [OpenCode](https://opencode.ai/go?ref=EZW07YHVTG). By subscribing to **OpenCode GO**, you unlock unlimited agent usage. Using [this referral link](https://opencode.ai/go?ref=EZW07YHVTG) gives you a $5 discount on your subscription and helps fund my work at the same time.

---

## 📜 License

MIT License. See LICENSE for more information. Built, not bought, by psinetron.

---

## 🧪 Development

The repository's `opencode.json` uses `"plugin": ["./"]`. OpenCode 1.x reads this key directly and 2.x accepts it for migration. The directory points to the package manifest, which declares separate server and TUI entrypoints.

To load a clone in another project, use one of these examples in that project's `opencode.json`. Replace the path with the absolute path to the clone. Keep helper files like `core.ts` outside automatic plugin discovery directories.

**OpenCode 2.x**

```json
{ "plugins": ["/path/to/opencode-visualiser"] }
```

**OpenCode 1.x**

```json
{ "plugin": ["/path/to/opencode-visualiser"] }
```

To test the TUI locally on 1.x, set `"plugin": ["/path/to/opencode-visualiser/tui.ts"]` in `tui.json`. Avoid enabling both the npm package and a local copy.

### Checks

Use Node.js 24 with npm and a local installation of Bun. The smoke test needs `tar`. Network tests reserve their own local port range.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run test:smoke
```

The smoke test packs the npm archive and loads both entrypoints from it. It checks simultaneous startup, port conflicts, two clients, a late frontend connection, host failover and cleanup. The unit tests cover both API adapters and the character state transitions.

See the [OpenCode migration guide](https://opencode.ai/docs/build/plugins/migrate-v1) for the plugin APIs and [CHANGELOG.md](https://github.com/psinetron/opencode-visualiser/blob/main/CHANGELOG.md) for release notes.
