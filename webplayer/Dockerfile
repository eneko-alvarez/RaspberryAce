FROM node:20-alpine

RUN apk add --no-cache ffmpeg curl python3 py3-beautifulsoup4

WORKDIR /app
COPY webplayer/server.js webplayer/shared-state.js webplayer/playlist.js webplayer/channel-guide.js webplayer/source-health.js webplayer/hls-stream.js webplayer/tuner.js webplayer/signal-scan.js ./
COPY tiroalpalo_scraper.py ./
COPY webplayer/public/ public/

RUN npm init -y && npm install express hls.js@1

EXPOSE 8890
CMD ["node", "server.js"]
