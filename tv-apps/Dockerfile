# Tools to package the LG and Google TV apps. Only used by build.sh.
FROM node:20-bullseye-slim
# Debian 11 is the last one that packages dalvik-exchange and the Android SDK 23.
RUN sed -i '/security/d' /etc/apt/sources.list && apt-get update -qq \
  && mkdir -p /usr/share/man/man1 \
  && apt-get install -y -qq --no-install-recommends aapt apksigner zipalign dalvik-exchange libandroid-23-java openjdk-11-jdk-headless zip \
  && npm install -g @webos-tools/cli
COPY package.sh /package.sh
CMD ["sh", "/package.sh"]
