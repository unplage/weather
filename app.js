// app.js — 随行天气 主逻辑
// 拆分自 index.html；所有变更需同步递增 sw.js 的 CACHE_NAME

// ========== localStorage schema 版本（优化 #16）==========
const STORAGE_SCHEMA_KEY = 'schema_version';
const STORAGE_SCHEMA = 3; // v3: 统一回 query 鉴权（header 经 SW/CORS 预检易整批失败）

function migrateStorage() {
  try {
    const v = parseInt(localStorage.getItem(STORAGE_SCHEMA_KEY) || '0', 10);
    if (v >= STORAGE_SCHEMA) return;
    // 统一 ?key=：与旧版可工作路径一致；header 模式在 SW 代理下易 CORS 失败
    localStorage.setItem('qweather_auth', 'query');
    localStorage.setItem(STORAGE_SCHEMA_KEY, String(STORAGE_SCHEMA));
  } catch (e) {
    // 隐私模式等场景忽略
  }
}
migrateStorage();

// ========== 存储工具 ==========
function getQweatherHost() {
  const raw = (localStorage.getItem('qweather_host') || '').trim();
  if (!raw) return '';
  // Host 必须带 scheme；用户漏填时自动补 https://，避免拼出非法 URL
  if (!/^https?:\/\//i.test(raw)) return 'https://' + raw.replace(/^\/+/, '');
  return raw;
}
function getQweatherKey() {
  return localStorage.getItem('qweather_key') || '';
}
// 鉴权固定 query（?key=）：旧版可工作路径；header 经 SW 重发要 CORS 预检，易整批 network_error
function getQweatherAuth() {
  return 'query';
}
function setQweatherAuth() {
  localStorage.setItem('qweather_auth', 'query');
}
function setQweatherHost(host) {
  if (host && host.trim() !== '') {
    localStorage.setItem('qweather_host', host.trim().replace(/\/+$/, ''));
  } else {
    localStorage.removeItem('qweather_host');
  }
  updateStatus();
}
function setQweatherKey(key) {
  if (key && key.trim() !== '') {
    localStorage.setItem('qweather_key', key.trim());
  } else {
    localStorage.removeItem('qweather_key');
  }
  updateStatus();
}
function updateStatus() {
  const statusEl = document.getElementById('keyStatus');
  const host = getQweatherHost();
  const key = getQweatherKey();
  if (host && key) {
    statusEl.textContent = '✓ 已设置';
    statusEl.className = 'key-status set';
  } else {
    statusEl.textContent = '未设置';
    statusEl.className = 'key-status';
  }
}

// ========== 温度单位 °C/°F（优化 #8）==========
function getTempUnit() {
  return localStorage.getItem('temp_unit') === 'f' ? 'f' : 'c';
}
function setTempUnit(unit) {
  if (unit === 'f') localStorage.setItem('temp_unit', 'f');
  else localStorage.removeItem('temp_unit');
}
function cToF(c) { return c * 9 / 5 + 32; }
function fmtTemp(c, { withUnit = false } = {}) {
  if (c == null || isNaN(c)) return withUnit ? '--' : '--';
  const unit = getTempUnit();
  const v = unit === 'f' ? cToF(c) : c;
  const n = Math.round(v);
  if (!withUnit) return String(n);
  return unit === 'f' ? `${n}°F` : `${n}°C`;
}
function tempUnitLabel() { return getTempUnit() === 'f' ? '°F' : '°C'; }

// ========== 主题 深色/浅色（优化 #8）==========
function getTheme() {
  const t = localStorage.getItem('theme');
  if (t === 'dark' || t === 'light') return t;
  return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
}
function hasThemeOverride() {
  const t = localStorage.getItem('theme');
  return t === 'dark' || t === 'light';
}
function applyTheme() {
  document.documentElement.setAttribute('data-theme', getTheme());
  const themeColor = getTheme() === 'dark' ? '#0f172a' : '#1E88E5';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', themeColor);
}
function setTheme(theme) {
  if (theme === 'dark' || theme === 'light') localStorage.setItem('theme', theme);
  else localStorage.removeItem('theme');
  applyTheme();
}
function applyInitialTheme() {
  applyTheme();
}
applyInitialTheme();

// ========== 收藏城市 / 最近搜索（优化 #9）==========
function getCities() {
  try {
    return JSON.parse(localStorage.getItem('favorites') || '[]');
  } catch (e) { return []; }
}
function saveFavorites(list) {
  localStorage.setItem('favorites', JSON.stringify(list));
}
function getRecents() {
  try {
    return JSON.parse(localStorage.getItem('recents') || '[]');
  } catch (e) { return []; }
}
function saveRecents(list) {
  localStorage.setItem('recents', JSON.stringify(list.slice(0, 8)));
}
function cityKey(c) { return `${Math.round(c.lat * 100)}_${Math.round(c.lon * 100)}`; }
function isFavorite(c) {
  return getCities().some(f => cityKey(f) === cityKey(c));
}
function toggleFavorite(c) {
  const list = getCities();
  const idx = list.findIndex(f => cityKey(f) === cityKey(c));
  if (idx >= 0) list.splice(idx, 1);
  else list.push({ lat: c.lat, lon: c.lon, name: c.name });
  saveFavorites(list);
  renderCitiesPanel();
}
function pushRecent(c) {
  const entry = { lat: c.lat, lon: c.lon, name: c.name };
  const list = getRecents().filter(r => cityKey(r) !== cityKey(entry));
  list.unshift(entry);
  saveRecents(list);
}
function removeRecent(c) {
  const list = getRecents().filter(r => cityKey(r) !== cityKey(c));
  saveRecents(list);
  renderCitiesPanel();
}

// ========== 429 限额冷却（优化 #12）==========
const QUOTA_COOLDOWN_KEY = 'quota_cooldown_until';
let quotaCooldownUntil = (() => {
  try { return parseInt(localStorage.getItem(QUOTA_COOLDOWN_KEY) || '0', 10) || 0; }
  catch (e) { return 0; }
})();
function noteQuotaHit() {
  quotaCooldownUntil = Date.now() + 60 * 1000;
  try { localStorage.setItem(QUOTA_COOLDOWN_KEY, String(quotaCooldownUntil)); } catch (e) { /* 忽略 */ }
  showToast('请求过于频繁（429），已进入 1 分钟冷却', { type: 'error', ms: 5000 });
}
function inQuotaCooldown() {
  if (Date.now() >= quotaCooldownUntil) {
    if (quotaCooldownUntil) {
      quotaCooldownUntil = 0;
      try { localStorage.removeItem(QUOTA_COOLDOWN_KEY); } catch (e) { /* 忽略 */ }
    }
    return false;
  }
  return true;
}

// ========== Toast（优化 #12 / #13）==========
function showToast(message, { type = '', ms = 3500, actions = [] } = {}) {
  let host = document.getElementById('toastHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toastHost';
    host.className = 'toast-host';
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = `toast${type ? ' ' + type : ''}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.textContent = message;
  el.appendChild(text);
  if (actions.length) {
    const box = document.createElement('div');
    box.className = 'toast-actions';
    actions.forEach(a => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = a.label;
      b.addEventListener('click', () => { a.onClick(); el.remove(); });
      box.appendChild(b);
    });
    el.appendChild(box);
  }
  host.appendChild(el);
  setTimeout(() => el.remove(), ms);
  return el;
}

// ========== 配置 ==========
const DEFAULT_LAT = 39.9042;
const DEFAULT_LON = 116.4074;
let currentLat = DEFAULT_LAT;
let currentLon = DEFAULT_LON;
let currentCityName = '北京';
let weatherLoaded = false;
let userChoseCity = localStorage.getItem('userChoseCity') === '1';
let loadSeq = 0;
let lastRefreshTime = 0;
let lastUserLoad = 0;
const USER_LOAD_THROTTLE = 5000;
let cacheHitThisLoad = false;
let cacheHitAt = 0;
// 展开态：240h / 10天（优化 #7）
let hourlyExpanded = false;
let dailyExpanded = false;
let hourlyHours = 24;
let dailyDays = 7;
// 最近一次成功渲染的数据（单位切换等本地操作直接复用，避免重复打 API）
let lastPayload = null;
let activeLoads = 0;
let installPromptAvailable = false;
let manualInstallAvailable = false;

// DOM 元素
const cityNameEl = document.getElementById('cityName');
const locHintEl = document.getElementById('locHint');
const tempNowEl = document.getElementById('tempNow');
const weatherDescEl = document.getElementById('weatherDesc');
const highLowEl = document.getElementById('highLow');
const humidityEl = document.getElementById('humidity');
const windSpeedEl = document.getElementById('windSpeed');
const feelsLikeEl = document.getElementById('feelsLike');
const aqiEl = document.getElementById('aqi');
const cloudEl = document.getElementById('cloud');
const visibilityEl = document.getElementById('visibility');
const pressureEl = document.getElementById('pressure');
const precipEl = document.getElementById('precip');
const installBtn = document.getElementById('installBtn');
const alertCard = document.getElementById('alertCard');
const alertContent = document.getElementById('alertContent');
const hourlyContainer = document.getElementById('hourlyContainer');
const dailyContainer = document.getElementById('dailyContainer');
const refreshBtn = document.getElementById('refreshBtn');
const searchBtn = document.getElementById('searchBtn');
const searchInput = document.getElementById('searchInput');
const settingsBtn = document.getElementById('settingsBtn');
const indicesCard = document.getElementById('indicesCard');
const indicesGrid = document.getElementById('indicesGrid');
const minutelyCard = document.getElementById('minutelyCard');
const minutelyContainer = document.getElementById('minutelyContainer');
const minutelyAxis = document.getElementById('minutelyAxis');
const minutelySummary = document.getElementById('minutelySummary');
const locateBtn = document.getElementById('locateBtn');
const updatedAtEl = document.getElementById('updatedAt');
const cacheBadge = document.getElementById('cacheBadge');
const footerEl = document.getElementById('footer');
const attrToggle = document.getElementById('attrToggle');
let attrList = document.getElementById('attrList'); // 懒创建，见 renderFooter（不能用 const）
const cityPickerOverlay = document.getElementById('cityPickerOverlay');
const cityPickerList = document.getElementById('cityPickerList');
const cityPickerCancelBtn = document.getElementById('cityPickerCancelBtn');
const hourlyToggleBtn = document.getElementById('hourlyToggleBtn');
const dailyToggleBtn = document.getElementById('dailyToggleBtn');
const unitToggleBtn = document.getElementById('unitToggleBtn');
const themeToggleBtn = document.getElementById('themeToggleBtn');
const citiesPanel = document.getElementById('citiesPanel');
const citiesBtn = document.getElementById('citiesBtn');
const citiesList = document.getElementById('citiesList');
const searchError = document.getElementById('searchError');
const offlineBanner = document.getElementById('offlineBanner');
const moreBtn = document.getElementById('moreBtn');
const moreMenu = document.getElementById('moreMenu');
const moreUnitLabel = document.getElementById('moreUnitLabel');
const moreThemeLabel = document.getElementById('moreThemeLabel');
const moreInstall = document.getElementById('moreInstall');
const citiesCloseBtn = document.getElementById('citiesCloseBtn');

// 设置面板
const settingsOverlay = document.getElementById('settingsOverlay');
const apiHostInput = document.getElementById('apiHostInput');
const apiKeyInput = document.getElementById('apiKeyInput');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');
const cancelSettingsBtn = document.getElementById('cancelSettingsBtn');
const settingsError = document.getElementById('settingsError');
const settingsSuccess = document.getElementById('settingsSuccess');

// ========== 图标生成 ==========
const ICON_CODE_RE = /^[0-9]{3}$/;
function getWeatherIcon(iconCode) {
  if (!iconCode || !ICON_CODE_RE.test(String(iconCode))) return '🌡️';
  return `<i class="qi-${String(iconCode)}"></i>`;
}

// ========== 辅助函数 ==========
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function extractHour(timeStr) {
  if (!timeStr) return null;
  const match = timeStr.match(/(?:T|\s)(\d{2}):\d{2}/);
  if (match) return parseInt(match[1], 10);
  return null;
}
function extractDate(timeStr) {
  if (!timeStr) return null;
  const match = timeStr.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${parseInt(match[2], 10)}月${parseInt(match[3], 10)}日`;
  return null;
}
function coord2(v) {
  return Math.round(parseFloat(v) * 100) / 100;
}
// 反查城市名用更高精度（约 10m），避免粗坐标把「最近城市」落到邻市；
// 天气请求仍用 coord2（约 1km）以复用 SW 同城缓存，避免 GPS 抖动击穿配额。
function coordFine(v) {
  return Math.round(parseFloat(v) * 10000) / 10000;
}

// ========== WGS-84 → GCJ-02（优化 #4）==========
// 中国大陆境内 GPS 坐标转火星坐标，避免和风接口位置偏移；境外原样返回
function outOfChina(lat, lon) {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}
function transformLat(x, y) {
  let ret = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y
    + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
  ret += (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3;
  ret += (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
  return ret;
}
function transformLon(x, y) {
  let ret = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y
    + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
  ret += (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3;
  ret += (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
  return ret;
}
function wgs84ToGcj02(lat, lon) {
  if (outOfChina(lat, lon)) return { lat, lon };
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  // 必须用 let：下面会就地换算 dLat/dLon（曾误用 const 导致每次刷新抛
  // "Assignment to constant variable." → 整页「天气数据加载失败」）
  let dLat = transformLat(lon - 105.0, lat - 35.0);
  let dLon = transformLon(lon - 105.0, lat - 35.0);
  const radLat = lat / 180.0 * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / ((a * (1 - ee)) / (magic * sqrtMagic) * Math.PI);
  dLon = (dLon * 180.0) / (a / sqrtMagic * Math.cos(radLat) * Math.PI);
  return { lat: lat + dLat, lon: lon + dLon };
}
// API 请求统一用 GCJ-02（境外自动透传 WGS）
function apiCoords() {
  const g = wgs84ToGcj02(currentLat, currentLon);
  return { lat: coord2(g.lat), lon: coord2(g.lon) };
}

// ========== v1 接口辅助 ==========
function isApiError(data) {
  return !data || (data.code != null && String(data.code) !== '200');
}

const WIND_COMPASS = {
  n: '北', nne: '北东北', ne: '东北', ene: '东东北',
  e: '东', ese: '东东南', se: '东南', sse: '南东南',
  s: '南', ssw: '南西南', sw: '西南', wsw: '西西南',
  w: '西', wnw: '西西北', nw: '西北', nnw: '北西北',
  vrb: '不定向', none: '无风'
};
// 风速：m/s 为主单位 + 蒲福风级（优化 #5）
function windSpeedMs(wind) {
  if (!wind || wind.speed == null || wind.speed.value == null) return '';
  let ms = parseFloat(wind.speed.value);
  if (isNaN(ms)) return '';
  if (wind.speed.unit === 'km/h') ms = ms / 3.6;
  else if (wind.speed.unit === 'mph') ms = ms * 0.44704;
  else if (wind.speed.unit === 'kn') ms = ms * 0.514444;
  return ms;
}
function windLabel(wind) {
  if (!wind) return '--';
  const compass = wind.direction && wind.direction.compass
    ? (WIND_COMPASS[wind.direction.compass] || wind.direction.compass) : '';
  const ms = windSpeedMs(wind);
  const speedPart = ms !== '' ? `${ms.toFixed(1)} m/s` : '';
  const scale = wind.scale != null ? `${wind.scale}级` : '';
  return [compass, speedPart, scale].filter(Boolean).join(' ') || '--';
}

function pct(v) {
  if (v == null || isNaN(v)) return null;
  return Math.round(v * 100);
}
function hhmm(timeStr) {
  if (!timeStr) return '';
  const m = String(timeStr).match(/T(\d{2}:\d{2})/);
  return m ? m[1] : '';
}
function locationNowHour(sampleTimeStr) {
  if (!sampleTimeStr) return new Date().getHours();
  let offsetMin = 0;
  if (/Z$/.test(sampleTimeStr)) {
    offsetMin = 0;
  } else {
    const m = sampleTimeStr.match(/([+-])(\d{2}):(\d{2})$/);
    if (m) {
      offsetMin = (m[1] === '-' ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
    } else {
      return new Date().getHours();
    }
  }
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utcMs + offsetMin * 60000).getHours();
}

// 归因折叠页脚（优化 #2）
let attributionParts = [];
function updateAttribution(...datas) {
  const parts = ['数据源: 和风天气 · 个人PWA'];
  const seen = new Set();
  datas.forEach(d => {
    const attrs = d && d.metadata && d.metadata.attributions;
    if (Array.isArray(attrs)) {
      attrs.forEach(a => {
        if (a && typeof a === 'string' && !seen.has(a)) {
          seen.add(a);
          parts.push(a);
        }
      });
    }
  });
  attributionParts = parts;
  renderFooter();
}
function renderFooter() {
  if (!footerEl) return;
  footerEl.innerHTML = '';
  const main = document.createElement('span');
  main.textContent = attributionParts[0] || '数据源: 和风天气 · 个人PWA';
  footerEl.appendChild(main);
  if (attributionParts.length > 1) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'attr-toggle';
    toggle.id = 'attrToggle';
    toggle.textContent = '数据来源详情 ▾';
    toggle.setAttribute('aria-expanded', attrList && attrList.classList.contains('open') ? 'true' : 'false');
    toggle.addEventListener('click', () => {
      if (!attrList) return;
      const open = attrList.classList.toggle('open');
      toggle.textContent = open ? '数据来源详情 ▴' : '数据来源详情 ▾';
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    footerEl.appendChild(document.createElement('br'));
    footerEl.appendChild(toggle);
    if (!attrList) {
      attrList = document.createElement('ul');
      attrList.id = 'attrList';
      attrList.className = 'attr-list';
    }
    attrList.innerHTML = '';
    // innerHTML='' 会把旧的 attrList 从 DOM 摘掉，这里必须重新挂载（保留 .open 状态）
    footerEl.appendChild(attrList);
    attributionParts.slice(1).forEach(p => {
      const li = document.createElement('li');
      li.textContent = p;
      attrList.appendChild(li);
    });
  }
}

// ========== 鉴权 URL 构建（优化 #1）==========
// 统一 query 鉴权：key 走 ?key=（与旧版一致）；SW 缓存键仍剥 key，避免换 Key 穿透
function buildApiUrl(base, path, params = {}) {
  // 绝不把 new URL 的异常抛给调用方：一旦抛错会整批打断 Promise.all
  let u;
  try {
    let href;
    if (path.startsWith('http')) {
      href = path;
    } else {
      let b = String(base == null ? '' : base).trim().replace(/\/+$/, '');
      // 'https://'.replace(/\/+$/, '') 会变成 'https:'，补回斜杠避免非法 URL
      if (b === 'https:' || b === 'http:') b += '//';
      if (b && !/^https?:\/\//i.test(b)) b = 'https://' + b.replace(/^\/+/, '');
      href = b + path;
    }
    u = new URL(href);
  } catch (e) {
    try {
      u = new URL(path, location.href);
    } catch (e2) {
      console.warn('buildApiUrl 双重回退失败:', e, e2);
      return path;
    }
  }
  Object.entries(params).forEach(([k, v]) => {
    if (v != null && v !== '') u.searchParams.set(k, String(v));
  });
  if (getQweatherKey()) {
    u.searchParams.set('key', getQweatherKey());
  }
  return u.href;
}
function authHeaders() {
  // 不再发自定义头：避免 CORS 预检失败
  return {};
}

// ========== 安全请求 ==========
const FETCH_TIMEOUT = 12000;
async function safeFetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  try {
    // 统一 query 鉴权，不附带自定义头（避免 CORS 预检）
    const res = await fetch(url, { signal: controller.signal });
    if (res.headers.get('x-sw-cached') === '1') {
      cacheHitThisLoad = true;
      const at = parseInt(res.headers.get('x-sw-cached-at') || '0', 10);
      if (at > cacheHitAt) cacheHitAt = at;
    }
    if (res.status === 429) {
      noteQuotaHit();
    }
    if (!res.ok) {
      let errorBody;
      try {
        errorBody = await res.json();
      } catch {
        errorBody = { code: String(res.status), msg: res.statusText };
      }
      if (errorBody && errorBody.error && errorBody.error.status) {
        errorBody.code = String(errorBody.error.status);
        errorBody.msg = errorBody.error.title || errorBody.error.detail || '';
      }
      if (String(errorBody.code) === '429') noteQuotaHit();
      return errorBody;
    }
    return await res.json();
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? '请求超时' : ((e && e.message) || '网络错误');
    return { code: 'network_error', msg };
  } finally {
    clearTimeout(timer);
  }
}

// ========== 保存时探测 Key（优化 #11）==========
async function probeQweather(host, key) {
  let base = (host || '').trim().replace(/\/+$/, '');
  if (base && !/^https?:\/\//i.test(base)) base = 'https://' + base.replace(/^\/+/, '');
  if (!base || !key) return { ok: false, code: 'missing', msg: '请填写 Host 与 Key' };
  const probePath = '/geo/v2/city/lookup';
  let u;
  try {
    u = new URL(base + probePath);
    u.searchParams.set('location', '116.41,39.92');
    u.searchParams.set('lang', 'zh-hans');
    u.searchParams.set('key', key);
  } catch (e) {
    return { ok: false, network: true, msg: 'Host 无效，无法构造探测地址' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(u.href, { signal: controller.signal });
    let body;
    try { body = await res.json(); } catch { body = {}; }
    if (res.status === 429) return { ok: false, code: '429', msg: '请求过于频繁' };
    if (body && body.code && body.code !== '200') {
      return { ok: false, code: String(body.code), msg: body.msg || 'Key 无效或无权限' };
    }
    if (body && body.location && body.location.length) return { ok: true, mode: 'query' };
    if (res.ok) return { ok: true, mode: 'query' };
    return { ok: false, code: String(res.status), msg: body.msg || `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, network: true, msg: e.name === 'AbortError' ? '探测超时' : '网络或 CORS 失败' };
  } finally {
    clearTimeout(timer);
  }
}

// ========== 反向地理编码 ==========
async function fetchCityName(lat, lon) {
  const host = getQweatherHost();
  const key = getQweatherKey();
  if (!host || !key) return '';
  const base = host.replace(/\/+$/, '');
  const c = wgs84ToGcj02(lat, lon);
  const url = buildApiUrl(base, '/geo/v2/city/lookup', {
    location: `${coordFine(c.lon)},${coordFine(c.lat)}`,
    lang: 'zh-hans'
  });
  try {
    const data = await safeFetchJson(url);
    if (data.code === '200' && data.location && data.location.length > 0) {
      return data.location[0].name;
    }
    return '';
  } catch (e) {
    console.warn('反向地理编码失败:', e);
    return '';
  }
}

// ========== 搜索城市（Enter / 按钮显式触发 + 行内错误）==========
function showSearchError(msg) {
  if (!searchError) return;
  searchError.textContent = msg;
  searchError.classList.add('show');
  clearTimeout(searchError._hideTimer);
  searchError._hideTimer = setTimeout(() => searchError.classList.remove('show'), 5000);
}
function hideSearchError() {
  if (!searchError) return;
  searchError.classList.remove('show');
}
function applyChosenCity(r) {
  currentLat = coord2(parseFloat(r.lat));
  currentLon = coord2(parseFloat(r.lon));
  currentCityName = r.name;
  cityNameEl.innerText = currentCityName;
  setLocHint('');
  weatherLoaded = true;
  userChoseCity = true;
  localStorage.setItem('userChoseCity', '1');
  const entry = { lat: currentLat, lon: currentLon, name: currentCityName };
  localStorage.setItem('lastCity', JSON.stringify(entry));
  pushRecent(entry);
  hideSearchError();
  if (searchInput) searchInput.value = '';
  loadAllWeather(true);
}

function showCityPicker(list) {
  cityPickerList.innerHTML = '';
  list.forEach(r => {
    const btn = document.createElement('button');
    btn.className = 'city-pick-item';
    btn.type = 'button';
    btn.textContent = [r.name, r.admin, r.country].filter(Boolean).join(' · ');
    btn.onclick = () => {
      closeDialog(cityPickerOverlay);
      applyChosenCity(r);
    };
    cityPickerList.appendChild(btn);
  });
  openDialog(cityPickerOverlay);
}

async function searchCity(query) {
  if (!query) return;
  const host = getQweatherHost();
  const key = getQweatherKey();
  if (!host || !key) {
    showSearchError('请先在设置中配置 API Host 和 Key');
    openSettings();
    return;
  }
  searchBtn.disabled = true;
  const base = host.replace(/\/+$/, '');
  const url = buildApiUrl(base, '/geo/v2/city/lookup', {
    location: query,
    number: 10,
    lang: 'zh-hans'
  });
  try {
    const data = await safeFetchJson(url);
    if (data.code === '429') {
      showSearchError('请求过于频繁，请稍后再试');
    } else if (data.code === '200' && data.location && data.location.length > 0) {
      if (data.location.length > 1) {
        showCityPicker(data.location);
      } else {
        applyChosenCity(data.location[0]);
      }
    } else if (data.code === 'network_error') {
      showSearchError('网络错误，请稍后重试');
    } else {
      showSearchError(`未找到“${query}”，试试拼音或更具体的名称`);
    }
  } catch (error) {
    console.error('城市搜索失败:', error);
    showSearchError('城市搜索失败，请检查网络');
  } finally {
    searchBtn.disabled = false;
  }
}

// ========== 城市面板（收藏 / 最近，优化 #9）==========
function renderCitiesPanel() {
  if (!citiesList) return;
  const current = { lat: currentLat, lon: currentLon, name: currentCityName };
  const favs = getCities();
  const recents = getRecents();
  citiesList.innerHTML = '';

  const mkRow = (c, { star = false, removable = false } = {}) => {
    const row = document.createElement('div');
    row.className = 'city-row';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'city-pick-item';
    btn.textContent = c.name;
    btn.setAttribute('aria-current', cityKey(c) === cityKey(current) ? 'true' : 'false');
    btn.onclick = () => {
      closeDialog(citiesPanel);
      applyChosenCity(c);
    };
    row.appendChild(btn);
    if (star) {
      const s = document.createElement('button');
      s.type = 'button';
      s.className = 'city-star' + (isFavorite(c) ? ' active' : '');
      s.textContent = isFavorite(c) ? '★' : '☆';
      s.setAttribute('aria-label', isFavorite(c) ? `取消收藏 ${c.name}` : `收藏 ${c.name}`);
      s.onclick = () => toggleFavorite(c);
      row.appendChild(s);
    }
    if (removable) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'city-star city-del';
      del.textContent = '×';
      del.setAttribute('aria-label', `从最近中删除 ${c.name}`);
      del.onclick = () => removeRecent(c);
      row.appendChild(del);
    }
    return row;
  };

  // 当前城市：可收藏
  const curTitle = document.createElement('div');
  curTitle.className = 'cities-group-title';
  curTitle.textContent = '当前';
  citiesList.appendChild(curTitle);
  citiesList.appendChild(mkRow(current, { star: true }));

  if (favs.length) {
    const t = document.createElement('div');
    t.className = 'cities-group-title';
    t.textContent = '收藏';
    citiesList.appendChild(t);
    favs.forEach(c => citiesList.appendChild(mkRow(c, { star: true })));
  }
  if (recents.length) {
    const t = document.createElement('div');
    t.className = 'cities-group-title';
    t.textContent = '最近';
    citiesList.appendChild(t);
    recents.forEach(c => {
      if (cityKey(c) === cityKey(current)) return;
      citiesList.appendChild(mkRow(c, { star: true, removable: true }));
    });
  }
}

// ========== 定位 ==========
// 定位看门狗：权限弹窗挂起或个别浏览器不回调 timeout 时，强制走回退链，避免一直「定位中...」
const LOCATE_WATCHDOG_MS = 15000;
const LOCATE_GOOD_ACCURACY = 200;   // 米：达到该精度才视为可信 GPS
const LOCATE_USABLE_ACCURACY = 5000; // 米：差于此精度视为不可用，继续等待更好结果

function setLocHint(text) {
  if (!locHintEl) return;
  if (text) {
    locHintEl.textContent = text;
    locHintEl.hidden = false;
  } else {
    locHintEl.textContent = '';
    locHintEl.hidden = true;
  }
}

function restoreLastCity() {
  const lastCity = localStorage.getItem('lastCity');
  if (!lastCity) return false;
  try {
    const c = JSON.parse(lastCity);
    if (c.lat == null || c.lon == null) return false;
    currentLat = parseFloat(c.lat);
    currentLon = parseFloat(c.lon);
    currentCityName = c.name;
    cityNameEl.innerText = currentCityName;
    weatherLoaded = true;
    loadAllWeather();
    return true;
  } catch (e) {
    return false;
  }
}

function fallbackToLastCity() {
  if (userChoseCity) return false;
  return restoreLastCity();
}

async function getIpLocation(shouldAbort) {
  if (userChoseCity) return false;
  try {
    const data = await safeFetchJson('https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=zh');
    if (userChoseCity || (shouldAbort && shouldAbort())) return false;
    if (data && data.latitude != null && data.longitude != null) {
      currentLat = data.latitude;
      currentLon = data.longitude;
      const ipName = data.city || data.locality || data.principalSubdivision || '当前位置';
      currentCityName = `${ipName}（网络定位）`;
      cityNameEl.innerText = currentCityName;
      setLocHint('网络定位，可能不准；可点 📍 重新定位');
      // 注意：IP 定位是运营商出口 IP，常指到省会/机房所在城市，绝不能写入 lastCity，
      // 否则下次兜底会反复复用错误城市。真实 GPS 稍后到达仍会覆盖这里。
      weatherLoaded = true;
      loadAllWeather();
      return true;
    }
  } catch (e) {
    console.warn('IP 定位失败:', e);
  }
  return false;
}

function getCurrentPosition(opts) {
  const fresh = !!(opts && opts.fresh); // 用户主动点 📍：失败时不要拿旧城市/IP 冒充当前位置
  setLocHint('');
  let accepted = false;      // 是否已采用某个坐标（可能是低精度）
  let exact = false;         // 是否已采用可信精度
  let fallbackShown = false; // 是否已展示兜底
  let watchId = 0;
  let watchdogTimer = 0;
  let hardStopTimer = 0;
  let bestPos = null;
  let bestAcc = Infinity;

  const cleanup = () => {
    if (watchId && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId);
      watchId = 0;
    }
    if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = 0; }
    if (hardStopTimer) { clearTimeout(hardStopTimer); hardStopTimer = 0; }
  };

  const accuracyOf = (pos) => {
    const raw = pos && pos.coords ? pos.coords.accuracy : null;
    if (raw == null || raw === '') return null;
    const a = Number(raw);
    return isFinite(a) ? a : null;
  };

  const showPermissionHelp = () => {
    cityNameEl.innerText = '📍 定位权限被拒绝，请允许或手动搜索';
    setLocHint('定位权限被拒绝：请在浏览器/系统设置中允许定位后点 📍 重试');
    weatherLoaded = false;
    showToast('定位权限被拒绝：请在浏览器/系统设置中允许定位，然后点 📍 重试', { type: 'error', ms: 9000 });
  };

  // 采用坐标：低精度结果只在看门狗兜底时采用，并明确提示可能不准
  const applyPos = (pos, force) => {
    if (userChoseCity) { cleanup(); return; }
    const c = pos && pos.coords;
    if (!c || c.latitude == null || c.longitude == null) return;
    const acc = accuracyOf(pos);
    const isExact = acc == null || acc <= LOCATE_GOOD_ACCURACY;
    if (!isExact && !force) return;
    if (accepted && exact) return; // 已有可信结果，忽略后续
    accepted = true;
    if (isExact) { exact = true; cleanup(); }
    const lat = c.latitude;
    const lon = c.longitude;
    currentLat = lat;
    currentLon = lon;
    currentCityName = '当前位置';
    cityNameEl.innerText = '定位中...';
    weatherLoaded = true;
    if (isExact) {
      setLocHint('');
    } else {
      const accText = acc >= 1000 ? `${(acc / 1000).toFixed(1)} 公里` : `${Math.round(acc)} 米`;
      setLocHint(`定位精度约 ${accText}，可能不准；可到开阔处点 📍 重试`);
      showToast(`定位精度约 ${accText}，可能不准`, { type: 'error', ms: 6000 });
    }
    loadAllWeather();
    fetchCityName(lat, lon).then(name => {
      if (userChoseCity || !name) return;
      // 期间若已有更新坐标，丢弃这次反查结果，避免旧地名覆盖新定位
      if (Math.abs(currentLat - lat) > 1e-6 || Math.abs(currentLon - lon) > 1e-6) return;
      currentCityName = name;
      cityNameEl.innerText = name;
      // 低精度坐标不写入 lastCity / 最近，避免把错城固化下来
      if (isExact) {
        try {
          localStorage.setItem('lastCity', JSON.stringify({ lat, lon, name }));
        } catch (e) { /* 忽略 */ }
        pushRecent({ lat, lon, name });
      }
    }).catch(() => { /* 城市名反查失败不影响天气 */ });
  };

  // 兜底：非主动定位时才用上次城市/IP；主动点 📍 时宁可提示失败也不冒充
  const tryFallbacks = (err) => {
    if (accepted || userChoseCity || fallbackShown) return;
    fallbackShown = true;
    console.warn('GPS 定位未成功，启用兜底:', err);
    if (fresh) {
      cityNameEl.innerText = '📍 未获取精确位置，请重试或手动搜索';
      setLocHint('未获取精确位置：请允许定位或到开阔处重试');
      weatherLoaded = false;
      showToast('未获取精确位置：请允许浏览器定位，或到开阔处点 📍 重试', { type: 'error', ms: 8000 });
      return;
    }
    if (fallbackToLastCity()) {
      setLocHint('未获取 GPS，当前显示上次城市');
      showToast('未获取 GPS，已显示上次城市', { type: 'error', ms: 5000 });
      return;
    }
    cityNameEl.innerText = '定位中（网络）...';
    getIpLocation(() => accepted || userChoseCity).then(ok => {
      if (accepted || userChoseCity) return;
      if (!ok) {
        cityNameEl.innerText = '📍 无法定位，请手动搜索';
        setLocHint('无法定位：请允许定位或手动搜索城市');
        weatherLoaded = false;
      }
    }).catch(() => {
      if (accepted || userChoseCity) return;
      cityNameEl.innerText = '📍 无法定位，请手动搜索';
      setLocHint('无法定位：请允许定位或手动搜索城市');
      weatherLoaded = false;
    });
  };

  // 总看门狗：权限弹窗挂起 / 回调丢失时先给结果，但不终止 GPS 监听，
  // 真 GPS 稍后到达时仍可覆盖兜底城市。
  watchdogTimer = setTimeout(() => {
    if (accepted || userChoseCity) return;
    if (bestPos) {
      // 15s 仍无高精度：先用当前最好结果（带精度提示），继续等更好的 GPS
      applyPos(bestPos, true);
      return;
    }
    tryFallbacks(new Error('定位看门狗超时'));
  }, LOCATE_WATCHDOG_MS);

  if (!navigator.geolocation) {
    tryFallbacks(new Error('geolocation 不支持'));
    return;
  }

  const onPos = (pos) => {
    if (userChoseCity) { cleanup(); return; }
    const acc = accuracyOf(pos);
    // 精度太差（常见于 IP/基站粗定位）直接忽略，避免一上来就锁死到错城
    if (acc != null && acc > LOCATE_USABLE_ACCURACY) return;
    if (acc == null || acc <= LOCATE_GOOD_ACCURACY) {
      applyPos(pos, true);
      return;
    }
    if (!bestPos || acc < bestAcc) {
      bestPos = pos;
      bestAcc = acc;
    }
  };

  const onError = (err) => {
    if (accepted || userChoseCity) return;
    // 明确拒绝权限：没有 GPS 可用，停止监听
    if (err && err.code === 1) {
      cleanup();
      if (fresh) {
        showPermissionHelp();
      } else if (!restoreLastCity()) {
        showPermissionHelp();
      } else {
        setLocHint('定位权限被拒绝，当前显示上次城市');
        showToast('定位权限被拒绝，已显示上次城市', { type: 'error', ms: 6000 });
      }
      return;
    }
    // 超时/暂不可用：保留监听，由看门狗决定是否兜底
  };

  try {
    // 首次即高精度：低精度网络定位常落到运营商出口 IP / 邻市，是「定位到别城」的主因
    watchId = navigator.geolocation.watchPosition(onPos, onError, {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 0
    });
  } catch (e) {
    tryFallbacks(e);
    return;
  }

  // 限定监听总时长，避免后台长期占用定位
  hardStopTimer = setTimeout(() => {
    if (!exact) cleanup();
  }, LOCATE_WATCHDOG_MS + 15000);
}

// ========== 核心加载 ==========
async function fetchAqi(base, lat, lon, force) {
  try {
    const c = wgs84ToGcj02(lat, lon);
    const path = `/airquality/v1/current/${coord2(c.lat)}/${coord2(c.lon)}`;
    const url = buildApiUrl(base, path, force ? { _force: '1' } : {});
    return await safeFetchJson(url);
  } catch (e) {
    // 单路失败不能 reject 掉整个 Promise.all
    console.warn('AQI 请求构造失败:', e);
    return { code: 'network_error', msg: e && e.message };
  }
}

// 统一渲染（网络加载与本地重渲染共用；单块异常不拖垮整页）
function renderPayload(p) {
  const safeRender = (label, fn, ...args) => {
    try { fn(...args); } catch (e) { console.error(label, e); }
  };
  safeRender('renderCurrentWeather', renderCurrentWeather, p.nowData, p.dailyData);
  safeRender('renderHourly', renderHourly, p.hourlyData);
  safeRender('renderDaily', renderDaily, p.dailyData);
  safeRender('renderAqi', renderAqi, p.aqiData);
  safeRender('renderWarning', renderWarning, p.warningData);
  safeRender('renderIndices', renderIndices, p.indicesData);
  safeRender('renderMinutely', renderMinutely, p.minutelyData, p.coords);
  safeRender('updateAttribution', updateAttribution, p.nowData, p.hourlyData, p.dailyData, p.aqiData, p.warningData);
}

// 单位切换等本地操作：优先复用上次数据，避免重复请求
function rerenderLastPayload() {
  if (lastPayload) {
    renderPayload(lastPayload);
    return true;
  }
  if (weatherLoaded) loadAllWeather(false);
  return false;
}

function setLoadingUI(on) {
  if (!refreshBtn) return;
  refreshBtn.disabled = !!on;
  refreshBtn.classList.toggle('spinning', !!on);
  refreshBtn.setAttribute('aria-busy', on ? 'true' : 'false');
}

function fmtClock(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// 上次成功数据落本地，网络全失败时按坐标校验后兜底展示
const LAST_PAYLOAD_KEY = 'last_weather_payload';
function saveLastPayload(p) {
  try {
    localStorage.setItem(LAST_PAYLOAD_KEY, JSON.stringify({
      at: Date.now(), lat: currentLat, lon: currentLon, name: currentCityName, data: p
    }));
  } catch (e) { /* 超配额/隐私模式忽略 */ }
}
function restoreSavedPayload() {
  try {
    const raw = localStorage.getItem(LAST_PAYLOAD_KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw);
    if (!saved || !saved.data || saved.lat == null || saved.lon == null) return false;
    // 坐标必须接近当前城市（约 5km），避免展示别城的旧数据
    if (Math.abs(saved.lat - currentLat) > 0.05 || Math.abs(saved.lon - currentLon) > 0.05) return false;
    lastPayload = saved.data;
    renderPayload(saved.data);
    if (saved.name) {
      currentCityName = saved.name;
      cityNameEl.innerText = saved.name;
    }
    if (updatedAtEl) updatedAtEl.textContent = `离线数据 ${fmtClock(saved.at || Date.now())}`;
    return true;
  } catch (e) {
    return false;
  }
}

async function loadAllWeather(force) {
  if (inQuotaCooldown() && force) {
    showToast('仍在 429 冷却中，请稍候再刷新', { type: 'error', ms: 3000 });
    return;
  }
  const mySeq = ++loadSeq;
  activeLoads++;
  setLoadingUI(true);
  showLoading();
  cacheHitThisLoad = false;
  cacheHitAt = 0;
  try {
    const host = getQweatherHost();
    const key = getQweatherKey();

    if (!host || !key) {
      showToast('请先点击齿轮设置 API Host 和 Key', { type: 'error' });
      openSettings();
      hideLoading();
      return;
    }

    const base = host.replace(/\/+$/, '');
    const forceParam = force ? '1' : '';
    const coords = apiCoords();
    const latPath = coords.lat;
    const lonPath = coords.lon;
    const commonQuery = {
      location: `${lonPath},${latPath}`,
      lang: 'zh-hans'
    };
    if (force) commonQuery._force = '1';

    const hours = hourlyExpanded ? 240 : 24;
    const days = dailyExpanded ? 10 : 7;
    hourlyHours = hours;
    dailyDays = days;

    // 先全部构 URL（buildApiUrl 已兜底不抛），再发起请求
    const nowUrl = buildApiUrl(base, `/weather/v1/current/${latPath}/${lonPath}`, {
      lang: 'zh-hans', _force: forceParam || undefined
    });
    const hourlyUrl = buildApiUrl(base, `/weather/v1/hourly/${latPath}/${lonPath}`, {
      hours, localTime: 'true', lang: 'zh-hans', _force: forceParam || undefined
    });
    const dailyUrl = buildApiUrl(base, `/weather/v1/daily/${latPath}/${lonPath}`, {
      days, localTime: 'true', lang: 'zh-hans', _force: forceParam || undefined
    });
    const warningUrl = buildApiUrl(base, `/weatheralert/v1/current/${latPath}/${lonPath}`, {
      lang: 'zh-hans', _force: forceParam || undefined
    });
    const indicesUrl = buildApiUrl(base, '/v7/indices/1d', {
      ...commonQuery,
      type: '1,3,5,6,7,8,9,10,13,14,15,16'
    });
    const minutelyUrl = buildApiUrl(base, '/v7/minutely/5m', commonQuery);

    const [nowData, hourlyData, dailyData, aqiData, warningData, indicesData, minutelyData] = await Promise.all([
      safeFetchJson(nowUrl),
      safeFetchJson(hourlyUrl),
      safeFetchJson(dailyUrl),
      fetchAqi(base, currentLat, currentLon, force),
      safeFetchJson(warningUrl),
      safeFetchJson(indicesUrl),
      safeFetchJson(minutelyUrl)
    ]);

    if (mySeq !== loadSeq) return;

    // 核心三接口任一失败 → 给出真实原因（HTTP/业务码），避免只剩笼统「加载失败」
    const errCode = (d) => {
      if (!d) return 'empty';
      if (d.code != null) return String(d.code);
      if (d.error && d.error.status != null) return String(d.error.status);
      return 'unknown';
    };
    const core = [nowData, hourlyData, dailyData];
    const coreAllBad = core.every(d => isApiError(d));
    if (coreAllBad) {
      const codes = core.map(errCode).join('/');
      const sampleMsg = (nowData && (nowData.msg || (nowData.error && nowData.error.title))) || '';
      console.error('核心天气接口失败:', { nowData, hourlyData, dailyData, warningData });
      if (restoreSavedPayload()) {
        showToast('网络异常，已显示上次数据', { type: 'error', ms: 5000 });
        lastRefreshTime = Date.now();
        return;
      }
      const detail = sampleMsg ? `（${codes}：${sampleMsg}）` : `（${codes}）`;
      showToast(`天气数据加载失败，请检查网络或配置${detail}`, { type: 'error', ms: 6000 });
      // 仍渲染各块（renderPayload），便于分段自诊
    }

    const payload = { nowData, hourlyData, dailyData, aqiData, warningData, indicesData, minutelyData, coords };
    if (coreAllBad) {
      // 全失败不写入本地，避免把错误数据当成"上次数据"反复回放
      lastPayload = null;
    } else {
      lastPayload = payload;
      saveLastPayload(payload);
    }
    renderPayload(payload);

    lastRefreshTime = Date.now();
    try {
      if (updatedAtEl) {
        updatedAtEl.textContent = (cacheHitThisLoad && cacheHitAt)
          ? `缓存于 ${fmtClock(cacheHitAt)}`
          : `更新于 ${fmtClock(Date.now())}`;
      }
      if (cacheBadge) {
        if (cacheHitThisLoad) {
          cacheBadge.style.display = '';
          cacheBadge.textContent = cacheHitAt
            ? `缓存 ${fmtClock(cacheHitAt)} · 点此刷新`
            : '缓存 · 点此刷新';
        } else {
          cacheBadge.style.display = 'none';
        }
      }
    } catch (e) {
      console.warn('更新时间/缓存徽标渲染失败:', e);
    }
  } catch (error) {
    if (mySeq !== loadSeq) return;
    console.error('loadAllWeather 失败:', error);
    const detail = error && error.message ? `（${error.message}）` : '';
    showToast(`天气数据加载失败，请检查网络或配置${detail}`, { type: 'error', ms: 6000 });
  } finally {
    activeLoads = Math.max(0, activeLoads - 1);
    if (activeLoads === 0) setLoadingUI(false);
    if (mySeq === loadSeq) {
      hideLoading();
    }
  }
}

// ========== 渲染函数 ==========
function renderCurrentWeather(data, dailyData) {
  if (isApiError(data) || !data.condition || !data.temperature) {
    tempNowEl.innerHTML = `--<small>${tempUnitLabel()}</small>`;
    weatherDescEl.innerHTML = '暂无';
    highLowEl.innerHTML = `最高 -- / 最低 --`;
    humidityEl.innerText = '--%';
    windSpeedEl.innerText = '--';
    feelsLikeEl.innerText = '--';
    cloudEl.innerText = '--';
    visibilityEl.innerText = '--';
    pressureEl.innerText = '-- hPa';
    precipEl.innerText = '-- mm';
    return;
  }
  tempNowEl.innerHTML = `${fmtTemp(data.temperature.value)}<small>${tempUnitLabel()}</small>`;
  weatherDescEl.innerHTML = `${getWeatherIcon(data.condition.code)} ${esc(data.condition.text)}`;

  const today = dailyData && dailyData.days && dailyData.days[0];
  if (today && today.temperatureMax && today.temperatureMax.value != null
      && today.temperatureMin && today.temperatureMin.value != null) {
    highLowEl.innerHTML = `最高 ${fmtTemp(today.temperatureMax.value)} / 最低 ${fmtTemp(today.temperatureMin.value)}`;
  } else {
    highLowEl.innerHTML = '最高 -- / 最低 --';
  }

  const humidity = pct(data.humidity);
  humidityEl.innerText = humidity != null ? `${humidity}%` : '--%';
  windSpeedEl.innerText = windLabel(data.wind);
  feelsLikeEl.innerText = data.feelsLike && data.feelsLike.value != null ? fmtTemp(data.feelsLike.value) : '--';
  const cloud = pct(data.cloudCover);
  cloudEl.innerText = cloud != null ? `${cloud}%` : '--';
  if (data.visibility && data.visibility.value != null) {
    visibilityEl.innerText = `${(data.visibility.value / 1000).toFixed(1)} km`;
  } else {
    visibilityEl.innerText = '--';
  }
  pressureEl.innerText = data.pressure && data.pressure.value != null ? `${data.pressure.value} hPa` : '-- hPa';
  const precip = data.precipitation && data.precipitation.amount;
  precipEl.innerText = precip && precip.value != null ? `${precip.value} mm` : '-- mm';
}

function renderHourly(data) {
  if (isApiError(data) || !Array.isArray(data.hours) || data.hours.length === 0) {
    hourlyContainer.innerHTML = `<div class="empty">${data && data.code === 'network_error' ? '小时预报获取失败' : '暂无小时预报'}</div>`;
    return;
  }
  const hours = data.hours.slice(0, hourlyHours);
  const currentHour = locationNowHour(hours[0] && hours[0].forecastTime);
  let firstDate = null;
  hourlyContainer.innerHTML = '';
  hours.forEach((h, idx) => {
    const hour = h.forecastTime ? extractHour(h.forecastTime) : null;
    const date = h.forecastTime ? extractDate(h.forecastTime) : null;
    if (idx === 0) firstDate = date;
    let displayHour;
    if (hour !== null) {
      displayHour = hour === currentHour && idx === 0 ? '现在' : `${hour}:00`;
      if (date && firstDate && date !== firstDate) {
        displayHour = `${date} ${displayHour}`;
      }
    } else {
      displayHour = '--:00';
    }
    const temp = h.temperature ? fmtTemp(h.temperature.value) : '--';
    const pop = pct(h.precipitation && h.precipitation.probability) || 0;
    const precipMm = h.precipitation && h.precipitation.amount ? (h.precipitation.amount.value || 0) : 0;
    const condText = h.condition ? h.condition.text : '';
    const iconCode = h.condition ? h.condition.code : '';
    const div = document.createElement('div');
    div.className = 'hour-item';
    div.tabIndex = 0;
    div.setAttribute('role', 'button');
    const hourDetail = `${displayHour} · ${condText || '--'} · ${temp}° · ${windLabel(h.wind)} · 降水 ${pop}% · 雨量 ${precipMm} mm`;
    div.title = hourDetail;
    div.setAttribute('aria-label', hourDetail);
    div.innerHTML = `
      <div class="hour-time">${esc(displayHour)}</div>
      <div class="hour-icon">${getWeatherIcon(iconCode)}</div>
      <div class="hour-temp">${esc(temp)}</div>
      <div class="hour-rain">💧${esc(pop)}%</div>
    `;
    const showDetail = () => showToast(hourDetail, { ms: 4000 });
    div.addEventListener('click', showDetail);
    div.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showDetail(); }
    });
    hourlyContainer.appendChild(div);
  });
}

function renderDaily(data) {
  if (isApiError(data) || !Array.isArray(data.days) || data.days.length === 0) {
    dailyContainer.innerHTML = `<div class="empty">${data && data.code === 'network_error' ? '逐日预报获取失败' : '暂无逐日预报'}</div>`;
    return;
  }
  dailyContainer.innerHTML = '';
  data.days.forEach((d, idx) => {
    const localStart = d.forecastStartTime || '';
    let dateDisplay = '';
    if (idx === 0) {
      dateDisplay = '今天';
    } else {
      const dateStr = localStart ? extractDate(localStart) : null;
      dateDisplay = dateStr || '未知日期';
    }
    const day = d.daytime || {};
    const night = d.nighttime || {};
    const item = document.createElement('div');
    item.className = 'daily-item';
    const row = document.createElement('div');
    row.className = 'daily-row';
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-expanded', 'false');
    const iconCode = day.condition ? day.condition.code : '';
    const weatherText = day.condition ? day.condition.text : '';
    const nightText = night.condition ? night.condition.text : '';
    const pop = day.precipitation ? pct(day.precipitation.probability) : null;
    const humidity = pct(day.humidity);
    const sunrise = d.astro ? hhmm(d.astro.sunrise) : '';
    const sunset = d.astro ? hhmm(d.astro.sunset) : '';
    const tempMax = d.temperatureMax ? fmtTemp(d.temperatureMax.value) : '--';
    const tempMin = d.temperatureMin ? fmtTemp(d.temperatureMin.value) : '--';

    const metaBits = [];
    if (pop != null) metaBits.push(`💧${pop}%`);
    if (nightText && nightText !== weatherText) metaBits.push(`夜间 ${nightText}`);
    row.innerHTML = `
      <div class="daily-date">${esc(dateDisplay)}</div>
      <div class="daily-icon">${getWeatherIcon(iconCode)}</div>
      <div class="daily-text"><span class="daily-desc"></span><div class="daily-meta"></div></div>
      <div class="daily-temp">${esc(tempMax)} / ${esc(tempMin)}</div>
    `;
    row.querySelector('.daily-desc').textContent = weatherText;
    row.querySelector('.daily-meta').textContent = metaBits.join(' · ');

    const detail = document.createElement('div');
    detail.className = 'daily-detail';
    const lines = [
      `白天：${weatherText || '--'}　夜间：${nightText || '--'}`,
      `降水概率：${pop != null ? pop + '%' : '--'}　湿度：${humidity != null ? humidity + '%' : '--'}${d.uvIndexMax != null ? `　紫外线：${d.uvIndexMax}` : ''}`,
      `${sunrise && sunset ? `日出 ${sunrise}　日落 ${sunset}` : '日出日落：--'}`,
      `风：${day.wind ? windLabel(day.wind) : '--'}`
    ];
    detail.textContent = lines.join('\n');
    detail.style.whiteSpace = 'pre-line';

    const toggle = () => {
      const open = item.classList.toggle('open');
      row.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    row.addEventListener('click', toggle);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    });

    item.appendChild(row);
    item.appendChild(detail);
    dailyContainer.appendChild(item);
  });
}

const AQI_LEVELS = [
  { max: 50, label: '优', color: '#15803d' },
  { max: 100, label: '良', color: '#a16207' },
  { max: 150, label: '轻度污染', color: '#c2410c' },
  { max: 200, label: '中度污染', color: '#b91c1c' },
  { max: 300, label: '重度污染', color: '#7e22ce' },
  { max: Infinity, label: '严重污染', color: '#7f1d1d' }
];
function aqiLevelByValue(v) {
  if (v == null || isNaN(v)) return null;
  return AQI_LEVELS.find(l => v <= l.max) || AQI_LEVELS[AQI_LEVELS.length - 1];
}
function aqiLevelFromCategory(cat) {
  const c = String(cat || '').trim().toLowerCase();
  if (!c) return null;
  if (/优|excellent/.test(c)) return AQI_LEVELS[0];
  if (/良|good/.test(c)) return AQI_LEVELS[1];
  if (/轻度|sensitive/.test(c)) return AQI_LEVELS[2];
  if (/重度|very unhealthy/.test(c)) return AQI_LEVELS[4];
  if (/中度|unhealthy/.test(c)) return AQI_LEVELS[3];
  if (/严重|hazard/.test(c)) return AQI_LEVELS[5];
  return null;
}

function renderAqi(data) {
  const resetAqiStyle = () => {
    aqiEl.style.background = '';
    aqiEl.style.color = '';
    aqiEl.style.padding = '';
    aqiEl.style.borderRadius = '';
    aqiEl.removeAttribute('title');
  };
  if (!data || data.code === 'network_error') {
    resetAqiStyle();
    aqiEl.innerText = '无数据';
    return;
  }
  if (data.error && data.error.status) {
    resetAqiStyle();
    const status = data.error.status;
    if (status === 400) aqiEl.innerText = '该位置暂无空气质量数据';
    else if (status === 401) aqiEl.innerText = 'Key 无效';
    else if (status === 403) aqiEl.innerText = '需升级订阅或额度不足';
    else if (status === 429) aqiEl.innerText = '请求过于频繁';
    else aqiEl.innerText = `错误 ${status}`;
    return;
  }
  if (data.code && data.code !== '200') {
    resetAqiStyle();
    if (String(data.code) === '429') {
      noteQuotaHit();
      aqiEl.innerText = '请求过于频繁';
    } else {
      aqiEl.innerText = data.code === '403' ? '需升级订阅' : `错误 ${data.code}`;
    }
    return;
  }

  let aqi = null, category = '';
  if (data.indexes && data.indexes.length > 0) {
    const target = data.indexes.find(i => i.code === 'cn-mee')
      || data.indexes.find(i => i.code === 'us-epa')
      || data.indexes.find(i => i.code !== 'qaqi')
      || data.indexes[0];
    if (target) {
      aqi = target.aqi;
      category = target.category || '';
    }
  }

  if (aqi == null) {
    resetAqiStyle();
    aqiEl.innerText = '暂不可用';
    return;
  }
  const level = aqiLevelFromCategory(category) || aqiLevelByValue(aqi);
  aqiEl.removeAttribute('title');
  if (level) {
    aqiEl.innerText = `${aqi} ${level.label}`;
    aqiEl.style.background = level.color;
    aqiEl.style.color = '#fff';
    aqiEl.style.padding = '1px 8px';
    aqiEl.style.borderRadius = '12px';
  } else {
    aqiEl.innerText = `${aqi}${category ? ` (${category})` : ''}`;
  }
  if (category) aqiEl.title = `原始分级：${category}`;
}

const SEVERITY_CN = {
  minor: '蓝色',
  moderate: '黄色',
  severe: '橙色',
  extreme: '红色',
  unknown: '级别未知'
};
const SEVERITY_COLOR = {
  minor: '#3b82f6',
  moderate: '#eab308',
  severe: '#f97316',
  extreme: '#dc2626',
  unknown: '#9ca3af'
};

function renderWarning(data) {
  if (isApiError(data)) {
    // 失败不常驻占位：隐藏卡片，非网络错误时用轻提示告知
    alertCard.style.display = 'none';
    alertContent.innerHTML = '';
    if (data && data.code !== 'network_error') {
      showToast(`预警获取失败（${data.code || '未知错误'}）`, { ms: 3000 });
    }
    return;
  }
  const zero = data.metadata && data.metadata.zeroResult === true;
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  if (zero || alerts.length === 0) {
    alertCard.style.display = 'none';
    alertContent.innerHTML = '';
    return;
  }
  alertContent.innerHTML = '';
  alerts.forEach(warn => {
    const item = document.createElement('div');
    item.style.marginBottom = '8px';
    const title = document.createElement('div');
    title.style.fontWeight = '600';
    title.textContent = warn.headline || (warn.eventType && warn.eventType.name) || '天气预警';
    if (warn.severity && SEVERITY_COLOR[warn.severity]) {
      const chip = document.createElement('span');
      chip.className = 'severity-chip';
      const fromApiColor = warn.color && warn.color.red != null;
      chip.style.background = fromApiColor
        ? `rgba(${warn.color.red}, ${warn.color.green}, ${warn.color.blue}, ${warn.color.alpha != null ? warn.color.alpha : 1})`
        : SEVERITY_COLOR[warn.severity];
      if (!fromApiColor && warn.severity === 'moderate') chip.classList.add('on-light');
      chip.textContent = SEVERITY_CN[warn.severity] || warn.severity;
      title.appendChild(chip);
    }
    const text = document.createElement('div');
    text.textContent = warn.description || '';
    item.appendChild(title);
    item.appendChild(text);
    if (warn.instruction) {
      const inst = document.createElement('div');
      inst.style.marginTop = '4px';
      inst.textContent = `建议：${warn.instruction}`;
      item.appendChild(inst);
    }
    alertContent.appendChild(item);
  });
  alertCard.style.display = 'block';
}

function renderIndices(data) {
  if (isApiError(data)) {
    indicesCard.style.display = 'block';
    indicesGrid.innerHTML = `<div class="empty">${data.code === 'network_error' ? '生活指数获取失败，请点刷新重试' : `生活指数获取失败（${esc(data.code || '')}）`}</div>`;
    return;
  }
  if (!data.daily || data.daily.length === 0) {
    indicesCard.style.display = 'none';
    return;
  }
  indicesCard.style.display = 'block';
  indicesGrid.innerHTML = '';
  data.daily.forEach(item => {
    const div = document.createElement('div');
    div.className = 'index-item';
    div.innerHTML = `
      <div class="index-name"></div>
      <div class="index-level"></div>
      <div class="index-desc"></div>
    `;
    div.querySelector('.index-name').textContent = item.name;
    const levelText = item.category
      ? (item.level != null ? `${item.category} · ${item.level}` : item.category)
      : (item.level != null ? String(item.level) : '');
    div.querySelector('.index-level').textContent = levelText;
    div.querySelector('.index-desc').textContent = item.text || '';
    indicesGrid.appendChild(div);
  });
}

// 海外分钟降水（优化 #6）：接口不覆盖或坐标在境外时给出分型文案
function minutelyUnsupportedReason(coords, data) {
  const code = data && data.code != null ? String(data.code) : '';
  if (code === 'network_error') return '网络错误，分钟级降水获取失败';
  // 和风分钟降水仅覆盖中国大陆；境外常见 403/404/400
  if (code === '403' || code === '404' || code === '400') {
    if (outOfChina(currentLat, currentLon)) {
      return '该地区暂不支持分钟级降水预报（仅限中国大陆）';
    }
    return `分钟级降水暂不可用（${code}）`;
  }
  if (code && code !== '200') {
    if (outOfChina(currentLat, currentLon) && (code === '403' || code === '404')) {
      return '该地区暂不支持分钟级降水预报';
    }
    return `分钟级降水获取失败（${code}）`;
  }
  return null;
}

function renderMinutely(data, coords) {
  const clearMinutely = () => {
    minutelyCard.style.display = 'none';
    minutelyContainer.innerHTML = '';
    minutelyAxis.innerHTML = '';
    minutelySummary.textContent = '';
  };
  if (isApiError(data)) {
    const code = data && data.code != null ? String(data.code) : '';
    // 无覆盖/无订阅（403/404/400）时整卡隐藏，避免常驻一条错误占地方
    if (code === '403' || code === '404' || code === '400') {
      clearMinutely();
      return;
    }
    minutelyCard.style.display = 'block';
    minutelyContainer.innerHTML = '';
    minutelyAxis.innerHTML = '';
    minutelySummary.textContent = minutelyUnsupportedReason(coords, data)
      || '分钟级降水获取失败，请点刷新重试';
    return;
  }
  if (!data.minutely || data.minutely.length === 0) {
    if (outOfChina(currentLat, currentLon)) {
      clearMinutely();
      return;
    }
    minutelyCard.style.display = 'block';
    minutelyContainer.innerHTML = '';
    minutelyAxis.innerHTML = '';
    minutelySummary.textContent = '暂无分钟级降水数据';
    return;
  }
  minutelyCard.style.display = 'block';

  const items = data.minutely;
  const isSnow = items.some(d => d.type === 'snow');
  const RAIN_THRESHOLD = 0.1;

  function barColor(precip) {
    const mmh = precip * 12;
    if (mmh < 1.2) return 'var(--scroll-track)';
    if (isSnow) {
      if (mmh < 2.5) return '#e0e7ff';
      if (mmh < 8) return '#a5b4fc';
      return '#6366f1';
    }
    if (mmh < 2.5) return '#93c5fd';
    if (mmh < 8) return '#3b82f6';
    if (mmh < 16) return '#1d4ed8';
    return '#1e3a8a';
  }

  const precipValues = items.map(d => parseFloat(d.precip) || 0);
  const maxPrecip = Math.max(...precipValues, 0.1);

  minutelyContainer.innerHTML = '';
  items.forEach((item, idx) => {
    const p = parseFloat(item.precip) || 0;
    const bar = document.createElement('div');
    bar.className = 'minute-bar';
    const height = p > RAIN_THRESHOLD ? Math.max(6, (p / maxPrecip) * 76) : 6;
    bar.style.height = height + 'px';
    bar.style.background = barColor(p);
    bar.title = `+${idx * 5}分钟 · ${p.toFixed(2)} mm`;
    minutelyContainer.appendChild(bar);
  });

  const totalMin = items.length * 5;
  minutelyAxis.innerHTML = '';
  const axisMarks = [
    [0, '现在'],
    [30, '+30m'],
    [60, '+1h'],
    [90, '+1.5h'],
    [120, '+2h']
  ].filter(([min]) => min < totalMin || (min === 0));
  if (totalMin > 0 && totalMin !== 120 && !axisMarks.some(([m]) => m === totalMin)) {
    axisMarks.push([totalMin, totalMin >= 60 ? `+${(totalMin / 60).toFixed(totalMin % 60 ? 1 : 0)}h` : `+${totalMin}m`]);
  }
  axisMarks.forEach(([, label]) => {
    const span = document.createElement('span');
    span.textContent = label;
    minutelyAxis.appendChild(span);
  });

  const hasRainNow = precipValues[0] > RAIN_THRESHOLD;
  let firstRainIdx = -1, firstStopIdx = -1;
  for (let i = 0; i < precipValues.length; i++) {
    if (firstRainIdx === -1 && precipValues[i] > RAIN_THRESHOLD) firstRainIdx = i;
    if (firstRainIdx !== -1 && firstStopIdx === -1 && precipValues[i] <= RAIN_THRESHOLD) firstStopIdx = i;
  }
  const noun = isSnow ? '雪' : '雨';
  let prediction = '';
  if (firstRainIdx === -1) {
    prediction = `未来2小时无降${noun}`;
  } else if (hasRainNow) {
    if (firstStopIdx !== -1) {
      prediction = `当前正在下${noun}，预计${firstStopIdx * 5}分钟后停${noun}`;
    } else {
      prediction = `当前正在下${noun}，未来2小时持续`;
    }
  } else {
    const startMin = firstRainIdx * 5;
    if (firstStopIdx !== -1) {
      const duration = (firstStopIdx - firstRainIdx) * 5;
      prediction = `${startMin}分钟后开始下${noun}，持续约${duration}分钟`;
    } else {
      prediction = `${startMin}分钟后开始下${noun}，未来2小时持续`;
    }
  }

  const maxPrecipVal = Math.max(...precipValues);
  const maxIntensity = (maxPrecipVal * 12).toFixed(1);
  const intensityText = maxPrecipVal > RAIN_THRESHOLD ? ` · 最大强度 ${maxIntensity} mm/h` : '';

  const summaryText = (data.summary && data.summary.trim()) ? data.summary.trim() : prediction;
  minutelySummary.textContent = summaryText + intensityText;
}

// ========== 加载状态 ==========
function showLoading() {
  document.querySelectorAll('.loading').forEach(el => el.innerHTML = '加载中...');
}
function hideLoading() {
  const loadingElements = document.querySelectorAll('.loading');
  loadingElements.forEach(el => {
    if (el.parentElement && el.parentElement.children.length === 1) {
      el.innerHTML = '加载失败或无数据';
    }
  });
}

// ========== 弹窗焦点管理 ==========
function getFocusable(container) {
  return Array.from(container.querySelectorAll(
    'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
  )).filter(el => !el.hidden && (el.offsetWidth > 0 || el.offsetHeight > 0 || el === document.activeElement));
}
function openDialog(overlay) {
  if (!overlay) return;
  if (!overlay.classList.contains('active')) {
    overlay._prevFocus = document.activeElement;
    overlay.classList.add('active');
  }
  const panel = overlay.querySelector('.settings-panel') || overlay;
  if (overlay._keyHandler) overlay.removeEventListener('keydown', overlay._keyHandler);
  overlay._keyHandler = (e) => {
    if (e.key !== 'Tab') return;
    const list = getFocusable(panel);
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  overlay.addEventListener('keydown', overlay._keyHandler);
  setTimeout(() => {
    if (!overlay.classList.contains('active')) return;
    const list = getFocusable(panel);
    const preferred = panel.querySelector('input:not([type="hidden"]):not([disabled])') || list[0];
    if (preferred && preferred.focus) preferred.focus();
  }, 30);
}
function closeDialog(overlay) {
  if (!overlay) return;
  overlay.classList.remove('active');
  if (overlay._keyHandler) {
    overlay.removeEventListener('keydown', overlay._keyHandler);
    overlay._keyHandler = null;
  }
  const prev = overlay._prevFocus;
  overlay._prevFocus = null;
  if (prev && typeof prev.focus === 'function' && document.contains(prev)) prev.focus();
}

// ========== 小屏"更多"菜单 / 离线状态 ==========
function syncMoreLabels() {
  if (moreUnitLabel) moreUnitLabel.textContent = tempUnitLabel();
  if (moreThemeLabel) moreThemeLabel.textContent = getTheme() === 'dark' ? '☀️' : '🌙';
}
function closeMoreMenu() {
  if (!moreMenu) return;
  moreMenu.hidden = true;
  if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
}
function openMoreMenu() {
  if (!moreMenu) return;
  syncMoreLabels();
  if (moreInstall) moreInstall.hidden = !(installPromptAvailable || manualInstallAvailable);
  moreMenu.hidden = false;
  if (moreBtn) moreBtn.setAttribute('aria-expanded', 'true');
}
function updateOnlineStatus() {
  if (!offlineBanner) return;
  offlineBanner.hidden = navigator.onLine;
}

// ========== 设置面板 ==========
function openSettings() {
  apiHostInput.value = getQweatherHost();
  apiKeyInput.value = getQweatherKey();
  if (settingsError) settingsError.classList.remove('show');
  if (settingsSuccess) settingsSuccess.classList.remove('show');
  openDialog(settingsOverlay);
}

function closeSettings() {
  closeDialog(settingsOverlay);
}

async function saveSettings() {
  let host = apiHostInput.value.trim();
  const key = apiKeyInput.value.trim();
  // Host 只支持 HTTPS；漏填 scheme 时自动补全而非直接报错
  if (host && !/^https?:\/\//i.test(host)) {
    host = 'https://' + host.replace(/^\/+/, '');
    apiHostInput.value = host;
  }
  if (host && !/^https:\/\//i.test(host)) {
    if (settingsError) {
      settingsError.textContent = 'API Host 必须是 https:// 域名（例如 https://m33wt3jj26.re.qweatherapi.com）';
      settingsError.classList.add('show');
    } else {
      alert('API Host 必须是 https:// 域名');
    }
    return;
  }
  if (settingsError) settingsError.classList.remove('show');
  if (settingsSuccess) settingsSuccess.classList.remove('show');

  // 保存即探测（优化 #11）：能填就校验，避免存了坏 Key 才在首页报错
  if (host && key) {
    saveSettingsBtn.disabled = true;
    const original = saveSettingsBtn.textContent;
    saveSettingsBtn.textContent = '校验中...';
    try {
      const probe = await probeQweather(host, key);
      if (!probe.ok) {
        const msg = probe.code === '429'
          ? '请求过于频繁，请稍后再保存'
          : `Key 校验失败：${probe.msg || probe.code}`;
        if (settingsError) {
          settingsError.textContent = msg;
          settingsError.classList.add('show');
        } else {
          alert(msg);
        }
        return;
      }
      setQweatherHost(host);
      setQweatherKey(key);
      if (settingsSuccess) {
        settingsSuccess.textContent = '✓ 校验通过（query 鉴权）';
        settingsSuccess.classList.add('show');
      }
      showToast('设置已保存并通过校验', { type: 'success' });
    } finally {
      saveSettingsBtn.disabled = false;
      saveSettingsBtn.textContent = original;
    }
  } else {
    setQweatherHost(host);
    setQweatherKey(key);
  }

  // 短暂展示成功态后关闭
  setTimeout(() => {
    closeSettings();
    if (weatherLoaded) {
      loadAllWeather(true);
    } else if (userChoseCity && restoreLastCity()) {
      // 已手动选过城：直接恢复
    } else {
      getCurrentPosition();
    }
  }, settingsSuccess && settingsSuccess.classList.contains('show') ? 600 : 0);
}

// ========== 自动刷新 ==========
function throttledUserLoad(force) {
  const now = Date.now();
  if (!force && now - lastUserLoad < USER_LOAD_THROTTLE) return;
  lastUserLoad = now;
  loadAllWeather(force);
}

function startAutoRefresh() {
  setInterval(() => {
    if (weatherLoaded && getQweatherHost() && getQweatherKey() && !inQuotaCooldown()) {
      throttledUserLoad(false);
    }
  }, 30 * 60 * 1000);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && weatherLoaded &&
        getQweatherHost() && getQweatherKey() && !inQuotaCooldown()) {
      const now = Date.now();
      if (!lastRefreshTime || now - lastRefreshTime > 5 * 60 * 1000) {
        throttledUserLoad(false);
      }
    }
  });
}

// ========== 初始化 ==========
function init() {
  updateStatus();
  userChoseCity = localStorage.getItem('userChoseCity') === '1';

  // 工具栏按钮状态
  if (unitToggleBtn) {
    unitToggleBtn.textContent = tempUnitLabel();
    unitToggleBtn.setAttribute('aria-label', `温度单位 ${tempUnitLabel()}，点击切换`);
  }
  if (themeToggleBtn) {
    themeToggleBtn.textContent = getTheme() === 'dark' ? '☀️' : '🌙';
    themeToggleBtn.setAttribute('aria-label', getTheme() === 'dark' ? '切换到浅色模式' : '切换到深色模式');
  }
  syncMoreLabels();

  const hasConfig = getQweatherHost() && getQweatherKey();
  if (!hasConfig) {
    openSettings();
    cityNameEl.innerText = '请先设置 API Host 和 Key';
    weatherLoaded = false;
  } else if (userChoseCity) {
    if (!restoreLastCity()) {
      userChoseCity = false;
      localStorage.removeItem('userChoseCity');
      cityNameEl.innerText = '定位中...';
      weatherLoaded = false;
      getCurrentPosition();
    }
  } else {
    cityNameEl.innerText = '定位中...';
    weatherLoaded = false;
    getCurrentPosition();
  }

  refreshBtn.onclick = () => {
    if (weatherLoaded) {
      throttledUserLoad(true);
    } else {
      getCurrentPosition();
    }
  };

  cacheBadge.onclick = () => throttledUserLoad(true);

  locateBtn.onclick = () => {
    userChoseCity = false;
    localStorage.removeItem('userChoseCity');
    cityNameEl.innerText = '定位中...';
    setLocHint('');
    weatherLoaded = false;
    getCurrentPosition({ fresh: true });
  };

  // 搜索：显式触发（Enter / 按钮），避免边输入边请求烧配额
  searchBtn.onclick = () => searchCity(searchInput.value.trim());
  searchInput.addEventListener('input', hideSearchError);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchCity(searchInput.value.trim());
    }
  });

  // 展开 240h / 10天（优化 #7）
  if (hourlyToggleBtn) {
    hourlyToggleBtn.onclick = () => {
      hourlyExpanded = !hourlyExpanded;
      hourlyToggleBtn.textContent = hourlyExpanded ? '收起 24h' : '展开 240h';
      hourlyToggleBtn.setAttribute('aria-pressed', hourlyExpanded ? 'true' : 'false');
      if (weatherLoaded) loadAllWeather(true);
    };
  }
  if (dailyToggleBtn) {
    dailyToggleBtn.onclick = () => {
      dailyExpanded = !dailyExpanded;
      dailyToggleBtn.textContent = dailyExpanded ? '收起 7天' : '展开 10天';
      dailyToggleBtn.setAttribute('aria-pressed', dailyExpanded ? 'true' : 'false');
      if (weatherLoaded) loadAllWeather(true);
    };
  }

  // °C/°F 切换（本地重渲染，不重复打 API）
  if (unitToggleBtn) {
    unitToggleBtn.onclick = () => {
      setTempUnit(getTempUnit() === 'c' ? 'f' : 'c');
      unitToggleBtn.textContent = tempUnitLabel();
      syncMoreLabels();
      rerenderLastPayload();
    };
  }
  // 深色模式
  if (themeToggleBtn) {
    themeToggleBtn.onclick = () => {
      const next = getTheme() === 'dark' ? 'light' : 'dark';
      setTheme(next);
      themeToggleBtn.textContent = next === 'dark' ? '☀️' : '🌙';
      themeToggleBtn.setAttribute('aria-label', next === 'dark' ? '切换到浅色模式' : '切换到深色模式');
      syncMoreLabels();
    };
  }

  // 城市面板（焦点可管理弹窗）
  if (citiesBtn && citiesPanel) {
    citiesBtn.onclick = () => {
      const open = !citiesPanel.classList.contains('active');
      if (open) {
        renderCitiesPanel();
        openDialog(citiesPanel);
      } else {
        closeDialog(citiesPanel);
      }
      citiesBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    if (citiesCloseBtn) {
      citiesCloseBtn.onclick = () => {
        closeDialog(citiesPanel);
        citiesBtn.setAttribute('aria-expanded', 'false');
      };
    }
    citiesPanel.addEventListener('click', (e) => {
      if (e.target === citiesPanel) {
        closeDialog(citiesPanel);
        citiesBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  settingsBtn.onclick = openSettings;
  cancelSettingsBtn.onclick = closeSettings;
  saveSettingsBtn.onclick = saveSettings;
  settingsOverlay.addEventListener('click', (e) => {
    if (e.target === settingsOverlay) closeSettings();
  });
  cityPickerCancelBtn.onclick = () => closeDialog(cityPickerOverlay);
  cityPickerOverlay.addEventListener('click', (e) => {
    if (e.target === cityPickerOverlay) closeDialog(cityPickerOverlay);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeSettings();
      closeDialog(cityPickerOverlay);
      if (citiesPanel) {
        closeDialog(citiesPanel);
        if (citiesBtn) citiesBtn.setAttribute('aria-expanded', 'false');
      }
      closeMoreMenu();
    }
  });

  // 跟随系统深浅色（用户未手动选择时实时响应）
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onMq = () => {
      if (hasThemeOverride()) return;
      applyTheme();
      if (themeToggleBtn) {
        themeToggleBtn.textContent = getTheme() === 'dark' ? '☀️' : '🌙';
        themeToggleBtn.setAttribute('aria-label', getTheme() === 'dark' ? '切换到浅色模式' : '切换到深色模式');
      }
      syncMoreLabels();
    };
    if (mq.addEventListener) mq.addEventListener('change', onMq);
    else if (mq.addListener) mq.addListener(onMq);
  }

  // 离线横幅
  updateOnlineStatus();
  window.addEventListener('online', () => {
    updateOnlineStatus();
    if (weatherLoaded && getQweatherHost() && getQweatherKey() && !inQuotaCooldown()) {
      throttledUserLoad(false);
    }
  });
  window.addEventListener('offline', updateOnlineStatus);

  // 小屏"更多"菜单
  if (moreBtn && moreMenu) {
    moreBtn.onclick = (e) => {
      e.stopPropagation();
      if (moreMenu.hidden) openMoreMenu();
      else closeMoreMenu();
    };
    moreMenu.addEventListener('click', (e) => {
      const item = e.target.closest('[data-more]');
      if (!item) return;
      closeMoreMenu();
      if (moreBtn) moreBtn.focus();
      const kind = item.getAttribute('data-more');
      if (kind === 'unit' && unitToggleBtn) unitToggleBtn.click();
      else if (kind === 'theme' && themeToggleBtn) themeToggleBtn.click();
      else if (kind === 'cities' && citiesBtn) citiesBtn.click();
      else if (kind === 'install' && installBtn) installBtn.click();
      syncMoreLabels();
    });
    document.addEventListener('click', (e) => {
      if (!moreMenu.hidden && !moreMenu.contains(e.target) && e.target !== moreBtn) closeMoreMenu();
    });
  }

  // 安装引导（Android/Chrome 走 prompt；iOS 给出"添加到主屏幕"说明）
  let deferredPrompt = null;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    || navigator.standalone === true;
  manualInstallAvailable = isIOS && !isStandalone;

  const showInstallButton = () => {
    if (installBtn) installBtn.style.display = 'flex';
  };
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    installPromptAvailable = true;
    showInstallButton();
  });
  if (manualInstallAvailable) showInstallButton();
  installBtn.onclick = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      installPromptAvailable = false;
      installBtn.style.display = 'none';
      return;
    }
    if (manualInstallAvailable) {
      showToast('iPhone：用 Safari 打开 → 点底部「分享」→「添加到主屏幕」', { ms: 6000 });
    }
  };
  window.addEventListener('appinstalled', () => {
    installBtn.style.display = 'none';
    installPromptAvailable = false;
    manualInstallAvailable = false;
  });

  startAutoRefresh();

  // SW 注册 + 更新提示（优化 #13）
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js')
      .then(reg => {
        console.log('SW registered', reg);
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              showToast('应用已更新，刷新以使用新版本', {
                ms: 10000,
                actions: [
                  { label: '立即刷新', onClick: () => location.reload() },
                  { label: '稍后', onClick: () => {} }
                ]
              });
            }
          });
        });
      })
      .catch(err => console.log('SW failed', err));

    // 已有新 SW 等待激活时也提示
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // skipWaiting 后首次接管；不强制刷新以免打断
    });
  }
}

init();
