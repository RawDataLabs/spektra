#!/bin/sh
# Fetches Ableton's maxdevtools (MIT) at a pinned commit into maxdevtools/ (git-ignored).
# The validators use its .amxd parser and object list; nothing from it ships with the devices.
set -eu
PIN=c3e13577feac416b61468338ed9e9caf468d177a
cd "$(dirname "$0")/.."
[ -d maxdevtools/.git ] || git init -q maxdevtools
git -C maxdevtools fetch -q --depth 1 https://github.com/Ableton/maxdevtools.git "$PIN"
git -C maxdevtools -c advice.detachedHead=false checkout -q "$PIN"
echo "maxdevtools at $(git -C maxdevtools rev-parse HEAD)"
