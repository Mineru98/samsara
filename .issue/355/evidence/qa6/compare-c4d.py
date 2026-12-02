"""c4d.sh 출력에서 같은 (구현, 인자)의 NEW(after)·OLD(before) exit 와 settings.json 생성 여부를 비교한다."""
import re
import sys

recs = {}
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    m = re.match(r"^(NEW|OLD)\s+(\w+)\s+exit=(\S+)\s+stdout=\s*\S+\s*B\s+stderr=\s*\S+\s*B\s+settings\.json=(\S+)\s+(.*)$", line.rstrip("\n"))
    if m:
        recs.setdefault((m[2], m[5]), {}).setdefault(m[1], []).append((m[3], m[4]))
diff = [(k, v) for k, v in recs.items() if v.get("NEW") != v.get("OLD")]
print("명령 %d, NEW/OLD exit·settings.json 차이 %d" % (len(recs), len(diff)))
for k, v in diff:
    print(k, v)
