FROM node:20-alpine

RUN apk add --no-cache ffmpeg curl python3 py3-beautifulsoup4

WORKDIR /app
COPY webplayer/server.js webplayer/shared-state.js webplayer/peer-checks.js webplayer/video-probe.js ./
COPY tiroalpalo_scraper.py ./
COPY webplayer/public/ public/

RUN npm init -y && npm install express

EXPOSE 8890
CMD ["node", "server.js"]
