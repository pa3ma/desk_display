/**
 * 卓上ディスプレイ用の中継（Google Apps Script）
 *
 * できること:
 *  1. 自分の既定カレンダー（と、スクリプト プロパティ CALENDAR_IDS に入れたカレンダー）の
 *     「今日から31日間」の予定を JSON で返す。
 *     返すのは 題名・開始・終了・終日かどうか だけ（説明・場所・参加者は返さない）。
 *  2. 登録した1台の SwitchBot プラグを入れる／切る（タブレットの充電制御用）。
 *  3. アプリからの連絡が30分途絶えたら、プラグを自動で入れる（電池切れ防止）。
 *  4. 持ち物確認表のデータを預かり、タブレットとスマホなどの間で同じ内容にする。
 *  6. スマホからの伝言（最新の1件）を預かる。送れるのは PHONE_TOKEN の URL だけ。
 *  5. 2人分の得点とごほうび目標を預かる。付ける・使う（0にする）・交換する・取り消す・項目と目標の設定は、PHONE_TOKEN の URL だけができる。
 *
 * デプロイ手順（初回）:
 *  1. https://script.google.com で新しいプロジェクトを作り、このファイルの内容を貼り付ける。
 *  2. 「プロジェクトの設定」→「スクリプト プロパティ」に TOKEN を追加する。
 *     値は 32 文字以上の推測できない文字列にする（パスワード生成ツール等で作る）。
 *  3. 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」
 *     実行するユーザー: 自分 / アクセスできるユーザー: 全員
 *  4. 表示された URL の末尾に ?token=（TOKEN の値）を付けたものが「中継URL」。
 *     この URL を知っている人は予定を読め、プラグを操作できるので、他人に見せない。
 *     漏れた場合は TOKEN を変更すれば、古い URL は使えなくなる。
 *
 * コードを更新したとき:
 *  「デプロイ」→「デプロイを管理」→ 鉛筆 → バージョン「新バージョン」→「デプロイ」。URL は変わらない。
 *
 * スマホやPCから持ち物を編集するとき（任意）:
 *  スクリプト プロパティに PHONE_TOKEN（TOKEN とは別の、32文字以上）を追加する。
 *  この値を token= に入れた URL でできるのは、予定の読み取りと、持ち物の読み書き、得点の操作だけ。
 *  得点を付けるには PHONE_TOKEN が必要（タブレット用の TOKEN では見るだけ）。
 *
 * 充電の自動制御を使うとき（任意）:
 *  1. スクリプト プロパティに次の3つを追加する。
 *     SWITCHBOT_TOKEN / SWITCHBOT_SECRET … SwitchBot アプリの開発者向けオプションで取得
 *     SWITCHBOT_DEVICE_ID … プラグのデバイスID
 *       （分からないときは、先にトークンとシークレットだけ登録し、編集画面で関数 listSwitchBotDevices を選んで
 *        「実行」→ 実行ログに出る一覧から、プラグの ID を写す）
 *  2. 左の時計アイコン「トリガー」→「トリガーを追加」
 *     実行する関数: failSafe / イベントのソース: 時間主導型 / 分ベースのタイマー / 15分おき
 */
var WINDOW_DAYS = 31;
var FAIL_SAFE_MS = 30 * 60 * 1000;
var JST_OFFSET_MS = 9 * 60 * 60 * 1000;
var DAY_MS = 24 * 60 * 60 * 1000;
var PACKING_CHUNK_CHARS = 2500;
var PACKING_MAX_CHARS = 120000;
var POINTS_KEY = 'POINTS';
var MESSAGE_KEY = 'MESSAGE';
var MESSAGE_MAX = 60;
var POINTS_HISTORY = 5;
var POINTS_MAX_ITEMS = 12;
var POINTS_TITLE_MAX = 20;
var POINTS_VALUE_MAX = 99;
var GOAL_POINTS_MAX = 999;
var GOAL_MAX_COUNT = 5;
var SWITCHBOT_API = 'https://api.switch-bot.com/v1.1';

function nowMs_() {
  return new Date().getTime();
}

function props_() {
  return PropertiesService.getScriptProperties();
}

/** トークンの種類。owner は得点の操作以外の全部、phone は予定の読み取り・持ち物・得点。どちらでもなければ null */
function roleOf_(token) {
  var owner = props_().getProperty('TOKEN');
  if (!owner || owner.length < 32) return null;
  if (token === owner) return 'owner';
  var phone = props_().getProperty('PHONE_TOKEN');
  if (phone && phone.length >= 32 && token === phone) return 'phone';
  return null;
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  var role = roleOf_(params.token);
  if (!role) return json_({ error: 'unauthorized' });
  var action = params.action || 'events';
  if (role === 'phone' && action !== 'events' && action !== 'packing' && action !== 'points' && action !== 'message') return json_({ error: 'forbidden' });
  if (action === 'events') return json_(listEvents_());
  if (action === 'packing') return json_(readPacking_());
  if (action === 'points') return json_(pointsReply_(role, readPoints_()));
  if (action === 'message') return json_(messageReply_(role, readMessage_()));
  if (action === 'heartbeat') {
    markSeen_();
    return json_({ ok: true });
  }
  if (action === 'plug') {
    if (params.state !== 'on' && params.state !== 'off') return json_({ error: 'bad_request' });
    if (!plugConfig_()) return json_({ error: 'plug_not_configured' });
    markSeen_();
    return json_(setPlug_(params.state) ? { ok: true, state: params.state } : { error: 'plug_failed' });
  }
  return json_({ error: 'bad_request' });
}

/** 持ち物の保存と得点の操作。持ち物は、アプリが読んだときの rev を付けて送り、その間に別の端末が書いていれば conflict を返す */
function doPost(e) {
  var params = (e && e.parameter) || {};
  var role = roleOf_(params.token);
  if (!role) return json_({ error: 'unauthorized' });
  if (params.action === 'points') return json_(changePoints_(role, e));
  if (params.action === 'message') return json_(changeMessage_(role, e));
  if (params.action !== 'packing') return json_({ error: 'bad_request' });
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ error: 'bad_request' }); }
  if (!body || !body.data || typeof body.data !== 'object' || Array.isArray(body.data)) return json_({ error: 'bad_request' });
  var text = JSON.stringify(body.data);
  if (text.length > PACKING_MAX_CHARS) return json_({ error: 'too_large' });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return json_({ error: 'busy' });
  try {
    var meta = packingMeta_();
    if (body.rev !== meta.rev) return json_({ error: 'conflict' });
    // スクリプト プロパティは1つの値が約9KBまでなので、分けて入れる
    var values = {};
    var chunks = 0;
    for (var i = 0; i < text.length; i += PACKING_CHUNK_CHARS) {
      values['PACKING_' + chunks++] = text.substr(i, PACKING_CHUNK_CHARS);
    }
    values.PACKING_META = (meta.rev + 1) + ':' + chunks;
    props_().setProperties(values);
    return json_({ ok: true, rev: meta.rev + 1 });
  } finally {
    lock.releaseLock();
  }
}

function packingMeta_() {
  var parts = (props_().getProperty('PACKING_META') || '0:0').split(':');
  return { rev: Number(parts[0]), chunks: Number(parts[1]) };
}

function readPacking_() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { error: 'busy' };
  try {
    var meta = packingMeta_();
    if (meta.rev === 0) return { ok: true, rev: 0, data: null };
    var text = '';
    for (var i = 0; i < meta.chunks; i++) text += props_().getProperty('PACKING_' + i);
    return { ok: true, rev: meta.rev, data: JSON.parse(text) };
  } finally {
    lock.releaseLock();
  }
}

// ---------- 得点 ----------

function pointsReply_(role, data) {
  return { ok: true, canEdit: role === 'phone', data: data };
}

function readPoints_() {
  var raw = props_().getProperty(POINTS_KEY);
  if (raw) {
    var saved = JSON.parse(raw);
    if (!saved.goals) saved.goals = []; // 目標がなかった頃の保存データ
    return saved;
  }
  return {
    items: [
      { id: 'd1', title: '言われてすぐ行動できた', points: 1 },
      { id: 'd2', title: '言われてすぐ行動できなかった', points: -1 },
      { id: 'd3', title: '自分で考えて行動できた', points: 1 },
      { id: 'd4', title: '自分で考えて行動できなかった', points: -1 },
      { id: 'd5', title: 'タイマーで行動できた', points: 1 },
      { id: 'd6', title: 'タイマーで行動できなかった', points: -1 },
      { id: 'd7', title: 'まみぞうにほめられた', points: 3 },
      { id: 'd8', title: 'まみぞうに怒られた', points: -3 }
    ],
    scores: [0, 0],
    goals: [],
    history: [],
    seq: 0
  };
}

/** ごほうび目標（2人共通で5段階まで）を確かめ、点数の小さい順に並べて返す。点数が同じ段階や不正な値があれば null */
function goals_(list) {
  if (!Array.isArray(list) || list.length > GOAL_MAX_COUNT) return null;
  var seen = {};
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var title = itemTitle_(list[i] && list[i].title);
    var points = list[i] && list[i].points;
    var ok = typeof points === 'number' && Math.floor(points) === points && points >= 1 && points <= GOAL_POINTS_MAX;
    if (title === null || !ok || seen[points]) return null;
    seen[points] = true;
    out.push({ title: title, points: points });
  }
  return out.sort(function (a, b) { return a.points - b.points; });
}

function itemTitle_(value) {
  var title = typeof value === 'string' ? value.trim() : '';
  return title.length >= 1 && title.length <= POINTS_TITLE_MAX ? title : null;
}

function itemPoints_(value) {
  var ok = typeof value === 'number' && Math.floor(value) === value && value !== 0 && Math.abs(value) <= POINTS_VALUE_MAX;
  return ok ? value : null;
}

/** data を操作の内容で書き換える。できなければ理由の文字列、できれば null */
function applyPointsOp_(data, op) {
  var indexOfId = function (list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return i;
    return -1;
  };
  if (op.op === 'award') {
    if (op.who !== 0 && op.who !== 1) return 'bad_request';
    var found = indexOfId(data.items, op.itemId);
    if (found < 0) return 'not_found';
    var item = data.items[found];
    data.scores[op.who] += item.points;
    data.seq += 1;
    data.history.unshift({ id: 'h' + data.seq, who: op.who, title: item.title, points: item.points, atMs: nowMs_() });
    data.history = data.history.slice(0, POINTS_HISTORY);
    return null;
  }
  if (op.op === 'use') {
    // 確認画面で見た得点（op.score）から変わっていたら、使わずに知らせる
    if ((op.who !== 0 && op.who !== 1) || !op.score) return 'bad_request';
    if (data.scores[op.who] !== op.score) return 'conflict';
    data.scores[op.who] = 0;
    data.seq += 1;
    data.history.unshift({ id: 'h' + data.seq, who: op.who, title: op.score > 0 ? '得点を使った' : '得点を0に戻した', points: -op.score, atMs: nowMs_() });
    data.history = data.history.slice(0, POINTS_HISTORY);
    return null;
  }
  if (op.op === 'goals_set') {
    var goals = goals_(op.goals);
    if (goals === null) return 'bad_request';
    data.goals = goals;
    return null;
  }
  if (op.op === 'goal_claim') {
    // その段階の点数だけ引き、余りは残す。確認画面で見た得点か目標から変わっていたら、交換せずに知らせる
    if (op.who !== 0 && op.who !== 1) return 'bad_request';
    var goal = data.goals.filter(function (g) { return g.points === op.points && g.title === op.title; })[0];
    if (!goal || data.scores[op.who] !== op.score) return 'conflict';
    if (op.score < goal.points) return 'bad_request';
    data.scores[op.who] -= goal.points;
    data.seq += 1;
    data.history.unshift({ id: 'h' + data.seq, who: op.who, title: goal.title + 'と交換', points: -goal.points, atMs: nowMs_() });
    data.history = data.history.slice(0, POINTS_HISTORY);
    return null;
  }
  if (op.op === 'undo') {
    var at = indexOfId(data.history, op.entryId);
    if (at < 0) return 'not_found';
    data.scores[data.history[at].who] -= data.history[at].points;
    data.history.splice(at, 1);
    return null;
  }
  if (op.op === 'item_add' || op.op === 'item_update') {
    var title = itemTitle_(op.title);
    var points = itemPoints_(op.points);
    if (title === null || points === null) return 'bad_request';
    if (op.op === 'item_add') {
      if (data.items.length >= POINTS_MAX_ITEMS) return 'too_many';
      data.seq += 1;
      data.items.push({ id: 'i' + data.seq, title: title, points: points });
      return null;
    }
    var target = indexOfId(data.items, op.id);
    if (target < 0) return 'not_found';
    data.items[target] = { id: op.id, title: title, points: points };
    return null;
  }
  if (op.op === 'item_delete') {
    var gone = indexOfId(data.items, op.id);
    if (gone < 0) return 'not_found';
    data.items.splice(gone, 1);
    return null;
  }
  return 'bad_request';
}

/** 得点の操作。日時と合計はここで決めるので、2台で同時に操作しても打ち消し合わない */
function changePoints_(role, e) {
  if (role !== 'phone') return { error: 'forbidden' };
  var op;
  try { op = JSON.parse(e.postData.contents); } catch (err) { return { error: 'bad_request' }; }
  if (!op || typeof op !== 'object') return { error: 'bad_request' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { error: 'busy' };
  try {
    var data = readPoints_();
    var error = applyPointsOp_(data, op);
    if (error) return { error: error };
    props_().setProperty(POINTS_KEY, JSON.stringify(data));
    return pointsReply_(role, data);
  } finally {
    lock.releaseLock();
  }
}

// ---------- 伝言（最新の1件だけを預かる） ----------

function messageReply_(role, message) {
  return { ok: true, canSend: role === 'phone', message: message };
}

function readMessage_() {
  var raw = props_().getProperty(MESSAGE_KEY);
  return raw ? JSON.parse(raw) : null;
}

/** 送る（スマホ用トークンだけ）と、読んだ記録（どちらのトークンでも） */
function changeMessage_(role, e) {
  var op;
  try { op = JSON.parse(e.postData.contents); } catch (err) { return { error: 'bad_request' }; }
  if (!op || typeof op !== 'object') return { error: 'bad_request' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { error: 'busy' };
  try {
    var message = readMessage_();
    if (op.op === 'send') {
      if (role !== 'phone') return { error: 'forbidden' };
      var text = typeof op.text === 'string' ? op.text.trim() : '';
      if (text.length < 1 || text.length > MESSAGE_MAX) return { error: 'bad_request' };
      var at = nowMs_();
      message = { id: 'm' + at, text: text, atMs: at, readAtMs: null };
    } else if (op.op === 'read') {
      if (!message || message.id !== op.id) return { error: 'not_found' };
      if (message.readAtMs === null) message.readAtMs = nowMs_();
    } else {
      return { error: 'bad_request' };
    }
    props_().setProperty(MESSAGE_KEY, JSON.stringify(message));
    return messageReply_(role, message);
  } finally {
    lock.releaseLock();
  }
}

/** 今日の0時（日本時間）から WINDOW_DAYS 日間 */
function weekWindow_(nowMs) {
  var startMs = Math.floor((nowMs + JST_OFFSET_MS) / DAY_MS) * DAY_MS - JST_OFFSET_MS;
  return { start: new Date(startMs), end: new Date(startMs + WINDOW_DAYS * DAY_MS) };
}

/** 予定を読むカレンダー: 既定のカレンダーと、スクリプト プロパティ CALENDAR_IDS（カンマ区切り）のカレンダー */
function calendars_() {
  var list = [CalendarApp.getDefaultCalendar()];
  var ids = (props_().getProperty('CALENDAR_IDS') || '').split(',');
  ids.forEach(function (raw) {
    var id = raw.trim();
    var calendar = id ? CalendarApp.getCalendarById(id) : null;
    if (calendar) list.push(calendar);
  });
  return list;
}

function listEvents_() {
  var range = weekWindow_(nowMs_());
  var seen = {};
  var out = [];
  calendars_().forEach(function (calendar) {
    calendar.getEvents(range.start, range.end).forEach(function (ev) {
      // 繰り返し予定は全部の回が同じ ID になるので、開始時刻を付けて区別する
      var id = ev.isRecurringEvent() ? ev.getId() + '_' + ev.getStartTime().getTime() : ev.getId();
      if (seen[id]) return;
      seen[id] = true;
      out.push({
        id: id,
        title: ev.getTitle(),
        start: ev.getStartTime().toISOString(),
        end: ev.getEndTime().toISOString(),
        allDay: ev.isAllDayEvent()
      });
    });
  });
  return out.sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; });
}

/**
 * 予定が出ないとき用: 編集画面で関数 listCalendars を選んで「実行」→ 実行ログに、
 * このアカウントで見えるカレンダーの名前とIDが出る。予定を読みたいカレンダーのIDを CALENDAR_IDS に入れる。
 */
function listCalendars() {
  CalendarApp.getAllCalendars().forEach(function (c) {
    console.log(c.getName() + ' | ' + c.getId());
  });
}

function markSeen_() {
  props_().setProperty('LAST_SEEN', String(nowMs_()));
}

/** SwitchBot の設定がそろっていれば返す。なければ null */
function plugConfig_() {
  var p = props_();
  var config = {
    token: p.getProperty('SWITCHBOT_TOKEN'),
    secret: p.getProperty('SWITCHBOT_SECRET'),
    deviceId: p.getProperty('SWITCHBOT_DEVICE_ID')
  };
  return config.token && config.secret && config.deviceId ? config : null;
}

/** SwitchBot API v1.1 の認証ヘッダー。sign = Base64(HMAC-SHA256(token + t + nonce, secret)) を大文字にしたもの */
function switchBotHeaders_(token, secret, t, nonce) {
  var signature = Utilities.computeHmacSha256Signature(token + t + nonce, secret);
  return {
    Authorization: token,
    sign: Utilities.base64Encode(signature).toUpperCase(),
    t: String(t),
    nonce: nonce
  };
}

/** 登録済みの1台だけを入れる／切る。成功したら true */
function setPlug_(state) {
  var config = plugConfig_();
  if (!config) return false;
  try {
    var response = UrlFetchApp.fetch(SWITCHBOT_API + '/devices/' + encodeURIComponent(config.deviceId) + '/commands', {
      method: 'post',
      contentType: 'application/json',
      headers: switchBotHeaders_(config.token, config.secret, nowMs_(), Utilities.getUuid()),
      payload: JSON.stringify({ command: state === 'on' ? 'turnOn' : 'turnOff', parameter: 'default', commandType: 'command' }),
      muteHttpExceptions: true
    });
    if (response.getResponseCode() !== 200) return false;
    return JSON.parse(response.getContentText()).statusCode === 100;
  } catch (err) {
    return false;
  }
}

/** 編集画面から手で実行する。自分の SwitchBot デバイスの名前・ID・種類を実行ログに出す（トークン類は出さない） */
function listSwitchBotDevices() {
  var p = props_();
  var token = p.getProperty('SWITCHBOT_TOKEN');
  var secret = p.getProperty('SWITCHBOT_SECRET');
  if (!token || !secret) {
    console.log('先にスクリプト プロパティに SWITCHBOT_TOKEN と SWITCHBOT_SECRET を登録してください');
    return [];
  }
  var response = UrlFetchApp.fetch(SWITCHBOT_API + '/devices', {
    method: 'get',
    headers: switchBotHeaders_(token, secret, nowMs_(), Utilities.getUuid()),
    muteHttpExceptions: true
  });
  var body = JSON.parse(response.getContentText());
  if (body.statusCode !== 100) {
    console.log('一覧を取得できませんでした: ' + body.message);
    return [];
  }
  var list = (body.body.deviceList || []).map(function (d) {
    return { id: d.deviceId, name: d.deviceName, type: d.deviceType };
  });
  list.forEach(function (d) { console.log(d.name + '（' + d.type + '）: ' + d.id); });
  return list;
}

function shouldFailSafe(lastSeenMs, nowMs) {
  if (typeof lastSeenMs !== 'number' || !isFinite(lastSeenMs)) return true;
  return nowMs - lastSeenMs > FAIL_SAFE_MS;
}

/** 時間主導トリガー（15分おき）から呼ぶ。アプリからの連絡が途絶えていたらプラグを入れる */
function failSafe() {
  if (!plugConfig_()) return;
  var raw = props_().getProperty('LAST_SEEN');
  var lastSeen = raw === null ? NaN : Number(raw);
  if (shouldFailSafe(lastSeen, nowMs_())) setPlug_('on');
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
