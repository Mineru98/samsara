"""열린 PR 목록과 최근에 확인한 상세·체크 결과를 watchdog TSV로 출력한다."""
import json
import subprocess
import sys
import time
from collections import Counter
from email.parser import Parser
from pathlib import Path

# 최근 merge 목록 1건은 셸에서 따로 읽는다. PR 관련 총 상한은 회차당 14건이다.
OPEN_REQUESTS = 13
RESERVE = 100
MAX_AGE = 120


class Deferred(Exception):
    pass


class Budget:
    def __init__(self, timeout):
        self.left = OPEN_REQUESTS
        self.hold = None
        self.timeout = timeout

    def pages(self, endpoint, *params, page=1):
        while True:
            if self.hold:
                raise Deferred(self.hold)
            if not self.left:
                raise Deferred('회차 호출 예산 소진으로 유예')
            self.left -= 1
            cmd = ['gh', 'api', '-X', 'GET', 'repos/{owner}/{repo}/' + endpoint, '--include', *params]
            if page > 1:
                cmd += ['-F', 'page=%d' % page]
            result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=self.timeout)
            status, _, response = result.stdout.partition('\n')
            headers, _, body = response.partition('\n\n')
            headers = Parser().parsestr(headers)
            if result.returncode:
                if status.split()[1:2] in (['403'], ['429']):
                    self.hold = 'REST 접근 제한으로 유예'
                    raise Deferred(self.hold)
                raise ValueError('조회 실패')
            remaining = headers.get('X-RateLimit-Remaining', '')
            if not remaining.isdigit():
                self.hold = 'REST 잔여량 확인 실패로 유예'
            elif int(remaining) <= RESERVE:
                self.hold = 'REST 잔여량 부족으로 유예'
            yield json.loads(body)
            if 'rel="next"' not in headers.get('Link', ''):
                return
            page += 1


def key(p):
    return [p['number'], p['head']['sha'], p['head']['ref'], p['base']['sha'], p['base']['ref'], p['draft'], p['updated_at']]


def items(value):
    if not isinstance(value, list):
        raise ValueError('목록 응답이 아님')
    return value


def details(api, p, entry):
    if 'scan' not in entry:
        pr = next(api.pages('pulls/%d' % p['number']))
        if key(pr) != key(p) or pr['state'] != 'open':
            raise ValueError('조회 중 PR 변경')
        entry['scan'] = {'merge': [{True: 'MERGEABLE', False: 'CONFLICTING'}.get(pr['mergeable'], 'UNKNOWN'),
                                   (pr['mergeable_state'] or 'unknown').upper()],
                         'endpoint': 'check-runs', 'page': 1, 'states': {}}
    scan = entry['scan']
    states = scan['states'] = Counter(scan['states'])
    prefix = 'commits/%s/' % p['head']['sha']
    if scan['endpoint'] == 'check-runs':
        for page in api.pages(prefix + 'check-runs', '-F', 'per_page=100', page=scan['page']):
            states.update((r.get('conclusion') or r['status']).upper() for r in items(page['check_runs']))
            scan['page'] += 1
        scan.update(endpoint='status', page=1)
    for page in api.pages(prefix + 'status', '-F', 'per_page=100', page=scan['page']):
        states.update(s['state'].upper() for s in items(page['statuses']))
        scan['page'] += 1
    entry['row'] = [*scan['merge'], ','.join('%s:%d' % s for s in sorted(states.items()))]
    del entry['scan']


def poll(api, cache_path):
    cache = json.loads(cache_path.read_text())
    prs = [p for page in api.pages('pulls', '-f', 'state=open', '-F', 'per_page=100') for p in items(page)]
    now = time.monotonic()
    started = cache.get('started', now)
    previous = cache.get('prs', {})
    current = {}
    next_cache = {'prs': current}
    todo = []
    for p in prs:
        n = str(p['number'])
        entry = previous.get(n, {})
        if entry.get('key') != key(p) or ('row' in entry and started - entry['at'] >= MAX_AGE):
            entry = {'key': key(p), 'at': entry.get('at', 0)}
        current[n] = entry
        if 'row' not in entry:
            todo.append(p)

    errors = []
    # 아직 시도하지 않은 PR부터 본다. 실패하거나 페이지가 많은 PR이 다음 회차도 독점하지 않는다.
    for p in sorted(todo, key=lambda p: current[str(p['number'])]['at']):
        n = str(p['number'])
        if api.left and not api.hold:
            current[n]['at'] = now
        try:
            details(api, p, current[n])
        except Deferred as e:
            if api.hold:
                current[n].pop('scan', None)
            elif not errors:
                next_cache['started'] = started
            errors.append(str(e))
            break
        except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired):
            current[n].pop('scan', None)
            errors.append('#%s 조회 실패' % n)

    cache_path.write_text(json.dumps(next_cache))
    for p in prs:
        n = str(p['number'])
        row = current.get(n, {}).get('row', ['?', '?', '?'])
        print('\t'.join([n, p['head']['ref'], p['head']['sha'][:7], str(p['draft']).lower(), *row]))
    if api.hold:
        print(api.hold, file=sys.stderr)
        return 2
    if errors:
        print(', '.join(errors), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    try:
        sys.exit(poll(Budget(int(sys.argv[1])), Path(sys.argv[2])))
    except Deferred as e:
        print(e, file=sys.stderr)
        sys.exit(2)
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired):
        print('조회 실패', file=sys.stderr)
        sys.exit(1)
