#!/bin/sh
# Compila la app de Android. Deja el APK en site/public/dl/aedo.apk.
# Necesita JAVA_HOME (JDK 21) y ANDROID_HOME. Para firmarlo, AEDO_KEYSTORE y AEDO_KEYSTORE_PASSWORD.
set -eu
cd "$(dirname "$0")/../app"
npm run build
npx cap sync android
(cd android && ./gradlew --console=plain -q assembleRelease)
mkdir -p ../site/public/dl
cp android/app/build/outputs/apk/release/app-release.apk ../site/public/dl/aedo.apk
ls -lh ../site/public/dl/aedo.apk
