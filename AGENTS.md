# Repository Guidelines

## Project Structure & Module Organization

This repository defines a RaspberryAce/AceStream Docker Compose stack. Treat the current behavior as a stable functional base: avoid broad rewrites unless the user explicitly asks for them or they are required for a focused fix.

- `docker-compose.yml`: orchestrates all services on the `aceproxy-net` network.
- `httproxy/`: HTTPAceProxy submodule used as the proxy service on port `8888`. Treat it as an external component unless the change is specifically for that codebase.
- `webplayer/peer-checks.js`: manual subgroup peer checks through the existing proxy; no separate checker service.
- `webplayer/`: Node/Express service in `webplayer/server.js`; exposes the UI and starts ffmpeg HLS streams on port `8890`.
- Static web assets live under `webplayer/public/` and `httproxy/http/`.

## Architecture Notes

- `aceserve` uses `wafy80/acestream:latest` and exposes:
  - `6878`: HTTP AceStream
  - `62062`: AceStream API
  - `8621`: AceStream P2P
- `webplayer` consumes `/aio` directly from `httproxy`.
- Availability checks run manually per subgroup: `webplayer/video-probe.js` reads
  the proxy stream and decodes a short video sample with FFmpeg. Passive engine
  measurements come from `/statplugin?action=stream_status`. Only one job and one
  probe run at a time (30 seconds per channel); results are cached for two minutes.

## Build, Test, and Development Commands

- `make up`: build/start the complete Docker Compose stack in detached mode.
- `make down`: stop and remove the stack containers.
- `make restart`: restart all running services.
- `make status`: show Compose service status.
- `make logs`: follow logs for all services.
- `make logs-engine`: follow AceStream engine logs.
- `make logs-proxy`: follow HTTPAceProxy logs.
- `make update-channels`: refresh channels/proxy.
- `make update`: pull images and recreate the stack.
- `docker compose build webplayer`: rebuild only local helper services after code changes.

Note: if the `Makefile` log targets fail with modern Docker Compose because they use container names, prefer service names: `aceserve` and `httproxy`.

## Coding Style & Naming Conventions

Python helper scripts use 4-space indentation and clear function names.

Node code uses CommonJS (`require`), semicolons, `const`/`let`, and Express route handlers as shown in `webplayer/server.js`. Keep service constants near the top.

## Testing Guidelines

There is no formal test suite in the current repository. For configuration changes, validate with:

```sh
docker compose config
docker compose up -d --build
docker compose ps
```

For `webplayer` changes:

```sh
node --check webplayer/server.js
docker compose up -d --build webplayer
```

Then check `http://localhost:8890/api/channels` and `http://localhost:8890/`.

## Commit & Pull Request Guidelines

Recent commits use short, direct summaries, but no strict convention is enforced. Prefer concise present-tense messages that identify the affected service, for example `webplayer: add subgroup peer checks`.

Pull requests should include a short description, services changed, validation commands run, and any required configuration changes. Include screenshots for visible `webplayer` or proxy UI changes. Note any `httproxy` submodule updates explicitly.

## Security & Configuration Tips

- Do not commit local secrets, private playlist URLs, or host-specific credentials.
- Keep runtime settings in `docker-compose.yml` environment entries or service-specific `.env` files when introduced.
- Be careful when changing published ports, service names, environment variables, healthchecks, or plugin lists because they affect the whole stack.
- Preserve Raspberry/local LAN compatibility: avoid heavy dependencies or new external services.
- If M3U parsing, endpoints, or JSON formats change, review impact in `webplayer` and IPTV clients.
- Before editing, review `git status --short` so user work is not overwritten.
