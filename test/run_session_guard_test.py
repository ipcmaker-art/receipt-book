#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""영수증 장부 🔐 v10 — 다중 기기 세션 방어 점검(정적 + 문법).

  · api() 가 부른 시점의 토큰(sentToken)을 기억하고, 지금 토큰과 같을 때만 세션을 끊는지
  · action 이 login/session/logout 이면 세션을 건드리지 않는지
  · 파일 전체 <script> 가 문법에 맞는지(quickjs 로 컴파일)
"""
import pathlib
import re
import sys

try:
    import quickjs
except ImportError:
    sys.exit('quickjs 가 필요합니다: pip install quickjs')

ROOT = pathlib.Path(__file__).resolve().parent.parent
html = (ROOT / 'index.html').read_text(encoding='utf-8')

problems = []

at = html.index('function api(payload, timeoutMs){')
body = html[at:at + 2600]
for token, why in (
    ("var sentToken = body.token || '';", '부른 시점의 토큰을 기억한다'),
    ("sentToken && sentToken === AUTH.token", '그 토큰이 지금도 그대로일 때만 세션을 끊는다'),
    ("action !== 'logout'", '로그아웃 응답으로 세션을 건드리지 않는다'),
    ("action !== 'session'", '세션 확인 응답으로 세션을 건드리지 않는다'),
    ("action !== 'login'", '로그인 응답으로 세션을 건드리지 않는다'),
):
    if token not in body:
        problems.append('%s 가 없음' % why)

# init() 의 세션 확인도 옛 응답으로 세션을 지우지 않는지
at = html.index("api({action:'session'}, 30000)")
init_part = html[at:at + 500]
if 'initTok' not in init_part:
    problems.append('init() 의 세션 확인이 옛 토큰 응답으로도 세션을 지운다')

# 문법
scripts = re.findall(r'<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>', html, flags=re.S)
ctx = quickjs.Context()
ctx.set_memory_limit(256 * 1024 * 1024)
ctx.set_time_limit(60)
for i, s in enumerate(scripts):
    try:
        ctx.eval('(function(){' + s + '\n})')
    except Exception as e:
        problems.append('<script> #%d 문법 오류: %s' % (i, str(e)[:200]))

if problems:
    print('실패:')
    for p in problems:
        print(' -', p)
    sys.exit(1)
print('통과: api() 가 부른 시점 토큰이 그대로일 때만 세션을 끊고, 로그인·세션·로그아웃 응답으로는 건드리지 않는다 · <script> %d개 문법 정상' % len(scripts))
