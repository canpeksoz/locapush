#!/bin/sh
# The checkpoint, run.
#
# It starts a Firestore and Storage emulator pair, runs `integration/` against
# them, and tears them down. The suite inside does NOT probe for the emulators
# and does not skip itself: without them its first test goes red, which is the
# only honest outcome for a suite whose whole subject is a real publish.
#
# Ports come from firebase.json -- Firestore 8080, Storage 9199 -- and
# `emulators:exec` exports them as FIRESTORE_EMULATOR_HOST and
# FIREBASE_STORAGE_EMULATOR_HOST, which is how the Dart test and the node driver
# both find them. Nothing here writes to a real backend; the driver refuses to
# run at all if those two variables are unset.
#
#   packages/locapush_flutter_example/tool/checkpoint.sh
#   FLUTTER=~/flutter/bin/flutter packages/locapush_flutter_example/tool/checkpoint.sh
#
# FLUTTER is honoured because `flutter` is not on PATH in a non-interactive
# shell on this machine, and a script that only works in a login shell is a
# script that fails in CI.
set -eu

APP="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$APP/../.." && pwd)"
FLUTTER="${FLUTTER:-flutter}"

cd "$REPO"
exec firebase emulators:exec --only firestore,storage --project demo-locapush \
  "cd '$APP' && '$FLUTTER' --no-version-check test integration"
