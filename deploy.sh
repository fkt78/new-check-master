#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

if [ "${1:-}" = "--help" ]; then
  echo "使い方: bash deploy.sh"
  echo "public/index.html を new-check-master-app に公開します。"
  exit 0
fi
if [ "$#" -ne 0 ]; then
  echo "不明な引数です（bash deploy.sh --help を参照）。" >&2
  exit 1
fi

if [ ! -L new-check-master.jsx ] || [ "$(readlink new-check-master.jsx)" != "public/index.html" ]; then
  echo "エラー: new-check-master.jsx は public/index.html へのシンボリックリンクにしてください。" >&2
  exit 1
fi

firebase deploy --only hosting:new-check-master-app --project new-check-137f9
