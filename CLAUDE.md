# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`iobroker.philips-tv` is an ioBroker adapter that controls Philips TVs over their local HTTP API
("JointSpace", port 1925, API v1/v5/v6, no auth) or the Android TV variant of it (port 1926, HTTPS,
digest auth with credentials created by a pairing process, API v6 only). It polls power, volume, mute,
Ambilight and Ambilight+Hue and offers states to send remote-control keys, launch apps and TV channels
and switch the HDMI source.

TypeScript (CommonJS output). Sources live in `src/`, the published/runnable code is the compiled
`build/` (`package.json` `main` is `build/main.js`). `build/` is gitignored — always run the build
before starting the adapter or the integration tests.

## Commands

```bash
npm run build                             # tsc -p tsconfig.build.json  -> build/
npm run watch                             # same in watch mode
npm run check                             # type check only (tsconfig.json, noEmit)
npm run lint                              # eslint (@iobroker/eslint-config, flat config)
npx eslint -c eslint.config.mjs --fix src # autofix + prettier formatting

npm run test:package                      # validates package.json / io-package.json / admin JSON (fast)
npm run test:integration                  # starts a real js-controller + adapter instance
npm run release                           # @alcalzone/release-script (plugins: iobroker, license, manual-review)
```

There is deliberately **no `prepare` script** — `npm ci`/`npm install` does not build. Because `build/`
is neither committed nor built on install, `common.nogit` is `true` in `io-package.json`: the adapter
can only be installed from npm, not from GitHub. CI builds via `build: true` in the testing actions.
The integration test requires that **no** js-controller is running on the machine.

## Architecture

| Path | Content |
| --- | --- |
| `src/main.ts` | the whole adapter: one `PhilipsTvAndroid extends utils.Adapter` class |
| `src/lib/types.ts` | shapes of the API responses that `philips-tv-api` returns untyped (apps, channels) |
| `src/lib/adapter-config.d.ts` | augments `ioBroker.AdapterConfig` |
| `admin/jsonConfig.json` | the configuration dialog, translations in `admin/i18n/<lang>.json` (keys = English text) |

`src/lib/adapter-config.d.ts` is hand-maintained and must be kept in sync with `native` in
`io-package.json` **and** with `admin/jsonConfig.json`.

### Transport: `philips-tv-api`

All HTTP communication is in the dependency `philips-tv-api` (foxriver76/philipsandroidtv), installed
from a **GitHub tarball** pinned to a commit, it is not on npm. It still uses the deprecated `request`
module, because the Android API needs HTTP digest auth (`sendImmediately: false`), which axios does
not provide. Errors from it are either `Error`s with a `code` (`ECONNREFUSED`, `ETIMEDOUT`, …) or the
raw `request` response object for non-200 answers — `errorToText()` stringifies the latter.

### Flow

- `onReady`: v1/v5 are forced to `apiType = 'Jointspace'`. Without `apiUser`/`apiPass` and with the
  Android API the adapter only warns and does nothing (waits for pairing). Otherwise it starts the poll
  loop (`this.setTimeout`, re-armed at the end of every `pollAPI()`).
- `pollAPI`: volume, mute, power → states; `info.connection` follows success. Connection errors are
  logged at debug level ("TV seems to be turned off"), everything else as error. On the **first
  successful** poll the optional features are probed and their states are created on demand:
  `settings.launchApp`/`hdmiInputGoogleAssistant` (apps), `settings.launchTvChannel` (channels),
  `settings.hdmiInput` (setSource), `settings.ambilightPlusHueActive`, `settings.ambilightActive` +
  `settings.currentAmbilightConfiguration`; the instance object (`philips-tv.<i>`) becomes a `device`
  with the TV's `/system` info as `native`.
- `onStateChange`: `keys.<name>` sends the key with the first letter upper-cased (`keys.cursorUp` →
  `CursorUp`). `settings.power = true` with a MAC uses Wake-on-LAN (`tv.turnOn()`).

### Pairing (`onMessage`)

The config dialog sends `pairing` (`{ data: ip }`) and `submitPin` (`{ data: pin }`). `pairing` creates
a fresh `PhilipsTV` for that IP and stores the timestamp from the TV. `submitPin` writes `apiUser`/
`apiPass` directly into the instance object (`system.adapter.philips-tv.<i>`), which restarts the
adapter — the dialog therefore asks the user to reload the page afterwards. Message names and payload
shape must not change.

## Conventions

- Object ids, roles and `native` keys are used by existing installations — don't rename them.
- Timers only via `this.setTimeout`/`this.clearTimeout`.
- Changelog: add entries under `### **WORK IN PROGRESS**` in `README.md`; the release script moves
  them to `io-package.json` `common.news`.
