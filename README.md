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
