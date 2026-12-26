<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/469159cd-24ef-4d44-b781-398cecf00112

## Run Locally

**Prerequisites:** Node.js **24 LTS** (recommended). Vite 8 requires Node.js `^20.19.0 || >=22.12.0`; Node.js 18 is not supported.

1. Install Node.js 24 LTS from https://nodejs.org/en/download/ (Windows x64 users should choose the Windows Installer).
2. Close and reopen PowerShell, then verify:
   `node --version`
   The version should start with `v24.`.
3. Install dependencies:
   `npm install`
4. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key.
5. Run the app:
   `npm run dev`

The project includes a Node version check. It stops install, dev, test, lint, or build commands with a clear message when the active Node version is too old.

## Aircraft crash test mode

Press **4** while playing to switch the simulation camera and controls to the aircraft test rig. Press **4** again to return to the earthmoving vehicles.

| Control | Aircraft action |
| --- | --- |
| W / S | Pitch up / down |
| A / D | Roll left / right |
| Q / E | Rudder left / right |
| C / Z | Increase / decrease throttle |
| Mouse drag / wheel | Orbit camera / adjust follow distance |
| 4 | Enter / leave aircraft test mode |

The current test aircraft is a single-engine light aircraft. Its flight model applies thrust, aerodynamic lift, drag and gravity. Wing geometry flexes under load, with a green-to-yellow-to-orange-to-red vertex-colour stress ramp. Structural overload can detach a wing; impact damage can separate the tail, nose and fuselage. Detached sections retain the aircraft's translational and rotational velocity, then tumble, bounce and settle against the live terrain.

Crash craters are edits to the existing TerrainCore: soil is excavated from the impact bowl and redistributed as ejecta around the rim. They are not crater decals or replacement meshes. The terrain edit is batched so one crash does not trigger a renderer/collider notification for every individual soil column.

This is an early integrated test rig, not a finished flight simulator. The flight model and debris contacts are purpose-built approximations; full aerodynamic surfaces, deformable fuselage structure, debris-to-debris collision and validated aircraft handling remain future work.