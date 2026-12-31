# DeepSeek StoryBuddy

Interactive fiction assistant for Obsidian (Windows, iPhone, iPad).

## Install (no build needed)
1. Copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/deepseek-storybuddy/`.
2. Restart Obsidian, turn on community plugins, and enable **DeepSeek StoryBuddy**.
3. In the plugin settings, paste your DeepSeek API key.

On iPhone/iPad it is easiest to copy the folder on a computer and let your vault sync carry it over
(with Obsidian Sync, turn on community plugin syncing). To sync stories, also enable syncing of "all other file types",
because stories are `.json` files in `StoryBuddy_Data/`.

## Build from source
    npm install
    npm run build

## Publish to your own Git repository
Create an empty repository on your Git host, then run inside this folder:

    git init && git add . && git commit -m "StoryBuddy 1.0.0"
    git branch -M main
    git remote add origin <your repository URL>
    git push -u origin main

## Models
`deepseek-chat` and `deepseek-reasoner` were scheduled for retirement on 2026-07-24. This plugin uses
`deepseek-flash` or `deepseek-v4-pro`, with a "Deep thinking" switch in place of the reasoner model.

## Behaviour notes
- Desktop streams replies; mobile waits for the full reply and then types it out.
- On mobile, Stop discards a reply that has not arrived yet, but DeepSeek may still bill it.
- The API key and sync token are stored unencrypted in the plugin's `data.json`. Do not commit that file.
- Editor menu actions put a prompt in the input box; press Send when ready.
- The welcome-screen language cards and the header toggle show Chinese characters in English mode by design.

## Server interface
- Push: `POST <webhook URL>`, body is one `StorySession` (see `src/storage/schema.ts`), optional `Authorization: Bearer <token>`.
- Pull: `GET <pull URL>` returns a session, an array of sessions, or `{ "sessions": [...] }`.
  The token is sent only if the pull URL has the same origin as the webhook URL.
  Messages merge by `id`; attached note paths are never taken from the server.
- A future Safari web app must allow its own CORS and authentication; `requestUrl` in Obsidian does not need CORS.
- URI: `obsidian://storybuddy-export?format=md|json|payload&target=clipboard|file&id=<session id>`
