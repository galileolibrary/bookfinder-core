#!/bin/sh
# promote.sh — run inside the bookfinder-core repo folder.
# Copies what has been tested in next/ into stable/, which every school except
# the Galileo sandbox loads. Keeps the previous stable/ as stable-previous/ so a
# bad promotion can be undone by swapping the two folders back.
set -e
[ -d next ] || { echo "No next/ folder here. Run this inside the core repo."; exit 1; }
rm -rf stable-previous
[ -d stable ] && mv stable stable-previous
cp -R next stable
echo "stable/ now matches next/. Commit and push to publish to every school."
