"""py-sweep.sh 표에서 같은 (상태, 명령)의 node·python 행을 비교한다. 임시 경로는 지우고 exit·코드·첫 줄을 본다."""
import csv
import re
import sys

rows = list(csv.reader(open(sys.argv[1], encoding="utf-8", errors="replace"), delimiter="\t"))[1:]
pairs = {}
for impl, state, cmd, rc, tb, pe, first in rows:
    if impl in ("py", "node"):
        line = re.sub(r"/tmp/tmp\.\w+", "", first)
        code = (re.match(r"✗ ([A-Z_]+)", line) or [None, ""])[1]
        pairs.setdefault((state, cmd), {})[impl] = (rc, code, line)
bad = [(k, v) for k, v in pairs.items() if v["py"] != v["node"]]
for (state, cmd), v in bad:
    print("%s | %s\n  py   %s %s\n  node %s %s" % (state, cmd, v["py"][0], v["py"][2], v["node"][0], v["node"][2]))
codes = sorted({v["py"][1] for v in pairs.values()})
print("쌍 %d, exit·코드·첫 줄이 다른 쌍 %d, python 코드 %s" % (len(pairs), len(bad), codes))
