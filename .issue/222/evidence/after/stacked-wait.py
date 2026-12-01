"""strict 선행 정책이 만든 대기 시간을 main 의 git 기록으로 잰다.

usage: python3 -I stacked-wait.py <batch-issues.tsv> [<git ref>]

ready  = 선행의 첫 `docs(issue-N): 증거 자료 main 반영` 커밋 시각 (issue-start 10단계, 검토 대기 진입)
merged = 선행 PR 의 squash 커밋 시각 (제목 끝 `(#PR)`)
stacked-preview 라면 후행은 마지막으로 merge 된 선행의 ready 시각에 착수할 수 있다.
다른 선행이 그 시각까지 merge 되지 않았으면 20.8 에 따라 HOLD 다. 남은 선행이 merge 되어 base 가 정해진 시각부터 stack 한다.
"""
import datetime as dt
import re
import statistics
import subprocess
import sys

rows = [line.rstrip('\n').split('\t') for line in open(sys.argv[1], encoding='utf-8')][1:]
ref = sys.argv[2] if len(sys.argv) > 2 else 'main'
deps = {int(r[0]): [int(x) for x in r[1].split(',')] if r[1] != '-' else [] for r in rows}
pr_of = {int(r[0]): int(r[2]) for r in rows if r[2] != '-' and r[3] == 'DONE'}

log = subprocess.run(['git', 'log', '--format=%cI\t%P\t%s', ref], capture_output=True, text=True, check=True).stdout
ready, by_pr, evidence = {}, {}, {}
squash = total = 0
last_merge_commit = None
for line in log.splitlines():
    stamp, parents, subject = line.split('\t', 2)
    t = dt.datetime.fromisoformat(stamp)
    if subject.startswith('Merge pull request '):
        last_merge_commit = last_merge_commit or t
        continue
    m = re.match(r'docs\(issue-(\d+)\): 증거 자료 main 반영', subject)
    if m:
        n = int(m.group(1))
        ready[n] = min(ready.get(n, t), t)
        evidence.setdefault(n, []).append(t)
        continue
    m = re.search(r'\(#(\d+)\)$', subject)
    if m:
        by_pr[int(m.group(1))] = t
        if last_merge_commit is None:
            total += 1
            squash += len(parents.split()) == 1
merged = {n: by_pr[p] for n, p in pr_of.items() if p in by_pr}

edges = {}
for n, preds in sorted(deps.items()):
    if not preds or any(p not in merged or p not in ready for p in preds):
        continue
    strict = max(merged[p] for p in preds)
    last = max(preds, key=lambda p: merged[p])
    hold = any(merged[p] > ready[last] for p in preds if p != last)
    gain = strict - max([ready[last]] + [merged[p] for p in preds if p != last])
    edges[n] = (preds, last, hold, gain)

chain = {}
def chain_gain(n):
    if n not in chain:
        chain[n] = (chain_gain(edges[n][1])[0] + edges[n][3], [*chain_gain(edges[n][1])[1], n]) if n in edges else (dt.timedelta(0), [n])
    return chain[n]

def minutes(d):
    return round(d.total_seconds() / 60)

print('issue\tpreds\tlast\tready\tmerged\tmode\tgain_min')
for n, (preds, last, hold, gain) in edges.items():
    print(f"#{n}\t{','.join(map(str, preds))}\t#{last}\t{ready[last]:%m-%d %H:%M}\t{merged[last]:%m-%d %H:%M}\t{'HOLD' if hold else 'stack'}\t{minutes(gain)}")

gains = [minutes(e[3]) for e in edges.values()]
best = max(edges, key=lambda n: chain_gain(n)[0])
def gaps(issues):
    return [minutes(b - a) for n in issues for a, b in zip(sorted(evidence[n]), sorted(evidence[n])[1:])]
rounds, batch_rounds = gaps(evidence), gaps(n for n in deps if n in evidence)
print()
print(f'measured issues: {len(edges)} / HOLD first: {sum(e[2] for e in edges.values())}')
print(f'gain per edge (min): median {statistics.median(gains)} / min {min(gains)} / max {max(gains)} / sum {sum(gains)}')
print(f'max chain gain (start of the last issue moves earlier, same work time): {minutes(chain_gain(best)[0])} min along {" -> ".join("#" + str(x) for x in chain_gain(best)[1])}')
print(f'PR merges on {ref} after the last merge-commit PR ({last_merge_commit:%Y-%m-%d}): {total}, single-parent (squash/rebase) {squash}; each stacked child needs a restack after its parent lands')
print(f'evidence re-mirror gaps of the same issue (min, interval between mirror commits, not work time): whole history n={len(rounds)} median {statistics.median(rounds)} / batch issues n={len(batch_rounds)} median {statistics.median(batch_rounds) if batch_rounds else "-"}')
