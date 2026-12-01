#!/bin/bash
# #355 전후 재현 묶음. 사용: run-all.sh <S> <커밋> <출력 폴더>
# S 아래에 커밋을 clone 하고 가짜 gh 를 둔 뒤, QA 재현 스크립트와 보조 재현을 돌려 출력 폴더에 남긴다.
S=$1; REV=$2; OUT=$3; E=$(cd "$(dirname "$0")" && pwd); SRC=$(git -C "$E" rev-parse --show-toplevel)
rm -rf "${S:?}"; mkdir -p "$S/schedbin" "$OUT"
git clone -q --no-local "$SRC" "$S/repo" && git -C "$S/repo" checkout -q --detach "$REV"
cp "$E/qa-edge/fake-gh-sched" "$S/schedbin/gh"; chmod +x "$S/schedbin/gh"
mask(){ sed "s#$S#\$S#g"; }
echo "대상 커밋 $(git -C "$S/repo" rev-parse HEAD)" > "$OUT/target.txt"
for s in s06-settings s07-settings-write s10-readonly-symlink s20-scheduler; do
  bash "$E/qa-edge/$s.sh" "$S" 2>&1 | mask > "$OUT/$s.txt"
done
for s in sec-06-symlink-perm-cleanup sec-17-gh-auth-path; do
  (cd "$E/qa-sec" && QA_REPO="$S/repo" node "$s.mjs") 2>&1 | mask > "$OUT/$s.txt"
done
bash "$E/repro-355.sh" "$S" 2>&1 | mask > "$OUT/repro-355.txt"
bash "$E/repro-nowrite.sh" "$S" 2>&1 | mask > "$OUT/doctor-nowrite.txt"
