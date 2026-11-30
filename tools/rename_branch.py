#!/usr/bin/env python3
"""영수증 장부의 지점명을 행 단위로 바꾼다 (update API 사용).

사용: python3 tools/rename_branch.py <old> <new> [--dry-run] [--workers 4]
- list 로 old 지점 행 번호를 받아 각 행의 branch 필드만 update 한다.
- 다른 열(날짜·거래처·금액·등록일시·행ID)은 건드리지 않는다.
"""
import json
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

API = ("https://script.google.com/macros/s/AKfycbxVxHMSTplD47d9Xu9rLmB3Mfks5ZCAfa"
       "XvynctgDqapIfCiW0G_36ezOMjUttr5iIh/exec")


def get(params):
    url = API + '?' + '&'.join('%s=%s' % (k, urllib.parse.quote(str(v))) for k, v in params.items())
    with urllib.request.urlopen(url, timeout=180) as r:
        return json.loads(r.read().decode('utf-8'))


def post(body):
    data = json.dumps(body).encode('utf-8')
    req = urllib.request.Request(API, data=data, headers={'Content-Type': 'text/plain;charset=utf-8'})
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read().decode('utf-8'))


def main():
    import urllib.parse  # noqa
    old = sys.argv[1]
    new = sys.argv[2]
    dry = '--dry-run' in sys.argv
    workers = 4
    if '--workers' in sys.argv:
        workers = int(sys.argv[sys.argv.index('--workers') + 1])

    rows = get({'action': 'list', 'branch': old})['rows']
    print('대상 %d행: %s → %s' % (len(rows), old, new))
    print('행 번호:', ','.join(str(r['row']) for r in rows[:5]), '...' if len(rows) > 5 else '')
    if dry:
        return

    done, failed = [], []

    def one(r):
        res = post({'action': 'update', 'row': r['row'], 'fields': {'branch': new}})
        return r['row'], res

    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(one, r): r for r in rows}
        for i, f in enumerate(as_completed(futs), 1):
            r = futs[f]
            try:
                n, res = f.result()
                if res.get('ok') and res.get('row', {}).get('branch') == new:
                    done.append(n)
                else:
                    failed.append((n, res))
            except Exception as e:  # noqa
                failed.append((r['row'], str(e)))
            if i % 20 == 0:
                print('  %d/%d ... (실패 %d)' % (i, len(rows), len(failed)), flush=True)

    print('성공 %d · 실패 %d' % (len(done), len(failed)))
    for n, f in failed[:10]:
        print('  실패 행', n, str(f)[:200])
    if failed:
        sys.exit(2)


if __name__ == '__main__':
    import urllib.parse
    main()
