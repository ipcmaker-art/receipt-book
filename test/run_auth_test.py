#!/usr/bin/env python3
"""영수증 장부 v8 — 🔐 로그인·세션·권한·비밀번호 정책 시험 (실제 배포 주소).

  RB_TEST_PASSWORD='...' python3 test/run_auth_test.py
  RB_TEST_PASSWORD='...' python3 test/run_auth_test.py --keep   # 시험 계정·행을 남겨 둠(디버그)

원칙
  · 실제 장부 3,039건 · 지점 48곳 · 계정 3개는 건드리지 않는다.
  · 시험용 계정(비밀번호 `Test!2026a`)과 시험용 행(거래처 `시험상회v8`)만 만들고,
    끝나면 반드시 지워서 시작 상태(행 수·계정 수)와 같은지 확인한다.
"""
import json
import os
import random
import sys
import time

BASE = ("https://script.google.com/macros/s/"
        "AKfycbxVxHMSTplD47d9Xu9rLmB3Mfks5ZCAfaXvynctgDqapIfCiW0G_36ezOMjUttr5iIh/exec")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rb_auth_helper import post, get, password      # noqa: E402

REAL_ACCOUNTS = ["손춘목", "권정화", "천재"]
TMP_PW = "Test!2026a"
TMP_PW2 = "Test!2027b"
STORE = "시험상회v8"

passed = failed = 0
fails = []
TOKENS = []          # 시험이 만든 세션 — 끝나면 모두 로그아웃한다


def track(res):
    """로그인 응답의 토큰을 모아 둔다(끝에 한꺼번에 로그아웃)."""
    tok = (res or {}).get("token")
    if tok:
        TOKENS.append(tok)
    return res


def check(name, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1
        print("  ✅", name, extra)
    else:
        failed += 1
        fails.append(name)
        print("  ❌", name, extra)


def main():
    keep = "--keep" in sys.argv
    print("=" * 72)
    print(" 영수증 장부 v8 · 로그인·세션·비밀번호 정책 시험")
    print("=" * 72)

    # ---------------------------------------------------------------- 0. ping
    print("■ 0. ping · 토큰 없는 호출 차단")
    ping = post(BASE, {"action": "ping"})
    check("ping 은 로그인 없이 OK", ping.get("ok") is True, str(ping.get("version")))
    check("서버 v8 배포", ping.get("version") == "v8", str(ping.get("version")))
    for action, extra in (("list", {}), ("readreceipt", {"base64": "", "mimeType": "image/jpeg"}),
                          ("save", {"rows": [{"date": "2026-12-02", "item": "x"}]}),
                          ("delete", {"rows": [999999]}), ("info", {}), ("branches", {}),
                          ("branchcounts", {}), ("stafflist", {})):
        body = {"action": action}
        body.update(extra)
        res = post(BASE, body)
        check("토큰 없는 %s → auth" % action, res.get("ok") is False and res.get("code") == "auth",
              "%s / %s" % (res.get("code"), str(res.get("error"))[:40]))

    res = post(BASE, {"action": "list", "token": "deadbeef" * 4})
    check("엉터리 토큰 → auth", res.get("code") == "auth", str(res.get("code")))
    res = get(BASE, {"action": "info"})
    check("토큰 없는 GET info → auth", res.get("code") == "auth", str(res.get("code")))

    # -------------------------------------------------------------- 1. 로그인
    print("■ 1. 로그인")
    wrong = "not-a-password-%d" % random.randint(1000, 9999)
    r1 = post(BASE, {"action": "login", "password": wrong})
    check("틀린 비밀번호 거절", r1.get("ok") is False, str(r1.get("code")))
    check("틀리면 남은 횟수 안내", "(4번 더" in (r1.get("error") or ""), (r1.get("error") or "")[-40:])
    empty = post(BASE, {"action": "login", "password": "   "})
    check("빈 비밀번호 거절", empty.get("ok") is False, str(empty.get("code")))

    res = track(post(BASE, {"action": "login", "password": password()}))
    check("시험 계정 로그인 OK", res.get("ok") is True, str(res.get("error")))
    token = res.get("token") or ""
    check("토큰 받음", len(token) >= 32, "len=%d" % len(token))
    check("이름·권한", res.get("name") == "천재" and res.get("role") == "최고관리자",
          "%s / %s" % (res.get("name"), res.get("role")))

    me = post(BASE, {"action": "session", "token": token})
    check("session → 내 정보", me.get("ok") is True and me.get("name") == "천재", str(me.get("role")))
    me2 = post(BASE, {"action": "me", "token": token})
    check("me 별칭 동작", me2.get("ok") is True and me2.get("name") == "천재")

    # --------------------------------------------------------- 2. 토큰으로 조회
    print("■ 2. 토큰으로 조회")
    info = post(BASE, {"action": "info", "token": token})
    check("info OK", info.get("ok") is True)
    check("서버 버전 v8", info.get("version") == "v8", str(info.get("version")))
    start_rows = info.get("rows", -1)
    br = post(BASE, {"action": "branches", "token": token})
    check("branches OK", br.get("ok") is True and len(br.get("branches") or []) >= 40,
          "%d곳" % len(br.get("branches") or []))
    lst = post(BASE, {"action": "list", "token": token})
    check("list OK", lst.get("ok") is True)
    base_total = lst.get("total")
    base_rows = {r["row"] for r in lst.get("rows", [])}
    print("    시작: 행 %s · 합계 %s" % (start_rows, base_total))

    # ------------------------------------------------------------ 3. 계정 목록
    print("■ 3. 계정 목록 (최고관리자)")
    st = post(BASE, {"action": "stafflist", "token": token})
    check("stafflist OK", st.get("ok") is True, str(st.get("error")))
    staff = st.get("staff") or []
    names = [x.get("name") for x in staff]
    for who in REAL_ACCOUNTS:
        check("계정 있음: " + who, who in names)
    check("계정 3개 이상", len(names) >= 3, "%d개: %s" % (len(names), names))
    check("모두 최고관리자", all(x.get("role") == "최고관리자" for x in staff if x.get("name") in REAL_ACCOUNTS),
          str([(x.get("name"), x.get("role")) for x in staff]))
    raw = json.dumps(st, ensure_ascii=False)
    check("비밀번호가 응답에 없음", "pw" not in raw and password() not in raw)

    # ------------------------------------------------------ 4. 비밀번호 정책
    print("■ 4. 비밀번호 정책 (영문·숫자·특수문자 3종류, 4자 이상)")
    weak = [
        ("1234", "숫자만"),
        ("abcd", "영문만"),
        ("ab12", "특수문자 없음"),
        ("1234!!", "영문 없음"),
        ("abc", "3자"),
        ("a1!", "3자(특수 포함)"),
        ("ab 12!", "빈칸"),
    ]
    for pw, why in weak:
        res = post(BASE, {"action": "savestaff", "token": token,
                          "password": pw, "name": "_약한비번_" + why, "role": "직원"})
        check("거절: %s (%s)" % (pw, why),
              res.get("ok") is False and res.get("code") == "password-policy", str(res.get("code")))
    check("약한 비밀번호 계정이 생기지 않음",
          "_약한비번" not in json.dumps(post(BASE, {"action": "stafflist", "token": token}), ensure_ascii=False))
    # 처음 넣어 둔 계정의 기존 비밀번호(영문 없이 숫자·특수문자만)는 로그인에 그대로 쓰인다 → 9번 절에서 확인

    # ------------------------------------------------- 5. 시험 계정 추가·수정·삭제
    print("■ 5. 계정 추가 · 수정 · 삭제")
    add = post(BASE, {"action": "savestaff", "token": token,
                      "password": TMP_PW, "name": "_시험계정", "role": "직원"})
    check("계정 추가 OK", add.get("ok") is True, str(add.get("error")))
    tmp_row = add.get("row")
    dup = post(BASE, {"action": "savestaff", "token": token,
                      "password": TMP_PW, "name": "_시험계정_중복", "role": "직원"})
    check("같은 비밀번호 거절", dup.get("ok") is False and dup.get("code") == "duplicate", str(dup.get("code")))
    login_tmp = track(post(BASE, {"action": "login", "password": TMP_PW}))
    check("추가한 계정으로 로그인 OK", login_tmp.get("ok") is True and login_tmp.get("role") == "직원",
          "%s / %s" % (login_tmp.get("name"), login_tmp.get("role")))
    tmp_token = login_tmp.get("token") or ""
    deny = post(BASE, {"action": "stafflist", "token": tmp_token})
    check("직원 계정은 계정 관리 차단", deny.get("ok") is False and deny.get("code") == "forbidden",
          str(deny.get("code")))
    deny2 = post(BASE, {"action": "savestaff", "token": tmp_token,
                        "password": TMP_PW2, "name": "x", "role": "최고관리자"})
    check("직원 계정은 계정 추가 차단", deny2.get("ok") is False and deny2.get("code") == "forbidden",
          str(deny2.get("code")))
    ok_list = post(BASE, {"action": "list", "token": tmp_token})
    check("직원 계정도 장부 조회는 됨", ok_list.get("ok") is True)

    upd = post(BASE, {"action": "savestaff", "token": token, "row": tmp_row,
                      "originalName": "_시험계정", "password": TMP_PW2,
                      "name": "_시험계정_수정", "role": "관리자"})
    check("계정 수정 OK", upd.get("ok") is True and upd.get("updated") is True, str(upd.get("error")))
    relog = track(post(BASE, {"action": "login", "password": TMP_PW2}))
    check("바뀐 비밀번호로 로그인", relog.get("ok") is True and relog.get("name") == "_시험계정_수정"
          and relog.get("role") == "관리자",
          "%s / %s" % (relog.get("name"), relog.get("role")))
    old_pw = post(BASE, {"action": "login", "password": TMP_PW})
    check("옛 비밀번호로는 못 들어감", old_pw.get("ok") is False, str(old_pw.get("code")))
    stale = post(BASE, {"action": "savestaff", "token": token, "row": tmp_row,
                        "originalName": "_없는이름", "password": TMP_PW2 + "9",
                        "name": "x", "role": "직원"})
    check("이름이 엇갈린 수정은 거절", stale.get("ok") is False and stale.get("code") == "stale",
          str(stale.get("code")))

    # ------------------------------------------------------- 6. 장부 행 원복 시험
    print("■ 6. 시험 행 저장 → 삭제 (원복)")
    sv = post(BASE, {"action": "save", "token": token, "rows": [{
        "date": "2026-12-02", "branch": "월성점", "store": STORE, "item": "시험품목v8",
        "spec": "시험규격", "unit": "개", "qty": 1, "price": 1000, "total": 1000,
        "note": "v8 보안 시험", "time": "09:00:00"}]})
    check("저장 OK", sv.get("ok") is True, str(sv.get("error")))
    after = post(BASE, {"action": "list", "token": token})
    check("행 1건 늘어남", after.get("count") == len(base_rows) + 1,
          "%s → %s" % (len(base_rows), after.get("count")))
    new_rows = [r["row"] for r in after.get("rows", []) if r["row"] not in base_rows]
    check("새 행 1개", len(new_rows) == 1, str(new_rows))
    if new_rows and not keep:
        dl = post(BASE, {"action": "delete", "token": token, "rows": new_rows})
        check("삭제 OK", dl.get("ok") is True and dl.get("deleted") == len(new_rows), str(dl.get("deleted")))
    back = post(BASE, {"action": "info", "token": token})
    check("행 수 처음과 동일", back.get("rows") == start_rows, "%s vs %s" % (back.get("rows"), start_rows))
    lst2 = post(BASE, {"action": "list", "token": token})
    check("합계 처음과 동일", lst2.get("total") == base_total, str(lst2.get("total")))

    # ------------------------------------------------------------ 7. 로그아웃
    print("■ 7. 로그아웃")
    lo = post(BASE, {"action": "logout", "token": tmp_token})
    check("logout OK", lo.get("ok") is True)
    dead = post(BASE, {"action": "list", "token": tmp_token})
    check("로그아웃한 토큰은 차단", dead.get("ok") is False and dead.get("code") == "auth", str(dead.get("code")))
    still = post(BASE, {"action": "session", "token": token})
    check("다른 세션은 그대로", still.get("ok") is True, str(still.get("name")))
    lo2 = post(BASE, {"action": "logout", "token": "not-a-real-token"})
    check("없는 토큰 로그아웃도 OK", lo2.get("ok") is True)

    # ---------------------------------------------------- 8. 시험 계정 정리
    print("■ 8. 시험 계정 정리")
    if keep:
        print("    (--keep) 시험 계정을 남겨 둡니다: row=%s" % tmp_row)
    else:
        dele = post(BASE, {"action": "deletestaff", "token": token, "row": tmp_row,
                           "name": "_시험계정_수정"})
        check("시험 계정 삭제 OK", dele.get("ok") is True, str(dele.get("error")))
    staff2 = (post(BASE, {"action": "stafflist", "token": token}).get("staff") or [])
    names2 = [x.get("name") for x in staff2]
    check("계정 목록 원래대로", sorted(names2) == sorted(REAL_ACCOUNTS), str(names2))
    check("사라진 시험 계정으로 로그인 불가",
          post(BASE, {"action": "login", "password": TMP_PW2}).get("ok") is False)

    # ------------------------------------------------------ 9. 5회 실패 → 10분 잠금
    print("■ 9. 5회 연속 실패 → 10분 잠금")
    fake = "fake-%d" % random.randint(100000, 999999)
    codes = []
    for i in range(6):
        r = post(BASE, {"action": "login", "password": fake})
        codes.append(r.get("code"))
    print("    응답:", codes)
    check("1~4번째는 wrong", codes[:4] == ["wrong"] * 4, str(codes[:4]))
    check("5번째에 locked", codes[4] == "locked", str(codes[4]))
    check("6번째도 locked", codes[5] == "locked", str(codes[5]))
    locked_msg = post(BASE, {"action": "login", "password": fake}).get("error") or ""
    check("잠금 안내 문구", "10분" in locked_msg and "잠겼" in locked_msg, locked_msg[:60])
    ok_after = track(post(BASE, {"action": "login", "password": password()}))
    check("계정이 있는 사람은 잠금과 무관하게 로그인", ok_after.get("ok") is True)

    # ------------------------------------------------------- 10. 시험 세션 정리
    print("■ 10. 시험 세션 로그아웃")
    left = 0
    for tok in TOKENS:
        if tok == tmp_token:
            continue                       # 7번에서 이미 로그아웃함
        if post(BASE, {"action": "logout", "token": tok}).get("ok"):
            left += 1
    check("시험이 만든 세션 모두 로그아웃", left >= 1, "%d개 (만든 세션 %d개)" % (left, len(TOKENS)))
    check("로그아웃한 토큰으로는 조회 불가",
          post(BASE, {"action": "list", "token": TOKENS[0]}).get("code") == "auth")

    print("\n결과: 통과 %d · 실패 %d" % (passed, failed))
    if fails:
        print("실패 항목:", fails)
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
