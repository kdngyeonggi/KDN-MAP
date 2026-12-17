import { createComplaintTileCache } from "./complaint-cache.js?v=77-viewport";
import { stableRowKey, safeDocId, markerMemoKey, displayWorker as getDisplayUserId, formatWorkTime as formatStatusChangeTime } from "./work-keys.js?v=51";
import { RESTRICTED_ACCOUNT_MESSAGE, isTemporarilyRestrictedUser } from "./account-access.js?v=admin-portal-v46";
import { createWorkerViewport } from "./worker-viewport.js?v=nav-resume-v60";
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  documentId,
  query,
  where,
  onSnapshot,
  setDoc,
  addDoc,
  writeBatch,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js";

// TODO: Firebase 콘솔 > 프로젝트 설정 > 일반 > 웹 앱 Firebase 구성값으로 교체하세요.
const firebaseConfig = {
  apiKey: "AIzaSyDfpnGLUxcqY69szJCmbWE10s2Mv9xF7Cw",
  authDomain: "kdn-map.firebaseapp.com",
  projectId: "kdn-map",
  storageBucket: "kdn-map.firebasestorage.app",
  messagingSenderId: "774166998071",
  appId: "1:774166998071:web:d99011e3487d86849e23b2",
  measurementId: "G-DE4C2P3GKZ"
};

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);

let currentUser = null;
let unsubscribeOverrides = null;
let authPanel = null;
let firebaseReady = false;


const AUTO_LOGOUT_MS = 3 * 60 * 60 * 1000; // 마지막 활동 기준 3시간
const LAST_ACTIVITY_KEY = "kdn_last_activity_at_v1";
let autoLogoutTimer = null;
let autoLogoutCheckTimer = null;
let autoLogoutBound = false;

function setLastActivityNow() {
  localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
}

function getLastActivityTime() {
  const saved = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || "0");
  return Number.isFinite(saved) && saved > 0 ? saved : 0;
}

function isInactivityExpired() {
  const last = getLastActivityTime();
  if (!last) return false;
  return Date.now() - last >= AUTO_LOGOUT_MS;
}

async function logoutByInactivity() {
  if (!currentUser) return;
  try {
    alert("3시간 동안 활동이 없어 자동 로그아웃됩니다.");
    localStorage.removeItem(LAST_ACTIVITY_KEY);
    await signOut(auth);
  } catch (e) {
    window.location.replace("login.html?next=index.html");
  }
}

function scheduleAutoLogout() {
  if (autoLogoutTimer) clearTimeout(autoLogoutTimer);
  if (!currentUser) return;

  const last = getLastActivityTime();
  if (!last) {
    setLastActivityNow();
  }

  const elapsed = Date.now() - getLastActivityTime();
  const remaining = AUTO_LOGOUT_MS - elapsed;

  if (remaining <= 0) {
    logoutByInactivity();
    return;
  }

  autoLogoutTimer = setTimeout(logoutByInactivity, remaining);
}

function checkInactivityLogout() {
  if (!currentUser) return;
  if (isInactivityExpired()) {
    logoutByInactivity();
  } else {
    scheduleAutoLogout();
  }
}

function markUserActivity() {
  if (!currentUser) return;
  if (isInactivityExpired()) {
    logoutByInactivity();
    return;
  }
  setLastActivityNow();
  scheduleAutoLogout();
}

function startInactivityLogout() {
  // 새로고침/재접속 시에도 기존 마지막 활동 시간이 3시간을 넘었으면 바로 로그아웃합니다.
  const last = getLastActivityTime();
  if (last && Date.now() - last >= AUTO_LOGOUT_MS) {
    logoutByInactivity();
    return;
  }

  if (!last) {
    setLastActivityNow();
  }

  if (!autoLogoutBound) {
    ["click", "touchstart", "keydown", "scroll"].forEach(eventName => {
      window.addEventListener(eventName, markUserActivity, { passive: true });
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) checkInactivityLogout();
    });

    window.addEventListener("focus", checkInactivityLogout);
    window.addEventListener("storage", (e) => {
      if (e.key === LAST_ACTIVITY_KEY) scheduleAutoLogout();
    });

    autoLogoutBound = true;
  }

  scheduleAutoLogout();

  if (autoLogoutCheckTimer) clearInterval(autoLogoutCheckTimer);
  autoLogoutCheckTimer = setInterval(checkInactivityLogout, 60 * 1000);
}

function stopInactivityLogout() {
  if (autoLogoutTimer) clearTimeout(autoLogoutTimer);
  if (autoLogoutCheckTimer) clearInterval(autoLogoutCheckTimer);
  autoLogoutTimer = null;
  autoLogoutCheckTimer = null;
  localStorage.removeItem(LAST_ACTIVITY_KEY);
}


let map;
let tileMeta = [];
let branchMeta = [];
let loadedTiles = new Map();
let loadingTiles = new Map();
let groupIndexDirty = false;
let refreshGeneration = 0;
let markerRenderGeneration = 0;
let groups = [];
let markers = [];

const DEFAULT_CENTER = { lat: 37.275, lng: 127.009 };
const DEFAULT_LEVEL = 9;
const MIN_LEVEL_ALL = 7;
// Time-slice large views; never truncate a branch or search result by marker count.
const MARKER_RENDER_BATCH = 200;
const MARKER_RENDER_BUDGET_MS = 10;
const STORAGE_KEY = "kdn_status_overrides_v1";
const MEMO_STORAGE_KEY = "kdn_marker_memos_v1";
let reinforcementTileVersion = "";
let reinforcementTileHashes = new Map();
let reinforcementSheetHeadings = null;
const reinforcementTileFailures = new Set();

function withDataVersion(file) {
  const version = sessionStorage.getItem("kdn_data_version_v1") || String(Date.now());
  sessionStorage.setItem("kdn_data_version_v1", version);
  const sep = String(file).includes("?") ? "&" : "?";
  return `${file}${sep}v=${encodeURIComponent(version)}`;
}

async function fetchJsonFresh(file) {
  let url = withDataVersion(file);
  if (usesReinforcementRules()) {
    if (file === resolveDataFile("tiles_index.json") || file === resolveDataFile("branches.json")) url += "&list=" + Date.now();
    else if (reinforcementTileVersion) url += "&publish=" + reinforcementTileVersion;
  }
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`JSON 로드 실패: ${file}`);
  return response.json();
}

function installTileIndex(data) {
  tileMeta = data.tiles || [];
  reinforcementTileVersion = usesReinforcementRules() && /^[a-f0-9]{64}$/.test(data.kdnPublishDigest || "")
    ? data.kdnPublishDigest : "";
  reinforcementTileHashes = usesReinforcementRules() &&
    ["C-D-N-O-v65", "sheet-detail-v66"].includes(data.reinforcementPoleLayout)
    ? new Map(tileMeta.map(tile => [tile.file, tile.sha256 || "invalid"])) : new Map();
  const headings = data.sheetDetailHeadings;
  reinforcementSheetHeadings = usesReinforcementRules() && data.reinforcementPoleLayout === "sheet-detail-v66" &&
    Array.isArray(headings) && headings.length === 10 && headings.every(h => typeof h === "string") ? headings : null;
  reinforcementTileFailures.clear();
  document.getElementById("kdn-map-data-warning")?.remove();
}

async function fetchCheckedReinforcementTile(file, expected) {
  const url = new URL(file, location.href);
  url.searchParams.set("sha256", expected);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) url.searchParams.set("retry", String(Date.now()));
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const raw = await res.arrayBuffer();
      const received = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", raw)),
        value => value.toString(16).padStart(2, "0")).join("");
      if (received === expected) return JSON.parse(new TextDecoder().decode(raw));
    } catch { /* Retry once, then keep unverified data off the map. */ }
  }
  return null;
}

function showReinforcementTileWarning() {
  const id = "kdn-map-data-warning";
  let warning = document.getElementById(id);
  if (!reinforcementTileFailures.size) { warning?.remove(); return; }
  if (warning) return;
  warning = document.createElement("div");
  warning.id = id;
  warning.setAttribute("role", "alert");
  warning.style.cssText = "position:fixed;bottom:52px;left:12px;z-index:10020;max-width:calc(100% - 24px);padding:10px;background:#fff4d5;border:1px solid #957128;border-radius:8px;color:#3b2d12;font:14px sans-serif";
  warning.append(getWorkTypeLabel() + " 최신 데이터 일부를 확인하지 못했습니다. ");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "지도 다시 열기";
  retry.onclick = () => location.reload();
  warning.append(retry);
  document.body.append(warning);
}

const REGION_BRANCHES = {
  "1권역": ["경기본부직할", "오산지사", "서수원지사"],
  "2권역": ["광명지사", "안산지사", "안양지사"],
  "3권역": ["평택지사", "서평택지사", "안성지사", "화성지사"],
  "4권역": ["성남지사", "광주지사", "하남지사"],
  "5권역": ["이천지사", "여주지사", "서용인지사", "동용인지사"]
};


const WORK_TYPES = {
  reinforcement: { label: "보강공사", prefix: "" },
  low_construction: { label: "저압시공", prefix: "lowc_" },
  low_voltage: { label: "저압", prefix: "low_" },
  high_voltage: { label: "고압", prefix: "high_" },
  relay_table: { label: "중계표", prefix: "relay_" }
};

const REINFORCEMENT_ADMINS = ["이덕용", "허경민", "홍창수", "어인신"];
const LOW_VOLTAGE_ADMINS = ["장기선", "문준엽", "박지나", "이성범"];
const LOW_VOLTAGE_WORKERS = ["이주호", "이준영", "원기연", "이준기", "한현우", "박원성", "박인동", "서준호", "이혁수", "최현도", "김영준", "원후선", "유창욱", "윤인수", "조규재", "한국현", "홍종우", "장현봉", "박상민", "김광신", "홍경진", "김동희", "안시영", "윤재혁", "최길준", "이성찬", "한상민", "이재학", "임정우"];
const HIGH_VOLTAGE_ADMINS = ["홍승표", "박한결"];
const HIGH_VOLTAGE_WORKERS = ["장대희", "김민찬", "김경민", "최창원", "박많이", "정현철", "김승원", "박현창", "유상욱", "이길선", "이철희", "최인식", "홍은철", "원유진"];
const RELAY_TABLE_WORKERS = ["이철규"];
const FULL_SCOPE_ADMINS = [
  "김우진", "유병걸", "채수철", "유선길"
];

let activeWorkType = window.KDN_CONTEXT?.me?.parts?.[0] || "reinforcement";

// 저압과 중계표의 마커, 필터, 상태 선택을 같은 기준으로 표시합니다.
function usesReinforcementRules(type = activeWorkType) {
  return type === "reinforcement" || type === "low_construction";
}

function usesRegionAssignment(type = activeWorkType) {
  return type === "reinforcement";
}

function requiresMapBranch(type = activeWorkType) {
  return type === "low_construction";
}

function usesLowVoltageStatuses(type = activeWorkType) {
  return type === "low_voltage" || type === "relay_table";
}

const COMPLETION_STATUSES = ["모뎀설치", "작업불가", "재방문"];
const PARTIAL_STATUS_LABELS = new Map([
  ["모뎀설치", "모뎀설치"], ["작업불가", "작업불가"], ["재방문", "재방문"]
]);
const PARTIAL_STATUS_COLORS = new Map([
  ["모뎀설치", "green"], ["작업불가", "brown"], ["재방문", "teal"]
]);

const LOW_VOLTAGE_STATUS_OPTIONS = [
  { value: "MKAMI", color: "red", icon: "🔴" },
  { value: "사전협의", color: "blue", icon: "🔵" },
  { value: "기타", color: "yellow", icon: "🟡" },
  { value: "긴급", color: "black", icon: "⚫" },
  { value: "점검", color: "orange", icon: "🟠" },
  { value: "험로", color: "purple", icon: "🟣" },
  { value: "모뎀설치", color: "green", icon: "🟢" },
  { value: "작업불가", color: "brown", icon: "🟤" },
  { value: "재방문", color: "teal", icon: "●" }
];

const RELAY_TABLE_STATUS_OPTIONS = LOW_VOLTAGE_STATUS_OPTIONS.map(item => {
  if (item.value === "사전협의") return { ...item, value: "PPA" };
  return item.value === "기타" ? { value: "기타", color: "gray", icon: "⚪" } : item;
});

const HIGH_VOLTAGE_STATUS_OPTIONS = [
  { value: "점검", color: "orange", icon: "🟠" },
  { value: "험로", color: "purple", icon: "🟣" },
  { value: "긴급", color: "black", icon: "⚫" },
  { value: "초긴급", color: "red", icon: "🔴" },
  { value: "모뎀설치", color: "green", icon: "🟢" },
  { value: "작업불가", color: "brown", icon: "🟤" },
  { value: "재방문", color: "teal", icon: "●" }
];

function getWorkStatusOptions() {
  if (activeWorkType === "high_voltage") return HIGH_VOLTAGE_STATUS_OPTIONS;
  if (activeWorkType === "low_voltage") return LOW_VOLTAGE_STATUS_OPTIONS;
  return activeWorkType === "relay_table" ? RELAY_TABLE_STATUS_OPTIONS : null;
}

function getWorkStatusColor(status) {
  // 이전 초긴급 기록은 원문을 유지하면서 긴급 필터/색상으로 함께 표시합니다.
  if (usesLowVoltageStatuses() && status === "초긴급") return "black";
  return getWorkStatusOptions()?.find(item => item.value === status)?.color || "";
}

function buildWorkStatusOptions(currentStatus) {
  const options = getWorkStatusOptions() || [];
  const legacy = currentStatus && !options.some(item => item.value === currentStatus)
    ? `<option value="${escapeHtml(currentStatus)}" style="color:${getStatusTextColor(currentStatus)}" selected disabled>${escapeHtml(getStatusOptionLabel(currentStatus))} (기존 상태)</option>`
    : "";
  return `<option value="" ${!currentStatus ? "selected" : ""}>상태없음</option>` + legacy +
    options.map(item =>
      `<option value="${item.value}" style="color:${getStatusTextColor(item.value)}" ${currentStatus === item.value ? "selected" : ""}>${item.icon} ${item.value}</option>`
    ).join("");
}

function getWorkTypeLabel(type = activeWorkType) {
  return (WORK_TYPES[type] && WORK_TYPES[type].label) || "보강공사";
}

function getUserAssignedWorkType(userId = getCurrentUserId()) {
  const me=window.KDN_CONTEXT?.me;
  if (me && userId===me.name) return me.parts.includes(activeWorkType) ? activeWorkType : me.parts[0];
  if (FULL_SCOPE_ADMINS.includes(userId)) return activeWorkType;
  if (LOW_VOLTAGE_ADMINS.includes(userId) || LOW_VOLTAGE_WORKERS.includes(userId)) return "low_voltage";
  if (HIGH_VOLTAGE_ADMINS.includes(userId) || HIGH_VOLTAGE_WORKERS.includes(userId)) return "high_voltage";
  if (RELAY_TABLE_WORKERS.includes(userId)) return "relay_table";
  return "reinforcement";
}

function isWorkTypeAdmin(userId = getCurrentUserId(), type = activeWorkType) {
  const me=window.KDN_CONTEXT?.me;
  if (me && userId===me.name) return me.role==="admin" && me.parts.includes(type);
  if (FULL_SCOPE_ADMINS.includes(userId)) return true;
  if (type === "reinforcement") return REINFORCEMENT_ADMINS.includes(userId);
  if (type === "low_voltage") return LOW_VOLTAGE_ADMINS.includes(userId);
  if (type === "high_voltage") return HIGH_VOLTAGE_ADMINS.includes(userId);
  return false;
}

function canAccessWorkType(type, userId = getCurrentUserId()) {
  const me=window.KDN_CONTEXT?.me;
  if (me && userId===me.name) return !me.blocked && me.parts.includes(type);
  return !!userId && !isTemporarilyRestrictedUser(userId) && !!WORK_TYPES[type] &&
    (FULL_SCOPE_ADMINS.includes(userId) || getUserAssignedWorkType(userId) === type);
}

function getWorkersForActiveWorkType() {
  const roster=window.KDN_CONTEXT?.roster;
  if (roster) return roster.filter(r=>!r.blocked && r.parts.includes(activeWorkType)).map(r=>r.name);
  if (activeWorkType === "low_voltage") return LOW_VOLTAGE_WORKERS.slice();
  if (activeWorkType === "high_voltage") return HIGH_VOLTAGE_WORKERS.slice();
  if (activeWorkType === "relay_table") return RELAY_TABLE_WORKERS.slice();
  return [];
}

function resolveDataFile(file) {
  const prefix = (WORK_TYPES[activeWorkType] && WORK_TYPES[activeWorkType].prefix) || "";
  const name = String(file || "");
  if (!prefix || name.startsWith(prefix)) return name;
  return prefix + name;
}

const USER_PERMISSIONS = {
  "김우진": {
    "role": "admin",
    "regions": []
  },
  "이덕용": {
    "role": "admin",
    "regions": []
  },
  "채수철": {
    "role": "admin",
    "regions": []
  },
  "박한결": {
    "role": "admin",
    "regions": []
  },
  "허경민": {
    "role": "admin",
    "regions": []
  },
  "어인신": {
    "role": "admin",
    "regions": []
  },
  "홍창수": {
    "role": "admin",
    "regions": []
  },
  "이종우": {
    "role": "worker",
    "regions": [
      "1권역"
    ]
  },
  "이창기": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "민철기": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
   "배성호": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
   "이명희": {
    "role": "worker",
    "regions": [
      "4권역"
    ]
  },
   "이종현": {
    "role": "worker",
    "regions": [
      "4권역"
    ]
  },
   "최윤재": {
    "role": "worker",
    "regions": [
      "1권역"
    ]
  },
   "이철규": {
    "role": "worker",
    "regions": [
      "1권역"
    ]
  },
   "송종민": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
   "정재경": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
  "권인": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "김원식": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "임정열": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "양낙연": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "김창헌": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "박효철": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "최호균": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "최환묵": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
   "이승종": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "오원식": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "주성진": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
   "임진기": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "이충현": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "황영돈": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
   "송민우": {
    "role": "worker",
    "regions": [
      "4권역"
    ]
  },
    "권택": {
    "role": "worker",
    "regions": [
      "4권역"
    ]
  },
    "박영순": {
    "role": "worker",
    "regions": [
      "4권역"
    ]
  },
    "박홍진": {
    "role": "worker",
    "regions": [
      "4권역"
    ]
  },
    "선경영": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
    "안정일": {
    "role": "worker",
    "regions": [
      "4권역"
    ]
  },
    "이동일": {
    "role": "worker",
    "regions": [
      "4권역"
    ]
  },
    "마경태": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
    "김준석": {
    "role": "worker",
    "regions": [
      "1권역"
    ]
  },
    "김정권": {
    "role": "worker",
    "regions": [
      "1권역"
    ]
  },
    "김태득": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
    "박성재": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
    "이은엽": {
    "role": "worker",
    "regions": [
      "1권역"
    ]
  },
    "이정훈": {
    "role": "worker",
    "regions": [
      "1권역"
    ]
  },
    "김남호": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  },
    "김종호": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
    "안경진": {
    "role": "worker",
    "regions": [
      "3권역"
    ]
  },
  "김진우": {
    "role": "worker",
    "regions": [
      "5권역"
    ]
  }
};
let currentPermission = { role: "worker", regions: [] };

function getLoginUserId(email) {
  return String(email || "")
    .trim()
    .replace("@kdn.local", "")
    .replace(/\s+/g, "")
    .normalize("NFC");
}

function getCurrentUserId() {
  return currentUser ? getLoginUserId(currentUser.email || "") : "";
}

function getUserPermission(email) {
  const me=window.KDN_CONTEXT?.me;
  if (me && getLoginUserId(email)===me.name) return {role:me.role,regions:me.regions};
  const userId = getLoginUserId(email);
  if (FULL_SCOPE_ADMINS.includes(userId)) {
    return { role: "admin", regions: [] };
  }
  if (REINFORCEMENT_ADMINS.includes(userId) || LOW_VOLTAGE_ADMINS.includes(userId) || HIGH_VOLTAGE_ADMINS.includes(userId)) {
    return { role: "admin", regions: [] };
  }
  if (LOW_VOLTAGE_WORKERS.includes(userId) || HIGH_VOLTAGE_WORKERS.includes(userId) || RELAY_TABLE_WORKERS.includes(userId)) {
    return { role: "worker", regions: [] };
  }
  const matchedKey = Object.keys(USER_PERMISSIONS).find(key => String(key).replace(/\s+/g, "").normalize("NFC") === userId);
  return matchedKey ? USER_PERMISSIONS[matchedKey] : { role: "worker", regions: [] };
}

function isAdminUser() {
  return currentPermission && currentPermission.role === "admin" && isWorkTypeAdmin();
}

function getAllowedRegionNames() {
  if (!usesRegionAssignment()) return [];
  if (isAdminUser()) return Object.keys(REGION_BRANCHES);
  return Array.isArray(currentPermission.regions) ? currentPermission.regions : [];
}

function getAllowedBranchSet() {
  // 저압/고압은 권역 제한 없이 해당 작업 지도 전체를 사용합니다.
  if (!usesRegionAssignment()) return null;
  if (isAdminUser()) return null;
  const branches = new Set();
  getAllowedRegionNames().forEach(region => {
    (REGION_BRANCHES[region] || []).forEach(branch => branches.add(branch));
  });
  return branches;
}

function isAssignmentRestricted() {
  return activeWorkType === "low_voltage" && !isAdminUser();
}

function canAccessRow(row) {
  if (!row) return false;
  if (!isAssignmentRestricted()) return true;
  const userId = getCurrentUserId();
  if (!userId) return false;
  const assignee = getLoginUserId(row.workAssignment);
  return !assignee || assignee === userId;
}

function getVisibleRowEntries(group) {
  // 원본 배열의 인덱스를 보존해야 기존 계기별 Firebase 상태와 연결됩니다.
  return (group?.rows || []).flatMap((row, index) => canAccessRow(row) ? [{ row, index }] : []);
}

function canAccessGroup(group) {
  if (!group || !canAccessWorkType(activeWorkType)) return false;
  const groupType = group.workType || "reinforcement";
  if (groupType !== activeWorkType) return false;
  if (activeWorkType === "low_voltage") return (group.rows || []).some(canAccessRow);
  if (!usesRegionAssignment()) return true;
  if (isAdminUser()) return true;
  const allowedBranches = getAllowedBranchSet();
  return !!(allowedBranches && getGroupBranches(group).some(branch => allowedBranches.has(branch)));
}

function applyPermissionDefaults() {
  if (!usesRegionAssignment()) return;
  if (isAdminUser()) return;

  const allowedRegions = getAllowedRegionNames();
  document.querySelectorAll('input[name="regionFilterCheck"]').forEach(el => {
    el.checked = allowedRegions.includes(el.value);
    if (el.value === "all") el.checked = false;
    el.disabled = !allowedRegions.includes(el.value);
  });

  document.querySelectorAll('input[name="branchFilterCheck"]').forEach(el => {
    if (el.value === "all") {
      el.checked = false;
      el.disabled = true;
      return;
    }
    const allowedBranches = getAllowedBranchSet();
    el.disabled = !(allowedBranches && allowedBranches.has(el.value));
    if (el.disabled) el.checked = false;
  });

  if (regionDropdown) setDropdownLabel(regionDropdown, getSelectedValues("regionFilterCheck"), "권역");
  if (branchDropdown) setDropdownLabel(branchDropdown, getSelectedValues("branchFilterCheck"), "지사");
}

let currentGroupNo = null;
let currentInfoOpenIndex = null;
let infoPanel = null;
let partialStatusPopup = null;

let searchInput = null;
let searchButton = null;
let resetButton = null;
let branchDropdown = null;
let regionDropdown = null;
let statusDropdown = null;
let markerCountEl = null;
let statusSummaryEl = null;
let currentLocationButton = null;

let groupMap = new Map();
let rowGroupMap = new Map();
let markerMap = new Map();
let statusOverrides = loadOverrides();
// 기존 실시간 스냅샷의 변경자/서버 시간을 재사용합니다. 별도 Firestore 조회는 하지 않습니다.
let statusChangeDetails = {};
let statusChangeDetailsReady = false;
let markerMemos = loadMarkerMemos();
let appliedSearchQuery = "";
let currentLocationMarker = null;
let selectedMarkerGroupNo = null;
let latestUpdatedGroupNo = null;
let latestUpdatedById = "";
let latestUpdateOverlay = null;
let latestUpdatesByUser = new Map();
let adminWorkerLocationRegion = null;
let adminWorkerLocationOverlays = [];
let adminWorkerLocationButtonsBox = null;
let firebaseConnected = false;
let adminDashboardPanel = null;

function loadOverrides() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch (e) {
    return {};
  }
}
function saveOverrides() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(statusOverrides));
}

function loadMarkerMemos() {
  try {
    const value = JSON.parse(localStorage.getItem(MEMO_STORAGE_KEY) || "{}");
    return value && typeof value === "object" ? value : {};
  } catch (e) {
    return {};
  }
}

function saveMarkerMemos() {
  localStorage.setItem(MEMO_STORAGE_KEY, JSON.stringify(markerMemos || {}));
}

function isFirebaseConfigured() {
  return firebaseConfig.apiKey && !String(firebaseConfig.apiKey).startsWith("YOUR_");
}

function getMarkerMemoDocKey(groupNo) { return markerMemoKey(activeWorkType, groupNo); }

function normalizeAddressGroupKey(address, roadAddress = "") {
  // 번지까지를 주소 묶음 기준으로 사용하고, 뒤의 동·호수·상호명은 제외합니다.
  const candidates = [address, roadAddress];
  let fallback = "";

  for (const raw of candidates) {
    let text = String(raw || "").normalize("NFKC").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (!fallback) fallback = text;
    text = text.replace(/^\s*(?:\[\d{5}\]|\(\d{5}\)|\d{5})\s*/, "");

    const match = text.match(/(?:^|\s)(?:산\s*)?\d+(?:-\d*)?(?:번지)?(?=$|\s)/);
    if (match) {
      let base = text.slice(0, (match.index || 0) + match[0].length).trim();
      base = base.replace(/번지$/, "");
      base = base.replace(/-$/, "");
      return base.replace(/\s+/g, "");
    }
  }

  return fallback.replace(/\s+/g, "");
}

function getBaseAddressLabel(address, roadAddress = "") {
  let fallback = "";
  for (const raw of [address, roadAddress]) {
    let text = String(raw || "").normalize("NFKC").replace(/\s+/g, " ").trim();
    if (!text) continue;
    text = text.replace(/^\s*(?:\[\d{5}\]|\(\d{5}\)|\d{5})\s*/, "");
    if (!fallback) fallback = text;
    const match = text.match(/(?:^|\s)(?:산\s*)?\d+(?:-\d*)?(?:번지)?(?=$|\s)/);
    if (match) {
      return text.slice(0, (match.index || 0) + match[0].length)
        .trim().replace(/번지$/, "").replace(/-$/, "");
    }
  }
  return fallback;
}

function getRepresentativeAddress(group) {
  const addresses = new Map();
  getVisibleRowEntries(group).forEach(({ row, index }) => {
    if (!normalizeComparableStatus(getRowStatus(group.n, index, row))) return;
    const label = getBaseAddressLabel(row.f, row.r);
    if (!label) return;
    const key = row.addressGroupKey || normalizeAddressGroupKey(row.f, row.r);
    const item = addresses.get(key) || { label, count: 0 };
    item.count += 1;
    addresses.set(key, item);
  });
  // 같은 수량이면 엑셀에서 먼저 나온 주소를 사용합니다.
  let representative = null;
  addresses.forEach(item => {
    if (!representative || item.count > representative.count) representative = item;
  });
  return representative?.label || "주소 정보 없음";
}

function getCommonInfoValue(rows, field, address = false) {
  const values = rows.map(row => address ? getBaseAddressLabel(row[field]) : String(row[field] ?? "").trim());
  return [...new Set(values.filter(Boolean))].join(" / ");
}

function getReinforcementPoleInfo(rows, legacyGroupNo) {
  const number = v => {
    const s = String(v ?? "").trim();
    return /^[–—-]$/.test(s) ? "" : s;
  };
  const actualPole = v => {
    const s = number(v);
    // Older converters used the pole number itself as statusGroupNo when available.
    return /^(?:COORD|METER|CONTRACT|ROW):/i.test(s) ? "" : s;
  };
  const unique = values => [...new Set(values.filter(Boolean))].join(" / ");
  return {
    inflowNo: unique(rows.map(row => row.inflowNo == null ? actualPole(row.statusGroupNo) : number(row.inflowNo))) ||
      (rows.every(row => row.inflowNo == null) ? actualPole(legacyGroupNo) : ""),
    transformerNo: unique(rows.map(row => number(row.poleTransformerNo ?? row.n2)))
  };
}

function showsContractNumbers() {
  return activeWorkType === "low_voltage" || activeWorkType === "high_voltage";
}

function getGroupBranches(group) {
  if (isAssignmentRestricted()) {
    return [...new Set(getVisibleRowEntries(group)
      .map(({ row }) => String(row.branch || group.branch || "").trim()).filter(Boolean))];
  }
  const values = Array.isArray(group?.branches) ? group.branches : [group?.branch];
  return [...new Set(values.map(value => String(value || "").trim()).filter(Boolean))];
}

function getStableRowKey(groupNo, idx, row = {}) { return stableRowKey(activeWorkType, groupNo, idx, row); }

function isStableOverrideKey(key) {
  return String(key || "").startsWith("v2|");
}

function ensureAuthPanel() {
  if (authPanel) return authPanel;

  authPanel = document.createElement("div");
  authPanel.id = "kdnAuthPanel";
  authPanel.style.position = "fixed";
  authPanel.style.left = "0";
  authPanel.style.right = "0";
  authPanel.style.top = "0";
  authPanel.style.bottom = "0";
  authPanel.style.zIndex = "10000";
  authPanel.style.background = "rgba(17,24,39,0.72)";
  authPanel.style.display = "none";
  authPanel.style.alignItems = "center";
  authPanel.style.justifyContent = "center";
  authPanel.style.padding = "18px";
  authPanel.style.boxSizing = "border-box";
  document.body.appendChild(authPanel);
  return authPanel;
}

function renderAuthPanel(message = "") {
  const panel = ensureAuthPanel();
  const configured = isFirebaseConfigured();

  panel.innerHTML = `
    <div style="width:min(420px,100%);background:#fff;border-radius:18px;padding:20px;box-shadow:0 18px 48px rgba(0,0,0,0.25);font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;">
      <div style="font-size:20px;font-weight:800;margin-bottom:6px;">KDN MAP 로그인</div>
      <div style="font-size:13px;color:#4b5563;line-height:1.5;margin-bottom:14px;">
        작업자별 상태 변경을 실시간으로 공유하려면 Firebase 로그인이 필요합니다.
      </div>
      ${!configured ? `
        <div style="font-size:13px;line-height:1.55;background:#fff7ed;border:1px solid #fed7aa;color:#9a3412;border-radius:12px;padding:10px;margin-bottom:12px;">
          app.js 상단의 <strong>firebaseConfig</strong> 값을 실제 Firebase 웹 앱 구성값으로 먼저 교체하세요.
        </div>
      ` : ``}
      <input id="kdnAuthEmail" type="text" placeholder="아이디 (예: kdn01)" autocomplete="username"
        style="width:100%;height:42px;border:1px solid #d1d5db;border-radius:10px;padding:0 12px;box-sizing:border-box;margin-bottom:8px;font-size:14px;">
      <input id="kdnAuthPassword" type="password" placeholder="비밀번호" autocomplete="current-password"
        style="width:100%;height:42px;border:1px solid #d1d5db;border-radius:10px;padding:0 12px;box-sizing:border-box;margin-bottom:10px;font-size:14px;">
      ${message ? `<div style="font-size:12px;color:#dc2626;margin-bottom:10px;">${escapeHtml(message)}</div>` : ``}
      <button id="kdnAuthLoginBtn" type="button" ${configured ? "" : "disabled"}
        style="width:100%;height:42px;border:none;border-radius:10px;background:${configured ? "#111827" : "#9ca3af"};color:#fff;font-size:14px;font-weight:700;cursor:${configured ? "pointer" : "not-allowed"};">
        로그인
      </button>
    </div>
  `;

  const loginBtn = panel.querySelector("#kdnAuthLoginBtn");
  if (loginBtn && configured) {
    loginBtn.onclick = async () => {
      const loginId = panel.querySelector("#kdnAuthEmail").value.trim();
      if (isTemporarilyRestrictedUser(loginId)) {
        renderAuthPanel(RESTRICTED_ACCOUNT_MESSAGE);
        return;
      }
      const email = loginId.includes("@") ? loginId : `${loginId}@kdn.local`;
      const password = panel.querySelector("#kdnAuthPassword").value;
      try {
        await signInWithEmailAndPassword(auth, email, password);
      } catch (e) {
        renderAuthPanel("로그인 실패: 아이디/비밀번호를 확인하세요.");
      }
    };
  }

  panel.style.display = "flex";
}

function hideAuthPanel() {
  const panel = ensureAuthPanel();
  panel.style.display = "none";
}

// Exact document IDs come from the same stable keys used by status writes.
// This also finds existing records without an assignment-field migration.
function getLowVoltageWorkerDocumentIds() {
  const ids = new Set();
  groups.forEach(group => {
    if (!canAccessGroup(group)) return;
    getVisibleRowEntries(group).forEach(({ row, index }) => {
      ids.add(safeDocId(getStableRowKey(group.n, index, row)));
    });
    // A memo belongs to the marker, including markers shared by multiple workers.
    ids.add(safeDocId(getMarkerMemoDocKey(group.n)));
  });
  return [...ids].sort();
}

function getStatusOverrideRefsForCurrentUser() {
  if (!currentUser || !canAccessWorkType(activeWorkType)) return [];
  const baseRef = collection(db, "statusOverrides");

  if (isAssignmentRestricted()) {
    const ids = getLowVoltageWorkerDocumentIds();
    const refs = [];
    // Firestore supports at most 30 disjunctions. Never fall back to all low-voltage records.
    for (let i = 0; i < ids.length; i += 30) {
      refs.push(query(baseRef, where(documentId(), "in", ids.slice(i, i + 30))));
    }
    return refs;
  }

  if (activeWorkType === "reinforcement") {
    if (isAdminUser()) {
      // Existing reinforcement rows have no workType field; their stable IDs start with v2|.
      // Query those IDs and marker memos separately, retaining historic/off-map v2 records.
      return ["v2|", "markerMemo|reinforcement|"].map(prefix => {
        const start = safeDocId(prefix);
        return query(baseRef, where(documentId(), ">=", start),
          where(documentId(), "<", start + "\uf8ff"));
      });
    }
    const allowedBranches = Array.from(getAllowedBranchSet() || []);
    const refs = [];
    for (let i = 0; i < allowedBranches.length; i += 10) {
      refs.push(query(baseRef, where("branch", "in", allowedBranches.slice(i, i + 10))));
    }
    return refs;
  }

  return [query(baseRef, where("workType", "==", activeWorkType))];
}

function updateFirebaseSyncState(status) {
  firebaseConnected = status === "연결됨" && navigator.onLine !== false;
  renderAdminDashboardContent();
}
window.addEventListener("offline", () => updateFirebaseSyncState("연결안됨"));

function formatDateTime(date) {
  if (!date) return "-";
  try {
    return date.toLocaleString("ko-KR", { hour12: false });
  } catch (e) {
    return String(date);
  }
}

function applyOverrideSnapshotToState(snapshot, next, latestRef, latestByUser, nextMemos = null, nextChanges = null) {
  snapshot.forEach(d => {
    const data = d.data() || {};
    const docWorkType = String(data.workType || "reinforcement");
    if (docWorkType !== activeWorkType) return;

    if (data.kind === "markerMemo" || String(data.key || "").startsWith("markerMemo|")) {
      if (nextMemos && typeof data.key === "string") {
        const updatedAtMs = data.updatedAt && typeof data.updatedAt.toMillis === "function"
          ? data.updatedAt.toMillis()
          : 0;
        nextMemos[data.key] = {
          text: String(data.memo ?? data.text ?? ""),
          groupNo: String(data.groupNo || ""),
          updatedAtMs,
          updatedByEmail: String(data.updatedByEmail || ""),
          updatedByUid: String(data.updatedByUid || "")
        };
      }
      return;
    }

    if (typeof data.key === "string") {
      next[data.key] = normalizeStatus(data.status || "");

      const updatedByEmail = String(data.updatedByEmail || "");
      const userId = getDisplayUserId(updatedByEmail);
      const updatedAtMs = data.updatedAt && typeof data.updatedAt.toMillis === "function"
        ? data.updatedAt.toMillis()
        : 0;

      if (nextChanges) {
        const pending = !!d.metadata?.hasPendingWrites;
        const stamp = pending && !data.updatedAt && data.partialAt !== undefined
          ? d.data({ serverTimestamps: "estimate" }) : data;
        // Existing bulk writes merge and replace updatedAt; old partial metadata then stops applying.
        const partial = !!stamp.updatedAt && !!stamp.partialAt?.isEqual?.(stamp.updatedAt);
        nextChanges[data.key] = {
          status: next[data.key],
          updatedByEmail,
          updatedAtMs,
          pending,
          partial,
          meterNo: String(data.meterNo ?? ""),
          contractNo: String(data.contractNo ?? ""),
          address: String(data.address ?? ""),
          groupNo: String(data.groupNo ?? "")
        };
      }

      if (!latestRef.value || updatedAtMs > latestRef.value.updatedAtMs) {
        latestRef.value = {
          key: data.key,
          groupNo: String(data.groupNo || ""),
          updatedByEmail,
          updatedAtMs
        };
      }

      if (userId) {
        const prev = latestByUser.get(userId);
        if (!prev || updatedAtMs > prev.updatedAtMs) {
          latestByUser.set(userId, {
            key: data.key,
            groupNo: String(data.groupNo || ""),
            userId,
            branch: String(data.branch || ""),
            address: String(data.address || ""),
            updatedAtMs
          });
        }
      }
    }
  });
}

function applySyncedOverrideState(next, latest, latestByUser = new Map(), nextMemos = null, nextChanges = {}, connected = false) {
  statusOverrides = next;
  statusChangeDetails = nextChanges;
  statusChangeDetailsReady = true;
  latestUpdatesByUser = latestByUser;
  if (nextMemos) {
    markerMemos = nextMemos;
    if (connected) syncClearedMarkerMemoPopup(nextMemos);
  }
  updateFirebaseSyncState(connected ? "연결됨" : "연결안됨");

  if (latest && latest.groupNo) {
    latestUpdatedGroupNo = latest.groupNo;
    latestUpdatedById = getDisplayUserId(latest.updatedByEmail);
  } else {
    latestUpdatedGroupNo = null;
    latestUpdatedById = "";
  }

  saveOverrides();
  saveMarkerMemos();
  refresh();

  if (currentGroupNo) {
    const group = groupMap.get(currentGroupNo);
    if (group) renderInfo(group);
  }
}

let overrideSyncGeneration = 0;

function stopOverrideSync() {
  closePartialStatusPopup();
  firebaseConnected = false;
  overrideSyncGeneration += 1;
  if (unsubscribeOverrides) unsubscribeOverrides();
  unsubscribeOverrides = null;
}

async function startOverrideSync() {
  stopOverrideSync();
  const generation = overrideSyncGeneration;
  const uid = currentUser?.uid;
  const type = activeWorkType;
  const dataset = loadedTiles;
  const isCurrent = () => !!uid && currentUser?.uid === uid &&
    activeWorkType === type && loadedTiles === dataset && overrideSyncGeneration === generation;
  let closed = false;
  let flushTimer = null;
  const unsubscribers = [];
  const cleanup = () => {
    closed = true;
    if (flushTimer !== null) clearTimeout(flushTimer);
    unsubscribers.forEach(fn => fn());
  };
  unsubscribeOverrides = cleanup;
  statusOverrides = {};
  statusChangeDetails = {};
  statusChangeDetailsReady = false;
  markerMemos = {};
  latestUpdatesByUser = new Map();
  latestUpdatedGroupNo = null;
  latestUpdatedById = "";
  saveOverrides();
  saveMarkerMemos();
  updateFirebaseSyncState("연결 중", 0);

  const fail = (error) => {
    if (closed || !isCurrent()) return;
    cleanup();
    updateFirebaseSyncState("오류", 0);
    console.error("Firebase scoped synchronization failed", error);
    alert("작업내역 동기화 실패: JSON 파일, Firebase 조회 권한과 네트워크를 확인한 뒤 새로고침하세요.\n" + (error?.message || ""));
  };

  try {
    // Assignment scope must be built from ALL JSON tiles, not just the visible map.
    if (isAssignmentRestricted()) await loadAllTiles();
    if (closed || !isCurrent()) return;
    const refs = getStatusOverrideRefsForCurrentUser();
    if (!refs.length) {
      statusChangeDetailsReady = true;
      updateFirebaseSyncState("조회 대상 없음", 0);
      refresh();
      return;
    }

    const snapshotsByIndex = new Map();
    const flush = () => {
      flushTimer = null;
      if (closed || !isCurrent() || snapshotsByIndex.size !== refs.length) return;
      const next = {}, nextMemos = {}, nextChanges = {};
      const latestRef = { value: null };
      const latestByUser = new Map();
      snapshotsByIndex.forEach(snap => {
        applyOverrideSnapshotToState(snap, next, latestRef, latestByUser, nextMemos, nextChanges);
      });
      const connected = [...snapshotsByIndex.values()]
        .every(snap => !snap.metadata.fromCache);
      applySyncedOverrideState(next, latestRef.value, latestByUser, nextMemos, nextChanges, connected);
    };

    refs.forEach((ref, idx) => {
      if (closed || !isCurrent()) return;
      const unsubscribe = onSnapshot(ref, { includeMetadataChanges: true }, (snapshot) => {
        if (closed || !isCurrent()) return;
        snapshotsByIndex.set(idx, snapshot);
        // Wait for every scoped snapshot before updating the connection badge.
        if (flushTimer === null) flushTimer = setTimeout(flush, 40);
      }, fail);
      if (closed) unsubscribe();
      else unsubscribers.push(unsubscribe);
    });
  } catch (error) {
    fail(error);
  }
}

async function saveRemoteOverride(groupNo, idx, row, value) {
  if (!currentUser) {
    renderAuthPanel("로그인 후 상태를 변경할 수 있습니다.");
    throw new Error("not-authenticated");
  }

  const group = groupMap.get(groupNo);
  if (!canAccessGroup(group) || !Number.isInteger(idx) || group.rows?.[idx] !== row || !canAccessRow(row)) {
    throw new Error("not-authorized");
  }

  const key = getStableRowKey(groupNo, idx, row);
  const status = normalizeStatus(value);
  latestUpdatedGroupNo = String(groupNo);
  latestUpdatedById = getDisplayUserId(currentUser.email || "");

  if (latestUpdatedById) {
    latestUpdatesByUser.set(latestUpdatedById, {
      key,
      groupNo: String(groupNo),
      userId: latestUpdatedById,
      branch: String((row && row.branch) || (group && group.branch) || ""),
      address: String((row && (row.f || row.r)) || ""),
      updatedAtMs: Date.now()
    });
    renderAdminDashboardContent();
  }
  await setDoc(doc(db, "statusOverrides", safeDocId(key)), {
    key,
    groupNo: String(row?.statusGroupNo ?? groupNo),
    branch: String((row && row.branch) || (group && group.branch) || ""),
    rowIndex: Number(row?.statusRowIndex ?? idx),
    meterNo: String((row && row.m) || ""),
    contractNo: String((row && row.c) || ""),
    address: String((row && row.f) || ""),
    status,
    ...(activeWorkType === "reinforcement" ? {} : { workType: activeWorkType }),
    updatedAt: serverTimestamp(),
    updatedByUid: currentUser.uid,
    updatedByEmail: currentUser.email || ""
  }, { merge: true });

  await addDoc(collection(db, "statusLogs"), {
    key,
    groupNo: String(row?.statusGroupNo ?? groupNo),
    branch: String((row && row.branch) || (group && group.branch) || ""),
    rowIndex: Number(row?.statusRowIndex ?? idx),
    meterNo: String((row && row.m) || ""),
    contractNo: String((row && row.c) || ""),
    address: String((row && row.f) || ""),
    status,
    ...(activeWorkType === "reinforcement" ? {} : { workType: activeWorkType }),
    updatedAt: serverTimestamp(),
    updatedByUid: currentUser.uid,
    updatedByEmail: currentUser.email || ""
  });
}

async function saveRemoteMarkerMemo(group, text) {
  if (!currentUser) {
    renderAuthPanel("로그인 후 메모를 저장할 수 있습니다.");
    throw new Error("not-authenticated");
  }
  if (!canAccessGroup(group)) {
    throw new Error("not-authorized");
  }

  const memoKey = getMarkerMemoDocKey(group.n);
  const branches = getGroupBranches(group);
  const allowedBranches = getAllowedBranchSet();
  const branch = allowedBranches
    ? (branches.find(value => allowedBranches.has(value)) || branches[0] || "")
    : (branches[0] || group.branch || "");
  await setDoc(doc(db, "statusOverrides", safeDocId(memoKey)), {
    key: memoKey,
    kind: "markerMemo",
    workType: activeWorkType,
    groupNo: String(group.n),
    branch: String(branch),
    branches,
    memo: String(text || ""),
    updatedAt: serverTimestamp(),
    updatedByUid: currentUser.uid,
    updatedByEmail: currentUser.email || ""
  }, { merge: true });
}

function initAuthSync() {
  if (!isFirebaseConfigured()) {
    renderAuthPanel("Firebase 설정값을 확인하세요.");
    return;
  }

  let restrictionRedirectPending = false;
  onAuthStateChanged(auth, (user) => {
    if (user && window.KDN_CONTEXT && (user.uid!==window.KDN_CONTEXT.uid || getLoginUserId(user.email)!==window.KDN_CONTEXT.me.name)) { window.location.replace("index.html"); return; }
    if (user) restrictionRedirectPending = isTemporarilyRestrictedUser(user.email || "");
    currentUser = restrictionRedirectPending ? null : user;

    if (!currentUser) {
      if (restrictionRedirectPending) firebaseReady = false;
      statusChangeDetails = {};
      statusChangeDetailsReady = false;
      stopInactivityLogout();
      stopOverrideSync();
      removeAdminDashboardButton();
      removeAdminWorkerLocationButtons();
      clearAdminWorkerLocationLabels();
      closeAdminDashboard();
      // 로그인 전용 페이지로 이동합니다. 기존 지도/필터/마커 로직은 변경하지 않습니다.
      const next = encodeURIComponent("index.html");
      const loginUrl = `login.html?next=${next}${restrictionRedirectPending ? "&restricted=1" : ""}`;
      if (user && restrictionRedirectPending) {
        // 저장된 로그인 정보로 index.html에 바로 들어온 경우도 제한합니다.
        signOut(auth).catch(() => {}).finally(() => window.location.replace(loginUrl));
      } else {
        window.location.replace(loginUrl);
      }
      return;
    }

    currentPermission = getUserPermission(user.email || "");
    const desiredWorkType = getUserAssignedWorkType(getCurrentUserId());
    const workTypeChangedAfterLogin = activeWorkType !== desiredWorkType;
    activeWorkType = desiredWorkType;
    workerViewport.select(getWorkerViewportKey());
    hideAuthPanel();
    firebaseReady = true;
    startInactivityLogout();

    // index.html은 로그인 상태를 알기 전에 보강공사 JSON을 먼저 읽을 수 있습니다.
    // 저압/고압 계정은 로그인 확인 직후 자신의 작업 JSON을 반드시 다시 읽습니다.
    if (workTypeChangedAfterLogin) {
      reloadActiveWorkTypeData();
      return;
    }

    startOverrideSync();
    ensureUI();
    updateWorkTypeUIVisibility();
    applyPermissionDefaults();
    renderLoginStatus();
    renderAdminDashboardButton();
    renderAdminWorkerLocationButtons();
    refresh();
  });
}

function renderLoginStatus() {
  const old = document.getElementById("kdnLoginStatus");
  if (old) old.remove();
  if (!currentUser) return;

  const box = document.createElement("div");
  box.id = "kdnLoginStatus";
  box.style.position = "fixed";
  box.style.right = "10px";
  box.style.bottom = "10px";
  box.style.zIndex = "12";
  box.style.background = "rgba(255,255,255,0.96)";
  box.style.border = "1px solid #e5e7eb";
  box.style.borderRadius = "999px";
  box.style.padding = "6px 8px 6px 10px";
  box.style.boxShadow = "0 4px 14px rgba(0,0,0,0.12)";
  box.style.fontSize = "11px";
  box.style.display = "flex";
  box.style.alignItems = "center";
  box.style.gap = "6px";
  box.innerHTML = `
    <span style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
      ${escapeHtml(getCurrentUserId() || "로그인됨")}
      ${getCurrentUserId() === "김우진"
        ? " · 개발자"
        : getCurrentUserId() === "유병걸"
          ? " · 총괄"
          : (" · " + escapeHtml(getWorkTypeLabel()) + (isAdminUser() ? " · 관리자" : (usesRegionAssignment() ? " · " + escapeHtml(getAllowedRegionNames().join(", ") || "권한없음") : "")))}
    </span>
    <button id="kdnLogoutBtn" type="button" style="border:none;background:#111827;color:#fff;border-radius:999px;padding:4px 7px;font-size:11px;cursor:pointer;">로그아웃</button>
  `;
  document.body.appendChild(box);
  if (isAdminUser()) { const back=document.createElement("button");back.type="button";back.textContent="업무 메뉴로";back.style.cssText="border:0;border-radius:20px;padding:5px 9px;background:#fee500;font-weight:750;cursor:pointer";back.onclick=()=>location.assign("index.html");box.querySelector("#kdnLogoutBtn").before(back); }
  box.querySelector("#kdnLogoutBtn").onclick = () => { stopInactivityLogout(); signOut(auth); };
}


function removeAdminDashboardButton() {
  const old = document.getElementById("kdnAdminDashboardBtn");
  if (old) old.remove();
}

function renderAdminDashboardButton() {
  removeAdminDashboardButton();
  if (!isAdminUser()) return;

  const btn = document.createElement("button");
  btn.id = "kdnAdminDashboardBtn";
  btn.type = "button";
  btn.textContent = "관리자 메뉴";
  btn.style.position = "fixed";
  btn.style.right = "10px";
  btn.style.bottom = "52px";
  btn.style.zIndex = "13";
  btn.style.border = "none";
  btn.style.borderRadius = "999px";
  btn.style.background = "#fee500";
  btn.style.color = "#111827";
  btn.style.fontSize = "12px";
  btn.style.fontWeight = "900";
  btn.style.padding = "8px 12px";
  btn.style.boxShadow = "0 6px 18px rgba(0,0,0,0.18)";
  btn.style.cursor = "pointer";
  btn.onclick = openAdminDashboard;
  document.body.appendChild(btn);
  renderAdminWorkerLocationButtons();
}

function openAdminDashboard() {
  if (!isAdminUser()) return;

  if (!adminDashboardPanel) {
    adminDashboardPanel = document.createElement("div");
    adminDashboardPanel.id = "kdnAdminDashboard";
    adminDashboardPanel.style.position = "fixed";
    adminDashboardPanel.style.left = "0";
    adminDashboardPanel.style.right = "0";
    adminDashboardPanel.style.top = "0";
    adminDashboardPanel.style.bottom = "0";
    adminDashboardPanel.style.zIndex = "20000";
    adminDashboardPanel.style.background = "rgba(17,24,39,0.52)";
    adminDashboardPanel.style.display = "none";
    adminDashboardPanel.style.alignItems = "center";
    adminDashboardPanel.style.justifyContent = "center";
    adminDashboardPanel.style.padding = "16px";
    adminDashboardPanel.style.boxSizing = "border-box";
    document.body.appendChild(adminDashboardPanel);
  }

  adminDashboardPanel.style.display = "flex";
  renderAdminDashboardContent();
}

function closeAdminDashboard() {
  if (adminDashboardPanel) {
    adminDashboardPanel.style.display = "none";
  }
}

function getWorkersByRegion() {
  const roster=window.KDN_CONTEXT?.roster;
  if (roster) return Object.fromEntries(Object.keys(REGION_BRANCHES).map(r=>[r,roster.filter(w=>!w.blocked && w.parts.includes(activeWorkType) && w.regions.includes(r)).map(w=>w.name)]));
  if (activeWorkType === "low_construction") return {};
  const result = {};
  Object.keys(REGION_BRANCHES).forEach(region => result[region] = []);

  Object.entries(USER_PERMISSIONS).forEach(([name, info]) => {
    if (!info || info.role !== "worker") return;
    (info.regions || []).forEach(region => {
      if (!result[region]) result[region] = [];
      result[region].push(name);
    });
  });

  Object.keys(result).forEach(region => result[region].sort((a, b) => a.localeCompare(b, "ko")));
  return result;
}

function getWorkerLastUpdate(userId) {
  return latestUpdatesByUser.get(userId) || null;
}

function findGroupForUpdate(update) {
  if (!update) return null;
  const currentGroupId = update.key && rowGroupMap.get(update.key);
  return (currentGroupId && groupMap.get(currentGroupId)) || groupMap.get(update.groupNo) || null;
}

async function moveToUserLastMarker(userId) {
  if (requiresMapBranch() && !hasActiveBranchFilter()) {
    alert("먼저 지사를 선택하세요.");
    return;
  }
  const update = getWorkerLastUpdate(userId);
  if (!update || !update.groupNo) {
    alert(`${userId} 작업자의 마지막 수정 위치가 아직 없습니다.`);
    return;
  }

  let group = findGroupForUpdate(update);
  if (!group) {
    await loadAllTiles();
    group = findGroupForUpdate(update);
  }

  if (!group) {
    alert(`${userId} 작업자의 마지막 수정 마커를 현재 데이터에서 찾지 못했습니다.`);
    return;
  }

  if (requiresMapBranch() && (!hasActiveBranchFilter() || !filterByRegionAndBranch([group]).length)) {
    alert("작업자의 마지막 작업 위치가 선택한 지사에 없습니다.");
    return;
  }
  closeAdminDashboard();
  selectedMarkerGroupNo = group.n;
  currentGroupNo = group.n;
  map.setCenter(new kakao.maps.LatLng(group.y, group.x));
  if (map.getLevel() > 4) map.setLevel(4);
  await refresh();
  refreshMarkerSelection();
  renderInfo(group);
}

function renderAdminDashboardContent() {
  if (!adminDashboardPanel || adminDashboardPanel.style.display === "none") return;
  if (!isAdminUser()) {
    closeAdminDashboard();
    return;
  }

  const connected = firebaseConnected && navigator.onLine !== false;
  const badge = connected ? "#15803d" : "#c0560b";
  adminDashboardPanel.innerHTML = `
    <section role="dialog" aria-modal="true" aria-labelledby="adminDashboardTitle" style="width:min(560px,100%);max-height:82vh;background:#fff;border-radius:22px;box-shadow:0 24px 70px #0004;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Malgun Gothic',sans-serif;">
      <header style="display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid #eef2f7;">
        <strong id="adminDashboardTitle" style="font-size:17px;color:#111827">관리자 대시보드</strong>
        <span id="dashboardConnection" role="status" style="margin-left:auto;white-space:nowrap;display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:750;color:${badge}">
          <i aria-hidden="true" style="width:8px;height:8px;border-radius:50%;background:${badge}"></i>Firebase ${connected ? "연결됨" : "연결안됨"}</span>
        <button type="button" id="closeAdminDashboard" aria-label="닫기" style="width:30px;height:30px;border:none;border-radius:50%;background:#f3f4f6;font-size:17px;cursor:pointer">×</button>
      </header>
      <div style="padding:14px 16px 16px;overflow-y:auto;max-height:calc(82vh - 65px);">
        <h3 style="font-size:15px;margin:0 0 9px;color:#111827;">작업자 위치</h3>${renderWorkerLocationTab()}
      </div>
    </section>`;
  adminDashboardPanel.querySelector("#closeAdminDashboard").onclick = closeAdminDashboard;
  adminDashboardPanel.querySelectorAll("[data-admin-worker-region]").forEach(btn => {
    btn.onclick = () => {
      adminWorkerLocationRegion = btn.getAttribute("data-admin-worker-region");
      renderAdminDashboardContent();
      updateAdminRegionButtonState();
    };
  });

  adminDashboardPanel.querySelectorAll("[data-worker-id]").forEach(btn => {
    btn.onclick = () => moveToUserLastMarker(btn.getAttribute("data-worker-id"));
  });
}


function renderWorkerLocationTab() {
  if (!usesRegionAssignment()) {
    const workers = getWorkersForActiveWorkType();
    const workerRows = workers.map(name => {
      const update = getWorkerLastUpdate(name);
      const hasLocation = !!(update && update.groupNo);
      const timeText = update && update.updatedAtMs ? formatDateTime(new Date(update.updatedAtMs)) : "기록 없음";
      const branchText = update && update.branch ? escapeHtml(update.branch) : "-";
      const addressText = update && update.address ? escapeHtml(update.address) : "-";
      return `
        <button type="button" data-worker-id="${escapeHtml(name)}"
          style="width:100%;text-align:left;border:1px solid ${hasLocation ? "#d1d5db" : "#e5e7eb"};background:${hasLocation ? "#fff" : "#f9fafb"};border-radius:12px;padding:10px 11px;margin-bottom:7px;cursor:${hasLocation ? "pointer" : "default"};">
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
            <strong style="font-size:13px;color:#111827;">${escapeHtml(name)}</strong>
            <span style="font-size:11px;color:${hasLocation ? "#16a34a" : "#9ca3af"};">${hasLocation ? "이동 가능" : "기록 없음"}</span>
          </div>
          <div style="font-size:11px;color:#6b7280;margin-top:5px;line-height:1.55;">
            <div><strong>지사:</strong> ${branchText}</div>
            <div><strong>계기 주소:</strong> ${addressText}</div>
            <div><strong>수정시간:</strong> ${escapeHtml(timeText)}</div>
          </div>
        </button>
      `;
    }).join("");

    return `
      <div style="font-size:12px;color:#6b7280;margin-bottom:10px;line-height:1.6;">
        ${escapeHtml(getWorkTypeLabel())} 작업자 이름을 누르면 해당 작업자가 마지막으로 수정한 마커 위치로 이동합니다.
      </div>
      <div style="font-size:14px;font-weight:900;color:#111827;margin:0 0 8px;">${escapeHtml(getWorkTypeLabel())} 작업자</div>
      ${workerRows || `<div style="font-size:12px;color:#9ca3af;padding:8px;">작업자 없음</div>`}
    `;
  }

  const workersByRegion = getWorkersByRegion();
  const selectedRegion = adminWorkerLocationRegion || "1권역";
  const workers = workersByRegion[selectedRegion] || [];

  const workerRows = workers.map(name => {
    const update = getWorkerLastUpdate(name);
    const hasLocation = !!(update && update.groupNo);
    const timeText = update && update.updatedAtMs ? formatDateTime(new Date(update.updatedAtMs)) : "기록 없음";
    const branchText = update && update.branch ? escapeHtml(update.branch) : "-";
    const addressText = update && update.address ? escapeHtml(update.address) : "-";
    return `
      <button type="button" data-worker-id="${escapeHtml(name)}"
        style="width:100%;text-align:left;border:1px solid ${hasLocation ? "#d1d5db" : "#e5e7eb"};background:${hasLocation ? "#fff" : "#f9fafb"};border-radius:12px;padding:10px 11px;margin-bottom:7px;cursor:${hasLocation ? "pointer" : "default"};">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
          <strong style="font-size:13px;color:#111827;">${escapeHtml(name)}</strong>
          <span style="font-size:11px;color:${hasLocation ? "#16a34a" : "#9ca3af"};">${hasLocation ? "이동 가능" : "기록 없음"}</span>
        </div>
        <div style="font-size:11px;color:#6b7280;margin-top:5px;line-height:1.55;">
          <div><strong>지사:</strong> ${branchText}</div>
          <div><strong>계기 주소:</strong> ${addressText}</div>
          <div><strong>수정시간:</strong> ${escapeHtml(timeText)}</div>
        </div>
      </button>
    `;
  }).join("");

  return `
    <div style="font-size:12px;color:#6b7280;margin-bottom:10px;line-height:1.6;">
      작업자 이름을 누르면 해당 작업자가 마지막으로 수정한 마커 위치로 이동합니다.<br>
      지도 화면 오른쪽 하단의 1~5권역 버튼을 누르면 권역별 작업자 위치 말풍선을 표시/해제할 수 있습니다.
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;">
      ${Object.keys(REGION_BRANCHES).map(region => `
        <button type="button" data-admin-worker-region="${escapeHtml(region)}"
          style="flex:1;min-width:58px;height:34px;border:none;border-radius:999px;font-size:12px;font-weight:900;cursor:pointer;background:${selectedRegion === region ? "#111827" : "#f3f4f6"};color:${selectedRegion === region ? "#fff" : "#111827"};">
          ${escapeHtml(region)}
        </button>
      `).join("")}
    </div>
    <div style="font-size:14px;font-weight:900;color:#111827;margin:0 0 8px;">${escapeHtml(selectedRegion)} 작업자</div>
    ${workerRows || `<div style="font-size:12px;color:#9ca3af;padding:8px;">작업자 없음</div>`}
  `;
}

async function copyText(text, label) {
  const value = String(text || "").trim();
  if (!value || value === "-") {
    alert(`${label} 값이 없습니다.`);
    return;
  }
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
    } else {
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    alert(`${label} 복사됨`);
  } catch (e) {
    alert(`${label} 복사 실패`);
  }
}
window.copyFieldValue = function(value, label) {
  copyText(value, label);
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
function debounce(fn, wait) {
  let t = null;
  return function () {
    clearTimeout(t);
    t = setTimeout(() => fn(), wait);
  };
}

function normalizeStatus(value) {
  const v = String(value || "").trim();
  const options = getWorkStatusOptions();
  if (options) {
    const compact = v.replace(/\s+/g, "").toUpperCase();
    // 저압의 기존 JSON/Firebase PPA 기록도 새 명칭으로 표시합니다.
    if (activeWorkType === "low_voltage" && compact === "PPA") return "사전협의";
    const known = options.find(item => item.value === compact);
    if (known) return known.value;
  }
  return v;
}
function getRowStatus(groupNo, idx, row) {
  const key = getStableRowKey(groupNo, idx, row);
  return normalizeStatus(statusOverrides[key] || row.k || "");
}

function getInfoRowEntries(group) {
  // 상세 목록과 보강공사 마커 숫자는 저장된 작업 상태까지 포함해 같은 기준으로 셉니다.
  return getVisibleRowEntries(group).filter(({ row, index }) =>
    normalizeComparableStatus(getRowStatus(group.n, index, row)));
}

function getRowStatusChange(groupNo, idx, row) {
  if (!statusChangeDetailsReady) return undefined;
  const key = getStableRowKey(groupNo, idx, row);
  const detail = statusChangeDetails[key];
  // 로컬 상태만 먼저 바뀐 경우 이전 변경자를 새 상태의 변경자로 표시하지 않습니다.
  if (!detail) return Object.prototype.hasOwnProperty.call(statusOverrides, key) ? undefined : null;
  if (detail.status !== normalizeStatus(statusOverrides[key])) return undefined;
  return detail;
}

function getBucketStatusChange(group, bucket) {
  const details = bucket.indices.map(index => getRowStatusChange(group.n, index, group.rows[index]));
  if (details.some(detail => detail === undefined)) return undefined;
  const recorded = details.filter(Boolean);
  const pending = recorded.find(detail => detail.pending);
  if (pending) return pending;
  return recorded.reduce((latest, detail) =>
    !latest || detail.updatedAtMs > latest.updatedAtMs ? detail : latest, null);
}

function renderStatusChangeDetails(detail) {
  if (!isAdminUser()) return "";
  const style = "border-radius:7px;background:#f1f5f9;color:#475569;line-height:1.6;text-align:left;";
  if (!detail) {
    const message = detail === undefined ? "상태변경 정보 확인 중" : "상태변경 기록 없음";
    return `<div class="status-change-detail" style="${style}">${message}</div>`;
  }
  const worker = getDisplayUserId(detail.updatedByEmail) || "기록 없음";
  const time = detail.pending ? "저장 확인 중" : formatStatusChangeTime(detail.updatedAtMs).slice(0, 16);
  return `<div class="status-change-detail" style="${style}">
    <div>작업자 : ${escapeHtml(worker)}</div>
    <div style="white-space:nowrap;">작업일시 : ${escapeHtml(time)}</div>
  </div>`;
}


function normalizeComparableStatus(value) {
  return String(value || "").replace(/\s+/g, "").trim();
}

function getOriginalRowStatus(row) {
  const status = activeWorkType === "low_voltage" ? normalizeStatus(row.k) : row.k;
  return normalizeComparableStatus(status);
}

function getGroupColor(group) {
  const allStatuses = [];
  let hasPartial = false, votes, counted;
  for (const { row, index } of getVisibleRowEntries(group)) {
    const key = getStableRowKey(group.n, index, row);
    const override = statusOverrides[key];
    const status = normalizeComparableStatus(normalizeStatus(override || row.k));
    if (status) allStatuses.push(status);
    if (!override || !PARTIAL_STATUS_COLORS.has(status)) continue;
    if (!counted) { counted = new Set(); votes = new Map(); }
    if (counted.has(key)) continue;
    counted.add(key);
    votes.set(status, (votes.get(status) || 0) + 1);
    const detail = statusChangeDetails[key];
    if (detail?.status === status && detail.partial) hasPartial = true;
  }

  if (hasPartial) {
    const max = Math.max(...votes.values());
    // 동률은 모뎀설치 → 작업불가 → 재방문 순입니다.
    const winner = COMPLETION_STATUSES.find(status => votes.get(status) === max);
    return PARTIAL_STATUS_COLORS.get(winner);
  }

  if (!allStatuses.length) return null;

  // 미처리 계기가 있으면 그 작업 구분을 표시하고, 모두 처리되면 결과 색상을 표시합니다.
  const statuses = allStatuses.filter(status => !COMPLETION_STATUSES.includes(status));
  if (!statuses.length) {
    if (allStatuses.includes("작업불가")) return "brown";
    if (allStatuses.includes("재방문")) return "teal";
    return "green";
  }

  if (usesLowVoltageStatuses()) {
    // 저압/중계표 공통 상태
    if (statuses.includes("긴급") || statuses.includes("초긴급")) return "black";
    if (statuses.includes("험로")) return "purple";
    if (statuses.includes("점검")) return "orange";
    if (statuses.includes("MKAMI")) return "red";
    if (statuses.includes(activeWorkType === "low_voltage" ? "사전협의" : "PPA")) return "blue";
    if (statuses.includes("기타")) return activeWorkType === "low_voltage" ? "yellow" : "gray";
    return null;
  }

  if (activeWorkType === "high_voltage") {
    // 같은 좌표의 미처리 계기는 초긴급 → 긴급 → 험로 → 점검 순으로 표시합니다.
    if (statuses.includes("초긴급")) return "red";
    if (statuses.includes("긴급")) return "black";
    if (statuses.includes("험로")) return "purple";
    if (statuses.includes("점검")) return "orange";
    return null;
  }

  // 보강공사: 기존 우선순위 로직 사용
  const hasEmergency = statuses.includes("긴급");
  const hasPriority1 = statuses.includes("계기교체(1순위)");
  const hasPriority2 = statuses.includes("계기교체(2순위)");
  const allPriority3 = statuses.every(v => v === "계기교체(3순위)");

  if (hasEmergency) return "black";
  if (hasPriority1) return "red";
  if (hasPriority2) return "orange";
  if (allPriority3) return "yellow";
  return null;
}

function groupHasThreePhase(group) {
  if (usesReinforcementRules()) {
    const rows = group?.rows || [];
    if (!rows.length) return false;
    // 주소 묶음과 무관하게 좌표 마커 전체를 판정합니다.
    // 분할 JSON의 미수신 행도 검사하므로 일부만 로드된 마커는 3상으로 단정하지 않습니다.
    for (const row of rows) {
      if (!row || !(row.p3 === true || String(row.p3 || "") === "1")) return false;
    }
    return true;
  }
  return getVisibleRowEntries(group).some(({ row }) => String(row.j || "").includes("3상"));
}

function getMarkerSize(selected, label, shape) {
  if (shape === "legacy") return selected ? 28 : 16;
  // 보강공사는 계기 수와 모양에 관계없이 같은 크기입니다.
  if (usesReinforcementRules()) return selected ? 26 : 22;
  return selected ? 28 : 16;
}

function getMarkerFill(color) {
  const fillMap = {
    red: "#ef4444",
    orange: usesReinforcementRules() ? "#8b5cf6" : "#f97316",
    yellow: activeWorkType === "low_voltage" ? "#eab308" : "#facc15",
    green: "#22c55e",
    brown: "#92400e",
    black: "#111111",
    gray: "#6b7280",
    pink: "#db2777",
    blue: "#2563eb",
    purple: "#7c3aed",
    teal: "#0891b2"
  };
  return fillMap[color] || fillMap.gray;
}

function renderStatusDot(color) {
  // 모든 상태 아이콘에 같은 크기와 음영을 적용해 OS 이모지와 단색 원의 차이를 없앱니다.
  return `<span aria-hidden="true" class="kdn-status-dot" style="display:inline-block;width:12px;height:12px;border-radius:50%;background-color:${getMarkerFill(color)};background-image:radial-gradient(circle at 28% 22%,rgba(255,255,255,.62) 0%,rgba(255,255,255,.18) 33%,rgba(255,255,255,0) 62%),linear-gradient(150deg,rgba(0,0,0,0) 45%,rgba(0,0,0,.18) 100%);vertical-align:-1px;margin-right:5px;"></span>`;
}

function getStatusTextColor(status) {
  const value = normalizeComparableStatus(status);
  if (value === "재방문") return getMarkerFill("teal");
  if (activeWorkType === "low_voltage" && value === "기타") return getMarkerFill("yellow");
  return "#374151";
}

function svgMarker(color, selected = false, label = "", shape = "legacy") {
  const fill = getMarkerFill(color);

  if (shape !== "legacy") {
    const size = getMarkerSize(selected, label, shape);
    const center = size / 2;
    const padding = selected ? 4 : 2;
    const geometry = shape === "triangle"
      ? `polygon points="${center},${padding} ${size - padding},${size - padding} ${padding},${size - padding}"`
      : `circle cx="${center}" cy="${center}" r="${center - padding}"`;
    const textY = shape === "triangle" ? size * 0.72 : center + 0.5;
    const digits = Math.max(1, String(label).length);
    // 숫자가 늘어도 마커는 고정하고, 도형 내부 폭에 맞춰 글자만 축소합니다.
    const fittingSize = shape === "triangle"
      ? (textY - padding - 0.5) / (digits * 0.62 + 0.5)
      : (size - padding * 2 - 3) / (digits * 0.62);
    const fontSize = Math.min(selected ? 11 : 10, fittingSize);
    const textFill = color === "yellow" ? "#1f2937" : "white";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      ${selected ? `<${geometry} fill="none" stroke="#0f172a" stroke-width="7" stroke-linejoin="round"/>` : ""}
      <${geometry} fill="${fill}" stroke="white" stroke-width="${selected ? 3 : 1.6}" stroke-linejoin="round"/>
      ${label ? `<text x="${center}" y="${textY}" text-anchor="middle" dominant-baseline="middle" fill="${textFill}" font-size="${fontSize}" font-weight="900" font-family="Arial,sans-serif">${escapeHtml(label)}</text>` : ""}
    </svg>`;
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
  }

  if (selected) {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">
        <polygon points="14,2 17.4,10.2 26.3,10.9 19.5,16.7 21.6,25.4 14,20.8 6.4,25.4 8.5,16.7 1.7,10.9 10.6,10.2" fill="${fill}" stroke="white" stroke-width="2.4" stroke-linejoin="round"/>
        ${label ? `<text x="14" y="15" text-anchor="middle" dominant-baseline="middle" fill="white" font-size="10" font-weight="900" font-family="Arial,sans-serif">${label}</text>` : ""}
      </svg>
    `;
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
  }

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
      <circle cx="8" cy="8" r="5.5" fill="${fill}" stroke="white" stroke-width="2"/>
      ${label ? `<text x="8" y="8.4" text-anchor="middle" dominant-baseline="middle" fill="white" font-size="7" font-weight="900" font-family="Arial,sans-serif">${label}</text>` : ""}
    </svg>
  `;
  return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
}
const markerImageCache = new Map();
function getMarkerImage(color, selected = false, label = "", shape = "legacy") {
  const key = JSON.stringify([activeWorkType, color, selected, label, shape]);
  if (!markerImageCache.has(key)) {
    const size = getMarkerSize(selected, label, shape);
    const offset = size / 2;
    // 계기 수별 이미지를 공유하며, 숫자 종류 증가로 인한 잦은 재생성을 줄입니다.
    if (markerImageCache.size >= 2048) markerImageCache.delete(markerImageCache.keys().next().value);
    markerImageCache.set(key, new kakao.maps.MarkerImage(svgMarker(color, selected, label, shape),
      new kakao.maps.Size(size, size), { offset: new kakao.maps.Point(offset, offset) }));
  }
  return markerImageCache.get(key);
}
function hasCompletedNonMkamiRow(group) {
  if (activeWorkType !== "low_voltage") return false;
  // 본인에게 보이는 계기만 판정합니다. MKAMI와 섞여도 다른 종류의 처리 결과를 우선합니다.
  return getVisibleRowEntries(group).some(({ row, index }) => {
    const original = normalizeStatus(row.k);
    const current = normalizeComparableStatus(getRowStatus(group.n, index, row));
    return original && original !== "MKAMI" && !COMPLETION_STATUSES.includes(original) &&
      COMPLETION_STATUSES.includes(current);
  });
}

function getGroupMarkerImage(group, color, selected = group.n === selectedMarkerGroupNo) {
  const threePhase = groupHasThreePhase(group);
  if (usesReinforcementRules()) {
    return getMarkerImage(color, selected, String(getInfoRowEntries(group).length), threePhase ? "triangle" : "circle");
  }
  const label = threePhase ? "3" : "";
  if (activeWorkType === "low_voltage") {
    return getMarkerImage(color, selected, label, hasCompletedNonMkamiRow(group) ? "triangle" : "circle");
  }
  // 재방문은 선택 중에도 원형을 유지합니다. 보강공사 3상 판정은 위에서 먼저 적용합니다.
  return getMarkerImage(color, selected, label, color === "teal" ? "circle" : "legacy");
}
function updateMarkerAppearance(marker, group, color = getGroupColor(group)) {
  if (!color) return;
  const selected = group.n === selectedMarkerGroupNo;
  const image = getGroupMarkerImage(group, color, selected);
  if (marker.getImage() !== image) marker.setImage(image);
  const zIndex = selected ? 10000 : 0;
  if (marker.getZIndex() !== zIndex) marker.setZIndex(zIndex);
}
function refreshMarkerSelection() {
  markerMap.forEach((marker, groupNo) => {
    const group = groupMap.get(groupNo);
    if (group) updateMarkerAppearance(marker, group);
  });
}

function getSelectedValues(name) {
  return Array.from(document.querySelectorAll(`input[name="${name}"]:checked`)).map(el => el.value);
}

function getSelectedRegionBranches() {
  if (!usesRegionAssignment()) return null;
  const selectedRegions = getSelectedValues("regionFilterCheck");
  const allowedRegionNames = getAllowedRegionNames();
  const allRegion = !selectedRegions.length || selectedRegions.includes("all");

  const targetRegions = allRegion
    ? (isAdminUser() ? [] : allowedRegionNames)
    : selectedRegions.filter(region => isAdminUser() || allowedRegionNames.includes(region));

  if (!targetRegions.length) return isAdminUser() ? null : new Set();

  const branches = new Set();
  targetRegions.forEach(region => {
    (REGION_BRANCHES[region] || []).forEach(branch => branches.add(branch));
  });
  return branches;
}

function hasActiveRegionFilter() {
  if (!usesRegionAssignment()) return false;
  if (!isAdminUser()) return true;
  const selectedRegions = getSelectedValues("regionFilterCheck");
  return selectedRegions.length && !selectedRegions.includes("all");
}

function hasActiveBranchFilter() {
  const selectedBranches = getSelectedValues("branchFilterCheck");
  return selectedBranches.length && !selectedBranches.includes("all");
}

function filterByRegionAndBranch(source) {
  let result = source || [];
  const allowedBranches = getAllowedBranchSet();
  const regionBranches = getSelectedRegionBranches();
  const selectedBranches = getSelectedValues("branchFilterCheck");

  if (allowedBranches) {
    result = result.filter(g => getGroupBranches(g).some(branch => allowedBranches.has(branch)));
  }

  if (regionBranches) {
    result = result.filter(g => getGroupBranches(g).some(branch => regionBranches.has(branch)));
  }

  if (selectedBranches.length && !selectedBranches.includes("all")) {
    result = result.filter(g => getGroupBranches(g).some(branch => selectedBranches.includes(branch)));
  }

  return result;
}

function getActiveMapBranches() {
  const allowedBranches = getAllowedBranchSet();
  const selectedBranches = getSelectedValues("branchFilterCheck");

  if (selectedBranches.length && !selectedBranches.includes("all")) {
    return selectedBranches.filter(branch => !allowedBranches || allowedBranches.has(branch));
  }

  const regionBranches = getSelectedRegionBranches();
  if (regionBranches) return Array.from(regionBranches);

  if (allowedBranches) return Array.from(allowedBranches);

  return [];
}
function setDropdownLabel(dropdown, values, allLabel) {
  const label = dropdown.querySelector(".kdn-multi-label");
  if (!label) return;

  const options = getWorkStatusOptions();
  const statusLabelMap = !options ? {
    black: "긴급",
    red: "계기교체(1순위)",
    orange: "계기교체(2순위)",
    yellow: "계기교체(3순위)",
    green: "모뎀설치",
    brown: "작업불가",
    teal: "재방문"
  } : Object.fromEntries(options.map(item => [item.color, item.value]));

  const filtered = values.filter(v => v !== "all");

  if (!filtered.length || values.includes("all")) {
    label.textContent = allLabel;
    return;
  }

  const mapped = filtered.map(v => statusLabelMap[v] || v);

  if (mapped.length === 1) {
    label.textContent = mapped[0];
  } else {
    label.textContent = mapped.join(", ");
  }
}
function closeAllMenus() {
  document.querySelectorAll(".kdn-multi-menu").forEach(el => el.style.display = "none");
}
function toggleDropdown(dropdown) {
  const menu = dropdown.querySelector(".kdn-multi-menu");
  const isOpen = menu.style.display === "block";
  closeAllMenus();
  menu.style.display = isOpen ? "none" : "block";
}
function buildMultiSelect(dropdown, name, items, allLabel, onChange, { allowEmpty = false } = {}) {
  const prev = getSelectedValues(name);
  dropdown.innerHTML = "";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "kdn-multi-button";
  button.innerHTML = `<span class="kdn-multi-label">${allLabel}</span><span style="font-size:10px;">▼</span>`;
  button.onclick = (e) => {
    e.stopPropagation();
    toggleDropdown(dropdown);
  };

  const menu = document.createElement("div");
  menu.className = "kdn-multi-menu";
  menu.style.display = "none";

  items.forEach(item => {
    const row = document.createElement("label");
    row.className = "kdn-multi-item";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = name;
    input.value = item.value;
    input.checked = prev.length ? prev.includes(item.value) : !!item.checked;

    const text = document.createElement("span");
    if (item.swatchColor) text.innerHTML = renderStatusDot(item.swatchColor) + escapeHtml(item.label);
    else text.textContent = item.label;

    input.onchange = () => {
      if (item.value === "all" && input.checked) {
        dropdown.querySelectorAll(`input[name="${name}"]`).forEach(el => {
          if (el.value !== "all") el.checked = false;
        });
      } else if (item.value !== "all" && input.checked) {
        const allInput = dropdown.querySelector(`input[name="${name}"][value="all"]`);
        if (allInput) allInput.checked = false;
      }

      const current = getSelectedValues(name);
      if (!allowEmpty && !current.length) {
        const allInput = dropdown.querySelector(`input[name="${name}"][value="all"]`);
        if (allInput) {
          allInput.checked = true;
        } else {
          input.checked = true;
        }
      }

      const values = getSelectedValues(name);
      setDropdownLabel(dropdown, values, allLabel);
      onChange();
    };

    row.appendChild(input);
    row.appendChild(text);
    menu.appendChild(row);
  });

  dropdown.appendChild(button);
  dropdown.appendChild(menu);
  setDropdownLabel(dropdown, getSelectedValues(name), allLabel);
}

function buildStatusFilter() {
  const options = getWorkStatusOptions();
  const items = !options
    ? [
        { value: "all", label: "구분 전체", checked: true },
        { value: "black", label: "긴급", swatchColor: "black", checked: false },
        { value: "red", label: "계기교체(1순위)", swatchColor: "red", checked: false },
        { value: "orange", label: "계기교체(2순위)", swatchColor: "orange", checked: false },
        { value: "yellow", label: "계기교체(3순위)", swatchColor: "yellow", checked: false },
        { value: "green", label: "모뎀설치", swatchColor: "green", checked: false },
        { value: "brown", label: "작업불가", swatchColor: "brown", checked: false },
        { value: "teal", label: "재방문", swatchColor: "teal", checked: false }
      ]
    : [{ value: "all", label: "구분 전체", checked: true }].concat(
        options.map(item => ({
          value: item.color, label: item.value, swatchColor: item.color, checked: false
        }))
      );
  buildMultiSelect(statusDropdown, "statusFilterCheck", items, "구분", refresh);
}
function buildRegionFilter() {
  if (!usesRegionAssignment()) {
    regionDropdown.innerHTML = "";
    return;
  }
  const current = getSelectedValues("regionFilterCheck");
  const allowedRegions = getAllowedRegionNames();
  const regionNames = isAdminUser() ? Object.keys(REGION_BRANCHES) : allowedRegions;

  const items = (isAdminUser()
    ? [{ value: "all", label: "권역 전체", checked: !current.length || current.includes("all") }]
    : [])
    .concat(regionNames.map(region => ({
      value: region,
      label: `${region} (${REGION_BRANCHES[region].join(", ")})`,
      checked: current.length ? current.includes(region) : !isAdminUser()
    })));
  buildMultiSelect(regionDropdown, "regionFilterCheck", items, "권역", onAreaFilterChange);
}
function buildBranchFilter() {
  const current = getSelectedValues("branchFilterCheck");
  const allowedBranches = getAllowedBranchSet();
  const branches = allowedBranches
    ? branchMeta.filter(b => allowedBranches.has(b.name))
    : branchMeta;

  const canUseAllBranch = !requiresMapBranch() && (isAdminUser() || !usesRegionAssignment());
  const items = (canUseAllBranch
    ? [{ value: "all", label: "지사 전체", checked: !current.length || current.includes("all") }]
    : [])
    .concat(branches.map(b => ({
      value: b.name,
      label: b.name,
      checked: current.includes(b.name)
    })));
  buildMultiSelect(branchDropdown, "branchFilterCheck", items, "지사", onBranchChange, { allowEmpty: requiresMapBranch() });
}

function updateMarkerCount(items = [], meterBaseGroups = []) {
  if (!markerCountEl) return;

  const selectedBranches = getSelectedValues("branchFilterCheck");
  const selectedStatuses = getSelectedValues("statusFilterCheck");
  const filteredBranch = hasActiveBranchFilter() || hasActiveRegionFilter();
  const filteredStatus = selectedStatuses.length && !selectedStatuses.includes("all");

  const activeStatuses = filteredStatus
    ? selectedStatuses.filter(v => v !== "all")
    : [];

  let meterCount = 0;
  const countSource = filteredStatus ? meterBaseGroups : items;

  (countSource || []).forEach(g => {
    getVisibleRowEntries(g).forEach(({ row: r, index: idx }) => {
      const meter = String(r.m || "").trim();
      if (!meter) return;

      const rowStatus = normalizeComparableStatus(getRowStatus(g.n, idx, r));
      if (!rowStatus) return;

      if (!filteredStatus) {
        meterCount += 1;
        return;
      }

      if (getWorkStatusOptions()) {
        const statusColor = getWorkStatusColor(rowStatus);
        if (statusColor && activeStatuses.includes(statusColor)) meterCount += 1;
        return;
      }

      if (activeStatuses.includes("black") && rowStatus === "긴급") {
        meterCount += 1;
        return;
      }

      if (activeStatuses.includes("red") && rowStatus === "계기교체(1순위)") {
        meterCount += 1;
        return;
      }

      if (activeStatuses.includes("orange") && rowStatus === "계기교체(2순위)") {
        meterCount += 1;
        return;
      }

      if (activeStatuses.includes("yellow") && rowStatus === "계기교체(3순위)") {
        meterCount += 1;
        return;
      }

      if (activeStatuses.includes("green") && rowStatus === "모뎀설치") {
        meterCount += 1;
        return;
      }

      if (activeStatuses.includes("brown") && rowStatus === "작업불가") {
        meterCount += 1;
        return;
      }

      if (activeStatuses.includes("teal") && rowStatus === "재방문") {
        meterCount += 1;
        return;
      }
    });
  });

  if (requiresMapBranch() && !filteredBranch) {
    markerCountEl.textContent = "지사를 선택하면 작업 마커가 표시됩니다.";
    return;
  }
  markerCountEl.textContent = (!usesReinforcementRules() || filteredBranch || filteredStatus)
    ? `대상 ${items.length.toLocaleString()}개 / 계기수 ${meterCount.toLocaleString()}개`
    : "";
}


function updateStatusSummary(items) {
  if (!statusSummaryEl) return;
  const selectedBranches = getSelectedValues("branchFilterCheck");
  const selectedStatuses = getSelectedValues("statusFilterCheck");
  const filteredBranch = hasActiveBranchFilter() || hasActiveRegionFilter();
  const filteredStatus = selectedStatuses.length && !selectedStatuses.includes("all");
  if (usesReinforcementRules() && !(filteredBranch || filteredStatus)) {
    statusSummaryEl.textContent = "";
    return;
  }
  const counts = { blue: 0, black: 0, red: 0, orange: 0, yellow: 0, purple: 0, green: 0, gray: 0, pink: 0, brown: 0, teal: 0 };
  (items || []).forEach(g => {
    const c = getGroupColor(g);
    if (c && counts[c] !== undefined) counts[c] += 1;
  });
  const parts = [];
  if (counts.blue) parts.push(`🔵 ${counts.blue}`);
  if (counts.black) parts.push(`⚫ ${counts.black}`);
  if (counts.red) parts.push(`🔴 ${counts.red}`);
  if (counts.orange) parts.push(usesReinforcementRules() ? `🟣 ${counts.orange}` : `🟠 ${counts.orange}`);
  if (counts.yellow) parts.push(activeWorkType === "low_voltage" ? `${renderStatusDot("yellow")}${counts.yellow}` : `🟡 ${counts.yellow}`);
  if (counts.purple) parts.push(`🟣 ${counts.purple}`);
  if (counts.green) parts.push(`🟢 ${counts.green}`);
  if (counts.gray) parts.push(`⚪ ${counts.gray}`);
  if (counts.pink) parts.push(`${renderStatusDot("pink")}${counts.pink}`);
  if (counts.brown) parts.push(`🟤 ${counts.brown}`);
  if (counts.teal) parts.push(`${renderStatusDot("teal")}${counts.teal}`);
  statusSummaryEl.innerHTML = parts.join("  ");
}


function moveToCurrentLocation() {
  if (currentLocationMarker) {
    currentLocationMarker.setMap(null);
    currentLocationMarker = null;
    return;
  }

  if (!navigator.geolocation) {
    alert("위치 정보를 지원하지 않는 기기예요.");
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const latlng = new kakao.maps.LatLng(lat, lng);

      map.setCenter(latlng);
      if (map.getLevel() > 4) {
        map.setLevel(4);
      }

      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36">'
        + '<polygon points="18,2 22,12 34,13 25,20 28,32 18,26 8,32 11,20 2,13 14,12" fill="#8b5cf6" stroke="#ffffff" stroke-width="2"/>'
        + '</svg>';

      const imageSrc = "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
      const imageSize = new kakao.maps.Size(36, 36);
      const imageOption = { offset: new kakao.maps.Point(18, 18) };
      const markerImage = new kakao.maps.MarkerImage(imageSrc, imageSize, imageOption);

      currentLocationMarker = new kakao.maps.Marker({
        position: latlng,
        image: markerImage,
        zIndex: 9999
      });

      currentLocationMarker.setMap(map);
    },
    () => {
      alert("현재 위치를 가져오지 못했어요.");
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
  );
}


function ensureBottomDock_DISABLED() {
  const oldDock = document.getElementById("kdnBottomDock");
  if (oldDock) oldDock.remove();

  const dock = document.createElement("div");
  dock.id = "kdnBottomDock";
  dock.className = "kdn-dock";
  dock.innerHTML = `
    <button type="button" class="kdn-dock-btn" id="kdnDockSearch">검색</button>
    <button type="button" class="kdn-dock-btn" id="kdnDockStatus">구분</button>
    <button type="button" class="kdn-dock-btn" id="kdnDockBranch">지사</button>
    <button type="button" class="kdn-dock-btn" id="kdnDockLocation">현재위치</button>
  `;
  document.body.appendChild(dock);

  dock.querySelector("#kdnDockSearch").onclick = () => {
    if (searchInput) searchInput.focus();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  dock.querySelector("#kdnDockStatus").onclick = () => {
    if (statusDropdown) toggleDropdown(statusDropdown);
  };
  dock.querySelector("#kdnDockBranch").onclick = () => {
    if (branchDropdown) toggleDropdown(branchDropdown);
  };
  dock.querySelector("#kdnDockLocation").onclick = () => {
    moveToCurrentLocation();
  };
}



function updateWorkTypeUIVisibility() {
  if (!regionDropdown) return;
  regionDropdown.style.display = usesRegionAssignment() ? "" : "none";
  if (isAdminUser()) renderAdminWorkerLocationButtons();
}

function renderWorkTypeSwitcher() {
  const old = document.getElementById("kdnWorkTypeSwitcher");
  if (old) old.remove();
  const allowedTypes=Object.keys(WORK_TYPES).filter(t=>canAccessWorkType(t));
  if (allowedTypes.length<2) return null;

  const row = document.createElement("div");
  row.id = "kdnWorkTypeSwitcher";
  if (allowedTypes.length > 4) row.style.flexWrap = "wrap";
  row.className = "kdn-row";
  row.style.gap = "5px";

  Object.entries(WORK_TYPES).filter(([type])=>allowedTypes.includes(type)).forEach(([type, info]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = info.label;
    btn.style.flex = allowedTypes.length > 4 ? "1 0 54px" : "1";
    btn.style.height = "34px";
    btn.style.border = "none";
    btn.style.borderRadius = "9px";
    btn.style.fontSize = "12px";
    btn.style.fontWeight = "900";
    btn.style.cursor = "pointer";
    btn.style.background = activeWorkType === type ? "#111827" : "#f3f4f6";
    btn.style.color = activeWorkType === type ? "#fff" : "#111827";
    btn.onclick = () => switchWorkType(type);
    row.appendChild(btn);
  });
  return row;
}

async function reloadActiveWorkTypeData() {
  stopOverrideSync();
  closeInfo();
  closeAdminDashboard();
  clearAdminWorkerLocationLabels();
  removeAdminWorkerLocationButtons();

  tileMeta = [];
  branchMeta = [];
  loadedTiles = new Map();
  loadingTiles = new Map();
  groups = [];
  groupMap = new Map();
  rowGroupMap = new Map();
  clearMarkers();
  appliedSearchQuery = "";
  selectedMarkerGroupNo = null;
  currentGroupNo = null;
  currentInfoOpenIndex = null;

  try {
    const [tileData, branchData] = await Promise.all([
      fetchJsonFresh(resolveDataFile("tiles_index.json")),
      fetchJsonFresh(resolveDataFile("branches.json")).catch(() => [])
    ]);
    installTileIndex(tileData);
    branchMeta = Array.isArray(branchData) ? branchData : [];

    ensureUI();
    startOverrideSync();
    renderLoginStatus();
    renderAdminDashboardButton();
    renderAdminWorkerLocationButtons();

    // 저압/고압은 대상 수가 적으므로 초기 화면에서도 전체 타일을 미리 읽습니다.
    if (!usesReinforcementRules()) await loadAllTiles();
    await refresh();
  } catch (e) {
    console.error(e);
    alert(`${getWorkTypeLabel()} JSON 데이터를 불러오지 못했습니다. ${resolveDataFile("tiles_index.json")} 파일을 확인하세요.`);
  }
}

async function switchWorkType(type) {
  if (!WORK_TYPES[type] || type === activeWorkType) return;
  if (!canAccessWorkType(type)) return;
  workerViewport.save();
  stopOverrideSync();

  closeInfo();
  closeAdminDashboard();
  clearAdminWorkerLocationLabels();
  removeAdminWorkerLocationButtons();

  activeWorkType = type;
  workerViewport.select(getWorkerViewportKey());
  tileMeta = [];
  branchMeta = [];
  loadedTiles = new Map();
  loadingTiles = new Map();
  groups = [];
  groupMap = new Map();
  rowGroupMap = new Map();
  clearMarkers();
  appliedSearchQuery = "";
  selectedMarkerGroupNo = null;
  currentGroupNo = null;
  currentInfoOpenIndex = null;

  try {
    const [tileData, branchData] = await Promise.all([
      fetchJsonFresh(resolveDataFile("tiles_index.json")),
      fetchJsonFresh(resolveDataFile("branches.json")).catch(() => [])
    ]);
    installTileIndex(tileData);
    branchMeta = Array.isArray(branchData) ? branchData : [];

    ensureUI();
    startOverrideSync();
    renderLoginStatus();
    renderAdminDashboardButton();
    if (isAdminUser()) renderAdminWorkerLocationButtons();
    if (!usesReinforcementRules()) await loadAllTiles();
    await refresh();
  } catch (e) {
    alert(`${getWorkTypeLabel()} JSON 데이터를 불러오지 못했습니다. ${resolveDataFile("tiles_index.json")} 파일을 확인하세요.`);
  }
}

function syncMapTypeButtons(control = document.getElementById("kdnMapTypeControl")) {
  if (!control || !map) return;
  const type = map.getMapTypeId();
  const satellite = type === kakao.maps.MapTypeId.HYBRID || type === kakao.maps.MapTypeId.SKYVIEW;
  control.querySelectorAll("button[data-map-mode]").forEach(button => {
    const selected = (button.dataset.mapMode === "satellite") === satellite;
    button.setAttribute("aria-pressed", String(selected));
  });
}

function setMapViewMode(mode) {
  if (!map || !["roadmap", "satellite"].includes(mode)) return;
  const type = mode === "satellite" ? kakao.maps.MapTypeId.HYBRID : kakao.maps.MapTypeId.ROADMAP;
  if (map.getMapTypeId() !== type) map.setMapTypeId(type);
  syncMapTypeButtons();
}

function createMapTypeControl() {
  const control = document.createElement("div");
  control.id = "kdnMapTypeControl";
  control.className = "kdn-map-type";
  control.setAttribute("role", "group");
  control.setAttribute("aria-label", "지도 형태");
  [["roadmap", "지도"], ["satellite", "위성"]].forEach(([mode, label]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.mapMode = mode;
    button.textContent = label;
    button.title = mode === "satellite" ? "위성사진과 도로명·지명 보기" : "일반 지도 보기";
    button.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      setMapViewMode(mode);
    };
    control.appendChild(button);
  });
  const lp=document.createElement("button");lp.type="button";lp.textContent="LP확인";
  lp.onclick=async()=>{try{(await import("./lp-ui.js?v=high-lp-v72")).lookup(activeWorkType);}catch{alert("LP확인 화면을 불러오지 못했습니다.");}};
  control.appendChild(lp);
  syncMapTypeButtons(control);
  return control;
}

function ensureUI() {
  const oldBar = document.getElementById("kdnControlBar");
  if (oldBar) oldBar.remove();

  if (!document.getElementById("kdn-ui-style")) {
    const style = document.createElement("style");
    style.id = "kdn-ui-style";
    style.textContent = `
      .kdn-bar {
        position: fixed; top: 8px; left: 8px; right: 8px; z-index: 10;
        display: flex; flex-direction: column; gap: 6px;
        background: rgba(255,255,255,0.96); padding: 6px;
        border-radius: 12px; box-shadow: 0 2px 10px rgba(0,0,0,0.12);
        backdrop-filter: blur(6px);
      }
      .kdn-row { display:flex; gap:6px; align-items:center; }
      .kdn-map-type {
        display:flex;flex-shrink:0;gap:2px;height:38px;box-sizing:border-box;
        padding:2px;border:1px solid #cbd5e1;border-radius:8px;background:#f1f5f9;
      }
      .kdn-map-type button {
        border:none;border-radius:5px;background:transparent;color:#475569;
        padding:0 10px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;
      }
      .kdn-map-type button[aria-pressed="true"] { background:#111827;color:#fff; }
      .kdn-map-type button:focus-visible { outline:2px solid #2563eb;outline-offset:1px; }
      .kdn-input, .kdn-search-btn, .kdn-reset-btn, .kdn-multi-button {
        height: 38px; border: 1px solid #ddd; border-radius: 8px; background: #fff;
        font-size: 13px; box-sizing: border-box;
      }
      .kdn-input { flex: 1; min-width: 0; padding: 0 10px; }
      .kdn-search-btn, .kdn-reset-btn { padding: 0 12px; cursor: pointer; white-space: nowrap; }
      .kdn-multi { position: relative; flex: 1; min-width: 0; }
      .kdn-multi-button {
        width: 100%; padding: 0 10px; display: flex; justify-content: space-between; align-items:center;
        cursor:pointer; overflow:hidden;
      }
      .kdn-multi-label {
        overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block; text-align:left;
      }
      .kdn-multi-menu {
        position:absolute; top:42px; left:0; right:0; background:#fff; border:1px solid #ddd;
        border-radius:10px; box-shadow:0 8px 20px rgba(0,0,0,0.12); max-height:220px; overflow-y:auto;
        -webkit-overflow-scrolling:touch; padding:6px; z-index:20;
      }
      .kdn-multi-item {
        display:flex; align-items:center; gap:8px; font-size:13px; padding:6px 4px;
        white-space: nowrap;
      }
      .kdn-multi-item input { width:16px; height:16px; flex-shrink:0; }
      .kdn-count {
        font-size: 12px;
        color: #374151;
        white-space: nowrap;
        flex-shrink: 0;
        padding: 0 4px;
      }
      .kdn-count-line {
        font-size: 12px;
        color: #111827;
        font-weight: 700;
        padding: 2px 4px 0;
        white-space: nowrap;
      }
      .kdn-summary {
        font-size: 12px;
        color: #374151;
        padding: 2px 4px 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .kdn-dock {
        position: fixed;
        left: 50%;
        transform: translateX(-50%);
        bottom: 12px;
        z-index: 11;
        display: flex;
        gap: 8px;
        background: rgba(17,24,39,0.92);
        padding: 8px 10px;
        border-radius: 999px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.18);
        backdrop-filter: blur(8px);
      }
      .kdn-dock-btn {
        border: none;
        background: transparent;
        color: #fff;
        font-size: 12px;
        padding: 6px 8px;
        cursor: pointer;
        white-space: nowrap;
      }
      .kdn-status-actions { margin-top:8px;display:flex;gap:6px;align-items:center;flex-wrap:nowrap; }
      .kdn-status-actions > button { flex-shrink:0;white-space:nowrap; }
      .kdn-status-actions > select, .kdn-status-actions > .kdn-status-select { min-width:0;width:150px;flex:0 1 150px; }
      .kdn-status-select {
        height:32px;border:1px solid #d1d5db;border-radius:8px;padding:0 8px;
        font-size:12px;background:#fff;display:flex;align-items:center;justify-content:space-between;gap:6px;cursor:pointer;
      }
      .kdn-status-value { overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
      .kdn-status-select:focus-visible { outline:2px solid #0891b2;outline-offset:2px; }
      .kdn-status-menu {
        position:fixed;z-index:10020;box-sizing:border-box;max-height:272px;overflow-y:auto;
        padding:4px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;
        box-shadow:0 4px 16px rgba(0,0,0,.18);font-family:inherit;overscroll-behavior:contain;
      }
      .kdn-status-menu > button {
        display:block;width:100%;min-height:36px;border:1px solid transparent;border-radius:4px;
        padding:7px 8px;background:#fff;text-align:left;font-size:12px;font-family:inherit;cursor:pointer;white-space:normal;
      }
      .kdn-status-menu > button[aria-selected="true"] { background:#f1f5f9; }
      .kdn-status-menu > button:hover:not(:disabled), .kdn-status-menu > button:focus-visible { background:#e0f2fe;border-color:#7dd3fc;outline:none; }
      .kdn-status-menu > button:disabled { opacity:.55;cursor:default; }
      .kdn-status-actions > .status-change-detail { flex-shrink:0;margin-left:auto;padding:6px 8px;font-size:11px; }
      .kdn-partial-button {
        min-height:32px;padding:0 8px;border:1px solid #0891b2;border-radius:8px;
        color:#0e7490;background:#ecfeff;font:inherit;font-size:12px;font-weight:700;cursor:pointer;
      }
      .kdn-partial-button:focus-visible,.kdn-partial-dialog button:focus-visible {
        outline:2px solid #0891b2;outline-offset:2px;
      }
      .kdn-partial-dialog {
        box-sizing:border-box;width:min(640px,calc(100% - 20px));max-width:none;padding:0;
        max-height:88dvh;border:0;border-radius:16px;background:#fff;color:#111827;
        box-shadow:0 20px 60px rgba(0,0,0,.3);font:inherit;font-family:system-ui,sans-serif;overflow:hidden;
      }
      .kdn-partial-dialog::backdrop { background:rgba(15,23,42,.48); }
      .kdn-partial-dialog form { display:flex;flex-direction:column;max-height:88dvh; }
      .kdn-partial-head,.kdn-partial-footer { padding:12px 14px;flex-shrink:0; }
      .kdn-partial-head { display:flex;justify-content:space-between;align-items:flex-start;gap:8px; }
      .kdn-partial-head h2 { font-size:17px;margin:0 0 5px; }
      .kdn-partial-head p { font-size:12px;color:#475569;margin:0; }
      .kdn-partial-list { min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 10px; }
      .kdn-partial-list table { width:100%;border-collapse:separate;border-spacing:0;table-layout:fixed;font-size:13px; }
      .kdn-partial-list th,.kdn-partial-list td { text-align:center;border-bottom:1px solid #e2e8f0;padding:2px; }
      .kdn-partial-list th { position:sticky;top:0;background:#f1f5f9;padding:8px 2px; }
      .kdn-partial-list th:first-child,.kdn-partial-list td:first-child { width:37%;text-align:left;padding:6px;overflow-wrap:anywhere; }
      .kdn-partial-list small { display:block;color:#475569;font-size:11px; }
      .kdn-partial-check { display:grid;place-items:center;min-height:42px;cursor:pointer; }
      .kdn-partial-check input { width:19px;height:19px;margin:0;cursor:pointer; }
      .kdn-partial-footer { border-top:1px solid #e2e8f0; }
      .kdn-partial-message { font-size:12px;color:#9a3412;margin:0 0 8px; }
      .kdn-partial-message:empty { display:none; }
      .kdn-partial-actions { display:flex;justify-content:flex-end;gap:8px; }
      .kdn-partial-dialog button { min-height:36px;border:1px solid #cbd5e1;border-radius:8px;padding:5px 10px;background:#fff;color:#111827;cursor:pointer;font:inherit;font-size:13px; }
      .kdn-partial-dialog button[type="submit"] { background:#111827;color:#fff;font-weight:700; }
      .kdn-partial-dialog button:disabled { opacity:.5;cursor:default; }
      @media (max-width:540px) {
        .kdn-status-actions { flex-wrap:wrap; }
        .kdn-status-actions > .kdn-status-select { flex-basis:min(150px,42%); }
        .kdn-status-actions > .status-change-detail { margin-left:0; }
        .kdn-partial-list th { font-size:11px; }
      }
      @media (max-width: 360px) {
        .kdn-status-actions { gap:4px; }
        .kdn-status-actions > button { padding:7px 6px !important;font-size:11px !important; }
        .kdn-status-actions > select, .kdn-status-actions > .kdn-status-select { padding:0 2px !important;font-size:11px !important; }
        .kdn-status-actions > .status-change-detail { padding:5px 6px;font-size:10px; }
      }
      @media (max-width: 640px) {
        .kdn-input, .kdn-search-btn, .kdn-reset-btn, .kdn-multi-button { font-size:12px; }
        .kdn-count, .kdn-count-line, .kdn-summary { font-size: 11px; }
        .kdn-dock { bottom: 10px; }
        .kdn-dock-btn { font-size: 11px; padding: 6px 6px; }
      }
    `;
    document.head.appendChild(style);
  }

  const bar = document.createElement("div");
  bar.id = "kdnControlBar";
  bar.className = "kdn-bar";

  const workTypeRow = renderWorkTypeSwitcher();

  const row1 = document.createElement("div");
  row1.className = "kdn-row";

  searchInput = document.createElement("input");
  searchInput.id = "searchInput";
  searchInput.className = "kdn-input";
  searchInput.type = "text";
  searchInput.placeholder = "검색";
  searchInput.value = appliedSearchQuery || "";
  searchInput.onkeydown = (e) => {
    if (e.key === "Enter") {
      appliedSearchQuery = (searchInput.value || "").trim();
      refresh();
    }
  };

  searchButton = document.createElement("button");
  searchButton.className = "kdn-search-btn";
  searchButton.type = "button";
  searchButton.textContent = "검색";
  searchButton.onclick = () => {
    appliedSearchQuery = (searchInput.value || "").trim();
    refresh();
  };

  currentLocationButton = document.createElement("button");
  currentLocationButton.className = "kdn-reset-btn";
  currentLocationButton.type = "button";
  currentLocationButton.textContent = "현재위치";
  currentLocationButton.onclick = () => { moveToCurrentLocation(); };

  row1.appendChild(createMapTypeControl());
  row1.appendChild(searchInput);
  row1.appendChild(searchButton);
  row1.appendChild(currentLocationButton);

  const row2 = document.createElement("div");
  row2.className = "kdn-row";

  statusDropdown = document.createElement("div");
  statusDropdown.id = "statusFilter";
  statusDropdown.className = "kdn-multi";

  regionDropdown = document.createElement("div");
  regionDropdown.id = "regionFilter";
  regionDropdown.className = "kdn-multi";

  branchDropdown = document.createElement("div");
  branchDropdown.id = "branchFilter";
  branchDropdown.className = "kdn-multi";

  const row3 = document.createElement("div");
  row3.className = "kdn-row";

  markerCountEl = document.createElement("div");
  markerCountEl.className = "kdn-count-line";
  row3.appendChild(markerCountEl);

  const row4 = document.createElement("div");
  row4.className = "kdn-summary";
  statusSummaryEl = row4;

  if (!requiresMapBranch()) row2.appendChild(statusDropdown);
  if (!requiresMapBranch()) row2.appendChild(regionDropdown);
  row2.appendChild(branchDropdown);

  if (workTypeRow) bar.appendChild(workTypeRow);
  bar.appendChild(row1);
  bar.appendChild(row2);
  bar.appendChild(row3);
  bar.appendChild(row4);
  document.body.appendChild(bar);

  if (!requiresMapBranch()) buildStatusFilter();
  buildRegionFilter();
  buildBranchFilter();
  applyPermissionDefaults();
  

  if (!window.__kdnDocClickBound) {
    document.addEventListener("click", function(e) {
      if (!e.target.closest(".kdn-multi")) closeAllMenus();
    });
    window.__kdnDocClickBound = true;
  }
}

function ensureInfoPanel() {
  if (infoPanel) return infoPanel;

  infoPanel = document.createElement("div");
  infoPanel.id = "infoPanel";
  infoPanel.style.position = "fixed";
  infoPanel.style.left = "0";
  infoPanel.style.right = "0";
  infoPanel.style.bottom = "0";
  infoPanel.style.zIndex = "9999";
  infoPanel.style.background = "#ffffff";
  infoPanel.style.borderTopLeftRadius = "16px";
  infoPanel.style.borderTopRightRadius = "16px";
  infoPanel.style.boxShadow = "0 -6px 20px rgba(0,0,0,0.18)";
  infoPanel.style.maxHeight = "62vh";
  infoPanel.style.display = "none";
  infoPanel.style.flexDirection = "column";
  infoPanel.style.overflow = "hidden";
  infoPanel.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
  document.body.appendChild(infoPanel);
  return infoPanel;
}
function closeInfo() {
  closeStatusPicker();
  const panel = ensureInfoPanel();
  panel.style.display = "none";
  panel.innerHTML = "";
  currentGroupNo = null;
  currentInfoOpenIndex = null;
}
window.closeInfo = closeInfo;

function showDetail(idx) {
  currentInfoOpenIndex = idx;
  document.querySelectorAll(".detail-box").forEach(el => {
    el.style.display = "none";
  });
  const target = document.getElementById("detail-" + idx);
  if (target) target.style.display = "block";
}
window.showDetail = showDetail;


function infoRowWithCopy(label, value, copyLabel, addressField) {
  const safeValue = escapeHtml(value || "-");
  const rawValue = encodeURIComponent(String(value || "")).replaceAll("'", "%27");
  const isAddress = addressField ?? (label === "주소" || label === "지번주소" || label === "도로명주소");
  const rawLabel = encodeURIComponent(String(copyLabel || "")).replaceAll("'", "%27");
  const mapUrl = `https://map.kakao.com/?q=${encodeURIComponent(String(value || "").trim())}`;

  return `
    <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:8px;">
      <div style="word-break:break-word;">
        ${label ? `<strong>${escapeHtml(label)}:</strong>` : ""} ${safeValue}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button
          onclick="copyFieldValue(decodeURIComponent('${rawValue}'), decodeURIComponent('${rawLabel}'))"
          style="border:1px solid #d1d5db;background:#fff;color:#111827;padding:4px 8px;border-radius:8px;font-size:11px;cursor:pointer;">
          복사
        </button>
        ${isAddress ? `<a href="${mapUrl}" target="_blank" rel="noopener noreferrer"
          style="display:inline-block;border:1px solid #d1d5db;background:#fff;color:#111827;padding:4px 8px;border-radius:8px;font-size:11px;text-decoration:none;line-height:1.5;">
          카카오맵
        </a>` : ``}
      </div>
    </div>
  `;
}

function getReinforcementSheetDetailRows(rows) {
  return rows.map(row => {
    const cells = Array.isArray(row.sheetDetail) ? row.sheetDetail : [];
    if (cells.length !== 10 || getOriginalRowStatus(row) !== "계기교체(3순위)") return cells;
    // Some priority-3 records contain the pole name followed by the pole number.
    // Normalize the display copy before grouping, never the source row or work history.
    const [nameCandidate, numberCandidate] = cells.slice(8);
    if (!/[가-힣]/u.test(nameCandidate) || !/^(?:[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*|-|–|—)?$/.test(numberCandidate)) return cells;
    return [...cells.slice(0, 8), numberCandidate, nameCandidate];
  });
}
function renderReinforcementSheetDetails(headings, rows, meterValues) {
  const columns = ["B", "C", "D", "G", "H", "I", "J", "M", "N", "O"];
  const values = getReinforcementSheetDetailRows(rows);
  if (values.some(row => row.length !== columns.length)) return "<p>상세정보를 읽지 못했습니다. 지도를 새로고침해 주세요.</p>";
  // Share base-address and pole fields once within the existing address bucket.
  // Keep source rows, bucket indices and status identities unchanged.
  const common = [1, 2, 3, 4, 8, 9];
  const commonValue = i => [...new Set(values.map(row => {
    const value = String(row[i] ?? "").trim();
    return i === 3 || i === 4 ? getBaseAddressLabel(value) : value;
  }).filter(Boolean))].join(" / ");
  const addressTail = value => {
    const text = String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim()
      .replace(/^\s*(?:\[\d{5}\]|\(\d{5}\)|\d{5})\s*/, "");
    const match = text.match(/(?:^|\s)(?:산\s*)?\d+(?:-\d*)?(?:번지)?(?=$|\s)/);
    return match ? text.slice((match.index || 0) + match[0].length).trim() : "";
  };
  const compactField = (row, i) => {
    const value = String(row[i] ?? "").trim();
    if (!value && i !== 7) return "";
    const raw = encodeURIComponent(value).replaceAll("'", "%27");
    const label = headings[i] || columns[i] + "열";
    const rawLabel = encodeURIComponent(label).replaceAll("'", "%27");
    return `<div style="display:flex;align-items:flex-start;gap:8px;margin-top:4px;">
      <div style="flex:1;min-width:0;word-break:break-word;${i === 7 ? "font-weight:700;" : "font-size:12px;color:#555;"}">${escapeHtml(label)}: ${escapeHtml(value || "-")}</div>
      <button onclick="copyFieldValue(decodeURIComponent('${raw}'), decodeURIComponent('${rawLabel}'))" style="border:1px solid #d1d5db;background:#fff;color:#111827;padding:3px 7px;border-radius:7px;font-size:11px;cursor:pointer;flex-shrink:0;">복사</button>
    </div>`;
  };
  return `<div class="common-meter-info">${common.map(i => infoRowWithCopy(headings[i], commonValue(i), headings[i] || columns[i] + "열", i === 3 || i === 4)).join("")}</div>` +
    values.map((row, index) => {
      const status = meterValues[index]?.status;
      const tails = [...new Set([addressTail(row[3]), addressTail(row[4])].filter(Boolean))];
      return `<div class="meter-item" style="margin-top:8px;padding:10px;border:1px solid #e5e7eb;border-radius:8px;">
        ${compactField(row, 7)}
        ${status ? `<span style="font-size:11px;color:#475569;">${renderStatusPickerLabel({value: status, textContent: getStatusOptionLabel(status)})}</span>` : ""}
        ${[0, 5, 6].map(i => compactField(row, i)).join("")}
        ${tails.length ? `<div class="meter-address-detail" style="font-size:12px;color:#555;margin-top:4px;word-break:break-word;">상세주소: ${tails.map(escapeHtml).join(" / ")}</div>` : ""}
      </div>`;
    }).join("");
}


function infoRowsWithIndividualCopy(label, values, copyLabel) {
  const rows = Array.isArray(values) ? values : [];
  const htmlValues = rows.map(item => {
    const meter = String(item.meter || "").trim() || "-";
    const apt = String(item.apt || "").trim();
    const store = String(item.store || "").trim();

    const raw = encodeURIComponent(meter).replaceAll("'", "%27");
    return `
      <div class="meter-item" style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-top:8px;padding:10px;border:1px solid #e5e7eb;border-radius:8px;">
        <div style="flex:1;word-break:break-word;">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <strong>${escapeHtml(meter)}</strong>
            ${activeWorkType === "high_voltage" && item.canInstall ? `<button type="button" class="kdn-install-trigger" data-install-meter="${item.rowIndex}">어플작성</button><input type="checkbox" disabled ${item.status === "모뎀설치" ? "checked" : ""} aria-label="계기 작업 완료">` : ""}
            ${item.status ? `<span style="font-size:11px;color:#475569;">${renderStatusPickerLabel({ value: item.status, textContent: getStatusOptionLabel(item.status) })}</span>` : ""}
          </div>
          ${apt ? `<div style="font-size:12px;color:#555;">공동주택명: ${escapeHtml(apt)}</div>` : ``}
          ${store ? `<div style="font-size:12px;color:#555;">상호명: ${escapeHtml(store)}</div>` : ``}
          ${showsContractNumbers() ? infoContractRows([item.contract]) : ""}
        </div>
        <button onclick="copyFieldValue(decodeURIComponent('${raw}'),'계기번호')" style="font-size:11px;">복사</button>
      </div>
    `;
  }).join("");

  return `<div><strong>${label}</strong><div>${htmlValues}</div></div>`;
}


function ensureRequestPopup() {
  let popup = document.getElementById("kdnRequestPopup");
  if (popup) return popup;
  popup = document.createElement("div");
  popup.id = "kdnRequestPopup";
  popup.style.position = "fixed";
  popup.style.inset = "0";
  popup.style.zIndex = "30000";
  popup.style.background = "rgba(17,24,39,0.55)";
  popup.style.display = "none";
  popup.style.alignItems = "center";
  popup.style.justifyContent = "center";
  popup.style.padding = "18px";
  popup.style.boxSizing = "border-box";
  document.body.appendChild(popup);
  return popup;
}

function ensureMarkerMemoPopup() {
  let popup = document.getElementById("kdnMarkerMemoPopup");
  if (popup) return popup;
  popup = document.createElement("div");
  popup.id = "kdnMarkerMemoPopup";
  popup.style.position = "fixed";
  popup.style.inset = "0";
  popup.style.zIndex = "30000";
  popup.style.background = "rgba(17,24,39,0.55)";
  popup.style.display = "none";
  popup.style.alignItems = "center";
  popup.style.justifyContent = "center";
  popup.style.padding = "18px";
  popup.style.boxSizing = "border-box";
  document.body.appendChild(popup);
  return popup;
}

// Clear an old displayed memo only after a confirmed server snapshot. Preserve edits the worker is still typing.
function syncClearedMarkerMemoPopup(memos) {
  const popup=document.getElementById("kdnMarkerMemoPopup");
  if(!popup || popup.style.display!=="flex" || popup.dataset.memoPart!==activeWorkType ||
     popup.dataset.hadMemo!=="1" || Object.prototype.hasOwnProperty.call(memos,popup.dataset.memoKey))return;
  const text=popup.querySelector("#kdnMarkerMemoText"),info=popup.querySelector("[data-memo-help]");
  if(!text || !info)return;
  popup.dataset.hadMemo="0";
  const draft=text.value!==text.defaultValue;
  if(!draft){text.value="";text.defaultValue="";}
  info.textContent=draft?"저장된 메모가 초기화되었습니다. 작성 중인 내용을 저장하면 새 메모가 됩니다.":"저장된 메모가 초기화되었습니다.";
}

function closeMarkerMemoPopup() {
  const popup = document.getElementById("kdnMarkerMemoPopup");
  if (popup) {
    popup.style.display = "none";
    popup.innerHTML = "";
  }
}
window.closeMarkerMemoPopup = closeMarkerMemoPopup;

window.openMarkerMemoPopup = function(encodedGroupNo) {
  const popup = ensureMarkerMemoPopup();
  let groupNo = "";
  try { groupNo = decodeURIComponent(String(encodedGroupNo || "")); } catch (e) { groupNo = String(encodedGroupNo || ""); }
  const group = groupMap.get(groupNo);
  if (!group) {
    alert("메모를 연결할 마커를 찾지 못했습니다.");
    return;
  }

  const memoKey = getMarkerMemoDocKey(group.n);
  const memo = markerMemos[memoKey] || {};
  const existingText = String(memo.text || "");
  popup.dataset.memoPart=activeWorkType;popup.dataset.memoKey=memoKey;
  popup.dataset.hadMemo=Object.prototype.hasOwnProperty.call(markerMemos,memoKey)?"1":"0";
  popup.innerHTML = `
    <div style="width:min(560px,100%);max-height:78vh;background:#fff;border-radius:18px;box-shadow:0 20px 60px rgba(0,0,0,.3);overflow:hidden;">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 16px;border-bottom:1px solid #e5e7eb;">
        <strong style="font-size:16px;">마커 메모</strong>
        <button type="button" onclick="closeMarkerMemoPopup()" style="width:34px;height:34px;border:none;border-radius:999px;background:#f3f4f6;font-size:20px;cursor:pointer;">×</button>
      </div>
      <div style="padding:16px;">
        <div data-memo-help role="status" style="font-size:12px;color:#6b7280;margin-bottom:8px;line-height:1.5;">이 메모는 현재 마커에 저장되며, 다음에 다시 열어 확인할 수 있습니다.</div>
        <textarea id="kdnMarkerMemoText" maxlength="2000" placeholder="이 마커에 남길 내용을 입력하세요."
          style="width:100%;min-height:180px;box-sizing:border-box;border:1px solid #d1d5db;border-radius:12px;padding:12px;resize:vertical;font-size:14px;line-height:1.6;">${escapeHtml(existingText)}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
          <button type="button" onclick="closeMarkerMemoPopup()" style="border:1px solid #d1d5db;background:#fff;color:#111827;padding:9px 14px;border-radius:10px;font-size:13px;cursor:pointer;">취소</button>
          <button type="button" id="kdnMarkerMemoSaveBtn" style="border:none;background:#111827;color:#fff;padding:9px 14px;border-radius:10px;font-size:13px;font-weight:800;cursor:pointer;">저장</button>
        </div>
      </div>
    </div>`;
  popup.style.display = "flex";

  const saveButton = popup.querySelector("#kdnMarkerMemoSaveBtn");
  if (saveButton) saveButton.onclick = () => saveMarkerMemoFromPopup(group.n);
};

async function saveMarkerMemoFromPopup(groupNo) {
  const group = groupMap.get(groupNo);
  const popup = ensureMarkerMemoPopup();
  const textarea = popup.querySelector("#kdnMarkerMemoText");
  if (!group || !textarea) return;
  if (!currentUser) {
    renderAuthPanel("로그인 후 메모를 저장할 수 있습니다.");
    return;
  }

  const memoKey = getMarkerMemoDocKey(group.n);
  const previous = markerMemos[memoKey];
  const text = String(textarea.value || "").trim();
  markerMemos[memoKey] = {
    text,
    groupNo: String(group.n),
    updatedAtMs: Date.now(),
    updatedByEmail: currentUser.email || "",
    updatedByUid: currentUser.uid || ""
  };
  saveMarkerMemos();

  const saveButton = popup.querySelector("#kdnMarkerMemoSaveBtn");
  if (saveButton) {
    saveButton.disabled = true;
    saveButton.textContent = "저장 중...";
  }

  try {
    await saveRemoteMarkerMemo(group, text);
    closeMarkerMemoPopup();
    renderInfo(group);
  } catch (e) {
    if (previous) markerMemos[memoKey] = previous;
    else delete markerMemos[memoKey];
    saveMarkerMemos();
    if (String(e.message || "") === "not-authorized") {
      alert("담당 권역/지사만 메모를 저장할 수 있습니다.");
    } else if (String(e.message || "") !== "not-authenticated") {
      alert("메모 저장 실패: Firebase 권한/네트워크를 확인하세요.");
    }
    if (saveButton) {
      saveButton.disabled = false;
      saveButton.textContent = "저장";
    }
  }
}
window.saveMarkerMemoFromPopup = saveMarkerMemoFromPopup;

window.openRequestPopup = function(encodedText) {
  const popup = ensureRequestPopup();
  let value = "";
  try { value = decodeURIComponent(String(encodedText || "")); } catch (e) { value = String(encodedText || ""); }
  popup.innerHTML = `
    <div style="width:min(520px,100%);max-height:75vh;background:#fff;border-radius:18px;box-shadow:0 20px 60px rgba(0,0,0,.3);overflow:hidden;">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 16px;border-bottom:1px solid #e5e7eb;">
        <strong style="font-size:16px;">요청사항</strong>
        <button type="button" onclick="closeRequestPopup()" style="width:34px;height:34px;border:none;border-radius:999px;background:#f3f4f6;font-size:20px;cursor:pointer;">×</button>
      </div>
      <div style="padding:16px;overflow-y:auto;max-height:calc(75vh - 64px);font-size:14px;line-height:1.7;white-space:pre-wrap;word-break:break-word;">${escapeHtml(value || "요청사항 없음")}</div>
    </div>`;
  popup.style.display = "flex";
};
window.closeRequestPopup = function() {
  const popup = document.getElementById("kdnRequestPopup");
  if (popup) {
    popup.style.display = "none";
    popup.innerHTML = "";
  }
};

function renderExtraWorkDetails(bucket, compact = false) {
  if (usesReinforcementRules()) return "";
  return bucket.rows.map((r, localIdx) => {
    const requestValue = String(r.request || "").trim();
    const encodedRequest = encodeURIComponent(requestValue).replaceAll("'", "%27");
    const meter = escapeHtml(r.m || "-");
    if(compact){
      const fields=[
        ...(activeWorkType==="high_voltage"?[["계약전력",r.contractPower],["용도",r.purpose]]:[["신청자",r.applicant],["신청자연락처",r.applicantPhone]]),
        ["고객명",r.customerName],["고객연락처_1",r.customerPhone1],["고객연락처_2",r.customerPhone2],
        ...(usesLowVoltageStatuses()?[["고객연락 여부",r.customerContactStatus]]:[]),
        ["검침원",r.meterReader],["검침원연락처",r.meterReaderPhone],["모뎀맥",r.modemMac]
      ].flatMap(([label,v])=>String(v??"").trim()?[`<div style="white-space:pre-wrap;"><strong>${label}:</strong> ${escapeHtml(v)}</div>`]:[]).join("");
      if(!fields&&!requestValue)return "";
      const request=requestValue?`<div style="margin-top:4px;"><button type="button" onclick="openRequestPopup('${encodedRequest}')" style="border:1px solid #d1d5db;background:white;color:#111827;padding:3px 7px;border-radius:7px;font-size:11px;cursor:pointer;">요청사항</button></div>`:"";
      return `<details class="meter-extra" style="margin-top:6px;font-size:12px;word-break:break-word;"><summary style="cursor:pointer;font-weight:650;">추가 정보</summary>${fields}${request}</details>`;
    }
    return `
      <div style="margin-top:10px;padding-top:10px;border-top:1px dashed #d1d5db;">
        ${bucket.rows.length > 1 ? `<div style="font-weight:900;margin-bottom:6px;color:#111827;">계기 ${meter}</div>` : ""}
        ${activeWorkType === "high_voltage" ? `
          <div><strong>계약전력:</strong> ${escapeHtml(String(r.contractPower ?? "").trim() || "-")}</div>
          <div><strong>용도:</strong> ${escapeHtml(String(r.purpose ?? "").trim() || "-")}</div>
        ` : `
          <div><strong>신청자:</strong> ${escapeHtml(r.applicant || "-")}</div>
          <div><strong>신청자연락처:</strong> ${escapeHtml(r.applicantPhone || "-")}</div>
        `}
        <div><strong>고객명:</strong> ${escapeHtml(r.customerName || "-")}</div>
        <div><strong>고객연락처_1:</strong> ${escapeHtml(r.customerPhone1 || "-")}</div>
        <div><strong>고객연락처_2:</strong> ${escapeHtml(r.customerPhone2 || "-")}</div>
        ${usesLowVoltageStatuses() ? `<div style="white-space:pre-wrap;word-break:break-word;"><strong>고객연락 여부:</strong> ${escapeHtml(String(r.customerContactStatus ?? "").trim() || "-")}</div>` : ""}
        <div><strong>검침원:</strong> ${escapeHtml(r.meterReader || "-")}</div>
        <div><strong>검침원연락처:</strong> ${escapeHtml(r.meterReaderPhone || "-")}</div>
        <div style="margin:7px 0;">
          <strong>요청사항:</strong>
          <button type="button" onclick="openRequestPopup('${encodedRequest}')"
            style="margin-left:6px;border:none;background:#2563eb;color:#fff;padding:5px 9px;border-radius:8px;font-size:11px;font-weight:800;cursor:pointer;">
            요청사항
          </button>
        </div>
        <div><strong>모뎀맥:</strong> ${escapeHtml(r.modemMac || "-")}</div>
      </div>
    `;
  }).join("");
}


function infoContractRows(values) {
  const rows = Array.isArray(values) ? values : [];
  const htmlValues = rows.map(value => {
    const contract = String(value || "").trim() || "-";
    const raw = encodeURIComponent(contract).replaceAll("'", "%27");
    return `
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:8px;">
        <div style="flex:1;word-break:break-word;">${escapeHtml(contract)}</div>
        <button onclick="copyFieldValue(decodeURIComponent('${raw}'),'계약번호')" style="font-size:11px;">복사</button>
      </div>
    `;
  }).join("");
  return `<div><strong>계약번호</strong><div>${htmlValues}</div></div>`;
}

// 상세정보의 작업자 현재상태에도 관리자와 동일한 색상 아이콘을 표시합니다.
function getStatusOptionLabel(status) {
  const options = getWorkStatusOptions();
  if (options) {
    const label = normalizeStatus(status);
    const item = options.find(item => item.value === label);
    if (item) return `${item.icon} ${label}`;
    if (label === "초긴급") return `⚫ ${label}`;
  }
  const icons = {
    "긴급": "⚫",
    "계기교체(1순위)": "🔴",
    "계기교체(2순위)": "🟣",
    "계기교체(3순위)": "🟡",
    "모뎀설치": "🟢",
    "작업불가": "🟤",
    "재방문": "●",
    "PPA": "🔵",
    "초긴급": "🔴",
    "점검": "🟠",
    "험로": "🟣"
  };
  const label = String(status || "").trim();
  return icons[label] ? `${icons[label]} ${label}` : label;
}

// 기본 select의 팝업은 OS에 따라 option 색상을 무시하므로 상세창의 표시만 보완합니다.
// 원래 select의 선택지, disabled 조건, change 이벤트는 그대로 사용합니다.
let statusPickerCleanup = null;
function closeStatusPicker(restoreFocus = false) {
  const cleanup = statusPickerCleanup;
  statusPickerCleanup = null;
  if (cleanup) cleanup(restoreFocus);
}

function renderStatusPickerLabel(option) {
  const label = String(option?.textContent || "상태없음").trim();
  const status = normalizeComparableStatus(normalizeStatus(option?.value || ""));
  const color = getWorkStatusColor(status) || {
    "긴급": "black", "초긴급": "red", "MKAMI": "red", "PPA": "blue",
    "계기교체(1순위)": "red", "계기교체(2순위)": "orange", "계기교체(3순위)": "yellow",
    "점검": "orange", "험로": "purple", "모뎀설치": "green", "작업불가": "brown", "재방문": "teal"
  }[status];
  const plainLabel = label.replace(/^[🔴🔵🟡🟠🟣🟢🟤⚫⚪●]\uFE0F?\s*/u, "");
  return color ? renderStatusDot(color) + escapeHtml(plainLabel) : escapeHtml(label);
}

function updateStatusPickerButton(select, button) {
  const option = select.selectedOptions[0];
  button.innerHTML = `<span class="kdn-status-value">${renderStatusPickerLabel(option)}</span><span aria-hidden="true">▾</span>`;
  button.setAttribute("aria-label", `작업상태: ${option?.textContent.trim() || "상태없음"}`);
  button.style.color = "#374151";
}

function openStatusPicker(select, button, last = false) {
  const wasOpen = button.getAttribute("aria-expanded") === "true";
  closeStatusPicker();
  if (wasOpen || !select.isConnected) return;
  const menu = document.createElement("div");
  menu.id = "kdnStatusPickerMenu";
  menu.className = "kdn-status-menu";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "작업상태 선택");
  const choices = [];
  Array.from(select.options).filter(option => !option.hidden).forEach(option => {
    const item = document.createElement("button");
    item.type = "button";
    item.tabIndex = -1;
    item.disabled = option.disabled;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(option.selected));
    item.style.color = "#374151";
    item.innerHTML = renderStatusPickerLabel(option);
    item.onclick = () => {
      const changed = select.value !== option.value;
      select.value = option.value;
      updateStatusPickerButton(select, button);
      closeStatusPicker(true);
      if (changed) select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    menu.appendChild(item);
    if (!item.disabled) choices.push(item);
  });
  document.body.appendChild(menu);
  const rect = button.getBoundingClientRect();
  const viewport = window.visualViewport;
  const leftEdge = (viewport?.offsetLeft || 0) + 8;
  const topEdge = (viewport?.offsetTop || 0) + 8;
  const rightEdge = leftEdge + (viewport?.width || window.innerWidth) - 16;
  const bottomEdge = topEdge + (viewport?.height || window.innerHeight) - 16;
  const width = Math.min(Math.max(rect.width, 180), rightEdge - leftEdge);
  const above = rect.top - topEdge - 4;
  const below = bottomEdge - rect.bottom - 4;
  const openAbove = below < Math.min(272, menu.scrollHeight) && above > below;
  menu.style.width = `${width}px`;
  menu.style.maxHeight = `${Math.max(44, Math.min(272, openAbove ? above : below))}px`;
  menu.style.left = `${Math.max(leftEdge, Math.min(rect.left, rightEdge - width))}px`;
  menu.style.top = `${openAbove ? Math.max(topEdge, rect.top - menu.offsetHeight - 4) : rect.bottom + 4}px`;
  button.setAttribute("aria-expanded", "true");
  button.setAttribute("aria-controls", menu.id);
  const onOutside = event => {
    if (!menu.contains(event.target) && !button.contains(event.target)) closeStatusPicker();
  };
  const onScroll = event => { if (!menu.contains(event.target)) closeStatusPicker(); };
  const onResize = () => closeStatusPicker();
  statusPickerCleanup = restoreFocus => {
    document.removeEventListener("pointerdown", onOutside, true);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
    viewport?.removeEventListener("resize", onResize);
    menu.remove();
    button.setAttribute("aria-expanded", "false");
    button.removeAttribute("aria-controls");
    if (restoreFocus && button.isConnected) button.focus({ preventScroll: true });
  };
  document.addEventListener("pointerdown", onOutside, true);
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize);
  viewport?.addEventListener("resize", onResize);
  menu.onfocusout = event => {
    if (!menu.contains(event.relatedTarget) && event.relatedTarget !== button) closeStatusPicker();
  };
  menu.onkeydown = event => {
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); closeStatusPicker(true);
    } else if (event.key === "Tab") {
      closeStatusPicker(true);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && choices.length) {
      event.preventDefault();
      const index = choices.indexOf(document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1
        : (index + (event.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length;
      choices[next].focus({ preventScroll: true });
      choices[next].scrollIntoView({ block: "nearest" });
    }
  };
  const selected = choices.find(item => item.getAttribute("aria-selected") === "true");
  (selected || (last ? choices[choices.length - 1] : choices[0]))?.focus({ preventScroll: true });
}

function enhanceStatusPickers(panel) {
  panel.querySelectorAll(".kdn-status-actions > select").forEach(select => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "kdn-status-select";
    button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-expanded", "false");
    updateStatusPickerButton(select, button);
    button.onclick = () => openStatusPicker(select, button);
    button.onkeydown = event => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault(); openStatusPicker(select, button, event.key === "ArrowUp");
      }
    };
    select.before(button);
    select.style.display = "none";
  });
}

function closePartialStatusPopup() {
  const dialog = partialStatusPopup;
  partialStatusPopup = null;
  if (dialog?.open) dialog.close();
  dialog?.remove();
}

function getPartialStatusEntries(group) {
  const branches = getAllowedBranchSet();
  const entries = new Map();
  if (!canAccessGroup(group)) return entries;
  for (const { row, index } of getVisibleRowEntries(group)) {
    if (branches && !branches.has(row.branch || group.branch)) continue;
    const status = getRowStatus(group.n, index, row);
    if (!status || !String(row.m || "").trim()) continue;
    const key = getStableRowKey(group.n, index, row);
    if (!entries.has(key)) entries.set(key, { row, index, status });
  }
  return entries;
}

function openPartialStatusPopup(groupNo) {
  if (partialStatusPopup?.open) return;
  if (!currentUser) {
    renderAuthPanel("로그인 후 상태를 변경할 수 있습니다.");
    return;
  }
  const group = groupMap.get(groupNo);
  const entries = getPartialStatusEntries(group);
  if (!entries.size) {
    alert("변경할 수 있는 계기가 없습니다.");
    return;
  }
  closeStatusPicker();
  const part = activeWorkType, uid = currentUser.uid;
  const keys = [...entries.keys()];
  const addresses = new Set([...entries.values()].map(({ row }) => getBaseAddressLabel(row.f, row.r)));
  const dialog = document.createElement("dialog");
  dialog.className = "kdn-partial-dialog";
  dialog.setAttribute("aria-labelledby", "kdnPartialStatusTitle");
  dialog.innerHTML = `
    <form>
      <header class="kdn-partial-head">
        <div><h2 id="kdnPartialStatusTitle">계기별 상태 변경</h2><p>선택한 계기만 변경됩니다.</p></div>
        <button type="button" data-close aria-label="닫기" autofocus>×</button>
      </header>
      <div class="kdn-partial-list">
        <table><thead><tr><th scope="col">계기번호</th>
          ${[...PARTIAL_STATUS_LABELS.values()].map(label => `<th scope="col">${label}</th>`).join("")}
        </tr></thead><tbody>
        ${keys.map((key, i) => {
          const { row, status } = entries.get(key);
          const meter = escapeHtml(row.m);
          const address = addresses.size > 1 ? getBaseAddressLabel(row.f, row.r) : "";
          return `<tr><td><strong>${meter}</strong>
            <small data-current>현재: ${escapeHtml(PARTIAL_STATUS_LABELS.get(status) || status)}</small>
            ${address ? `<small>${escapeHtml(address)}</small>` : ""}</td>
            ${[...PARTIAL_STATUS_LABELS].map(([value, label]) => `<td>
              <label class="kdn-partial-check"><input type="checkbox" data-row="${i}"
                value="${value}" aria-label="${meter} ${label}" style="accent-color:${getMarkerFill(PARTIAL_STATUS_COLORS.get(value))}"></label>
            </td>`).join("")}</tr>`;
        }).join("")}
        </tbody></table>
      </div>
      <footer class="kdn-partial-footer">
        <p class="kdn-partial-message" role="status"></p>
        <div class="kdn-partial-actions">
          <button type="button" data-close>취소</button>
          <button type="submit" disabled>변경 저장</button>
        </div>
      </footer>
    </form>`;
  document.body.appendChild(dialog);
  partialStatusPopup = dialog;
  const form = dialog.querySelector("form"), save = form.querySelector('[type="submit"]');
  const message = dialog.querySelector(".kdn-partial-message");
  const checks = [...dialog.querySelectorAll("input[data-row]")];
  const closeButtons = [...dialog.querySelectorAll("[data-close]")];
  const chosen = () => checks.filter(box => box.checked);
  let saving = false;
  const syncSaveButton = () => {
    const count = chosen().length;
    save.disabled = saving || !count;
    save.textContent = saving ? "저장 중…" : count ? `${count.toLocaleString("ko-KR")}대 변경 저장` : "변경 저장";
  };
  closeButtons.forEach(button => button.onclick = closePartialStatusPopup);
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (partialStatusPopup === dialog) closePartialStatusPopup();
  });
  form.addEventListener("change", event => {
    const box = event.target;
    if (!box.matches("input[data-row]")) return;
    if (box.checked) {
      box.closest("tr").querySelectorAll("input").forEach(other => { if (other !== box) other.checked = false; });
    }
    syncSaveButton();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (saving) return;
    const selected = chosen();
    if (!selected.length) return;
    if (navigator.onLine === false) {
      message.textContent = "인터넷 연결 후 다시 저장해 주세요.";
      return;
    }
    const edits = new Map(selected.map(box => [keys[Number(box.dataset.row)], box.value]));
    if (edits.size !== selected.length || [...edits.values()].some(value => !PARTIAL_STATUS_LABELS.has(value))) return;
    const isCurrent = () => partialStatusPopup === dialog && currentUser?.uid === uid && activeWorkType === part;
    let saved = 0;
    saving = true;
    [...checks, ...closeButtons].forEach(el => el.disabled = true);
    syncSaveButton();
    message.textContent = "";
    try {
      const changes = [...edits];
      // Each account's original access checks and per-meter document identities still apply.
      const currentEntries = () => {
        if (!isCurrent()) throw Error("session-changed");
        const current = groupMap.get(groupNo);
        const allowed = getPartialStatusEntries(current);
        return { current, allowed };
      };
      const initial = currentEntries();
      if (changes.some(([key]) => !initial.allowed.has(key))) throw Error("scope-changed");
      for (let offset = 0; offset < changes.length; offset += 100) {
        const { current, allowed } = offset === 0 ? initial : currentEntries();
        const chunk = changes.slice(offset, offset + 100);
        if (chunk.some(([key]) => !allowed.has(key))) throw Error("scope-changed");
        const batch = writeBatch(db);
        for (const [key, status] of chunk) {
          const { row, index } = allowed.get(key);
          const updatedAt = serverTimestamp();
          const record = {
            key, status, updatedAt,
            groupNo: String(row.statusGroupNo ?? groupNo),
            branch: String(row.branch || current.branch || ""),
            rowIndex: Number(row.statusRowIndex ?? index),
            meterNo: String(row.m || ""), contractNo: String(row.c || ""), address: String(row.f || ""),
            ...(part === "reinforcement" ? {} : { workType: part }),
            updatedByUid: uid, updatedByEmail: currentUser.email || ""
          };
          batch.set(doc(db, "statusOverrides", safeDocId(key)), {
            ...record, partialAt: updatedAt
          }, { merge: true });
          batch.set(doc(collection(db, "statusLogs")), record);
        }
        await batch.commit();
        if (!isCurrent()) return;
        for (const box of selected.slice(offset, offset + chunk.length)) {
          box.checked = false;
          box.closest("tr").querySelector("[data-current]").textContent = "현재: " + PARTIAL_STATUS_LABELS.get(box.value);
        }
        saved += chunk.length;
      }
      closePartialStatusPopup();
    } catch (error) {
      if (!isCurrent()) return;
      message.textContent = (saved ? `${saved}대 저장 완료. ` : "") +
        (error.message === "scope-changed" ? "계기 정보 또는 권한이 바뀌었습니다. 창을 닫고 다시 열어 주세요."
          : "남은 계기를 저장하지 못했습니다. Firebase 권한과 연결을 확인해 주세요.");
    } finally {
      if (isCurrent()) {
        saving = false;
        [...checks, ...closeButtons].forEach(el => el.disabled = false);
        syncSaveButton();
      }
    }
  });
  dialog.showModal();
}

function getMeterAddressTail(value) {
  const text=String(value??"").normalize("NFKC").replace(/\s+/g," ").trim()
    .replace(/^\s*(?:\[\d{5}\]|\(\d{5}\)|\d{5})\s*/,"");
  const match=text.match(/(?:^|\s)(?:산\s*)?\d+(?:-\d*)?(?:번지)?(?=$|\s)/);
  return match ? text.slice((match.index||0)+match[0].length).trim() : "";
}

function renderGroupedMeterDetails(bucket,group,meterValues,headings) {
  const construction=activeWorkType==="low_construction";
  const sheet=construction&&headings?getReinforcementSheetDetailRows(bucket.rows):[];
  const field=(i,col,fallback)=>String((sheet[i]?.length===10?sheet[i][col]:fallback)??"").trim();
  const clean=v=>/^[–—-]$/.test(v)?"":v;
  const prepared=bucket.rows.map((r,i)=>({
    contract:field(i,0,r.c),inflow:clean(field(i,1,r.inflowName)),
    inflowNo:clean(field(i,2,r.inflowNo??(construction&&!/^(?:COORD|METER|CONTRACT|ROW):/i.test(r.statusGroupNo||"")?r.statusGroupNo:""))),
    lot:clean(field(i,3,r.f)),road:clean(field(i,4,r.r)),
    apt:field(i,5,r.h),store:field(i,6,r.i),meter:field(i,7,r.m),
    transformerNo:clean(field(i,8,construction?r.poleTransformerNo??r.n2:r.n2)),
    transformer:clean(field(i,9,r.o)),note:String(r.j??"").trim()
  }));
  const geo=[
    ["inflow","인입주명",1],["inflowNo",construction?"인입주전산화번호":"인입주번호",2],
    ["lot","지번주소",3,true],["road","도로명주소",4,true],
    ["transformerNo",construction?"변대전산화번호":"변대전산화",8],["transformer","변대주명",9]
  ].map(([key,label,col,address])=>({key,label:(construction&&headings?.[col])||label,address}));
  const common=new Map();
  for(const {key,address} of geo){
    const values=prepared.map(r=>address?getBaseAddressLabel(r[key]):r[key]);
    if(values[0]&&values.every(v=>v===values[0]))common.set(key,values[0]);
  }
  if(!prepared.some(r=>r.inflow)&&group.b)common.set("inflow",String(group.b).trim());

  const compact=(label,value,copy=true,bold=false)=>{
    if(!value)return "";
    const raw=encodeURIComponent(value).replaceAll("'","%27"), rawLabel=encodeURIComponent(label).replaceAll("'","%27");
    return `<div style="display:flex;align-items:flex-start;gap:8px;margin-top:4px;">
      <div style="flex:1;min-width:0;font-size:12px;color:#${bold?"111827":"555"};word-break:break-word;${bold?"font-weight:700;":""}"><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</div>
      ${copy?`<button type="button" onclick="copyFieldValue(decodeURIComponent('${raw}'), decodeURIComponent('${rawLabel}'))" style="border:1px solid #d1d5db;background:#fff;color:#111827;padding:3px 7px;border-radius:7px;font-size:11px;cursor:pointer;flex-shrink:0;">복사</button>`:""}
    </div>`;
  };
  const header=geo.filter(f=>common.has(f.key)).map(f=>infoRowWithCopy(f.label,common.get(f.key),f.label,f.address===true)).join("");
  return (header?`<div class="common-meter-info">${header}</div>`:"")+prepared.map((r,i)=>{
    const item=meterValues[i],status=item?.status;
    const install=activeWorkType==="high_voltage"&&item?.canInstall;
    const tails=[...new Set(["lot","road"].filter(key=>common.has(key)).map(key=>getMeterAddressTail(r[key])).filter(Boolean))];
    const extra=renderExtraWorkDetails({rows:[bucket.rows[i]]},true);
    return `<div class="meter-item" style="margin-top:8px;padding:10px;border:1px solid #e5e7eb;border-radius:8px;">
      ${compact("계기번호",r.meter||String(item?.meter||"-"),true,true)}
      ${status?`<span style="font-size:11px;color:#475569;">${renderStatusPickerLabel({value:status,textContent:getStatusOptionLabel(status)})}</span>`:""}
      ${install?`<button type="button" class="kdn-install-trigger" data-install-meter="${item.rowIndex}">어플작성</button><input type="checkbox" disabled ${status==="모뎀설치"?"checked":""} aria-label="계기 작업 완료">`:""}
      ${compact("계약번호",r.contract)}
      ${compact("공동주택명",r.apt)}
      ${compact("상호명",r.store)}
      ${geo.filter(f=>!common.has(f.key)).map(f=>compact(f.label,r[f.key])).join("")}
      ${tails.length?compact("상세주소",tails.join(" / "),false):""}
      ${compact("비고",r.note,false)}
      ${extra}
    </div>`;
  }).join("");
}

function renderInfo(group) {
  closeStatusPicker();
  if (!canAccessGroup(group)) {
    closeInfo();
    return;
  }
  const panel = ensureInfoPanel();
  currentGroupNo = group.n;
  if (currentInfoOpenIndex === null) currentInfoOpenIndex = 0;

  const titleAddress = escapeHtml(getRepresentativeAddress(group));
  const encodedMemoGroupNo = encodeURIComponent(String(group.n || ""));
  const hasMemo = !!String((markerMemos[getMarkerMemoDocKey(group.n)] || {}).text || "").trim();
  const rows = Array.isArray(group.rows) ? group.rows : [];

  const buckets = [];
  const bucketMap = new Map();

  getInfoRowEntries(group).forEach(({ row: r, index: i }) => {
    const key = String(r.addressGroupKey || normalizeAddressGroupKey(r.f, r.r) || `__empty_${i}`);
    if (!bucketMap.has(key)) {
      bucketMap.set(key, {
        key,
        indices: [],
        rows: []
      });
      buckets.push(bucketMap.get(key));
    }
    const bucket = bucketMap.get(key);
    bucket.indices.push(i);
    bucket.rows.push(r);
  });

  const items = buckets.map((bucket, bucketIndex) => {
    const first = bucket.rows[0] || {};
    const address = escapeHtml(getBaseAddressLabel(first.f, first.r) || "주소 없음");
    const commonValue = (field, isAddress = false) => getCommonInfoValue(bucket.rows, field, isAddress);
    const legacyGroupNo = group.grouping !== "coordinate-v1" ? group.n : "";
    const poleInfo = usesReinforcementRules() ? getReinforcementPoleInfo(bucket.rows, legacyGroupNo) : null;
    const inflowNoLabel = poleInfo ? "인입주전산화번호" : "인입주번호";
    const transformerNoLabel = poleInfo ? "변대전산화번호" : "변대전산화";
    const statusList = bucket.indices.map(idx => String(getRowStatus(group.n, idx, rows[idx]) || "").trim()).filter(Boolean);
    const uniqueStatuses = [...new Set(statusList)];
    const currentStatus = uniqueStatuses.length ? uniqueStatuses[0] : "";
    // 우측 상단 상태 배지는 Firebase 변경값이 아니라 엑셀/JSON 원본 현재상태(k)를 표시
    const originalStatus = [...new Set(bucket.rows.map(r => getOriginalRowStatus(r)).filter(Boolean))].join(" / ") || "-";
    const open = currentInfoOpenIndex === bucketIndex ? "block" : "none";
    const indexList = bucket.indices.join(",");
    const meterValues = bucket.rows.map((r, localIdx) => ({
      meter: r.m || "", apt: r.h || "", store: r.i || "", contract: r.c || "",
      rowIndex: bucket.indices[localIdx], canInstall: !!r.m && installTileByRow.has(r),
      status: getRowStatus(group.n, bucket.indices[localIdx], r)
    }));

    // 모든 시트의 작업자 계정은 세 가지 작업 처리 결과 중에서 선택합니다.
    let statusOptionsHtml = !isAdminUser() ? `
            ${currentStatus && !COMPLETION_STATUSES.includes(currentStatus) ? `<option value="${escapeHtml(currentStatus)}" style="color:${getStatusTextColor(currentStatus)}" selected disabled>${escapeHtml(getStatusOptionLabel(currentStatus))} (현재상태)</option>` : ""}
            ${COMPLETION_STATUSES.map(status => `<option value="${status}" style="color:${getStatusTextColor(status)}" ${currentStatus === status ? "selected" : ""}>${getStatusOptionLabel(status)}</option>`).join("")}
      ` : getWorkStatusOptions() ? buildWorkStatusOptions(currentStatus) : `
            <option value="" ${!currentStatus ? "selected" : ""}>상태없음</option>
            <option value="긴급" ${currentStatus === "긴급" ? "selected" : ""}>⚫ 긴급</option>
            <option value="계기교체(1순위)" ${currentStatus === "계기교체(1순위)" ? "selected" : ""}>🔴 계기교체(1순위)</option>
            <option value="계기교체(2순위)" ${currentStatus === "계기교체(2순위)" ? "selected" : ""}>🟣 계기교체(2순위)</option>
            <option value="계기교체(3순위)" ${currentStatus === "계기교체(3순위)" ? "selected" : ""}>🟡 계기교체(3순위)</option>
            <option value="모뎀설치" ${currentStatus === "모뎀설치" ? "selected" : ""}>🟢 모뎀설치</option>
            <option value="작업불가" ${currentStatus === "작업불가" ? "selected" : ""}>🟤 작업불가</option>
            <option value="재방문" style="color:${getStatusTextColor("재방문")}" ${currentStatus === "재방문" ? "selected" : ""}>● 재방문</option>
      `;
    if (uniqueStatuses.length > 1) {
      statusOptionsHtml = `<option value="" selected disabled>상태 혼합 (${escapeHtml(uniqueStatuses.join(" / "))})</option>` +
        statusOptionsHtml.replace(/ selected(?=[ >])/g, "");
    }

    return `
      <div style="border:1px solid #ececec;border-radius:12px;padding:10px;margin-bottom:10px;background:#fafafa;">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
          <div style="flex:1;font-size:13px;line-height:1.45;word-break:break-word;">${address}</div>
          <div style="flex-shrink:0;max-width:100%;display:flex;flex-direction:column;align-items:flex-end;">
            <div style="font-size:11px;padding:4px 8px;border-radius:999px;background:#f1f5f9;color:#334155;word-break:break-word;">${escapeHtml(originalStatus)}</div>
          </div>
        </div>

        <div class="kdn-status-actions">
          <button onclick="showDetail(${bucketIndex})"
            style="border:none;background:#111827;color:#fff;padding:7px 10px;border-radius:10px;font-size:12px;cursor:pointer;">
            정보확인
          </button>

          <select onchange="changeGroupedStatus('${escapeHtml(group.n)}', '${indexList}', this.value)"
            style="height:32px;border:1px solid #d1d5db;border-radius:8px;padding:0 8px;font-size:12px;background:#fff;color:${uniqueStatuses.length === 1 ? getStatusTextColor(currentStatus) : "#374151"};">
            ${statusOptionsHtml}
          </select>
          <button type="button" class="kdn-partial-button" aria-haspopup="dialog">부분변경</button>
          ${isAdminUser() ? renderStatusChangeDetails(getBucketStatusChange(group, bucket)) : ""}
        </div>

        <div id="detail-${bucketIndex}" class="detail-box"
          style="display:${open};margin-top:8px;padding:10px;border:1px solid #e5e7eb;border-radius:10px;background:#fff;font-size:12px;line-height:1.6;word-break:break-word;">
          ${["high_voltage","low_voltage","low_construction"].includes(activeWorkType)?
            renderGroupedMeterDetails(bucket,group,meterValues,reinforcementSheetHeadings):
            usesReinforcementRules() && reinforcementSheetHeadings ?
            renderReinforcementSheetDetails(reinforcementSheetHeadings, bucket.rows, meterValues) : `
          <div class="common-meter-info">
            ${infoRowWithCopy("인입주명", commonValue("inflowName") || group.b || "-", "인입주명")}
            ${infoRowWithCopy(inflowNoLabel, (poleInfo?.inflowNo ?? (commonValue("inflowNo") || legacyGroupNo)) || "-", inflowNoLabel)}
            ${infoRowWithCopy("지번주소", commonValue("f", true) || "-", "지번주소")}
            ${infoRowWithCopy("도로명주소", commonValue("r", true) || "-", "도로명주소")}
            ${infoRowWithCopy(transformerNoLabel, (poleInfo?.transformerNo ?? commonValue("n2")) || "-", transformerNoLabel)}
            ${infoRowWithCopy("변대주명", commonValue("o") || "-", "변대주명")}
            ${commonValue("j") ? `<div style="margin-bottom:10px;"><strong>비고:</strong> ${escapeHtml(commonValue("j"))}</div>` : ""}
          </div>
          ${infoRowsWithIndividualCopy("계기번호", meterValues, "계기번호")}
          ${renderExtraWorkDetails(bucket)}
          `}
        </div>
      </div>
    `;
  }).join("");

  panel.innerHTML = `
    <div style="height:5px;width:42px;border-radius:999px;background:#d1d5db;margin:8px auto 0;"></div>
    <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px 8px;border-bottom:1px solid #eef2f7;gap:8px;">
      <div class="kdn-marker-title" style="font-size:15px;font-weight:700;line-height:1.35;word-break:break-word;padding-right:10px;">
        ${titleAddress}
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
        <button type="button" onclick="openMarkerMemoPopup('${encodedMemoGroupNo}')"
          style="border:1px solid ${hasMemo ? "#0891b2" : "#d1d5db"};background:${hasMemo ? "#ecfeff" : "#fff"};color:${hasMemo ? "#0e7490" : "#111827"};padding:7px 9px;border-radius:9px;font-size:12px;font-weight:800;cursor:pointer;">
          메모${hasMemo ? " ✓" : ""}
        </button>
        <button onclick="closeInfo()"
          style="width:34px;height:34px;border:none;border-radius:999px;background:#f3f4f6;font-size:18px;cursor:pointer;flex-shrink:0;">
          ×
        </button>
      </div>
    </div>
    <div style="overflow-y:auto;-webkit-overflow-scrolling:touch;padding:12px 14px 16px;max-height:calc(62vh - 58px);">
      ${items || '<div style="text-align:center;color:#6b7280;font-size:13px;padding:12px 0;">표시할 정보가 없습니다.</div>'}
      <div style="font-size:11px;color:#6b7280;margin-top:4px;">상태를 선택하면 해당 주소 묶음에 표시된 계기들에 함께 적용됩니다.</div>
    </div>
  `;
  panel.style.display = "flex";
  enhanceStatusPickers(panel);
  panel.querySelectorAll(".kdn-partial-button").forEach(button => {
    button.onclick = () => openPartialStatusPopup(group.n);
  });
  panel.querySelectorAll("[data-install-meter]").forEach(button => {
    button.onclick = async () => {
      const context=window.KDN_CONTEXT, index=Number(button.dataset.installMeter), row=group.rows?.[index];
      if(activeWorkType!=="high_voltage" || !canAccessGroup(group) || !canAccessRow(row) || !installTileByRow.has(row) || !context?.api)return;
      button.disabled=true;
      try {
        const {openInstall}=await import("./install-form.js?v=77-aim");
        if(activeWorkType!=="high_voltage" || currentGroupNo!==group.n || window.KDN_CONTEXT?.uid!==context.uid)return;
        openInstall({meter:row.m,api:context.api,target:{group:group.n,index,tile:installTileByRow.get(row)},onSaved:()=>{
          if(activeWorkType!=="high_voltage" || window.KDN_CONTEXT?.uid!==context.uid)return;
          statusOverrides[getStableRowKey(group.n,index,row)]="모뎀설치";
          try{saveOverrides();}catch(error){console.warn("로컬 작업 상태를 저장하지 못했습니다.",error);}
          if(currentGroupNo===group.n)renderInfo(group);
          void refresh();
        }});
      } catch(error){alert("어플작성 화면을 열지 못했습니다. "+error.message);}
      finally{button.disabled=false;}
    };
  });
}

window.changeGroupedStatus = async function(groupNo, indexList, value) {
  const indices = [...new Set(String(indexList ?? "")
    .split(",")
    .filter(v => v.trim() !== "")
    .map(v => Number(v))
  )];

  // 화면 밖에서 호출해도 작업자 계정은 세 가지 처리 결과만 저장합니다.
  if (!isAdminUser() && !COMPLETION_STATUSES.includes(value)) {
    alert("작업자 계정은 모뎀설치, 작업불가 또는 재방문으로만 변경할 수 있습니다.");
    const currentGroup = groupMap.get(groupNo);
    if (currentGroup) renderInfo(currentGroup);
    return;
  }

  const previous = { ...statusOverrides };

  const group = groupMap.get(groupNo);

  if (!canAccessGroup(group)) {
    alert("담당 권역/지사만 상태 변경할 수 있습니다.");
    return;
  }

  if (!indices.length || indices.some(idx => !Number.isInteger(idx) || !group.rows?.[idx])) {
    alert("변경할 계기 정보를 확인하세요.");
    return;
  }
  if (indices.some(idx => !canAccessRow(group.rows[idx]))) {
    alert("본인에게 할당된 계기 또는 미할당 계기만 상태 변경할 수 있습니다.");
    return;
  }

  indices.forEach(idx => {
    const row = group && Array.isArray(group.rows) ? group.rows[idx] : {};
    const key = getStableRowKey(groupNo, idx, row);
    statusOverrides[key] = value;
  });
  saveOverrides();

  if (group) {
    const marker = markerMap.get(groupNo);
    if (marker) updateMarkerAppearance(marker, group);
    renderInfo(group);
  }
  refresh();

  try {
    await Promise.all(indices.map(idx => {
      const row = group && Array.isArray(group.rows) ? group.rows[idx] : {};
      return saveRemoteOverride(groupNo, idx, row, value);
    }));
  } catch (e) {
    statusOverrides = previous;
    saveOverrides();
    if (group) renderInfo(group);
    refresh();
    if (String(e.message || "") !== "not-authenticated") {
      alert("상태 저장 실패: Firebase 권한/네트워크를 확인하세요.");
    }
  }
};

window.changeRowStatus = function(groupNo, idx, value) {
  window.changeGroupedStatus(groupNo, String(idx), value);
};


function clearLatestUpdateLabel() {
  if (latestUpdateOverlay) {
    latestUpdateOverlay.setMap(null);
    latestUpdateOverlay = null;
  }
}

function createWorkerLabelContent(userId) {
  const content = document.createElement("div");
  content.style.position = "relative";
  content.style.transform = "translateY(-30px)";
  content.style.background = "#111827";
  content.style.color = "#ffffff";
  content.style.border = "2px solid #ffffff";
  content.style.borderRadius = "999px";
  content.style.padding = "5px 9px";
  content.style.fontSize = "12px";
  content.style.fontWeight = "700";
  content.style.lineHeight = "1";
  content.style.whiteSpace = "nowrap";
  content.style.boxShadow = "0 4px 14px rgba(0,0,0,0.22)";
  content.style.pointerEvents = "none";
  content.textContent = userId;

  const tail = document.createElement("div");
  tail.style.position = "absolute";
  tail.style.left = "50%";
  tail.style.bottom = "-7px";
  tail.style.transform = "translateX(-50%) rotate(45deg)";
  tail.style.width = "10px";
  tail.style.height = "10px";
  tail.style.background = "#111827";
  tail.style.borderRight = "2px solid #ffffff";
  tail.style.borderBottom = "2px solid #ffffff";
  content.appendChild(tail);

  return content;
}

function clearAdminWorkerLocationLabels() {
  adminWorkerLocationOverlays.forEach(overlay => overlay.setMap(null));
  adminWorkerLocationOverlays = [];
}

async function showAdminWorkerLocationLabels(region) {
  if (!isAdminUser()) return;
  adminWorkerLocationRegion = region;
  clearAdminWorkerLocationLabels();

  if (!region) {
    updateAdminRegionButtonState();
    return;
  }

  await loadAllTiles();

  const workersByRegion = getWorkersByRegion();
  const workers = workersByRegion[region] || [];

  workers.forEach(userId => {
    const update = getWorkerLastUpdate(userId);
    if (!update || !update.groupNo) return;

    const group = findGroupForUpdate(update);
    if (!group) return;

    const overlay = new kakao.maps.CustomOverlay({
      position: new kakao.maps.LatLng(group.y, group.x),
      content: createWorkerLabelContent(userId),
      yAnchor: 1.1,
      zIndex: 10001
    });

    overlay.setMap(map);
    adminWorkerLocationOverlays.push(overlay);
  });

  updateAdminRegionButtonState();
}

async function toggleActiveWorkTypeWorkerLocations() {
  if (!isAdminUser() || usesRegionAssignment()) return;
  if (requiresMapBranch() && !hasActiveBranchFilter()) {
    alert("먼저 지사를 선택하세요.");
    return;
  }

  // 같은 버튼을 다시 누르면 작업자 위치 말풍선을 해제합니다.
  if (adminWorkerLocationRegion === activeWorkType && adminWorkerLocationOverlays.length) {
    adminWorkerLocationRegion = null;
    clearAdminWorkerLocationLabels();
    updateAdminRegionButtonState();
    return;
  }

  const requestPart = activeWorkType;
  adminWorkerLocationRegion = requestPart;
  clearAdminWorkerLocationLabels();
  await loadAllTiles();
  if (activeWorkType !== requestPart || adminWorkerLocationRegion !== requestPart) return;

  getWorkersForActiveWorkType().forEach(userId => {
    const update = getWorkerLastUpdate(userId);
    if (!update || !update.groupNo) return;
    const group = findGroupForUpdate(update);
    if (!group || (requiresMapBranch() && !filterByRegionAndBranch([group]).length)) return;

    const overlay = new kakao.maps.CustomOverlay({
      position: new kakao.maps.LatLng(group.y, group.x),
      content: createWorkerLabelContent(userId),
      yAnchor: 1.1,
      zIndex: 10001
    });
    overlay.setMap(map);
    adminWorkerLocationOverlays.push(overlay);
  });
  updateAdminRegionButtonState();
}

function toggleAdminWorkerRegion(region) {
  if (!isAdminUser()) return;
  if (adminWorkerLocationRegion === region && adminWorkerLocationOverlays.length) {
    adminWorkerLocationRegion = null;
    clearAdminWorkerLocationLabels();
    updateAdminRegionButtonState();
    return;
  }
  showAdminWorkerLocationLabels(region);
}

function updateAdminRegionButtonState() {
  if (!adminWorkerLocationButtonsBox) return;
  adminWorkerLocationButtonsBox.querySelectorAll("[data-admin-map-region]").forEach(btn => {
    const active = adminWorkerLocationRegion === btn.getAttribute("data-admin-map-region") && adminWorkerLocationOverlays.length;
    btn.style.background = active ? "#111827" : "#ffffff";
    btn.style.color = active ? "#ffffff" : "#111827";
    btn.style.borderColor = active ? "#111827" : "#e5e7eb";
  });
  adminWorkerLocationButtonsBox.querySelectorAll("[data-admin-worktype-location]").forEach(btn => {
    const active = adminWorkerLocationRegion === btn.getAttribute("data-admin-worktype-location") && adminWorkerLocationOverlays.length;
    btn.style.background = active ? "#111827" : "#ffffff";
    btn.style.color = active ? "#ffffff" : "#111827";
    btn.style.borderColor = active ? "#111827" : "#e5e7eb";
  });
}

function removeAdminWorkerLocationButtons() {
  const old = document.getElementById("kdnAdminRegionButtons");
  if (old) old.remove();
  adminWorkerLocationButtonsBox = null;
}

function renderAdminWorkerLocationButtons() {
  removeAdminWorkerLocationButtons();
  if (!isAdminUser()) return;

  const box = document.createElement("div");
  box.id = "kdnAdminRegionButtons";
  box.style.position = "fixed";
  box.style.right = "10px";
  box.style.bottom = "94px";
  box.style.zIndex = "13";
  box.style.display = "flex";
  box.style.flexDirection = "column";
  box.style.gap = "6px";
  box.style.alignItems = "flex-end";

  // 저압/고압은 권역이 없으므로 지도 위에 작업자 위치 확인 버튼 1개만 표시합니다.
  if (!usesRegionAssignment()) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "작업자 위치";
    btn.style.border = "1px solid #e5e7eb";
    btn.style.borderRadius = "999px";
    btn.style.background = "#ffffff";
    btn.style.color = "#111827";
    btn.style.fontSize = "12px";
    btn.style.fontWeight = "900";
    btn.style.padding = "8px 12px";
    btn.style.boxShadow = "0 4px 14px rgba(0,0,0,0.14)";
    btn.style.cursor = "pointer";
    btn.setAttribute("data-admin-worktype-location", activeWorkType);
    btn.onclick = () => toggleActiveWorkTypeWorkerLocations();
    box.appendChild(btn);
    document.body.appendChild(box);
    adminWorkerLocationButtonsBox = box;
    return;
  }

  Object.keys(REGION_BRANCHES).forEach(region => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("data-admin-map-region", region);
    btn.textContent = region;
    btn.style.border = "1px solid #e5e7eb";
    btn.style.borderRadius = "999px";
    btn.style.background = "#ffffff";
    btn.style.color = "#111827";
    btn.style.fontSize = "12px";
    btn.style.fontWeight = "900";
    btn.style.padding = "7px 10px";
    btn.style.boxShadow = "0 4px 14px rgba(0,0,0,0.14)";
    btn.style.cursor = "pointer";
    btn.onclick = () => toggleAdminWorkerRegion(region);
    box.appendChild(btn);
  });

  document.body.appendChild(box);
  adminWorkerLocationButtonsBox = box;
  updateAdminRegionButtonState();
}



function clearMarkers() {
  markerRenderGeneration += 1;
  // markerMap also owns markers from a render that has not finished yet.
  markerMap.forEach(m => m.setMap(null));
  markers = [];
  markerMap.clear();
  if (markerCountEl) markerCountEl.removeAttribute("aria-busy");
  clearLatestUpdateLabel();
}
function inBounds(g, bounds) {
  return g.y >= bounds.minLat && g.y <= bounds.maxLat && g.x >= bounds.minLng && g.x <= bounds.maxLng;
}
function getPlainBounds() {
  const b = map.getBounds();
  const sw = b.getSouthWest();
  const ne = b.getNorthEast();
  return { minLat: sw.getLat(), maxLat: ne.getLat(), minLng: sw.getLng(), maxLng: ne.getLng() };
}
function intersects(a, b) {
  return !(a.maxLat < b.minLat || a.minLat > b.maxLat || a.maxLng < b.minLng || a.minLng > b.maxLng);
}

// Zero is an Excel missing-coordinate placeholder in this Korea field-work map.
function isUsableMapCoordinate(lat, lng) {
  return typeof lat === "number" && typeof lng === "number" &&
    Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0 &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function getSafeAreaBounds(branchNames) {
  const selected = new Set(branchNames);
  let result = null;
  const add = (lat, lng) => {
    if (!isUsableMapCoordinate(lat, lng)) return;
    if (!result) result = { minLat: lat, maxLat: lat, minLng: lng, maxLng: lng };
    else {
      result.minLat = Math.min(result.minLat, lat);
      result.maxLat = Math.max(result.maxLat, lat);
      result.minLng = Math.min(result.minLng, lng);
      result.maxLng = Math.max(result.maxLng, lng);
    }
  };
  // Rebuild from loaded meter locations so an old branches.json containing 0 cannot move the map.
  for (const group of groups) {
    if (canAccessGroup(group) && getGroupBranches(group).some(name => selected.has(name))) {
      add(group.y, group.x);
    }
  }
  if (result) return result;
  for (const branch of branchMeta) {
    if (!selected.has(branch.name)) continue;
    if (isUsableMapCoordinate(branch.minLat, branch.minLng) &&
        isUsableMapCoordinate(branch.maxLat, branch.maxLng) &&
        branch.minLat <= branch.maxLat && branch.minLng <= branch.maxLng) {
      add(branch.minLat, branch.minLng);
      add(branch.maxLat, branch.maxLng);
    } else {
      // Legacy index may still have a valid median center even if its extent is invalid.
      add(branch.lat, branch.lng);
    }
  }
  return result;
}

const installTileByRow = new WeakMap();
let complaintScope=null, complaintClick=0, complaintDialogOpen=false, complaintActivity=0;
let complaintWarmTimer, complaintWarningTimer;
function getComplaintScope() {
  const session=window.KDN_CONTEXT;
  if(!session?.api||!["worker","admin"].includes(session.me?.role))return null;
  if(complaintScope?.session!==session||complaintScope.part!==activeWorkType||complaintScope.dataset!==loadedTiles){
    complaintScope?.cache.clear();
    complaintScope={session,part:activeWorkType,dataset:loadedTiles,cache:createComplaintTileCache(session.api,activeWorkType)};
  }
  return complaintScope;
}
function prefetchViewportComplaints(){
  const scope=getComplaintScope();
  if(!scope||document.hidden||!markerMap.size||Date.now()-complaintActivity>120000)return;
  const bounds=getPlainBounds();
  const files=tileMeta.filter(t=>loadedTiles.has(t.file)&&intersects(t,bounds)).slice(0,12).map(t=>resolveDataFile(t.file));
  if(files.length)void scope.cache.load(files).catch(()=>{});
}
function showComplaintCheckError(){
  const id="kdn-complaint-check-error";
  let warning=document.getElementById(id);
  if(!warning){
    warning=document.createElement("div");
    warning.id=id;
    warning.setAttribute("role","alert");
    warning.style.cssText="position:fixed;bottom:52px;left:12px;z-index:10020;max-width:calc(100% - 24px);padding:10px;background:#fff4d5;border:1px solid #957128;border-radius:8px;color:#3b2d12;font:14px sans-serif";
    document.body.append(warning);
  }
  warning.textContent="민원을 확인하지 못했습니다. 연결을 확인한 뒤 마커를 다시 눌러 주세요.";
  clearTimeout(complaintWarningTimer);
  complaintWarningTimer=setTimeout(()=>warning.remove(),6500);
}
function mergeLoadedGroup(incoming) {
  if (!incoming?.n || !Array.isArray(incoming.rows) ||
      !isUsableMapCoordinate(incoming.y, incoming.x)) return;
  const fragmented = incoming.rowOffset !== undefined || incoming.rowTotal !== undefined;
  if (fragmented && (!Number.isSafeInteger(incoming.rowOffset) || incoming.rowOffset < 0 ||
      !Number.isSafeInteger(incoming.rowTotal) || incoming.rowTotal < incoming.rowOffset + incoming.rows.length)) {
    throw new Error("분할된 계기 데이터의 행 위치가 올바르지 않습니다.");
  }

  let target = groupMap.get(incoming.n);
  if (!target) {
    if (fragmented) {
      const { rowOffset, rowTotal, ...base } = incoming;
      target = { ...base, rows: new Array(rowTotal) };
    } else {
      target = incoming;
    }
    groups.push(target);
    groupMap.set(target.n, target);
    groupIndexDirty = true;
  }
  if (fragmented) {
    // 조각이 거꾸로 도착하거나 재요청되어도 원래 행 인덱스와 기존 객체를 보존합니다.
    incoming.rows.forEach((row, index) => {
      const position = incoming.rowOffset + index;
      if (target.rows[position] === undefined) {
        target.rows[position] = row;
        groupIndexDirty = true;
      }
    });
  }
}

async function loadTiles(files) {
  const uniqueFiles = [...new Set(files || [])];
  const requestType = activeWorkType;
  const requestLoaded = loadedTiles;
  const requestLoading = loadingTiles;
  const isCurrentRequest = () => activeWorkType === requestType && loadedTiles === requestLoaded;

  for (const file of uniqueFiles) {
    if (!isCurrentRequest()) return;
    if (requestLoaded.has(file)) continue;

    if (!requestLoading.has(file)) {
      const expected = usesReinforcementRules(requestType) && reinforcementTileHashes.get(file);
      const tile = expected ? fetchCheckedReinforcementTile(file, expected) : fetchJsonFresh(resolveDataFile(file));
      const loadPromise = tile
        .then(d => {
          if (!isCurrentRequest()) return;
          if (expected) {
            if (d === null) {
              reinforcementTileFailures.add(file);
              showReinforcementTileWarning();
              return;
            }
            if (reinforcementTileFailures.delete(file)) showReinforcementTileWarning();
          }
          (Array.isArray(d) ? d : []).forEach(group => {
            if (Array.isArray(group?.rows))
              for (const row of group.rows) if (row && typeof row === "object") installTileByRow.set(row, resolveDataFile(file));
            mergeLoadedGroup(group);
          });
          requestLoaded.set(file, true);
        })
        .finally(() => {
          requestLoading.delete(file);
        });

      requestLoading.set(file, loadPromise);
    }

    await requestLoading.get(file);
  }

  if (isCurrentRequest() && groupIndexDirty) rebuildGroupMap();
}
function rebuildGroupMap() {
  groupIndexDirty = false;
  const deduped = new Map();
  for (const g of groups) {
    if (!g || !g.n) continue;
    if (!deduped.has(g.n)) deduped.set(g.n, g);
  }
  groupMap = deduped;
  groups = Array.from(groupMap.values());
  rowGroupMap = new Map();
  groups.forEach(group => (group.rows || []).forEach((row, idx) => {
    rowGroupMap.set(getStableRowKey(group.n, idx, row), group.n);
  }));
}
async function loadVisibleTiles() {
  const bounds = getPlainBounds();
  const files = tileMeta.filter(t => intersects(t, bounds)).map(t => t.file);
  await loadTiles(files);
}
async function loadAllTiles() {
  await loadTiles(tileMeta.map(t => t.file));
}

function getGroupSearchText(group) {
  const rowText = getVisibleRowEntries(group).flatMap(({ row: r, index }) => [
    r.inflowNo || "", r.inflowName || "", r.n2 || "", r.o || "", r.f || "", r.r || "",
    r.h || "", r.i || "", r.j || "", r.c || "", r.m || "", r.applicant || "",
    r.applicantPhone || "", r.contractPower ?? "", r.purpose || "", r.customerName || "", r.customerPhone1 || "", r.customerPhone2 || "",
    r.meterReader || "", r.meterReaderPhone || "", r.request || "", r.modemMac || "",
    getRowStatus(group.n, index, r) || ""
  ]);
  return [...getGroupBranches(group), group.n || "", isAssignmentRestricted() ? "" : (group.b || ""),
    ...rowText].join(" ").toLowerCase();
}

function filterGroups() {
  if (requiresMapBranch() && !hasActiveBranchFilter()) return [];
  const selectedStatuses = getSelectedValues("statusFilterCheck");
  const query = (appliedSearchQuery || "").trim().toLowerCase();
  const bounds = getPlainBounds();

  let source = groups.filter(canAccessGroup);
  const filteredArea = hasActiveBranchFilter() || hasActiveRegionFilter();
  const allStatus = !selectedStatuses.length || selectedStatuses.includes("all");

  if (!filteredArea) {
    if (usesReinforcementRules() && !query && map.getLevel() > MIN_LEVEL_ALL) return [];
    if (!query) {
      source = source.filter(g => inBounds(g, bounds));
    }
  } else {
    source = filterByRegionAndBranch(source);
  }

  if (!allStatus) {
    source = source.filter(g => selectedStatuses.includes(getGroupColor(g)));
  }

  if (query) {
    source = source.filter(g => getGroupSearchText(g).includes(query));
  }

  return source;
}


function getMeterCountBaseGroups() {
  if (requiresMapBranch() && !hasActiveBranchFilter()) return [];
  const query = (appliedSearchQuery || "").trim().toLowerCase();

  let source = groups.filter(canAccessGroup);

  if (hasActiveBranchFilter() || hasActiveRegionFilter()) {
    source = filterByRegionAndBranch(source);
  }

  if (query) {
    source = source.filter(g => getGroupSearchText(g).includes(query));
  }

  return source;
}

async function drawMarkers(items, refreshId = refreshGeneration, dataset = loadedTiles) {
  const renderId = ++markerRenderGeneration;
  const userId = currentUser?.uid;
  const isCurrent = () => renderId === markerRenderGeneration &&
    refreshId === refreshGeneration && dataset === loadedTiles && userId === currentUser?.uid;
  if (!isCurrent()) return;
  clearLatestUpdateLabel();

  // Selection/counts cover the complete filtered dataset. Only actual marker objects
  // are restricted to the viewport, so off-screen rows never consume a display limit.
  const bounds = getPlainBounds();
  const matchedItems = [], visibleItems = [], matchedIds = new Set(), colors = new Map();
  let sliceStarted = performance.now(), steps = 0, painted = 0;
  const needsPause = () => ++steps >= MARKER_RENDER_BATCH ||
    performance.now() - sliceStarted >= MARKER_RENDER_BUDGET_MS;
  const pause = async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
    sliceStarted = performance.now(); steps = 0;
    return isCurrent();
  };
  const progress = text => {
    if (markerCountEl) {
      markerCountEl.setAttribute("aria-busy", "true");
      markerCountEl.textContent = text;
    }
  };

  for (const g of items) {
    if (!isCurrent()) return;
    if (canAccessGroup(g) && !matchedIds.has(g.n) && isUsableMapCoordinate(g.y, g.x)) {
      const color = getGroupColor(g);
      if (color) {
        matchedIds.add(g.n); matchedItems.push(g);
        if (inBounds(g, bounds)) { visibleItems.push(g); colors.set(g.n, color); }
      }
    }
    if (needsPause()) {
      progress("마커 표시 준비 중…");
      if (!await pause()) return;
    }
  }

  // Retire off-screen markers first, keeping the objects for markers that remain visible.
  const retained = new Set(visibleItems.map(g => g.n));
  for (const [groupNo, marker] of markerMap) {
    if (!isCurrent()) return;
    if (!retained.has(groupNo)) { marker.setMap(null); markerMap.delete(groupNo); }
    if (needsPause()) {
      progress("마커 표시 중…");
      if (!await pause()) return;
    }
  }

  for (const g of visibleItems) {
    if (!isCurrent()) return;
    const color = colors.get(g.n);
    let marker = markerMap.get(g.n);
    if (!marker) {
      const groupNo = g.n;
      marker = new kakao.maps.Marker({
        position: new kakao.maps.LatLng(g.y, g.x),
        image: getGroupMarkerImage(g, color),
        clickable: true,
        zIndex: g.n === selectedMarkerGroupNo ? 10000 : 0
      });
      kakao.maps.event.addListener(marker, "click", async function () {
        const current = groupMap.get(groupNo);
        if (!current || !canAccessGroup(current) || complaintDialogOpen) return;
        const ticket=++complaintClick, scope=getComplaintScope();
        complaintActivity=Date.now();
        document.getElementById("kdn-complaint-check-error")?.remove();
        if(scope){
          const stillSelected=()=>ticket===complaintClick&&getComplaintScope()===scope&&markerMap.get(groupNo)===marker;
          const files=[...new Set(getVisibleRowEntries(current).map(({row})=>installTileByRow.get(row)).filter(Boolean))];
          try {
            let items=scope.cache.peek(groupNo,files);
            if(items===null){
              await scope.cache.load(files);
              if(!stillSelected())return;
              items=scope.cache.peek(groupNo,files);
              if(items===null)throw Error("missing complaint coverage");
            }
            if(items.length){
              const {confirmMarkerComplaints}=await import("./complaints.js?v=77-viewport");
              if(!stillSelected()||complaintDialogOpen)return;
              closeInfo();
              complaintDialogOpen=true;
              try{if(!await confirmMarkerComplaints(items))return;}
              finally{complaintDialogOpen=false;}
              if(!stillSelected())return;
            }
          } catch {
            if(stillSelected())showComplaintCheckError();
            return;
          }
        }
        const latest=groupMap.get(groupNo);
        if(!latest||!canAccessGroup(latest))return;
        selectedMarkerGroupNo = groupNo;
        refreshMarkerSelection();
        renderInfo(latest);
      });
      marker.setMap(map);
      markerMap.set(g.n, marker);
    } else {
      const position = marker.getPosition();
      if (position.getLat() !== g.y || position.getLng() !== g.x) {
        marker.setPosition(new kakao.maps.LatLng(g.y, g.x));
      }
      updateMarkerAppearance(marker, g, color);
    }
    painted += 1;
    if (needsPause()) {
      progress("마커 표시 중 " + painted.toLocaleString() + " / " + visibleItems.length.toLocaleString() + "개");
      if (!await pause()) return;
    }
  }

  if (!isCurrent()) return;
  markers = visibleItems.map(g => markerMap.get(g.n));
  complaintActivity=Date.now();
  clearTimeout(complaintWarmTimer);
  if(visibleItems.length)complaintWarmTimer=setTimeout(prefetchViewportComplaints,100);
  // Panning changes visible marker objects, not the selected branch's total counts.
  updateMarkerCount(matchedItems, getMeterCountBaseGroups());
  updateStatusSummary(matchedItems);
  if (markerCountEl) markerCountEl.removeAttribute("aria-busy");

  if (currentGroupNo) {
    const found = matchedItems.find(g => g.n === currentGroupNo);
    if (found) renderInfo(found);
    else closeInfo();
  }
}

async function refresh() {
  markerRenderGeneration += 1;
  const generation = ++refreshGeneration;
  const dataset = loadedTiles;
  if (requiresMapBranch() && !hasActiveBranchFilter()) {
    await drawMarkers([], generation, dataset);
    return;
  }
  const selectedStatuses = getSelectedValues("statusFilterCheck");
  const query = (appliedSearchQuery || "").trim();
  const filteredArea = hasActiveBranchFilter() || hasActiveRegionFilter();
  const filteredStatus = selectedStatuses.length && !selectedStatuses.includes("all");

  if (!usesReinforcementRules() || query || filteredStatus || filteredArea) {
    await loadAllTiles();
  } else {
    await loadVisibleTiles();
  }

  // A newer filter/part/snapshot request owns the final display.
  if (generation !== refreshGeneration || dataset !== loadedTiles) return;
  await drawMarkers(filterGroups(), generation, dataset);
}

async function onAreaFilterChange() {
  closeInfo();
  const query = (appliedSearchQuery || "").trim();
  const targetBranchNames = getActiveMapBranches();

  if (!targetBranchNames.length && !query) {
    map.setCenter(new kakao.maps.LatLng(DEFAULT_CENTER.lat, DEFAULT_CENTER.lng));
    map.setLevel(DEFAULT_LEVEL);
    await refresh();
    return;
  }

  await loadAllTiles();
  if (targetBranchNames.length) {
    const area = getSafeAreaBounds(targetBranchNames);
    if (!area) {
      map.setCenter(new kakao.maps.LatLng(DEFAULT_CENTER.lat, DEFAULT_CENTER.lng));
      map.setLevel(DEFAULT_LEVEL);
    } else if (area.minLat === area.maxLat && area.minLng === area.maxLng) {
      map.setCenter(new kakao.maps.LatLng(area.minLat, area.minLng));
      map.setLevel(5);
    } else {
      map.setBounds(new kakao.maps.LatLngBounds(
        new kakao.maps.LatLng(area.minLat, area.minLng),
        new kakao.maps.LatLng(area.maxLat, area.maxLng)
      ));
    }
  }

  await refresh();
}

async function onBranchChange() {
  if (requiresMapBranch()) {
    adminWorkerLocationRegion = null;
    clearAdminWorkerLocationLabels();
    updateAdminRegionButtonState();
    if (!hasActiveBranchFilter()) {
      closeInfo();
      await refresh();
      return;
    }
  }
  await onAreaFilterChange();
}


let workerViewport;

function getWorkerViewportKey(uid = currentUser?.uid) {
  const context = window.KDN_CONTEXT;
  return uid && context?.uid === uid && context.me?.role === "worker" &&
    !context.me.blocked && context.me.parts?.includes(activeWorkType)
    ? `kdn_worker_viewport_v1:${encodeURIComponent(uid)}:${activeWorkType}` : null;
}

function init() {
  ensureInfoPanel();

  workerViewport = createWorkerViewport({
    read: key => localStorage.getItem(key),
    write: (key, value) => localStorage.setItem(key, value),
    key: getWorkerViewportKey,
    capture: () => {
      const center = map.getCenter();
      return { lat: center.getLat(), lng: center.getLng(), level: map.getLevel() };
    },
    restore: ({ lat, lng, level }) => {
      map.setLevel(level);
      map.setCenter(new kakao.maps.LatLng(lat, lng));
    }
  });
  const initialKey = getWorkerViewportKey(window.KDN_CONTEXT?.uid);
  const saved = workerViewport.read(initialKey);
  map = new kakao.maps.Map(document.getElementById("map"), {
    center: new kakao.maps.LatLng(saved?.lat ?? DEFAULT_CENTER.lat, saved?.lng ?? DEFAULT_CENTER.lng),
    level: saved?.level ?? DEFAULT_LEVEL
  });
  workerViewport.seed(initialKey);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) workerViewport.save();
    else {complaintActivity=Date.now();prefetchViewportComplaints();}
  });
  window.addEventListener("pagehide", workerViewport.save);
  setInterval(prefetchViewportComplaints,15000);

  Promise.all([
    fetchJsonFresh(resolveDataFile("tiles_index.json")),
    fetchJsonFresh(resolveDataFile("branches.json")).catch(() => [])
  ]).then(([tileData, branchData]) => {
    installTileIndex(tileData);
    branchMeta = Array.isArray(branchData) ? branchData : [];
    ensureUI();
    initAuthSync();
    refresh();
  });

  // Stop drawing an obsolete viewport while the user pans or changes zoom.
  kakao.maps.event.addListener(map, "bounds_changed", () => { markerRenderGeneration += 1; });
  const refreshAfterIdle = debounce(refresh, 120);
  kakao.maps.event.addListener(map, "idle", () => {
    workerViewport.save();
    refreshAfterIdle();
  });
}

init();
