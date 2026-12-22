#!/bin/sh
# Runs inside the container: /src is this directory (read only), /out the result
# and /key the signing key, kept apart because /out is served on the network.
set -e
work=$(mktemp -d)
cd "$work"

# LG webOS
mkdir webos
cp /src/webos/* /src/launcher/index.html /out/servers.js webos/
ares-package --no-minify webos -o ipk
cp ipk/*.ipk /out/acestream-tv-lg.ipk

# Google TV
sdk=/usr/lib/android-sdk/platforms/android-23/android.jar
mkdir -p assets classes
cp /src/launcher/index.html /out/servers.js assets/
javac -nowarn -source 8 -target 8 -bootclasspath "$sdk" -d classes $(find /src/android/src -name '*.java')
dalvik-exchange --dex --min-sdk-version=23 --output=classes.dex classes
aapt package -f -M /src/android/AndroidManifest.xml -S /src/android/res -A assets -I "$sdk" -F app.apk
zip -q app.apk classes.dex
zipalign -f 4 app.apk aligned.apk
# Updates only install over the app if they are signed with the same key.
[ -f /key/signing.keystore ] || keytool -genkeypair -keystore /key/signing.keystore -storepass raspberryace \
  -alias tv -keyalg RSA -keysize 2048 -validity 20000 -dname "CN=RaspberryAce"
apksigner sign --ks /key/signing.keystore --ks-pass pass:raspberryace --out /out/acestream-tv.apk aligned.apk
rm -f /out/*.idsig
