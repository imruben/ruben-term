#!/bin/sh
# Builds frontend/vendor/codemirror.js (the editor of the Git panel) from entry.js.
# Only needed to update CodeMirror: the app itself has no build step for its frontend.
set -e
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
cp "$here/entry.js" "$here/package.json" "$work/"
cd "$work"
npm install --no-audit --no-fund --silent
npx esbuild entry.js --bundle --minify --format=iife --global-name=CM --legal-comments=none \
  --outfile="$here/../../frontend/vendor/codemirror.js"
rm -rf "$work"
echo "wrote frontend/vendor/codemirror.js"
