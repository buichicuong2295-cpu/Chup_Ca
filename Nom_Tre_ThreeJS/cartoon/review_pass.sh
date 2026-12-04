#!/usr/bin/env bash
# usage: review_pass.sh <pass-id> <capture-prefix> <fidelity> <action> "<summary>" '<feature-reviews-json>' '<layer-json>'
export PYTHONIOENCODING=utf-8
PY="/c/Users/CPU60317/AppData/Local/Programs/Python/Python312/python.exe"; SK=~/.claude/skills/img2threejs; P=$1; C=$2
M() { $PY $SK/forge/state.py mark "$@" --state .img2threejs/state.json >/dev/null 2>&1 || echo "  (mark $1 not accepted now)"; }
$PY $SK/forge/stage3_build/orchestrate_passes.py check object-sculpt-spec.json --pass-id $P > captures/$C-check.txt 2>&1; tail -2 captures/$C-check.txt
M pass-gate-check --evidence captures/$C-check.txt
echo "$6" > captures/$C-features.json
$PY $SK/forge/stage4_review/append_review.py object-sculpt-spec.json --pass-id $P --fidelity $3 --action $4 --summary "$5" \
  --render-screenshot captures/$C-front.png --map-stripped-render captures/$C-front-stripped.png --comparison-image captures/cmp-$C.png \
  --reference-screenshot ref/nom_front.png --ai-vision-score $3 --feature-reviews-json captures/$C-features.json --layer-scores-json "$7" --in-place 2>&1 | tail -1
M ai-review-recorded --evidence object-sculpt-spec.json
$PY $SK/forge/stage3_build/orchestrate_passes.py sync object-sculpt-spec.json --in-place > /dev/null 2>&1; M pipeline-sync --evidence object-sculpt-spec.json
$PY $SK/forge/next.py --state .img2threejs/state.json object-sculpt-spec.json 2>&1 | sed -n 1,2p
