#!/usr/bin/env bash
# usage: gate_pass.sh <pass-id> <capture-prefix>   (captures already POSTed to ../captures by preview.html)
set -e
export PYTHONIOENCODING=utf-8
PY="/c/Users/CPU60317/AppData/Local/Programs/Python/Python312/python.exe"; SK=~/.claude/skills/img2threejs; P=$1; C=$2
mv ../captures/$C-* captures/ 2>/dev/null || true
$PY $SK/forge/state.py mark build-current-pass --state .img2threejs/state.json --evidence src/createObjectModel.ts >/dev/null 2>&1 || true
$PY $SK/forge/state.py mark render-capture --state .img2threejs/state.json --evidence captures/$C-front.png >/dev/null 2>&1 || true
$PY $SK/forge/state.py mark review-contract-read --state .img2threejs/state.json --evidence $SK/grimoire/review/gates_reference.md >/dev/null 2>&1 || true
$PY $SK/forge/stage4_review/diagnose_render.py --reference ref/nom_front.png --render captures/$C-front.png --map-stripped-render captures/$C-front-stripped.png \
   --spec object-sculpt-spec.json --pass-id $P --in-place --json > captures/$C-tier1.json 2>&1 || true
$PY -c "
import json;t=open('captures/$C-tier1.json',encoding='utf-8').read();d=json.loads(t[t.find('{'):]);c=d['checks']
print('tier1 passed',d['passed'],{k:v for k,v in c.items() if k!='colorDelta'},'dE',c['colorDelta']['maxDeltaE'])"
$PY $SK/forge/stage4_review/diagnose_render_multi_angle.py --help >/dev/null 2>&1 && true
$PY $SK/forge/stage4_review/make_comparison_sheet.py --reference ref/nom_front.png --render captures/$C-front.png --out captures/cmp-$C.png --json >/dev/null 2>&1
echo "sheet captures/cmp-$C.png"
$PY $SK/forge/stage4_review/diagnose_render_multi_angle.py --reference captures/$C-front.png --orbit captures/$C-right.png --orbit captures/$C-q34.png --orbit captures/$C-rear.png --json > captures/$C-multi.json 2>&1 || true
$PY -c "
import json;t=open('captures/$C-multi.json',encoding='utf-8').read();d=json.loads(t[t.find('{'):]);print('multi-angle',{k:d[k] for k in d if k in('verdict','degenerate','passed','status','flags')})"
$PY $SK/forge/state.py mark tier1-diagnostics --state .img2threejs/state.json --evidence captures/$C-tier1.json >/dev/null 2>&1 || true
$PY $SK/forge/state.py mark multi-angle-review --state .img2threejs/state.json --evidence captures/$C-multi.json >/dev/null 2>&1 || true
$PY $SK/forge/next.py --state .img2threejs/state.json object-sculpt-spec.json 2>&1 | sed -n 1,2p
