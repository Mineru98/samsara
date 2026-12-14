# 사용법: python3 analyze.py <저장소 루트>   (real-509 디렉터리에서 실행, 실행 기기의 ~/.codex/sessions 필요)
# 자식 rollout 에서 역할 경로, 실제 model·effort, 최종 응답을 뽑아 TOML 값과 대조한다.
# spawn_agent 의 message 는 Codex 0.177.3 rollout 에 암호화(encrypted_content)돼 저장되므로 지침 원문 대조는 하지 않는다.
import json, sys, glob, os, re
repo = sys.argv[1]
def toml(skill, role):
    t = open(f'{repo}/skills/{skill}/agents/roles/{role}.toml', encoding='utf-8').read()
    g = lambda k: re.search(rf'^{k}\s*=\s*"([^"]+)"', t, re.M).group(1)
    return g('model'), g('model_reasoning_effort')
for skill in ['issue-create', 'issue-start', 'issue-end', 'issue-merge']:
    for l in open(f'{skill}.events.jsonl'):
        e = json.loads(l); it = e.get('item', {})
        if e.get('type') != 'item.completed' or it.get('tool') != 'spawn_agent': continue
        tid = it['receiver_thread_ids'][0]
        f = glob.glob(os.path.expanduser(f'~/.codex/sessions/*/*/*/rollout-*{tid}.jsonl'))[0]
        path = model = eff = final = None
        for line in open(f):
            r = json.loads(line); p = r.get('payload', {})
            if r['type'] == 'session_meta': path = p['source']['subagent']['thread_spawn']['agent_path']
            if r['type'] == 'turn_context': model, eff = p.get('model'), p.get('effort')
            if r['type'] == 'response_item' and p.get('type') == 'message' and p.get('role') == 'assistant':
                final = ''.join(c.get('text', '') for c in p.get('content', []))
        name = path.split('/')[-1].replace('_', '-')
        role = next((r for r in ['neji-verifier', 'shikamaru-merge-analyst', 'itachi-merge-critic'] if name.startswith(r.split('-')[0])), None)
        exp = toml(skill, role)
        print(json.dumps({'skill': skill, 'agent_path': path, 'role': role, 'model': model, 'effort': eff,
                          'toml_model': exp[0], 'toml_effort': exp[1], 'match': (model, eff) == exp, 'final': final}, ensure_ascii=False))
