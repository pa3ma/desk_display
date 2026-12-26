"""ブラウザでの通し確認。使い方: python3 tools/e2e.py
通信はすべて差し替える（天気はテスト用データ、中継は模擬応答）。時計も差し替えて早送りする。"""
import json
import pathlib
import subprocess
import sys
import time
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 8766
URL = f"http://127.0.0.1:{PORT}/"
FIXTURE = json.loads((ROOT / "tests/fixtures/open-meteo.json").read_text(encoding="utf-8"))
failures = []
count = {"n": 0}

BASE_SETTINGS = {
    "latitude": 35.68, "longitude": 139.76,
    "relayUrl": "https://script.google.com/macros/s/x/exec?token=t",
    "workMin": 25, "shortBreakMin": 5, "longBreakMin": 15, "cyclesBeforeLong": 4,
    "notifyLeadMin": 10, "dimAfterMin": 5,
    "nightEnabled": True, "nightStart": "22:00", "nightEnd": "07:00",
    "plugEnabled": False, "plugLow": 35, "plugHigh": 80,
}
# 2026-11-12 は木曜。時刻は UTC（日本時間 -9時間）
EVENTS = [
    {"id": "e1", "title": "設計レビュー", "start": "2026-11-12T01:15:00.000Z", "end": "2026-11-12T02:00:00.000Z", "allDay": False},
    {"id": "e2", "title": "部品の受け取り", "start": "2026-11-12T01:15:00.000Z", "end": "2026-11-12T01:30:00.000Z", "allDay": False},
    {"id": "e3", "title": "歯医者", "start": "2026-11-14T06:00:00.000Z", "end": "2026-11-14T07:00:00.000Z", "allDay": False},
    {"id": "e4", "title": "出張", "start": "2026-11-15T15:00:00.000Z", "end": "2026-11-16T15:00:00.000Z", "allDay": True},
    {"id": "e5", "title": "遠征", "start": "2026-12-10T01:00:00.000Z", "end": "2026-12-10T03:00:00.000Z", "allDay": False},
]
BATTERY_MOCK = """
(() => {
  const target = new EventTarget();
  const battery = { level: %s, charging: %s,
    addEventListener: (t, f) => target.addEventListener(t, f),
    removeEventListener: (t, f) => target.removeEventListener(t, f) };
  navigator.getBattery = () => Promise.resolve(battery);
  window.__battery = (level, charging) => {
    battery.level = level; battery.charging = charging;
    target.dispatchEvent(new Event('levelchange')); target.dispatchEvent(new Event('chargingchange'));
  };
})();
"""
NO_BATTERY = "delete Navigator.prototype.getBattery; try { delete navigator.getBattery; } catch (e) {}"


def check(name, cond, detail=""):
    count["n"] += 1
    print(("ok   " if cond else "FAIL ") + name + (f" — {detail}" if detail and not cond else ""))
    if not cond:
        failures.append(name)


def advance_minutes(page, minutes):
    """通信の時間切れ（20秒）より短く刻んで時計を進め、そのつど中継の返事を待つ"""
    for _ in range(minutes * 4):
        page.clock.run_for(15000)
        page.wait_for_timeout(40)


def body_has(page, cls):
    return page.evaluate(f"document.body.classList.contains('{cls}')")


def screen(page):
    return page.evaluate("document.body.dataset.screen")


def go(page, tab):
    if body_has(page, "dim"):
        page.mouse.click(640, 300)  # 暗くなっていたら、最初のタッチで明るさを戻す
    page.click(f"#tabs [data-tab={tab}]")
    page.wait_for_function(f"document.body.dataset.screen === '{tab}'")


def new_page(browser, *, start="2026-11-12T10:00:00+09:00", settings=None, storage=None, events=None,
             weather=None, battery="none", **context_args):
    """端末を再現したページを作る。settings=None なら未設定（初回起動）の状態。"""
    context = browser.new_context(viewport={"width": 1280, "height": 800}, **context_args)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.text.startswith("[desk]") else None)
    state = {"weather": "ok", "relay": "ok", "plugReply": "ok", "plug": [], "heartbeat": 0,
             "events": events if events is not None else EVENTS, "weatherBody": weather or FIXTURE}

    def on_weather(route):
        if state["weather"] == "ok":
            route.fulfill(status=200, content_type="application/json", body=json.dumps(state["weatherBody"]))
        else:
            route.abort()

    def on_relay(route):
        query = parse_qs(urlparse(route.request.url).query)
        action = query.get("action", ["events"])[0]
        if state["relay"] == "down":
            route.abort()
            return
        if state["relay"] == "html":
            route.fulfill(status=200, content_type="text/html", body="<html>ログイン</html>")
            return
        if action == "plug":
            wanted = query.get("state", [""])[0]
            state["plug"].append(wanted)
            body = {"ok": True, "state": wanted} if state["plugReply"] == "ok" else state["events"]
        elif action == "heartbeat":
            state["heartbeat"] += 1
            body = {"ok": True}
        else:
            body = state["events"]
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    page.route("https://api.open-meteo.com/**", on_weather)
    page.route("https://*.tts.quest/**", lambda route: route.abort())  # 実際の音声サービスには送らない
    page.route("https://script.google.com/**", on_relay)
    seed = dict(storage or {})
    if settings is not None:
        seed["desk.settings"] = json.dumps({**BASE_SETTINGS, **settings})
    for key, value in seed.items():
        page.add_init_script(f"if (!localStorage.getItem({key!r})) localStorage.setItem({key!r}, {value!r});")
    if battery == "none":
        page.add_init_script(NO_BATTERY)
    elif battery == "reject":
        page.add_init_script("navigator.getBattery = () => Promise.reject(new Error('denied'));")
    elif battery == "pending":
        page.add_init_script("navigator.getBattery = () => new Promise(() => {});")
    elif battery == "nan":
        page.add_init_script(BATTERY_MOCK % ("NaN", "false"))
    else:
        level, charging = battery
        page.add_init_script(BATTERY_MOCK % (level, "true" if charging else "false"))
    page.clock.install(time=start)
    return page, state, errors


def open_app(page, fragment=""):
    page.goto(URL + fragment)
    page.wait_for_timeout(300)


def lit(page, bar):
    return page.evaluate(f"[...document.querySelectorAll('{bar} i')].filter((i) => Number(i.style.opacity) > 0).length")


# ------------------------------------------------------------------ 休憩の3分前の予告
def run_break_warning(browser):
    page, state, errors = new_page(browser, settings={"workMin": 25})
    # 再生された音声の長さを記録する
    page.add_init_script("""window.__voice = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...a) {
        window.__voice.push(Math.round(this.buffer.duration * 10) / 10); return start.apply(this, a); };""")
    loaded = []
    page.on("response", lambda r: loaded.append(r.status) if "/assets/voice/" in r.url else None)
    open_app(page, "#timer")
    page.click("#t-toggle")
    page.wait_for_timeout(1000)
    check("音声: 3ファイルを読み込める", loaded == [200, 200, 200], str(loaded))
    page.clock.run_for(21 * 60000)
    check("予告: 残り4分ではまだ出ない", not body_has(page, "break-soon") and page.is_hidden("#toast"))
    page.clock.run_for(61000)
    check("予告: 残り3分で地色が変わる", body_has(page, "break-soon"))
    check("予告: 一言を表示", "あと3分で休憩" in page.inner_text("#toast"))
    played = page.evaluate("window.__voice")
    check("音声: 予告で1回再生", len(played) == 1, str(played))
    page.clock.run_for(3 * 60000)
    played = page.evaluate("window.__voice")
    check("音声: 作業の終了で3回再生", len(played) == 4 and len(set(played[1:])) == 1, str(played))
    check("予告: 休憩に入ると地色が戻る", not body_has(page, "break-soon")
          and page.evaluate("document.body.dataset.phase") == "short_break")
    check("予告まわり: ページのエラーなし", not errors, str(errors))
    page.context.close()


# ------------------------------------------------------------------ 初回起動から設定、タイマーまで
def run_first_use(browser):
    page, state, errors = new_page(browser)
    open_app(page)
    check("初回: 場所の入力を促す", "設定で場所を入力してください" in page.inner_text("#hw-message"))
    check("初回: カレンダー接続を促す", "設定でカレンダーを接続してください" in page.inner_text("#c-message"))
    check("初回: 通知音の案内が出ている", page.is_visible("#sound-hint"))
    check("時計は日本時間", page.inner_text("#home-clock") == "10:00", page.inner_text("#home-clock"))
    check("ホームのバーは20目盛りすべて点灯", lit(page, "#home-bar") == 20, str(lit(page, "#home-bar")))

    page.click("#home-clock")
    check("タップ後: 通知音の案内が消える", not page.is_visible("#sound-hint"))

    go(page, "settings")
    page.fill("[name=latitude]", "95")
    page.fill("[name=longitude]", "139.76")
    page.click("#settings-form button[type=submit]")
    check("設定: 範囲外の緯度でエラー表示", "緯度" in page.inner_text("[data-error=latitude]"))
    check("設定: エラー時は入力が残る", page.input_value("[name=latitude]") == "95")
    check("設定: エラー時は画面が変わらない", screen(page) == "settings")

    page.fill("[name=latitude]", "35.68")
    page.fill("[name=workMin]", "1")
    page.click("#settings-form button[type=submit]")
    page.wait_for_function("document.body.dataset.screen === 'home'")
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("ホーム: 今の天気を表示", page.inner_text("#hw-temp") == "14°", page.inner_text("#hw-temp"))

    go(page, "weather")
    check("天気: これから24時間を1時間ごとに表示", page.locator("#w-hours li").count() == 24, str(page.locator("#w-hours li").count()))
    check("天気: 最初は11時", page.inner_text("#w-hours li:first-child .h-time") == "11時")
    check("天気: 日付が変わるセルに「明日」の印", page.locator("#w-hours li .h-day").count() == 1
          and "0時" in page.inner_text("#w-hours li:has(.h-day)"))

    state["weather"] = "down"
    go(page, "home")
    page.clock.fast_forward("31:00")
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("減光: 31分放置で暗くなっている", body_has(page, "dim"))
    page.mouse.click(300, 200)  # 最初のタッチは明るさを戻すだけ
    check("減光: タッチで戻る", not body_has(page, "dim"))
    check("天気: 取得失敗でも前回値を表示", page.inner_text("#hw-temp") == "14°")
    go(page, "weather")
    check("天気: 更新できない旨を表示", "更新できません" in page.inner_text("#w-status"), page.inner_text("#w-status"))
    state["weather"] = "ok"

    go(page, "home")
    page.click("#home-timer")
    page.wait_for_function("document.body.dataset.screen === 'timer'")
    check("タイマー: 待機中は1分", page.inner_text("#t-remaining") == "01:00", page.inner_text("#t-remaining"))
    check("タイマー: 待機中はバーが20目盛り", lit(page, "#timer-bar") == 20)
    page.click("#t-toggle")
    check("タイマー: 開始で作業の色", page.evaluate("document.body.dataset.phase") == "work")
    check("タイマー: ボタンが一時停止に", page.inner_text("#t-toggle") == "一時停止")

    page.clock.run_for(30000)
    n = lit(page, "#timer-bar")
    check("バー: 半分経過で点灯は10目盛り前後", 9 <= n <= 11, str(n))
    check("バー: まだ終了間近の色ではない", page.get_attribute("#timer-bar", "data-low") != "true")

    page.clock.fast_forward("00:02")
    page.reload()
    page.wait_for_timeout(300)
    check("再読み込み: 走行中のまま復元", page.inner_text("#t-remaining") == "00:28", page.inner_text("#t-remaining"))
    check("再読み込み: タイマー画面のまま", screen(page) == "timer")

    page.clock.run_for(23000)
    check("バー: 残り10%以下で終了間近の色", page.get_attribute("#timer-bar", "data-low") == "true")
    check("バー: 残り5秒で点灯は2目盛り以下", lit(page, "#timer-bar") <= 2, str(lit(page, "#timer-bar")))
    check("作業中は2分以上たってもタイマー画面のまま", screen(page) == "timer")

    page.clock.run_for(6000)
    check("作業終了: 休憩に切り替わる", page.evaluate("document.body.dataset.phase") == "short_break")
    check("作業終了: 丸が1つ埋まる", page.locator("#t-rounds li.done").count() == 1)
    check("作業終了: 休憩は5分から数える", page.inner_text("#t-remaining").startswith("04:5"), page.inner_text("#t-remaining"))

    page.click("#t-toggle")
    check("一時停止: バーが薄くなる", page.get_attribute("#timer-bar", "data-paused") == "true")
    page.click("#t-reset")
    check("リセット: 待機に戻る", page.evaluate("document.body.dataset.phase") == "idle")
    page.clock.run_for(121000)
    check("待機中のタイマー画面は2分でホームに戻る", screen(page) == "home", screen(page))
    page.clock.run_for(3 * 60000 + 5000)
    check("減光: 5分無操作で暗くなる", body_has(page, "dim"))
    page.mouse.click(400, 300)
    check("減光解除のタッチでボタンは押されない", page.evaluate("document.body.dataset.phase") == "idle" and screen(page) == "home")
    check("初回起動まわり: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()


# ------------------------------------------------------------------ タブと週間カレンダー
def run_tabs_and_week(browser):
    page, state, errors = new_page(browser, settings={})
    open_app(page)
    check("タブ: ホームが選択状態", page.get_attribute("#tabs [data-tab=home]", "aria-current") == "page")
    go(page, "week")
    check("タブ: 週間が選択状態", page.get_attribute("#tabs [data-tab=week]", "aria-current") == "page"
          and page.get_attribute("#tabs [data-tab=home]", "aria-current") is None)
    days = page.locator("#week-days > li")
    check("週間: 1か月（31日）分の列がある", days.count() == 31, str(days.count()))
    check("週間: 28日後の予定がその日に出る（1か月先まで見える）", "遠征" in days.nth(28).inner_text() and "遠征" not in days.nth(27).inner_text(), days.nth(28).inner_text())
    check("週間: 先頭の日と月が替わる日に「n月」が出る", "11月" in days.nth(0).inner_text() and "12月" in days.nth(19).inner_text() and "月" not in days.nth(1).inner_text().replace("曜日", ""), days.nth(19).inner_text())
    check("週間: 今日の列に印と見出し", days.nth(0).get_attribute("data-today") == "true" and "木" in days.nth(0).inner_text())
    check("週間: 今日の予定が今日の列に出る", "設計レビュー" in days.nth(0).inner_text() and "10:15" in days.nth(0).inner_text())
    check("週間: 2日後の予定がその列に出る", "歯医者" in days.nth(2).inner_text() and "歯医者" not in days.nth(1).inner_text(), days.nth(2).inner_text())
    check("週間: 終日予定がその日の列にだけ出る", "出張" in days.nth(4).inner_text() and "出張" not in days.nth(5).inner_text()
          and "出張" not in days.nth(3).inner_text())

    page.clock.run_for(119000)
    check("自動復帰: 2分たつ前は週間のまま", screen(page) == "week")
    page.clock.run_for(2000)
    check("自動復帰: 2分でホームに戻る", screen(page) == "home")

    go(page, "weather")
    page.clock.run_for(60000)
    page.mouse.click(640, 300)
    page.clock.run_for(100000)
    check("自動復帰: 操作すると数え直す", screen(page) == "weather")
    go(page, "settings")
    page.clock.run_for(4 * 60000)
    check("自動復帰: 設定画面からは戻らない", screen(page) == "settings")
    check("タブまわり: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()


# ------------------------------------------------------------------ 予定の通知（v1 レビュー指摘の確認を引き継ぐ）
def run_notifications(browser):
    page, state, errors = new_page(browser, settings={})
    open_app(page)
    check("予定: 中継から取得してホームに表示", "設計レビュー" in page.inner_text("#c-events"), page.inner_text("#c-events"))
    page.clock.run_for(1000)
    check("準備の声かけ: 30分前の時間帯に帯が出る", "そろそろ準備" in page.inner_text("#toast"), page.inner_text("#toast"))
    page.click("#toast")
    page.clock.run_for(4 * 60000 + 57000)
    check("通知前: まだ帯は出ていない", not page.is_visible("#toast"))
    page.clock.run_for(2500)
    check("通知: 開始10分前に帯が出る", page.is_visible("#toast"))
    check("通知: 同時刻の予定は両方とも帯に出る",
          "設計レビュー" in page.inner_text("#toast") and "部品の受け取り" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("通知: 明滅している", page.evaluate("document.body.dataset.flash") == "depart")
    page.clock.run_for(30000)
    check("通知: 5分以上放置していても暗くならない", not body_has(page, "dim"))
    page.clock.run_for(40000)
    check("通知: 帯は60秒で消える", not page.is_visible("#toast"))

    page.reload()
    page.wait_for_timeout(300)
    page.clock.run_for(3000)
    check("再読み込み: 同じ予定を二度は通知しない", not page.is_visible("#toast"))

    state["relay"] = "html"
    page.clock.run_for(31 * 60000)
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    page.mouse.click(300, 200)
    check("中継がHTMLを返しても前回の予定を保つ", "歯医者" in page.inner_text("#c-events"), page.inner_text("#c-events"))
    check("中継の失敗を表示する", "更新できません" in page.inner_text("#c-status"), page.inner_text("#c-status"))
    check("通知まわり: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()


# ------------------------------------------------------------------ 定期リマインダー
def run_reminders(browser):
    page, state, errors = new_page(browser, settings={}, events=[])
    open_app(page)
    go(page, "settings")
    page.click("#rem-form button[type=submit]")
    check("リマインダー: 題名なしはエラー", page.inner_text("[data-rem-error=title]") != "")
    check("リマインダー: 曜日なしはエラー", page.inner_text("[data-rem-error=weekdays]") != "")
    page.fill("#rem-form [name=title]", "ゴミ出し")
    page.check("#rem-form [name=weekday][value='4']")
    page.check("#rem-form [name=weekday][value='2']")
    page.fill("#rem-form [name=time]", "10:20")
    page.click("#rem-form button[type=submit]")
    check("リマインダー: 追加すると一覧に出る", "ゴミ出し" in page.inner_text("#rem-list") and "10:20" in page.inner_text("#rem-list"), page.inner_text("#rem-list"))
    check("リマインダー: 追加後は入力欄が空に戻る", page.input_value("#rem-form [name=title]") == "")

    go(page, "week")
    days = page.locator("#week-days > li")
    check("リマインダー: 週間の木曜（今日）に出る", "ゴミ出し" in days.nth(0).inner_text())
    check("リマインダー: 週間の火曜にも出て、金曜には出ない", "ゴミ出し" in days.nth(5).inner_text() and "ゴミ出し" not in days.nth(1).inner_text())

    go(page, "home")
    page.clock.run_for(19 * 60000)
    check("リマインダー: 時刻の前は鳴らない", not page.is_visible("#toast"))
    page.clock.run_for(61000)
    check("リマインダー: 時刻になると帯が出る", page.is_visible("#toast") and "ゴミ出し" in page.inner_text("#toast"), page.inner_text("#toast"))
    check("リマインダー: 放置していても暗くならない", not body_has(page, "dim"))

    page.reload()
    page.wait_for_timeout(300)
    page.clock.run_for(3000)
    check("リマインダー: 再読み込みしても繰り返さない", not page.is_visible("#toast"))

    go(page, "settings")
    page.click("#rem-list button")
    check("リマインダー: 削除すると一覧から消える", "ゴミ出し" not in page.inner_text("#rem-list"))
    go(page, "week")
    check("リマインダー: 削除すると週間からも消える", "ゴミ出し" not in page.inner_text("#week-days"))
    check("リマインダーまわり: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()


def open_packing(page):
    """持ち物の予定の表は閉じた状態で始まるので、すべて開く"""
    for i in range(page.locator(".pack-toggle").count()):
        toggle = page.locator(".pack-toggle").nth(i)
        if toggle.get_attribute("aria-expanded") == "false":
            toggle.click()


# ------------------------------------------------------------------ 持ち物（予定ごとの確認表）
def run_packing(browser):
    page, state, errors = new_page(browser, settings={}, events=EVENTS)
    open_app(page)
    go(page, "packing")
    check("持ち物: 予定の表は閉じた状態で始まり、要約が出る", page.locator(".pack-toggle[aria-expanded=false]").count() == 5
          and page.locator(".pack-table").count() == 0 and "未設定" in page.locator("#pack-events > section").nth(0).inner_text())
    open_packing(page)
    check("持ち物: 見出しをタップすると表が開く", page.locator(".pack-table").count() == 5)
    sections = page.locator("#pack-events > section")
    check("持ち物: 1か月先までの予定ごとに表が出る", sections.count() == 5, str(sections.count()))
    check("持ち物: 最初は行がない", sections.nth(0).locator("tbody tr").count() == 1 and "行を追加" in sections.nth(0).inner_text())

    page.fill("#pack-opt-form [name=name]", "   ")
    page.click("#pack-opt-form button[type=submit]")
    check("持ち物: 空の選択肢はエラー", page.inner_text("[data-pack-error=name]") != "")
    page.fill("#pack-opt-form [name=name]", "水筒")
    page.click("#pack-opt-form button[type=submit]")
    check("持ち物: 選択肢を追加すると一覧に出る", "水筒" in page.inner_text("#pack-options"))
    check("持ち物: 追加後は入力欄が空に戻る", page.input_value("#pack-opt-form [name=name]") == "")

    sections.nth(0).locator("button.pack-add").click()
    check("持ち物: 行を追加すると1行増える", sections.nth(0).locator("tbody tr").count() == 1 and sections.nth(0).locator("tbody select").count() == 1)
    sections.nth(0).locator("tbody select").select_option("水筒")
    sections.nth(0).locator("input[data-field=c1]").check()
    page.reload()
    page.wait_for_timeout(300)
    go(page, "packing")
    open_packing(page)
    check("持ち物: 再読み込みしても選んだ持ち物が残る", page.locator("#pack-events > section").nth(0).locator("tbody select").input_value() == "水筒")
    check("持ち物: 再読み込みしてもチェックが残る", page.locator("#pack-events > section").nth(0).locator("input[data-field=c1]").is_checked())
    check("持ち物: 別の予定の表には影響しない", page.locator("#pack-events > section").nth(1).locator("tbody tr").count() == 1
          and "行を追加" in page.locator("#pack-events > section").nth(1).inner_text())

    page.locator("#pack-events > section").nth(1).locator("button.pack-add").click()
    row_select = page.locator("#pack-events > section").nth(1).locator("tbody select")
    row_select.select_option(label="＋ 新しい持ち物を追加…")
    check("持ち物: 行の中で「追加」を選ぶと名前の入力欄が出る", page.locator("#pack-events > section").nth(1).locator("input[name=name]").count() == 1)
    page.locator("#pack-events > section").nth(1).locator("input[name=name]").fill("   ")
    page.locator("#pack-events > section").nth(1).locator("form.pack-new button[type=submit]").click()
    check("持ち物: 行の中の追加も空はエラー", page.locator("#pack-events > section").nth(1).locator("p.error").count() == 1)
    page.locator("#pack-events > section").nth(1).locator("input[name=name]").fill("傘")
    page.locator("#pack-events > section").nth(1).locator("form.pack-new button[type=submit]").click()
    check("持ち物: 行の中で足した持ち物は選択肢に入り、その行に入る", "傘" in page.inner_text("#pack-options") and page.locator("#pack-events > section").nth(1).locator("tbody select").input_value() == "傘")
    page.locator("#pack-events > section").nth(1).locator("tbody select").select_option("水筒")
    page.locator("#pack-events > section").nth(0).locator("button.pack-remove").click()
    check("持ち物: 行を削除すると表から消える", "行を追加" in page.locator("#pack-events > section").nth(0).inner_text())
    page.locator("#pack-options li", has_text="水筒").locator("button[data-action=remove-option]").click()
    check("持ち物: 選択肢を削除すると一覧から消える", "水筒" not in page.inner_text("#pack-options"))
    check("持ち物: 初めて開くと初期リストが入っている", "塩タブ" in page.inner_text("#pack-options") and "ユニフォーム:はちまき" in page.inner_text("#pack-options"))
    sections.nth(1).locator("input[data-field=count]").fill("5")
    sections.nth(1).locator("input[data-field=count]").press("Enter")
    page.reload()
    page.wait_for_timeout(300)
    go(page, "packing")
    open_packing(page)
    check("持ち物: 個数は再読み込みしても残る", page.locator("#pack-events > section").nth(1).locator("input[data-field=count]").nth(0).input_value() == "5")
    sections.nth(1).locator(".pack-toggle").click()
    check("持ち物: もう一度タップすると閉じ、持ち物の件数とチェック数の要約が出る",
          page.locator(".pack-table").count() == 4 and "1件" in sections.nth(1).inner_text() and "Bさん 0/1" in sections.nth(1).inner_text(),
          sections.nth(1).inner_text())
    check("持ち物まわり: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()


# ------------------------------------------------------------------ 2人の名前（端末の設定）
def run_person_names(browser):
    # 名前の欄ができる前に保存された設定と持ち物を、そのまま引き継ぐ
    saved = {"options": ["水筒", "タオル"], "lists": {"e1": {"startMs": 1794446100000, "rows": [
        {"item": "水筒", "c1": True, "c2": False}, {"item": "タオル", "c1": True, "c2": True}]}}}
    page, state, errors = points_page(browser, can_edit=True, storage={"desk.packing": json.dumps(saved)})
    section = page.locator("#pack-events > section").first
    summary = lambda: section.locator(".pack-sum").inner_text()
    go(page, "packing")
    check("名前: 未設定なら仮の名前で、保存済みのチェックが残る", summary() == "2件　Aさん 2/2　Bさん 1/2", summary())

    go(page, "settings")
    page.fill("[name=personA]", "一二三四五六七")
    page.click("#settings-form button[type=submit]")
    check("名前: 7文字はエラー", "6文字まで" in page.inner_text("[data-error=personA]") and screen(page) == "settings")
    page.fill("[name=personA]", "太郎")
    page.fill("[name=personB]", "花子")
    page.click("#settings-form button[type=submit]")
    page.wait_for_function("document.body.dataset.screen === 'home'")
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("名前: ホームの得点と記録に出る", page.locator(".score-name").all_inner_texts() == ["太郎", "花子"]
          and page.locator(".sh-name").all_inner_texts()[:2] == ["太郎", "花子"])
    go(page, "points")
    check("名前: 得点の操作画面に出る", "太郎　3点" in page.locator(".pt-person h2").first.inner_text())
    go(page, "packing")
    check("名前: 名前を変えてもチェックはそのまま", summary() == "2件　太郎 2/2　花子 1/2", summary())
    section.locator(".pack-toggle").click()
    check("名前: 表の見出しに出る", section.locator("th").all_inner_texts() == ["もちもの", "個数", "太郎", "花子"])
    check("名前: チェック欄が元の並びのまま", [section.locator(f"input[data-field={f}]").nth(i).is_checked() for i in (0, 1) for f in ("c1", "c2")]
          == [True, False, True, True])
    page.reload()
    page.wait_for_timeout(300)
    go(page, "packing")
    check("名前: 再読み込みしても残る", summary() == "2件　太郎 2/2　花子 1/2", summary())
    check("名前: 中継に名前を送らない", not any("太郎" in json.dumps(p, ensure_ascii=False) for p in state["posts"]))
    check("名前: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()


# ------------------------------------------------------------------ 持ち物のパッケージ（大分類）
def run_packing_packages(browser):
    page, state, errors = new_page(browser, settings={}, events=EVENTS)
    open_app(page)
    go(page, "packing")
    open_packing(page)
    sections = page.locator("#pack-events > section")
    check("パッケージ: 初めは3つとも空", page.locator("#pack-packages li").count() == 3 and page.locator("#pack-packages .pack-empty").count() == 3)

    sections.nth(0).locator("button.pack-add").click()
    check("パッケージ: 行の選択肢に中分類（着替え・ユニフォーム）が出る", sections.nth(0).locator("optgroup[label=着替え]").count() == 1 and sections.nth(0).locator("optgroup[label=ユニフォーム]").count() == 1)
    sections.nth(0).locator("tbody select").select_option("塩タブ")
    sections.nth(0).locator("input[data-field=count]").fill("5")
    sections.nth(0).locator("input[data-field=count]").press("Enter")
    sections.nth(0).locator("button.pack-add").click()
    sections.nth(0).locator("tbody tr").nth(1).locator("select").select_option("着替え:上")

    sections.nth(0).locator("button.pack-add").click()
    sections.nth(0).locator("[data-package-for]").select_option("大会")
    sections.nth(0).locator("button[data-action=save-package]").click()
    check("パッケージ: 選んだ行だけが保存される（未選択の行は除く）", "大会のパッケージに2件を保存しました" in sections.nth(0).inner_text())
    check("パッケージ: 一覧に中分類つきで出る", "塩タブ×5" in page.inner_text("#pack-packages") and "着替え: 上×1" in page.inner_text("#pack-packages"))

    sections.nth(1).locator("[data-package-for]").select_option("大会")
    sections.nth(1).locator("button[data-action=apply-package]").click()
    check("パッケージ: 別の予定に適用すると持ち物が一括で入る", sections.nth(1).locator("tbody tr").count() == 2 and "2件追加しました" in sections.nth(1).inner_text())
    check("パッケージ: 個数も一緒に入る", sections.nth(1).locator("input[data-field=count]").nth(0).input_value() == "5")
    check("パッケージ: 適用先の選択（大会）が再描画後も残る", sections.nth(1).locator("[data-package-for]").input_value() == "大会")
    sections.nth(1).locator("button[data-action=apply-package]").click()
    check("パッケージ: 2回目は重ねて入れない", sections.nth(1).locator("tbody tr").count() == 2 and "すべて入っています" in sections.nth(1).inner_text())
    sections.nth(1).locator("[data-package-for]").select_option("練習試合")
    sections.nth(1).locator("button[data-action=apply-package]").click()
    check("パッケージ: 空のパッケージはエラーを出す", "まだ空です" in sections.nth(1).inner_text())

    page.reload()
    page.wait_for_timeout(300)
    go(page, "packing")
    open_packing(page)
    check("パッケージ: 再読み込みしても残る", "塩タブ×5" in page.inner_text("#pack-packages"))
    check("パッケージまわり: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()


# ------------------------------------------------------------------ 雨の予告と夜間
def run_rain_and_night(browser):
    rainy = json.loads(json.dumps(FIXTURE))
    rainy["hourly"]["precipitation_probability"][12] = 80  # 12時
    page, state, errors = new_page(browser, settings={}, weather=rainy, events=[])
    open_app(page)
    page.clock.run_for(1000)
    check("雨の予告: 3時間以内の雨をホームに表示", page.is_visible("#home-rain") and "12時" in page.inner_text("#home-rain")
          and "80%" in page.inner_text("#home-rain"), page.inner_text("#home-rain"))
    page.context.close()

    page, state, errors = new_page(browser, settings={}, events=[])
    open_app(page)
    page.clock.run_for(1000)
    check("雨の予告: 雨がなければ表示しない", not page.is_visible("#home-rain"))
    page.context.close()

    late = [{"id": "n1", "title": "夜の予定", "start": "2026-11-12T14:15:00.000Z", "end": "2026-11-12T15:00:00.000Z", "allDay": False}]
    page, state, errors = new_page(browser, start="2026-11-12T23:00:00+09:00", settings={"prepareLeadMin": 0}, events=late)
    open_app(page)
    page.clock.run_for(25000)
    check("夜間: 30秒たつ前は明るい", not body_has(page, "dim"))
    page.clock.run_for(10000)
    check("夜間: 無操作30秒で暗くなる", body_has(page, "dim") and body_has(page, "night"))
    page.clock.run_for(4 * 60000 + 26000)
    check("夜間: 通知のときは明るさが戻る", page.is_visible("#toast") and not body_has(page, "dim"), page.inner_text("#toast"))
    check("夜間まわり: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()

    page, state, errors = new_page(browser, start="2026-11-12T23:00:00+09:00", settings={"nightEnabled": False}, events=[])
    open_app(page)
    page.clock.run_for(60000)
    check("夜間: 無効にすると30秒では暗くならない", not body_has(page, "dim") and not body_has(page, "night"))
    page.context.close()


# ------------------------------------------------------------------ 電源管理
def run_power(browser):
    page, state, errors = new_page(browser, settings={"plugEnabled": True}, events=[], battery=(0.30, False))
    open_app(page)
    page.clock.run_for(2000)
    page.wait_for_timeout(200)
    check("電源: 残量をホームに表示", page.is_visible("#home-battery") and "30%" in page.inner_text("#home-battery"), page.inner_text("#home-battery"))
    check("電源: 下限以下で「入」を1回送る", state["plug"] == ["on"], str(state["plug"]))
    page.evaluate("window.__battery(0.31, true)")
    page.clock.run_for(3 * 60000)
    page.wait_for_timeout(200)
    check("電源: 充電が始まれば繰り返さない", state["plug"] == ["on"], str(state["plug"]))
    page.evaluate("window.__battery(0.85, true)")
    page.clock.run_for(2000)
    page.wait_for_timeout(200)
    check("電源: 上限以上で「切」を送る", state["plug"] == ["on", "off"], str(state["plug"]))
    advance_minutes(page, 6)
    check("電源: 切ったのに充電が続いていれば5分後に送り直す", state["plug"] == ["on", "off", "off"], str(state["plug"]))
    page.evaluate("window.__battery(0.85, false)")  # プラグが切れて充電が止まった
    advance_minutes(page, 11)
    check("電源: 充電が止まれば送り直しをやめる", state["plug"] == ["on", "off", "off"], str(state["plug"]))
    check("電源: 指示がない間は10分ごとに生存連絡を送る", state["heartbeat"] >= 1, str(state["heartbeat"]))
    go(page, "settings")
    check("電源: 設定画面に最後の指示を表示", "切" in page.inner_text("#power-status"), page.inner_text("#power-status"))
    check("電源まわり: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()

    # 古い中継（plug を知らず、予定の配列を返す）では成功扱いにせず、やり直す
    page, state, errors = new_page(browser, settings={"plugEnabled": True}, events=[], battery=(0.20, False))
    state["plugReply"] = "array"
    open_app(page)
    page.clock.run_for(2000)
    page.wait_for_timeout(200)
    first = len(state["plug"])
    page.clock.run_for(2 * 60000 + 2000)
    page.wait_for_timeout(200)
    check("電源: 中継が成功を返さない間は送り直す", first >= 1 and len(state["plug"]) > first, f"{first} → {len(state['plug'])}")
    go(page, "settings")
    check("電源: 届いていない旨を設定画面に表示", "届いていません" in page.inner_text("#power-status"), page.inner_text("#power-status"))
    state["plugReply"] = "ok"
    page.clock.run_for(61000)
    page.wait_for_timeout(200)
    page.evaluate("window.__battery(0.21, true)")
    settled = len(state["plug"])
    page.clock.run_for(3 * 60000)
    page.wait_for_timeout(200)
    check("電源: 成功したら送り直しをやめる", len(state["plug"]) == settled, f"{settled} → {len(state['plug'])}")
    page.context.close()

    # 無効のとき・電池を読めないとき
    page, state, errors = new_page(browser, settings={"plugEnabled": False}, events=[], battery=(0.20, False))
    open_app(page)
    page.clock.run_for(3 * 60000)
    page.wait_for_timeout(200)
    check("電源: 無効なら指示も生存連絡も送らない", state["plug"] == [] and state["heartbeat"] == 0, str(state["plug"]))
    page.context.close()

    page, state, errors = new_page(browser, settings={"plugEnabled": True}, events=[], battery="none")
    open_app(page)
    page.clock.run_for(3 * 60000)
    page.wait_for_timeout(200)
    check("電源: 電池を読めない端末では指示を送らない", state["plug"] == [], str(state["plug"]))
    check("電源: 電池を読めない端末では残量を表示しない", not page.is_visible("#home-battery"))
    go(page, "settings")
    check("電源: 読めない旨を設定画面に表示", "読めない" in page.inner_text("#power-status"), page.inner_text("#power-status"))
    check("電源（読めない場合）: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()


# ------------------------------------------------------------------ 電池の値を信用できないとき（v2 レビュー指摘 I-1〜I-3）
def run_power_trust(browser):
    # 値がうそ（いつも100%・充電中のまま）: 切る指示を2回送り直しても充電中なら、自動制御をやめてプラグを入れる
    page, state, errors = new_page(browser, settings={"plugEnabled": True}, events=[], battery=(1.0, True))
    open_app(page)
    page.clock.run_for(2000)
    page.wait_for_timeout(200)
    check("値がうそ: まず「切」を送る", state["plug"] == ["off"], str(state["plug"]))
    for _ in range(12):
        page.clock.run_for(60000)
        page.wait_for_timeout(30)
    check("値がうそ: 送り直しても充電中のままなら、自動制御をやめて「入」を送る",
          state["plug"] == ["off", "off", "off", "on"], str(state["plug"]))
    beats = state["heartbeat"]
    for _ in range(15):
        page.clock.run_for(60000)
        page.wait_for_timeout(20)
    check("値がうそ: やめた後は指示も生存連絡も送らない（中継の安全策に任せる）",
          state["plug"] == ["off", "off", "off", "on"] and state["heartbeat"] == beats, f"{state['plug']} hb {beats}→{state['heartbeat']}")
    go(page, "settings")
    check("値がうそ: 設定画面に自動制御を止めた旨を表示", "止めました" in page.inner_text("#power-status"), page.inner_text("#power-status"))
    page.click("#settings-form button[type=submit]")
    page.wait_for_timeout(200)
    page.clock.run_for(1000)
    page.wait_for_timeout(200)  # 1回目の指示の返事を待つ
    page.clock.run_for(60000)
    page.wait_for_timeout(200)
    check("値がうそ: 設定を保存し直すと再開する", state["plug"][-1] == "off" and len(state["plug"]) == 5, str(state["plug"]))
    check("値がうそ: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()

    # 値が止まる（切った後、60分たっても残量が変わらない）
    page, state, errors = new_page(browser, settings={"plugEnabled": True}, events=[], battery=(0.85, False))
    open_app(page)
    page.clock.run_for(2000)
    page.wait_for_timeout(200)
    check("値が止まる: まず「切」を送る", state["plug"] == ["off"], str(state["plug"]))
    for _ in range(58):
        page.clock.run_for(60000)
        page.wait_for_timeout(15)
    check("値が止まる: 60分たつ前は何も送らない", state["plug"] == ["off"], str(state["plug"]))
    check("値が止まる: 60分たつ前は生存連絡を送る", state["heartbeat"] >= 5, str(state["heartbeat"]))
    for _ in range(4):
        page.clock.run_for(60000)
        page.wait_for_timeout(30)
    check("値が止まる: 60分変わらなければ「入」を送る", state["plug"] == ["off", "on"], str(state["plug"]))
    page.context.close()

    # 電池を読めない3つの場合: 拒否される・値が数でない・返事がない
    for mode, label in (("reject", "拒否"), ("nan", "値が数でない"), ("pending", "返事がない")):
        page, state, errors = new_page(browser, settings={"plugEnabled": True}, events=[], battery=mode)
        open_app(page)
        page.clock.run_for(12000)
        page.wait_for_timeout(200)
        go(page, "settings")
        check(f"電池を読めない（{label}）: 読めない旨を表示", "読めない" in page.inner_text("#power-status"), page.inner_text("#power-status"))
        page.clock.run_for(11 * 60000)
        page.wait_for_timeout(200)
        check(f"電池を読めない（{label}）: 指示も生存連絡も送らない", state["plug"] == [] and state["heartbeat"] == 0,
              f"{state['plug']} hb {state['heartbeat']}")
        check(f"電池を読めない（{label}）: ページのエラーなし", not errors, "; ".join(errors))
        page.context.close()


# ------------------------------------------------------------------ 復旧とタッチ（v1 レビュー指摘の確認を引き継ぐ）
def run_recovery_and_touch(browser):
    bad = {"desk.cache.calendar": '{"data":{"oops":1},"updatedAt":1}', "desk.cache.weather": '{"data":{"x":1},"updatedAt":1}',
           "desk.reminders": '{"oops":1}', "desk.power": "x"}
    page, state, errors = new_page(browser, settings={}, storage=bad)
    state["weather"] = "down"
    state["relay"] = "down"
    open_app(page)
    check("壊れた保存データでも時計が出る", page.inner_text("#home-clock") == "10:00", page.inner_text("#home-clock"))
    page.clock.run_for(2000)
    check("壊れた保存データでもタイマー表示が出る", page.inner_text("#bar-time") == "25:00", page.inner_text("#bar-time"))
    check("起動時に通信できない: 天気は取得できない旨を表示", "取得できません" in page.inner_text("#hw-message"), page.inner_text("#hw-message"))
    go(page, "week")
    check("起動時に通信できない: 週間は取得できない旨を表示", "取得できません" in page.inner_text("#week-message"), page.inner_text("#week-message"))
    go(page, "home")
    state["weather"] = "ok"
    state["relay"] = "ok"
    page.clock.run_for(61000)
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("通信が戻ると1分ほどで天気が出る", page.inner_text("#hw-temp") == "14°", page.inner_text("#hw-temp"))
    check("通信が戻ると1分ほどで予定が出る", "設計レビュー" in page.inner_text("#c-events"), page.inner_text("#c-events"))
    check("復旧まわり: ページのエラーなし", not errors, "; ".join(errors))
    page.context.close()

    page, state, errors = new_page(browser, settings={}, has_touch=True)
    open_app(page)
    check("タッチ: 最初は案内が出ている", page.is_visible("#sound-hint"))
    page.tap("#sound-hint")
    page.wait_for_timeout(300)
    check("タッチ: 案内をタップすると消える", not page.is_visible("#sound-hint"))
    page.tap("#tabs [data-tab=week]")
    page.wait_for_timeout(200)
    check("タッチ: タブで画面が切り替わる", screen(page) == "week")
    page.context.close()


# ------------------------------------------------------------------ 得点
def points_page(browser, *, can_edit, items=None, outdated=False, size=None, storage=None, goals=None, scores=None):
    page, state, errors = new_page(browser, settings={}, storage=storage)
    if size:
        page.set_viewport_size({"width": size[0], "height": size[1]})
    data = {"items": items or [{"id": "d1", "title": "良いことをした", "points": 1}, {"id": "d3", "title": "悪いことをした", "points": -1}],
            "scores": scores or [3, -2],
            "history": [{"id": f"h{i}", "who": i % 2, "title": "言われても行動できなかった", "points": -1,
                         "atMs": 1794441600000 - i * 3600000} for i in range(5)]}
    if goals is not None:
        data["goals"] = goals
    state.update(posts=[], post="ok", data=data)

    def on_points(route):
        if "action=points" not in route.request.url:
            route.fallback()
            return
        if outdated:
            body = {"error": "bad_request"}
        elif route.request.method == "POST":
            op = json.loads(route.request.post_data)
            state["posts"].append(op)
            if state["post"] == "down":
                route.abort()
                return
            if op["op"] == "award":
                item = next(i for i in data["items"] if i["id"] == op["itemId"])
                data["scores"][op["who"]] += item["points"]
            if op["op"] == "use":
                data["scores"][op["who"]] = 0
            if op["op"] == "goals_set":
                data["goals"] = op["goals"]
            if op["op"] == "goal_claim":
                data["scores"][op["who"]] -= op["points"]
            if op["op"] == "item_add":
                data["items"].append({"id": "i9", "title": op["title"], "points": op["points"]})
            body = {"ok": True, "canEdit": can_edit, "data": data}
        else:
            body = {"ok": True, "canEdit": can_edit, "data": data}
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    page.route("https://script.google.com/**", on_points)
    open_app(page)
    page.clock.run_for(2000)
    page.wait_for_timeout(300)
    return page, state, errors


def run_points(browser):
    page, state, errors = points_page(browser, can_edit=False)
    check("得点(タブレット): 2人の得点を表示", page.locator(".score-value").all_inner_texts() == ["3", "\u22122"])
    check("得点(タブレット): 項目一覧と記録5件", page.locator("#p-items li").count() == 2 and page.locator("#p-history li").count() == 5)
    check("得点(タブレット): ホームに操作ボタンがない", page.locator("#home-points button, #home-points input").count() == 0)
    check("得点(タブレット): 得点タブが出ない", not page.is_visible("#tabs [data-tab=points]"))
    page.evaluate("location.hash = '#points'")
    page.wait_for_timeout(200)
    check("得点(タブレット): 直接開いても操作できない", not page.is_visible("#pt-body") and "記録できません" in page.inner_text("#pt-message"))
    state["data"]["scores"] = [10, 0]
    page.evaluate("location.hash = '#home'")
    page.clock.run_for(61000)
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("得点(タブレット): 1分ほどで他の端末の操作が出る", page.locator(".score-value").all_inner_texts() == ["10", "0"])
    check("得点(タブレット): ページのエラーなし", not errors, str(errors))
    page.context.close()

    page, state, errors = points_page(browser, can_edit=True, size=(390, 844))
    go(page, "points")
    page.locator(".pt-person").nth(1).locator(".pt-give").first.click()
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("得点(スマホ): 押した人と項目を送る", state["posts"] == [{"op": "award", "who": 1, "itemId": "d1"}], str(state["posts"]))
    check("得点(スマホ): 合計がすぐ変わる", "\u22121点" in page.locator(".pt-person h2").nth(1).inner_text())
    asked = []
    answer = {"ok": False}
    page.on("dialog", lambda d: (asked.append(d.message), d.accept() if answer["ok"] else d.dismiss()))
    use = page.locator("[data-action=use]").first
    use.click()
    page.wait_for_timeout(200)
    check("得点(スマホ): 使う前に確認し、やめると送らない", asked == ["Aさんの3点を使って0点にしますか？"] and len(state["posts"]) == 1, str(asked))
    answer["ok"] = True
    use.click()
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("得点(スマホ): 使うとその人だけ0点になる", state["posts"][-1] == {"op": "use", "who": 0, "score": 3}
          and "Aさん　0点" in page.locator(".pt-person h2").first.inner_text() and "Bさん　\u22121点" in page.locator(".pt-person h2").nth(1).inner_text())
    check("得点(スマホ): 0点では使うボタンを押せない", use.is_disabled())
    page.fill("#pt-add [name=title]", "手伝い")
    page.fill("#pt-add [name=points]", "２")
    page.click("#pt-add button")
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("得点(スマホ): 全角の点数で項目を追加", state["posts"][-1] == {"op": "item_add", "title": "手伝い", "points": 2}, str(state["posts"]))
    check("得点(スマホ): 追加後に入力欄が空になる", page.input_value("#pt-add [name=title]") == "")
    page.locator(".pt-items [name=title]").first.fill("書きかけ")
    page.clock.run_for(61000)
    page.wait_for_timeout(300)
    check("得点(スマホ): 自動更新で書きかけが消えない", page.locator(".pt-items [name=title]").first.input_value() == "書きかけ")
    state["post"] = "down"
    page.locator(".pt-give").first.click()
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("得点(スマホ): 失敗したら確かめるよう案内", "確かめて" in page.inner_text("#pt-status"), page.inner_text("#pt-status"))
    check("得点(スマホ): ページのエラーなし", not errors, str(errors))
    page.context.close()

    page, state, errors = points_page(browser, can_edit=True, outdated=True)
    check("得点: 中継が古いときは更新を案内", "中継の更新" in page.inner_text("#p-message"), page.inner_text("#p-message"))
    page.context.close()

    many = [{"id": f"d{i}", "title": "言われても行動できなかった", "points": -99} for i in range(12)]
    for size in ((800, 1280), (600, 960)):
        page, state, errors = points_page(browser, can_edit=False, items=many, size=size)
        fits = page.evaluate("(() => { const s = document.getElementById('screen-home'); return s.scrollHeight <= s.clientHeight + 1; })()")
        check(f"得点: 項目12件でも {size[0]}x{size[1]} のホームに収まる", fits)
        page.context.close()


GOALS = [{"title": t, "points": p} for t, p in (("シール", 5), ("文房具", 10), ("映画", 20), ("プール", 35), ("遊園地", 50))]


def run_goals(browser):
    page, state, errors = points_page(browser, can_edit=False, goals=GOALS, scores=[8, -2])
    overlay = page.locator("#goal-overlay")

    def poll():
        page.clock.run_for(61000)
        page.wait_for_timeout(300)
        page.clock.run_for(1000)

    check("目標(タブレット): 次の段階までの残りが2人に出る",
          page.locator("#p-scores .goal-text").all_inner_texts() == ["あと2点で文房具", "あと7点でシール"], str(page.locator("#p-scores .goal-text").all_inner_texts()))
    check("目標(タブレット): バーは最後の段階までの割合で、途中の4段階に区切りがある",
          page.locator("#p-scores .goal-bar i").first.get_attribute("style") == "width: 16%;" and page.locator("#p-scores .goal-bar").first.locator("b").count() == 4)
    check("目標(タブレット): 最初から届いている段階ではお祝いを出さない", overlay.is_hidden())
    state["data"]["scores"] = [11, -2]
    poll()
    check("目標(タブレット): 次の段階に届くとお祝いが出る", overlay.is_visible() and page.inner_text("#goal-title") == "Aさん、目標達成！"
          and page.inner_text("#goal-reward") == "10点　文房具", page.inner_text("#goal-overlay"))
    page.click("#goal-close")
    check("目標(タブレット): 押すと閉じ、次の段階までの残りになる", overlay.is_hidden() and "あと9点で映画" in page.inner_text("#p-scores"))
    state["data"]["scores"] = [17, -2]
    poll()
    check("目標(タブレット): 同じ段階では1回だけ", overlay.is_hidden())
    page.reload()
    page.clock.run_for(3000)
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("目標(タブレット): 再読み込みしても出直さない", overlay.is_hidden() and "あと3点で映画" in page.inner_text("#p-scores"))
    state["data"]["scores"] = [7, -2]
    poll()
    check("目標(タブレット): 交換後は下がった得点からの残りに戻る", "あと3点で文房具" in page.inner_text("#p-scores") and overlay.is_hidden())
    state["data"]["scores"] = [51, 5]
    poll()
    check("目標(タブレット): 2人同時なら1つの画面にまとめる", page.inner_text("#goal-title") == "Aさん、Bさん、目標達成！"
          and page.locator("#goal-reward li").all_inner_texts() == ["Aさん　50点　遊園地", "Bさん　5点　シール"], page.inner_text("#goal-overlay"))
    poll()
    check("目標(タブレット): 触れなくても1分で閉じる", overlay.is_hidden())
    check("目標(タブレット): 最後の段階に届いたら、その旨を出す", "全部の段階に届きました" in page.locator("#p-scores li").first.inner_text())
    check("目標(タブレット): ページのエラーなし", not errors, str(errors))
    page.context.close()

    page, state, errors = points_page(browser, can_edit=True, size=(390, 844), goals=GOALS, scores=[2, 14])
    go(page, "points")
    people = page.locator(".pt-person")
    check("目標(スマホ): 届いた段階だけに交換ボタンが出る", people.nth(0).locator(".pt-claim").count() == 0
          and people.nth(1).locator(".pt-claim").all_inner_texts() == ["5点で交換　シール", "10点で交換　文房具"], str(people.nth(1).locator(".pt-claim").all_inner_texts()))
    asked = []
    answer = {"ok": False}
    page.on("dialog", lambda d: (asked.append(d.message), d.accept() if answer["ok"] else d.dismiss()))
    people.nth(1).locator(".pt-claim").nth(0).click()
    page.wait_for_timeout(200)
    check("目標(スマホ): 交換の前に確認し、やめると送らない", asked == ["Bさんの5点を「シール」と交換しますか？（残り9点）"] and state["posts"] == [], str(asked))
    answer["ok"] = True
    people.nth(1).locator(".pt-claim").nth(0).click()
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("目標(スマホ): 選んだ段階の点数だけ引き、余りが残る", state["posts"] == [{"op": "goal_claim", "who": 1, "score": 14, "title": "シール", "points": 5}]
          and "Bさん　9点" in people.nth(1).locator("h2").inner_text(), str(state["posts"]))
    check("目標(スマホ): お祝いの画面は出さない", page.locator("#goal-overlay").is_hidden())
    rows = page.locator("#pt-goals .pt-item")
    check("目標(スマホ): 設定欄に5段階の今の値が入る", [rows.nth(i).locator("[name=points]").input_value() for i in range(rows.count())] == ["5", "10", "20", "35", "50"])
    rows.nth(1).locator("[name=title]").fill("旅行")
    rows.nth(1).locator("[name=points]").fill("１１")
    page.clock.run_for(61000)
    page.wait_for_timeout(300)
    check("目標(スマホ): 自動更新で書きかけが消えない", rows.nth(1).locator("[name=title]").input_value() == "旅行")
    page.click("#pt-goals-form button")
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    changed = [GOALS[0], {"title": "旅行", "points": 11}, *GOALS[2:]]
    check("目標(スマホ): 点数とごほうびを変えて保存でき、表示も変わる", state["posts"][-1] == {"op": "goals_set", "goals": changed}
          and "あと2点で旅行" in people.nth(1).inner_text() and "保存しました" in page.inner_text("#pt-status"), str(state["posts"][-1]))
    check("目標(スマホ): 横にはみ出さない", page.evaluate("(() => { const s = document.getElementById('screen-points'); return s.scrollWidth <= s.clientWidth; })()"))
    check("目標(スマホ): ページのエラーなし", not errors, str(errors))
    page.context.close()

    page, state, errors = points_page(browser, can_edit=False, goals=[], scores=[12, 3])
    check("目標(タブレット): 未設定なら、得点だけを今までどおり出す", page.locator(".score-value").all_inner_texts() == ["12", "3"]
          and page.locator("#p-scores .goal").count() == 0 and page.inner_text("#p-message") == "")
    state["data"]["goals"] = GOALS
    page.clock.run_for(61000)
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("目標(タブレット): 設定した直後は残りを出し、届いている段階のお祝いは出さない",
          "あと8点で映画" in page.inner_text("#p-scores") and page.locator("#goal-overlay").is_hidden(), page.inner_text("#p-scores"))
    check("目標(未設定): ページのエラーなし", not errors, str(errors))
    page.context.close()

    page, state, errors = points_page(browser, can_edit=True, size=(390, 844), goals=[], scores=[6, 0])
    go(page, "points")
    rows = page.locator("#pt-goals .pt-item")
    check("目標(スマホ): 未設定なら空の5段を出し、交換ボタンは出さない", rows.count() == 5 and rows.first.locator("[name=title]").input_value() == ""
          and "まだ設定していません" in page.inner_text("#pt-goal-help") and page.locator(".pt-claim").count() == 0)
    for i in range(2):
        rows.nth(i).locator("[name=points]").fill(str(GOALS[i]["points"]))
        rows.nth(i).locator("[name=title]").fill(GOALS[i]["title"])
    page.click("#pt-goals-form button")
    page.wait_for_timeout(300)
    page.clock.run_for(1000)
    check("目標(スマホ): 空の段を除いて保存し、すぐ使える", state["posts"] == [{"op": "goals_set", "goals": GOALS[:2]}]
          and page.locator(".pt-claim").all_inner_texts() == ["5点で交換　シール"], str(state["posts"]))
    check("目標(未設定・スマホ): ページのエラーなし", not errors, str(errors))
    page.context.close()

    page, state, errors = points_page(browser, can_edit=True, size=(390, 844))
    go(page, "points")
    check("目標(スマホ): 中継が古いときは更新を案内し、得点は使える", "更新が必要" in page.inner_text("#pt-goal-help")
          and page.locator("#pt-goals-form").is_hidden() and page.locator(".pt-give").first.is_enabled())
    page.context.close()

    many = [{"id": f"d{i}", "title": "言われても行動できなかった", "points": -99} for i in range(12)]
    long_goals = [{"title": "とても長い名前のごほうびを二十文字まで", "points": 995 + i} for i in range(5)]
    for size in ((800, 1280), (600, 960)):
        page, state, errors = points_page(browser, can_edit=False, items=many, size=size, goals=long_goals, scores=[-99, 100])
        fits = page.evaluate("(() => { const s = document.getElementById('screen-home'); return s.scrollHeight <= s.clientHeight + 1 && s.scrollWidth <= s.clientWidth; })()")
        check(f"目標: 項目12件と長い目標でも {size[0]}x{size[1]} のホームに収まる", fits)
        page.context.close()


def run_message(browser):
    for can_send in (False, True):
        page, state, errors = new_page(browser, start="2026-11-12T10:00:00+09:00", settings=BASE_SETTINGS)
        at = 1794445200000  # 2026-11-12 10:00 (JST)
        data = {"message": None if can_send else {"id": "m1", "text": "あと10分で帰るよ", "atMs": at, "readAtMs": None}, "posts": []}

        def on_message(route):
            if "action=message" not in route.request.url:
                route.fallback()
                return
            if route.request.method == "POST":
                op = json.loads(route.request.post_data)
                data["posts"].append(op)
                if op["op"] == "send":
                    data["message"] = {"id": "m2", "text": op["text"], "atMs": at, "readAtMs": None}
                else:
                    data["message"]["readAtMs"] = at
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"ok": True, "canSend": can_send, "message": data["message"]}))

        page.route("https://script.google.com/**", on_message)
        open_app(page)
        if not can_send:
            page.wait_for_selector("#msg-overlay", state="visible")
            check("伝言(タブレット): 大きく表示する", page.inner_text("#msg-text") == "あと10分で帰るよ")
            check("伝言(タブレット): 音が有効でないことを知らせる", "音が有効になっていません" in page.inner_text("#msg-voice"), page.inner_text("#msg-voice"))
            check("伝言(タブレット): 送信タブは出ない", not page.is_visible("#tabs [data-tab=message]"))
            page.screenshot(path=str(ROOT / "out/message-tablet.png"))
            page.click("#msg-read")
            page.wait_for_selector("#msg-overlay", state="hidden")
            page.wait_for_timeout(2000)
            check("伝言(タブレット): 読んだことを送る", data["posts"] == [{"op": "read", "id": "m1"}], str(data["posts"]))
        else:
            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_selector("#tabs [data-tab=message]", state="visible")
            go(page, "message")
            page.fill("#msg-form [name=text]", "帰るよ")
            page.click("#msg-form button")
            page.wait_for_function("document.getElementById('msg-status').textContent === '送りました'")
            check("伝言(スマホ): 送って未読と分かる", "まだ読まれていません" in page.inner_text("#msg-last"))
            check("伝言(スマホ): 自分の端末には出さない", not page.is_visible("#msg-overlay"))
            page.screenshot(path=str(ROOT / "out/message-phone.png"))
        check("伝言: エラーなし", not errors, str(errors))
        page.context.close()


def run_message_voice(browser):
    for service in ("ok", "down"):
        page, state, errors = new_page(browser, start="2026-11-12T10:00:00+09:00", settings=BASE_SETTINGS)
        page.add_init_script("""window.__played = []; window.__paused = 0; window.__tones = 0;
          const tone = OscillatorNode.prototype.start;
          OscillatorNode.prototype.start = function (...a) { window.__tones += 1; return tone.apply(this, a); };
          HTMLMediaElement.prototype.play = function () { window.__played.push(this.src); return Promise.resolve(); };
          HTMLMediaElement.prototype.pause = function () { window.__paused += 1; };""")
        at = 1794445200000  # 2026-11-12 10:00 (JST)
        data = {"message": None}
        asked = []

        def on_message(route):
            if "action=message" not in route.request.url:
                route.fallback()
                return
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"ok": True, "canSend": False, "message": data["message"]}))

        def on_speech(route):
            asked.append(parse_qs(urlparse(route.request.url).query)["text"][0])
            if service == "down":
                route.abort()
                return
            route.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                          body=json.dumps({"success": True, "mp3StreamingUrl": f"https://audio1.tts.quest/{len(asked)}.mp3"}))

        def arrive(number, text):
            data["message"] = {"id": f"m{number}", "text": text, "atMs": at + number, "readAtMs": None}
            for _ in range(40):  # 30秒ごとの読み込みで届くまで進める
                if len(asked) >= number:
                    break
                page.clock.run_for(1000)
                page.wait_for_timeout(50)

        page.route("https://script.google.com/**", on_message)
        page.route("https://api.tts.quest/**", on_speech)
        open_app(page)
        page.click("#home-clock")  # 最初のタッチで音を有効にする
        page.evaluate("window.__tones = 0")  # 音を有効にしたときの確認音を除く
        arrive(1, "あと10分で帰るよ")
        check(f"読み上げ({service}): 文章を口調を変えて1回だけ音声サービスに送る", asked == ["あと10分で帰るのだ"], str(asked))
        check(f"読み上げ({service}): 文字は待たずに、送ったまま出る", page.is_visible("#msg-overlay") and page.inner_text("#msg-text") == "あと10分で帰るよ")
        page.wait_for_timeout(200)
        check(f"読み上げ({service}): 通知音を3回鳴らす", page.evaluate("window.__tones") == 6, str(page.evaluate("window.__tones")))
        check(f"読み上げ({service}): 通知音の間はまだ読まない", page.evaluate("window.__played") == [])
        page.click("#msg-text")  # 通知音を止めるつもりで触れる
        page.clock.run_for(3000)
        page.wait_for_timeout(200)
        expected = ["https://audio1.tts.quest/1.mp3"] if service == "ok" else []
        check(f"読み上げ({service}): 通知音の間に触れても、そのあと読む", page.evaluate("window.__played") == expected, str(page.evaluate("window.__played")))
        page.clock.run_for(1000)
        voice = page.inner_text("#msg-voice")
        check(f"読み上げ({service}): 結果を画面に出す", ("読み上げました" if service == "ok" else "つながりません") in voice, voice)
        if service == "ok":
            paused = page.evaluate("window.__paused")
            page.click("#msg-text")
            check("読み上げ: 読んでいる途中で触れたら止める", page.evaluate("window.__paused") > paused)
            arrive(2, "やっぱり20分")
            page.click("#msg-read")
            page.clock.run_for(5000)
            page.wait_for_timeout(200)
            check("読み上げ: 「読んだ」を押したら読まない", page.evaluate("window.__played") == expected and len(asked) == 2,
                  str(page.evaluate("window.__played")))
        check(f"読み上げ({service}): エラーなし", not errors, str(errors))
        page.context.close()


# ------------------------------------------------------------------ 明日のカード（夕方からホームに出す）
def run_tomorrow(browser):
    events = [
        {"id": "t0", "title": "今夜の打ち合わせ", "start": "2026-11-12T10:00:00.000Z", "end": "2026-11-12T11:00:00.000Z", "allDay": False},
        {"id": "t1", "title": "練習試合", "start": "2026-11-13T00:00:00.000Z", "end": "2026-11-13T03:00:00.000Z", "allDay": False},
        {"id": "t2", "title": "歯医者", "start": "2026-11-13T07:00:00.000Z", "end": "2026-11-13T08:00:00.000Z", "allDay": False},
    ]
    start_ms = 1794528000000  # 2026-11-13 09:00 (JST)
    packing = {"options": ["水筒", "タオル", "シューズ"], "lists": {"t1": {"startMs": start_ms, "rows": [
        {"item": "水筒", "count": 1, "c1": False, "c2": False}, {"item": "タオル", "count": 2, "c1": True, "c2": False}]}}}
    page, state, errors = new_page(browser, start="2026-11-12T16:59:30+09:00", settings={"personA": "太郎", "personB": "花子"}, events=events,
                                   storage={"desk.packing": json.dumps(packing)})
    page.set_viewport_size({"width": 800, "height": 1280})
    open_app(page)
    check("明日のカード: 17時より前は出ない", not page.is_visible("#home-tomorrow"))
    check("明日のカード: 17時より前は、次の予定に明日の予定が出る", "練習試合" in page.inner_text("#c-events"))
    page.clock.run_for(40000)
    page.wait_for_selector("#home-tomorrow", state="visible")
    text = page.inner_text("#home-tomorrow")
    check("明日のカード: 17時から明日の予定が出る", "09:00" in text and "練習試合" in text and "歯医者" in text and "今夜" not in text, text)
    missing = page.locator(".tm-missing").all_inner_texts()
    check("明日のカード: まだの持ち物だけが、だれの分か分かる形で出る",
          len(missing) == 2 and "水筒" in missing[0] and "2人とも" in missing[0] and "タオル×2" in missing[1] and "花子" in missing[1], str(missing))
    check("明日のカード: 持ち物のない予定はそう出る", "持ち物は入っていません" in text, text)
    check("明日のカード: 次の予定には明日の予定を重ねない",
          "今夜の打ち合わせ" in page.inner_text("#c-events") and "練習試合" not in page.inner_text("#c-events"))
    page.click("#home-tomorrow")
    page.wait_for_function("document.body.dataset.screen === 'packing'")
    check("明日のカード: タップすると、明日の予定の表が開いた持ち物の画面になる",
          page.locator(".pack-table").count() == 2 and page.locator(".pack-toggle[aria-expanded=false]").count() == 1)
    for box in page.locator(".pack-table").first.locator("input[type=checkbox]").all():
        box.check()
    go(page, "home")
    page.clock.run_for(1500)
    text = page.inner_text("#home-tomorrow")
    check("明日のカード: 全部チェックすると、そろったと出る", "持ち物はそろっています" in text and page.locator(".tm-missing").count() == 0, text)
    go(page, "settings")
    page.fill("#settings-form [name=tomorrowStart]", "")
    page.click("#settings-form button[type=submit]")
    go(page, "home")
    page.clock.run_for(1500)
    check("明日のカード: 時刻を空欄にすると出ない", not page.is_visible("#home-tomorrow"))
    check("明日のカード: エラーなし", not errors, str(errors))
    page.context.close()

    page, state, errors = new_page(browser, start="2026-11-12T18:00:00+09:00", settings={}, events=[])
    open_app(page)
    check("明日のカード: 予定がない日はそう出る", "明日の予定はありません" in page.inner_text("#home-tomorrow"))
    page.context.close()

    long_title = [{"id": "t1", "title": "とても長い題名の予定" * 8, "start": "2026-11-13T00:00:00.000Z", "end": "2026-11-13T03:00:00.000Z", "allDay": False},
                  {"id": "t2", "title": "あさっての予定", "start": "2026-11-14T00:00:00.000Z", "end": "2026-11-14T03:00:00.000Z", "allDay": False}]
    page, state, errors = new_page(browser, start="2026-11-12T18:00:00+09:00", settings={}, events=long_title)
    open_app(page)
    box = lambda sel: page.locator(sel).bounding_box()
    check("明日のカード(横置き): 長い題名でも左の列に収まる", box("#home-tomorrow")["x"] + box("#home-tomorrow")["width"] <= 640, str(box("#home-tomorrow")))
    check("明日のカード: 今日の予定がなければ、明日より後の予定の上に出る", box("#home-tomorrow")["y"] < box("#c-events .e-title")["y"])
    page.context.close()


def main() -> int:
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        time.sleep(1)
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            for scenario in (run_break_warning, run_first_use, run_tabs_and_week, run_notifications, run_reminders,
                             run_rain_and_night, run_power, run_power_trust, run_recovery_and_touch, run_packing,
                             run_packing_packages, run_points, run_goals, run_person_names,
                             run_message, run_message_voice, run_tomorrow):
                scenario(browser)
            browser.close()
    finally:
        server.terminate()
    print(f"\n{count['n']} 項目中 {len(failures)} 件の失敗" if failures else f"\n{count['n']} 項目すべて成功")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
