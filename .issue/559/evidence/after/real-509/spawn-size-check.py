# 사용법: python3 spawn-size-check.py <저장소 루트>. spawn_agent message 는 rollout 에 Fernet 형식으로 암호화돼 원문 대조가 불가하다.
# 복호 없이 토큰 길이에서 평문 길이 상한을 근사해(헤더 25 + HMAC 32 바이트 제외, 패딩 ≤16 포함) TOML 지침 바이트 수와 비교한다(간접 근거).
import json, glob, os, re, base64, sys
repo = sys.argv[1]
def ins(skill, role):
    t = open(f'{repo}/skills/{skill}/agents/roles/{role}.toml', encoding='utf-8').read()
    return len(re.search(r'developer_instructions\s*=\s*"""\n?([\s\S]*?)"""', t).group(1).strip().encode())
obs = [json.loads(l) for l in open('roles-observed.jsonl')]
print('skill task_name role model effort plaintext_bytes~ toml_instructions_bytes')
for skill in ['issue-create', 'issue-start', 'issue-end', 'issue-merge']:
    parent = next(json.loads(l)['item']['sender_thread_id'] for l in open(f'{skill}.events.jsonl') if '"spawn_agent"' in l)
    pf = glob.glob(os.path.expanduser(f'~/.codex/sessions/*/*/*/rollout-*{parent}.jsonl'))[0]
    roles = [o for o in obs if o['skill'] == skill]
    rows = [json.loads(l).get('payload', {}) for l in open(pf)]
    calls = [json.loads(p['arguments']) for p in rows if p.get('type') == 'function_call' and p.get('name') == 'spawn_agent']
    for a, o in zip(calls, roles):
        print(skill, a['task_name'], o['role'], a.get('model'), a.get('reasoning_effort'), len(base64.urlsafe_b64decode(a['message'] + '==')) - 57, ins(skill, o['role']))
