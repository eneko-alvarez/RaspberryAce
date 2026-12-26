# The TV page is converted for the old browser of LG televisions.
FROM node:20-alpine AS tv
WORKDIR /build
RUN npm init -y && npm install esbuild@0.28 acorn@8
COPY webplayer/public/ public/
COPY webplayer/tv/ tv/
RUN node tv/build.js

FROM node:20-alpine

RUN apk add --no-cache ffmpeg curl python3 py3-beautifulsoup4

WORKDIR /app
COPY webplayer/server.js webplayer/shared-state.js webplayer/playlist.js webplayer/channel-guide.js webplayer/source-health.js webplayer/hls-stream.js webplayer/tuner.js webplayer/signal-scan.js webplayer/vod-library.js webplayer/vod-sources.js ./
COPY tiroalpalo_scraper.py ./
COPY webplayer/public/ public/
COPY --from=tv /build/public/tv/app.js public/tv/app.js

RUN npm init -y && npm install express hls.js@1

EXPOSE 8890
CMD ["node", "server.js"]
