#!/usr/bin/env python3
"""영수증 장부 v7 — 🏢 지점 관리(추가·이름 변경·삭제) 실제 배포 주소 시험.

  python3 test/run_branch_test.py            # 전체 (끝나면 원상복구)
  python3 test/run_branch_test.py --keep     # 시험 지점·행을 지우지 않음(디버그)

원칙
  · 실제 장부 행(3,039건)과 기존 지점 목록은 건드리지 않는다.
  · 시험용 지점 `_시험지점_임시*` 와 시험용 행(거래처 `시험상회v7`)만 만들고,
    끝나면 반드시 지워서 지점 목록·행 수가 시작 상태와 똑같은지 확인한다.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = ("https://script.google.com/macros/s/"
        "AKfycbxVxHMSTplD47d9Xu9rLmB3Mfks5ZCAfaXvynctgDqapIfCiW0G_36ezOMjUttr5iIh/exec")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKUP = os.path.join(ROOT, "backup", "_v7_지점관리_시험_전.json")

TMP1 = "_시험지점_임시"
TMP2 = "_시험지점_임시2"
TMP3 = "_시험지점_임시3"
STORE = "시험상회v7"

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rb_auth_helper import login as rb_login      # noqa: E402  (v8 로그인 — 비밀번호는 환경변수)

TOKEN = ""

passed = failed = 0
fails = []


def check(name, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1
        print("  ✅", name, extra)
    else:
        failed += 1
        fails.append(name)
        print("  ❌", name, extra)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


opener = urllib.request.build_opener(NoRedirect)


def api(payload, timeout=240):
    """POST /exec (302 로 오는 결과 주소를 따라가 JSON 을 읽는다)"""
    payload = dict(payload)
    if TOKEN and "token" not in payload:
        payload["token"] = TOKEN
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(BASE, data=data,
                                 headers={"Content-Type": "text/plain;charset=utf-8"})
    t0 = time.time()
    try:
        opener.open(req, timeout=timeout)
        raise RuntimeError("no redirect")
    except urllib.error.HTTPError as e:
        loc = e.headers.get("Location")
        if not loc:
            raise
        body = urllib.request.urlopen(loc, timeout=timeout).read().decode("utf-8")
    return json.loads(body), round(time.time() - t0, 1)


def get(params, timeout=180):
    params = dict(params)
    if TOKEN and "token" not in params:
        params["token"] = TOKEN
    url = BASE + "?" + urllib.parse.urlencode(params)
    return json.loads(urllib.request.urlopen(url, timeout=timeout).read().decode("utf-8"))


def branches():
    return get({"action": "branches"}).get("branches", [])


def info():
    return get({"action": "info"})


def cleanup():
    """시험용 행·지점을 지운다(무엇이 남아 있든)."""
    print("  … 정리")
    try:
        lst = get({"action": "list", "store": STORE})
        rows = [r["row"] for r in lst.get("rows", [])]
        if rows:
            api({"action": "delete", "rows": rows})
            print("    시험 행 %d개 삭제: %s" % (len(rows), rows))
    except Exception as e:
        print("    (시험 행 정리 실패: %s)" % e)
    try:
        for nm in branches():
            if nm.startswith("_시험지점"):
                api({"action": "deletebranch", "name": nm, "force": True})
                print("    시험 지점 삭제:", nm)
    except Exception as e:
        print("    (시험 지점 정리 실패: %s)" % e)


def main():
    global TOKEN
    keep = "--keep" in sys.argv
    print("=" * 70)
    print(" 영수증 장부 v8 · 🏢 지점 관리 시험")
    TOKEN = rb_login(BASE)
    print("=" * 70)

    # 앞선 실행이 중간에 끊겼을 수 있으니 시험 흔적을 먼저 치운다
    cleanup()

    start_info = info()
    start_rows = start_info.get("rows")
    start_branches = branches()
    print("  시작: 서버 %s · 행 %s · 지점 %d곳" % (start_info.get("version"), start_rows,
                                              len(start_branches)))
    os.makedirs(os.path.dirname(BACKUP), exist_ok=True)
    with open(BACKUP, "w", encoding="utf-8") as f:
        json.dump({"version": start_info.get("version"), "rows": start_rows,
                   "branches": start_branches, "at": time.strftime("%Y-%m-%d %H:%M:%S")},
                  f, ensure_ascii=False, indent=1)

    ok_all = True
    try:
        print("\n■ 1. 서버 버전·지점별 건수")
        check("서버 v7 배포", start_info.get("version") == "v7", str(start_info.get("version")))
        bc, sec = api({"action": "branchcounts"})
        check("branchcounts 응답", bc.get("ok") is True, "%.1fs" % sec)
        counts = bc.get("counts") or {}
        sums = bc.get("sums") or {}
        check("지점별 건수 합 = 전체 행수 − 지점없는 줄",
              sum(counts.values()) == (bc.get("total") or 0) - (bc.get("noBranch") or 0),
              "counts %d · total %s · noBranch %s" % (sum(counts.values()), bc.get("total"),
                                                      bc.get("noBranch")))
        check("지점 수 = 지점 목록 수", len(bc.get("branches") or []) == len(start_branches),
              "%d / %d" % (len(bc.get("branches") or []), len(start_branches)))
        # 실제 장부 건수와 맞는지 — 가장 큰 지점 하나를 list 로 교차 확인
        top = sorted(counts.items(), key=lambda kv: -kv[1])[:1]
        if top:
            nm, n = top[0]
            real = get({"action": "list", "branch": nm}).get("count")
            check("교차 확인(%s)" % nm, real == n, "counts %d / list %s" % (n, real))
            check("지점별 금액(%s)" % nm, isinstance(sums.get(nm), (int, float)), str(sums.get(nm)))

        print("\n■ 2. 지점 추가")
        r, _ = api({"action": "addbranch", "name": TMP1})
        check("지점 추가", r.get("ok") is True, json.dumps(r, ensure_ascii=False)[:150])
        check("지점 수 +1", r.get("total") == len(start_branches) + 1, str(r.get("total")))
        check("목록에 들어감", TMP1 in (r.get("branches") or []))
        # 서버는 가나다순(ko)으로 정렬한다 — 새 지점이 끼어도 기존 48곳의 순서는 그대로여야 한다
        after = [x for x in (r.get("branches") or []) if x != TMP1]
        check("기존 지점 순서 그대로(가나다순 유지)", after == start_branches,
              str([x for x in (r.get("branches") or [])[:3]]))
        r, _ = api({"action": "addbranch", "name": TMP1})
        check("같은 이름은 거부", r.get("ok") is False and r.get("code") == "duplicate", str(r.get("code")))
        r, _ = api({"action": "addbranch", "name": "   "})
        check("빈 이름은 거부", r.get("ok") is False and r.get("code") == "empty", str(r.get("code")))

        print("\n■ 3. 시험 행 하나 넣기(이 지점을 쓰는 내역)")
        row = {"date": "2026-12-01", "time": "23:58:11", "branch": TMP1, "store": STORE,
               "item": "시험품목", "spec": "규격", "unit": "개", "qty": 1, "price": 1000,
               "total": 1000, "note": "v7 지점관리 시험"}
        r, _ = api({"action": "save", "rows": [row]})
        check("시험 행 저장", r.get("ok") is True and r.get("saved") == 1,
              json.dumps(r, ensure_ascii=False)[:150])
        check("행수 +1", info().get("rows") == start_rows + 1,
              "%s → %s" % (start_rows, info().get("rows")))
        bc, _ = api({"action": "branchcounts"})
        check("그 지점 건수 1", (bc.get("counts") or {}).get(TMP1) == 1,
              str((bc.get("counts") or {}).get(TMP1)))
        check("그 지점 금액 1,000", (bc.get("sums") or {}).get(TMP1) == 1000,
              str((bc.get("sums") or {}).get(TMP1)))

        print("\n■ 4. 이름 변경 (+ 장부 지점명도 함께)")
        r, sec = api({"action": "renamebranch", "oldName": TMP1, "newName": TMP2, "updateRows": True})
        check("이름 변경", r.get("ok") is True, "%.1fs · %s" % (sec, json.dumps(r, ensure_ascii=False)[:120]))
        check("장부 행 1건 함께 변경", r.get("updatedRows") == 1, str(r.get("updatedRows")))
        bl = r.get("branches") or []
        check("목록에서 옛 이름 사라짐", TMP1 not in bl and TMP2 in bl, str([x for x in bl if x.startswith("_시험")]))
        saved = get({"action": "list", "store": STORE}).get("rows") or []
        check("장부 행의 지점명이 새 이름", len(saved) == 1 and saved[0].get("branch") == TMP2,
              str([(x.get("branch"), x.get("item")) for x in saved]))
        check("내용은 그대로", saved and saved[0].get("spec") == "규격" and saved[0].get("note") == "v7 지점관리 시험",
              json.dumps(saved[0], ensure_ascii=False)[:120] if saved else "")
        r, _ = api({"action": "renamebranch", "oldName": TMP2, "newName": "본사"})
        check("이미 있는 이름으로는 못 바꿈", r.get("ok") is False and r.get("code") == "duplicate", str(r.get("code")))
        r, _ = api({"action": "renamebranch", "oldName": "_없는지점", "newName": "_아무"})
        check("없는 지점은 못 바꿈", r.get("ok") is False and r.get("code") == "not-found", str(r.get("code")))

        print("\n■ 5. 이름만 변경(장부는 그대로)")
        r, _ = api({"action": "renamebranch", "oldName": TMP2, "newName": TMP3, "updateRows": False})
        check("이름만 변경", r.get("ok") is True and r.get("updatedRows") == 0, str(r.get("updatedRows")))
        check("목록엔 새 이름", TMP3 in (r.get("branches") or []) and TMP2 not in (r.get("branches") or []))
        saved = get({"action": "list", "store": STORE}).get("rows") or []
        check("장부 행 지점명은 그대로", saved and saved[0].get("branch") == TMP2,
              saved[0].get("branch") if saved else "")

        print("\n■ 6. 지점 삭제 (목록에서만 · 내역은 보존)")
        r, _ = api({"action": "deletebranch", "name": TMP3})
        check("안 쓰는 지점 삭제", r.get("ok") is True, json.dumps(r, ensure_ascii=False)[:150])
        check("목록에서 사라짐", TMP3 not in (r.get("branches") or []))
        check("지점 수 원래대로", r.get("total") == len(start_branches), str(r.get("total")))
        r, _ = api({"action": "deletebranch", "name": TMP3})
        check("없는 지점 삭제는 거부", r.get("ok") is False and r.get("code") == "not-found", str(r.get("code")))

        # 이 지점(TMP2)을 쓰는 행이 1건 있으므로 확인 없이는 막힌다
        api({"action": "addbranch", "name": TMP2})
        r, _ = api({"action": "deletebranch", "name": TMP2})
        check("쓰는 내역이 있으면 확인 요구", r.get("ok") is False and r.get("code") == "in-use",
              json.dumps(r, ensure_ascii=False)[:160])
        check("안내에 건수", r.get("usedRows") == 1, str(r.get("usedRows")))
        r, _ = api({"action": "deletebranch", "name": TMP2, "force": True})
        check("확인하면 삭제", r.get("ok") is True and r.get("usedRows") == 1,
              json.dumps(r, ensure_ascii=False)[:160])
        saved = get({"action": "list", "store": STORE}).get("rows") or []
        check("지출내역은 그대로 남음", len(saved) == 1 and saved[0].get("branch") == TMP2,
              str([(x.get("branch"), x.get("item")) for x in saved]))
        check("지점 목록엔 없음", TMP2 not in (r.get("branches") or []))

        print("\n■ 7. 조회 필터·저장 목록 반영")
        q = get({"action": "list", "branch": TMP2})
        check("지점으로 조회(목록에 없어도 장부는 조회됨)", q.get("count") == 1, str(q.get("count")))
        bl = branches()
        check("지점 목록에 시험 지점 없음", not [x for x in bl if x.startswith("_시험지점")],
              str([x for x in bl if x.startswith("_시험지점")]))

    except Exception as e:
        ok_all = False
        print("  !! 예외:", e)
        raise
    finally:
        if keep:
            print("\n  (--keep) 시험 흔적을 남겨 둡니다.")
            cleanup_done = False
        else:
            cleanup()
            cleanup_done = True

    if cleanup_done:
        print("\n■ 8. 원상복구 확인")
        end_info = info()
        end_branches = branches()
        check("행 수가 시작과 같음", end_info.get("rows") == start_rows,
              "%s → %s" % (start_rows, end_info.get("rows")))
        check("지점 목록이 시작과 완전히 같음", end_branches == start_branches,
              "%d곳 / %d곳" % (len(end_branches), len(start_branches)))
        check("서버 버전 v7", end_info.get("version") == "v7", str(end_info.get("version")))
        jwt = get({"action": "list"})
        check("전체 조회 건수 = 행수", jwt.get("count") == start_rows,
              "%s / %s" % (jwt.get("count"), start_rows))

    print("\n" + "-" * 70)
    print(" 통과 %d · 실패 %d" % (passed, failed))
    if fails:
        print(" 실패:", ", ".join(fails))
    print("-" * 70)
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
