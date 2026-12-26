// ============================================================================
// ECHO 23028 Morbidity & IMCI Reporting Engine (Daily / W1-W5 / Monthly)
// ============================================================================

const KEYS = {
  CASES: 'ECHO23028_CASES_V2',
  OPS: 'ECHO23028_DAILY_OPS_V2',
  REFS: 'ECHO23028_STANDALONE_REFS_V2',
  COMMENTS: 'ECHO23028_DIAG_COMMENTS_V2',
  FACILITY: 'ECHO23028_FACILITY_V2',
  PINS: 'ECHO23028_PINS_V2',
  DEVICE_ID: 'ECHO23028_DEVICE_ID_V1',
  MEMBER_NAME: 'ECHO23028_MEMBER_NAME_V1',
  CYCLES: 'ECHO23028_CYCLES_V1',
  GEMINI_KEY: 'ECHO23028_GEMINI_API_KEY_V1',
  GEMINI_MODEL: 'ECHO23028_GEMINI_MODEL_V3',
  GEMINI_MODELS_CACHE: 'ECHO23028_GEMINI_MODELS_CACHE_V1',
  GEMINI_SCAN_STATS: 'ECHO23028_GEMINI_SCAN_STATS_V1',
  GEMINI_THINKING_CACHE: 'ECHO23028_GEMINI_THINKING_CACHE_V1',
  MERGE_BATCHES: 'ECHO23028_MERGE_BATCHES_V1'
};

let deviceId = '';
let teamMemberName = '';

function getOrCreateDeviceId() {
  if (deviceId) return deviceId;
  try {
    const saved = localStorage.getItem(KEYS.DEVICE_ID);
    if (saved && saved.trim()) { deviceId = saved.trim(); return deviceId; }
  } catch (e) {}
  deviceId = 'DEV_' + Date.now().toString(36).toUpperCase() + '_' + Math.random().toString(36).slice(2, 6).toUpperCase();
  try { localStorage.setItem(KEYS.DEVICE_ID, deviceId); } catch (e) {}
  return deviceId;
}

function getCurrentMemberName() {
  if (teamMemberName && teamMemberName.trim()) return teamMemberName.trim();
  return (facility && facility.doctor && facility.doctor.trim()) ? facility.doctor.trim() : 'عضو الفريق';
}

function saveTeamMemberName(val) {
  teamMemberName = String(val || '').trim();
  try { localStorage.setItem(KEYS.MEMBER_NAME, teamMemberName); } catch (e) {}
  showToast('✅ تم تحديث اسمك في الفريق: ' + getCurrentMemberName());
}

function makeUniqueUid(prefix) {
  const dev = getOrCreateDeviceId();
  return `${dev}_${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

// Helper: keep dailyOps[date] totals synced from per-device breakdown (backward compatible)
function normalizeDailyOpsEntry(entry, fallbackDevId, fallbackName) {
  const e = entry || {};
  const out = { triageF: 0, triageM: 0, ghoF: 0, ghoM: 0, byDevice: {} };
  if (e.byDevice && typeof e.byDevice === 'object' && Object.keys(e.byDevice).length > 0) {
    Object.entries(e.byDevice).forEach(([dev, v]) => {
      if (!v || typeof v !== 'object') return;
      const item = {
        name: String(v.name || fallbackName || dev),
        triageF: Math.max(0, Number(v.triageF) || 0),
        triageM: Math.max(0, Number(v.triageM) || 0),
        ghoF: Math.max(0, Number(v.ghoF) || 0),
        ghoM: Math.max(0, Number(v.ghoM) || 0),
        updatedAt: Number(v.updatedAt) || 0
      };
      if (v.batchId) item.batchId = String(v.batchId);
      out.byDevice[dev] = item;
    });
  } else {
    const tf = Math.max(0, Number(e.triageF) || 0);
    const tm = Math.max(0, Number(e.triageM) || 0);
    const gf = Math.max(0, Number(e.ghoF) || 0);
    const gm = Math.max(0, Number(e.ghoM) || 0);
    if (tf + tm + gf + gm > 0) {
      const key = fallbackDevId || getOrCreateDeviceId();
      const item = {
        name: String(fallbackName || getCurrentMemberName()),
        triageF: tf, triageM: tm, ghoF: gf, ghoM: gm,
        updatedAt: Number(e.updatedAt) || 0
      };
      if (e.batchId) item.batchId = String(e.batchId);
      out.byDevice[key] = item;
    }
  }
  recalcDailyOpsTotals(out);
  return out;
}

function recalcDailyOpsTotals(opsEntry) {
  let tf = 0, tm = 0, gf = 0, gm = 0;
  Object.values(opsEntry.byDevice || {}).forEach(v => {
    tf += Math.max(0, Number(v.triageF) || 0);
    tm += Math.max(0, Number(v.triageM) || 0);
    gf += Math.max(0, Number(v.ghoF) || 0);
    gm += Math.max(0, Number(v.ghoM) || 0);
  });
  opsEntry.triageF = tf;
  opsEntry.triageM = tm;
  opsEntry.ghoF = gf;
  opsEntry.ghoM = gm;
  return opsEntry;
}

let allCases = [];
let dailyOps = {};       // { 'YYYY-MM-DD': { triageF, triageM, ghoF, ghoM } }
let standaloneRefs = []; // [{ uid, date, type, gender, ageGroup, cash, comment }]
let diagComments = {};   // { diagId: { hfmd: '', hfam: '' } }
let reportingCycles = {}; // { 'YYYY-MM': { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' } }
let mergeBatches = [];    // [{ id, mergedAt, sourceType, fileName, senderDeviceId, senderName, note, dateMin, dateMax, cycles, ... }]
let lastUndoMeta = null;
let lastUndoSnapshotStr = '';
let pendingMergeContext = null;
let activeBatchEditTarget = null;
let activeBatchPreviewTarget = null;
let pendingQualityExport = null;

let facility = {
  presetId: 'almaqayit',
  project: 'ECHO 23028',
  gov: 'Hajjah',
  dist: 'Abs',
  shortName: 'Almaqayit HU',
  clusterName: 'Almaqayit HU/الوحدة الصحية المقايط',
  doctor: 'Dr. AmirAl_maazi',
  title: 'HF Medical Doctor Officer'
};

let pinned = { caseType: false, specialGroup: false };
let editingUid = null;
let currentForm = {
  gender: '',
  ageGroup: '',
  caseType: 'New',
  benType: 'New',
  specialGroup: 'Host',
  diagId: null
};

// -------------------- أدوات مساعدة --------------------
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(window._tTimer);
  window._tTimer = setTimeout(() => { t.style.display = 'none'; }, 3400);
}

function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

function isFemaleCase(c) {
  return String(c.gender || '').toLowerCase().trim().startsWith('f');
}
function isMaleCase(c) { return !isFemaleCase(c); }

function getArabicDayName(dateStr) {
  const days = ['الأحد','الإثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'];
  const d = new Date(dateStr + 'T00:00:00');
  return isNaN(d) ? '' : days[d.getDay()];
}

// دورة الشهر التقريري (تدعم الضبط اليدوي لكل شهر، والافتراضي: من 26 الشهر السابق إلى 25 الشهر الحالي)
function getDefaultReportingMonthBounds(monthYYYYMM) {
  const [yr, mo] = String(monthYYYYMM || '').split('-').map(Number);
  const py = mo === 1 ? yr - 1 : yr;
  const pm = mo === 1 ? 12 : mo - 1;
  return {
    startISO: `${py}-${String(pm).padStart(2, '0')}-26`,
    endISO: `${yr}-${String(mo).padStart(2, '0')}-25`,
    isCustom: false
  };
}

function getAppReportingMonthBounds(monthYYYYMM) {
  const custom = reportingCycles && reportingCycles[monthYYYYMM];
  if (custom && custom.start && custom.end && custom.start <= custom.end) {
    return { startISO: custom.start, endISO: custom.end, isCustom: true };
  }
  return getDefaultReportingMonthBounds(monthYYYYMM);
}

function getAppReportingMonthForDate(dateStr) {
  const ds = String(dateStr || '').slice(0, 10);
  if (ds && reportingCycles && typeof reportingCycles === 'object') {
    const keys = Object.keys(reportingCycles).sort();
    for (const ym of keys) {
      const c = reportingCycles[ym];
      if (c && c.start && c.end && ds >= c.start && ds <= c.end) {
        return ym;
      }
    }
  }
  const [yr, mo, dy] = ds.split('-').map(Number);
  if (!yr || !mo || !dy) return new Date().toISOString().slice(0, 7);
  if (dy >= 26) {
    const ny = mo === 12 ? yr + 1 : yr;
    const nm = mo === 12 ? 1 : mo + 1;
    return `${ny}-${String(nm).padStart(2, '0')}`;
  }
  return `${yr}-${String(mo).padStart(2, '0')}`;
}

function addAppDaysISO(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function diffAppDaysISO(d1, d2) {
  const [y1, m1, day1] = String(d1).split('-').map(Number);
  const [y2, m2, day2] = String(d2).split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, day2) - Date.UTC(y1, m1 - 1, day1)) / 86400000);
}

function fmtShortDate(isoStr) {
  const [y, m, d] = String(isoStr || '').split('-');
  return d ? `${Number(d)}/${Number(m)}/${y}` : isoStr;
}

function getAppReportingWeekBounds(monthYYYYMM, weekIndex0) {
  const { startISO, endISO } = getAppReportingMonthBounds(monthYYYYMM);
  const wkStart = addAppDaysISO(startISO, weekIndex0 * 7);
  const rawEnd = addAppDaysISO(wkStart, 6);
  const wkEnd = weekIndex0 === 4 ? endISO : (rawEnd <= endISO ? rawEnd : endISO);
  return { wkStart, wkEnd, isEmpty: wkStart > endISO };
}

function getReportingWeekNumber(dateStr) {
  const repMonth = getAppReportingMonthForDate(dateStr);
  const { startISO } = getAppReportingMonthBounds(repMonth);
  const diff = diffAppDaysISO(startISO, dateStr);
  if (isNaN(diff) || diff < 0) return 'W1';
  return 'W' + Math.min(5, Math.floor(diff / 7) + 1);
}

function nz(val) { return val > 0 ? `<td class="tpl-nz">${val}</td>` : `<td class="tpl-zero">0</td>`; }

// -------------------- التخزين الدائم --------------------
function saveAllState() {
  try { localStorage.setItem(KEYS.CASES, JSON.stringify(allCases)); } catch (e) {}
  try { localStorage.setItem(KEYS.OPS, JSON.stringify(dailyOps)); } catch (e) {}
  try { localStorage.setItem(KEYS.REFS, JSON.stringify(standaloneRefs)); } catch (e) {}
  try { localStorage.setItem(KEYS.COMMENTS, JSON.stringify(diagComments)); } catch (e) {}
  try { localStorage.setItem(KEYS.FACILITY, JSON.stringify(facility)); } catch (e) {}
  try { localStorage.setItem(KEYS.PINS, JSON.stringify(pinned)); } catch (e) {}
  try { localStorage.setItem(KEYS.CYCLES, JSON.stringify(reportingCycles)); } catch (e) {}
  try { localStorage.setItem(KEYS.MERGE_BATCHES, JSON.stringify(mergeBatches)); } catch (e) {}
  try {
    const req = indexedDB.open('ECHO23028_DB', 1);
    req.onupgradeneeded = e => e.target.result.createObjectStore('store');
    req.onsuccess = e => {
      const tx = e.target.result.transaction('store', 'readwrite');
      tx.objectStore('store').put(JSON.stringify({ allCases, dailyOps, standaloneRefs, diagComments, facility, reportingCycles, mergeBatches }), 'snapshot');
    };
  } catch (e) {}
}

function loadAllState(cb) {
  getOrCreateDeviceId();
  try { const x = localStorage.getItem(KEYS.MEMBER_NAME); if (x) teamMemberName = x; } catch (e) {}
  try { const x = localStorage.getItem(KEYS.CASES); if (x) allCases = JSON.parse(x); } catch (e) {}
  try { const x = localStorage.getItem(KEYS.OPS); if (x) dailyOps = JSON.parse(x); } catch (e) {}
  try { const x = localStorage.getItem(KEYS.REFS); if (x) standaloneRefs = JSON.parse(x); } catch (e) {}
  try { const x = localStorage.getItem(KEYS.COMMENTS); if (x) diagComments = JSON.parse(x); } catch (e) {}
  try { const x = localStorage.getItem(KEYS.FACILITY); if (x) facility = { ...facility, ...JSON.parse(x) }; } catch (e) {}
  try { const x = localStorage.getItem(KEYS.PINS); if (x) pinned = { ...pinned, ...JSON.parse(x) }; } catch (e) {}
  try { const x = localStorage.getItem(KEYS.CYCLES); if (x) reportingCycles = JSON.parse(x) || {}; } catch (e) {}
  try { const x = localStorage.getItem(KEYS.MERGE_BATCHES); if (x) { const mb = JSON.parse(x); mergeBatches = Array.isArray(mb) ? mb : []; } } catch (e) {}

  // تحديث اسم الطبيب الرسمي لوحدة المقايط تلقائياً إلى Dr. AmirAl_maazi إذا كان يحمل القيمة الافتراضية القديمة
  if (facility.presetId === 'almaqayit' || String(facility.shortName || '').toLowerCase().includes('almaqayit')) {
    const oldDoc = String(facility.doctor || '').trim();
    if (!oldDoc || oldDoc === 'D/Kholood' || oldDoc === 'Dr.Sumaia' || oldDoc === 'Dr.') {
      facility.doctor = 'Dr. AmirAl_maazi';
      try { localStorage.setItem(KEYS.FACILITY, JSON.stringify(facility)); } catch (e) {}
    }
  }

  // Ensure all local records carry deviceId & normalized dailyOps breakdown
  const myDev = getOrCreateDeviceId();
  const myName = getCurrentMemberName();
  allCases.forEach(c => {
    if (!c.deviceId) c.deviceId = myDev;
    if (!c.enteredBy) c.enteredBy = myName;
    if (!c.updatedAt) c.updatedAt = 0;
  });
  standaloneRefs.forEach(r => {
    if (!r.deviceId) r.deviceId = myDev;
    if (!r.enteredBy) r.enteredBy = myName;
    if (!r.updatedAt) r.updatedAt = 0;
  });
  Object.keys(dailyOps).forEach(dt => {
    dailyOps[dt] = normalizeDailyOpsEntry(dailyOps[dt], myDev, myName);
  });

  // استيراد تلقائي من الإصدارات السابقة إذا كانت الذاكرة الجديدة فارغة
  if (allCases.length === 0) {
    ['MORBIDITY_RECORDS_V4', 'MORBIDITY_APP'].forEach(k => {
      try {
        const old = JSON.parse(localStorage.getItem(k) || '[]');
        if (Array.isArray(old) && old.length > allCases.length) {
          allCases = old.map((r, i) => normalizeRecord(r, i)).filter(Boolean);
        }
      } catch (e) {}
    });
  }
  recalculateDailySerials();
  loadUndoSnapshotFromIDB();
  cb();

  // استعادة تلقائية من نسخة IndexedDB الاحتياطية إذا كانت localStorage فارغة أو مسحت
  if (allCases.length === 0 && Object.keys(dailyOps).length === 0 && standaloneRefs.length === 0) {
    try {
      const req = indexedDB.open('ECHO23028_DB', 1);
      req.onupgradeneeded = e => {
        if (!e.target.result.objectStoreNames.contains('store')) e.target.result.createObjectStore('store');
      };
      req.onsuccess = e => {
        try {
          const tx = e.target.result.transaction('store', 'readonly');
          const g = tx.objectStore('store').get('snapshot');
          g.onsuccess = () => {
            if (!g.result || typeof g.result !== 'string') return;
            try {
              const snap = JSON.parse(g.result);
              const snapCases = Array.isArray(snap.allCases) ? snap.allCases : [];
              const snapRefs = Array.isArray(snap.standaloneRefs) ? snap.standaloneRefs : [];
              const snapOps = (snap.dailyOps && typeof snap.dailyOps === 'object') ? snap.dailyOps : {};
              if (snapCases.length > 0 || snapRefs.length > 0 || Object.keys(snapOps).length > 0) {
                allCases = snapCases;
                standaloneRefs = snapRefs;
                dailyOps = snapOps;
                if (snap.diagComments && typeof snap.diagComments === 'object') diagComments = snap.diagComments;
                if (snap.facility && typeof snap.facility === 'object') facility = { ...facility, ...snap.facility };
                if (snap.reportingCycles && typeof snap.reportingCycles === 'object') reportingCycles = snap.reportingCycles;
                if (Array.isArray(snap.mergeBatches)) mergeBatches = snap.mergeBatches;
                Object.keys(dailyOps).forEach(dt => {
                  dailyOps[dt] = normalizeDailyOpsEntry(dailyOps[dt], myDev, myName);
                });
                recalculateDailySerials();
                cb();
                showToast('♻️ تمت استعادة بياناتك تلقائياً من الذاكرة الاحتياطية (IndexedDB)');
              }
            } catch (eParse) {}
          };
        } catch (eTx) {}
      };
    } catch (eIdb) {}
  }
}

function excelValueToIsoDate(val, fallbackIso) {
  const fb = fallbackIso || new Date().toISOString().split('T')[0];
  if (val === null || val === undefined || val === '') return fb;
  if (val instanceof Date && !isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'number' && isFinite(val) && val > 20000 && val < 90000) {
    const dt = new Date(Date.UTC(1899, 11, 30 + Math.round(val)));
    if (!isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  const ymd = s.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})/);
  if (ymd) {
    const yr = Number(ymd[1]);
    const mon = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
      return `${yr}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  const dmy = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/);
  if (dmy) {
    const p1 = Number(dmy[1]);
    const p2 = Number(dmy[2]);
    let yr = Number(dmy[3]);
    if (yr < 100) yr += 2000;
    // دعم DD/MM/YYYY افتراضياً، ومعالجة الصيغة الأمريكية MM/DD/YYYY تلقائياً عندما يكون الرقم الثاني > 12
    let day = p1, mon = p2;
    if (p2 > 12 && p1 >= 1 && p1 <= 12 && p2 <= 31) {
      mon = p1;
      day = p2;
    }
    if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
      return `${yr}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  const numS = Number(s);
  if (isFinite(numS) && numS > 20000 && numS < 90000) {
    const dt = new Date(Date.UTC(1899, 11, 30 + Math.round(numS)));
    if (!isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  }
  return fb;
}

function normalizeRecord(r, idx, ctxDevId, ctxMemberName) {
  if (!r || typeof r !== 'object') return null;
  let diagId = Number(r.diagId ?? r.id ?? r['Diagnosis #'] ?? r['رقم التشخيص'] ?? 0);
  let diagObj = DIAGNOSES.find(d => d.id === diagId);
  const rawDiagName = r.diagName ?? r['Diagnosis Name'] ?? r['Diagnosis'] ?? r['التشخيص'] ?? '';
  if (!diagObj && rawDiagName) {
    const nm = String(rawDiagName).toLowerCase().trim();
    diagObj = DIAGNOSES.find(d => d.name.toLowerCase() === nm);
    if (!diagObj && typeof resolveDiagnosisIdFromText === 'function') {
      const res = resolveDiagnosisIdFromText(null, rawDiagName);
      if (res && res.matched) diagObj = DIAGNOSES.find(d => d.id === res.diagId);
    }
  }
  if (!diagObj) return null;

  const rawGen = String(r.gender ?? r['Gender'] ?? r['الجنس'] ?? 'Female').toLowerCase().trim();
  let gender = (rawGen === 'male' || rawGen === 'm' || rawGen.startsWith('ذكر') || rawGen === 'ذ') ? 'Male' : 'Female';
  if (diagObj.id === 48 || diagObj.id === 49) gender = 'Female';

  const rawAgeVal = r.ageGroup ?? r['Age Group'] ?? r['الفئة العمرية'] ?? r.age ?? r['Age'] ?? r['العمر'] ?? '5-14 years';
  const rawAge = String(rawAgeVal).trim();
  let ageGroup = '';
  let inferredElderly65 = false;
  if (rawAge.includes('0-6')) ageGroup = '0-6 months';
  else if (rawAge.includes('7-59')) ageGroup = '7-59 months';
  else if (rawAge.includes('5-14') || rawAge.includes('5Y')) ageGroup = '5-14 years';
  else if (rawAge.includes('15-18') || rawAge.includes('15Y')) ageGroup = '15-18 years';
  else if (rawAge.includes('19-49') || rawAge.includes('19Y')) ageGroup = '19-49 years';
  else if (rawAge.includes('50')) ageGroup = '>= 50 years';
  else if (typeof parseRawAgeToEchoGroup === 'function') {
    const ar = parseRawAgeToEchoGroup(rawAge, '', false);
    ageGroup = ar.ageGroup;
    inferredElderly65 = Boolean(ar.elderly65);
  } else {
    ageGroup = '5-14 years';
  }

  const rawType = String(r.caseType ?? r['Case Type'] ?? r['نوع الحالة'] ?? 'New').toLowerCase();
  const caseType = /(follow|fu|repeat|سابق|متابع|متكرر)/.test(rawType) ? 'Follow up' : 'New';
  const rawBen = String(r.benType ?? r['Beneficiary Type'] ?? r['حالة المستفيد'] ?? caseType).toLowerCase();
  const benType = /(follow|fu|repeat|سابق|متابع|متكرر)/.test(rawBen) ? 'Follow up' : 'New';

  const rawSpec = String(r.specialGroup ?? r['Special Group'] ?? r['الفئة الخاصة'] ?? r['الفئة'] ?? r['ملاحظات'] ?? 'Host').toLowerCase();
  let specialGroup = 'Host';
  if (/(idp|نازح|نزوح)/.test(rawSpec)) specialGroup = 'IDPs';
  else if (/(mig|مهاجر|لاجئ)/.test(rawSpec)) specialGroup = 'Migrants';
  else if (/(dis|اعاق|إعاق|معاق)/.test(rawSpec)) specialGroup = 'Disability';

  const date = excelValueToIsoDate(r.date ?? r['Date'] ?? r['التاريخ'], new Date().toISOString().split('T')[0]);
  return {
    uid: String(r.uid || (Date.now() + '_' + idx + '_' + Math.random().toString(36).slice(2, 6))),
    serial: Number(r.serial || idx + 1),
    date,
    time: String(r.time ?? r['Time'] ?? r['الوقت'] ?? '08:00').slice(0, 5),
    gender, ageGroup, caseType, benType, specialGroup,
    diagId: diagObj.id,
    diagName: diagObj.name,
    elderly65: Boolean(r.elderly65) || inferredElderly65,
    vitA: Boolean(r.vitA),
    referral: r.referral || null,
    restrictedDrugs: Array.isArray(r.restrictedDrugs) ? r.restrictedDrugs : [],
    deviceId: String(r.deviceId || ctxDevId || ''),
    enteredBy: String(r.enteredBy || ctxMemberName || ''),
    updatedAt: Number(r.updatedAt) || 0,
    batchId: r.batchId ? String(r.batchId) : '',
    _hasExplicitUid: Boolean(r.uid)
  };
}

function recalculateDailySerials() {
  const cMap = {};
  allCases.forEach(c => {
    cMap[c.date] = (cMap[c.date] || 0) + 1;
    c.serial = cMap[c.date];
  });
}

// -------------------- تهيئة الواجهة --------------------
function initApp() {
  const today = new Date().toISOString().split('T')[0];
  const initRepMonth = getAppReportingMonthForDate(today);
  const initBounds = getAppReportingMonthBounds(initRepMonth);
  document.getElementById('workDate').value = today;
  document.getElementById('reportMonthPicker').value = initRepMonth;
  document.getElementById('rangeStart').value = initBounds.startISO;
  document.getElementById('rangeEnd').value = initBounds.endISO;

  // ملء القوائم المنسدلة من data.js
  const facSel = document.getElementById('facPresetSelect');
  facSel.innerHTML = `<option value="">-- اختر مرفقاً من القائمة الرسمية (19 مرفقاً) --</option>` +
    ECHO_FACILITIES.map(f => `<option value="${f.id}">${f.gov} - ${f.dist} | ${f.shortName} (${f.doctor || '-'})</option>`).join('');

  const refOpts = REFERRAL_TYPES.map(r => `<option value="${r.id}">${r.ar} (${r.label})</option>`).join('');
  document.getElementById('inlineRefType').innerHTML = refOpts;
  document.getElementById('saRefType').innerHTML = refOpts;
  document.getElementById('saRefAge').innerHTML = AGE_GROUPS.map(a => `<option value="${a}">${a}</option>`).join('');
  document.getElementById('cmtDiagSelect').innerHTML = DIAGNOSES.map(d => `<option value="${d.id}">#${d.id} - ${d.name}</option>`).join('');

  document.getElementById('inlineDrugsChecks').innerHTML = RESTRICTED_DRUGS.map(d =>
    `<label class="drug-check-item"><input type="checkbox" class="drug-chk" value="${d.id}"> ${d.short}</label>`
  ).join('');

  document.getElementById('officialGuideList').innerHTML = OFFICIAL_INSTRUCTIONS.map(i =>
    `<div class="guide-item"><strong>${i.num}.</strong> ${i.text}</div>`
  ).join('');

  loadAllState(() => {
    syncFacilityUI();
    updatePinButtonsUI();
    onDateChange();
    renderDiagList();
    renderQuickPicks();
    updateLivePreview();
    refreshTemplateStatusUI();
  });

  if ('serviceWorker' in navigator && !window.cordova) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

// -------------------- إعدادات المنشأة --------------------
function syncFacilityUI() {
  document.getElementById('activeFacilityPill').textContent = `📍 ${facility.shortName} (${facility.gov}) ⚙️`;
  document.getElementById('facPresetSelect').value = facility.presetId || '';
  document.getElementById('facProject').value = facility.project || 'ECHO 23028';
  document.getElementById('facGov').value = facility.gov || '';
  document.getElementById('facDist').value = facility.dist || '';
  document.getElementById('facShort').value = facility.shortName || '';
  document.getElementById('facCluster').value = facility.clusterName || '';
  document.getElementById('facDoctor').value = facility.doctor || '';
  document.getElementById('facTitle').value = facility.title || 'HF Medical Doctor Officer';
}

function applyFacilityPreset(id) {
  const f = ECHO_FACILITIES.find(x => x.id === id);
  if (!f) return;
  document.getElementById('facProject').value = f.project + ' 23028';
  document.getElementById('facGov').value = f.gov;
  document.getElementById('facDist').value = f.dist;
  document.getElementById('facShort').value = f.shortName;
  document.getElementById('facCluster').value = f.clusterName;
  document.getElementById('facDoctor').value = f.doctor || '';
}

function saveFacilitySettings() {
  facility = {
    presetId: document.getElementById('facPresetSelect').value,
    project: document.getElementById('facProject').value.trim() || 'ECHO 23028',
    gov: document.getElementById('facGov').value.trim(),
    dist: document.getElementById('facDist').value.trim(),
    shortName: document.getElementById('facShort').value.trim(),
    clusterName: document.getElementById('facCluster').value.trim(),
    doctor: document.getElementById('facDoctor').value.trim(),
    title: document.getElementById('facTitle').value.trim()
  };
  saveAllState();
  syncFacilityUI();
  renderReports();
  closeModal('facilityModal');
  showToast('✅ تم حفظ بيانات المرفق الصحي بنجاح');
}

// -------------------- التبويبات والتاريخ --------------------
function switchTab(tab) {
  ['entry', 'ops', 'report', 'analytics'].forEach(t => {
    document.getElementById('tab-' + t).classList.toggle('hidden', t !== tab);
  });
  document.getElementById('tabBtnEntry').classList.toggle('active', tab === 'entry');
  document.getElementById('tabBtnOps').classList.toggle('active', tab === 'ops');
  document.getElementById('tabBtnReport').classList.toggle('active', tab === 'report');
  document.getElementById('tabBtnAnalytics').classList.toggle('active', tab === 'analytics');

  if (tab === 'ops') renderOpsUI();
  if (tab === 'report') renderReports();
  if (tab === 'analytics') renderAnalytics();
}

function updateCycleBadgesUI() {
  const monthVal = (document.getElementById('reportMonthPicker') && document.getElementById('reportMonthPicker').value)
    || getAppReportingMonthForDate(document.getElementById('workDate').value);
  const { startISO, endISO, isCustom } = getAppReportingMonthBounds(monthVal);
  const shortSpan = `${fmtShortDate(startISO).slice(0, -5)} → ${fmtShortDate(endISO).slice(0, -5)}`;
  const btn = document.getElementById('btnCyclePill');
  if (btn) btn.textContent = `🗓️ الدورة: ${shortSpan}${isCustom ? ' ✏️' : ''}`;
  const chip = document.getElementById('reportCycleBadge');
  if (chip) chip.textContent = `📅 دورة ${monthVal}: ${fmtShortDate(startISO)} → ${fmtShortDate(endISO)}${isCustom ? ' (مضبوطة يدوياً)' : ' (افتراضي 26→25)'}`;
}

function onDateChange() {
  const dateStr = document.getElementById('workDate').value;
  const repMonth = getAppReportingMonthForDate(dateStr);
  document.getElementById('dayWeekLabel').textContent = `${getArabicDayName(dateStr)} | ${getReportingWeekNumber(dateStr)} (دورة ${repMonth})`;
  document.getElementById('reportMonthPicker').value = repMonth;
  document.querySelectorAll('.opsDateLbl').forEach(el => el.textContent = dateStr);
  updateCycleBadgesUI();
  refreshAllViews();
}

function onReportMonthChange() {
  updateCycleBadgesUI();
  renderReports();
}

// -------------------- نافذة ضبط الدورة الشهرية يدوياً --------------------
function openCycleModal() {
  const activeMonth = (document.getElementById('reportMonthPicker') && document.getElementById('reportMonthPicker').value)
    || getAppReportingMonthForDate(document.getElementById('workDate').value);
  document.getElementById('cycleMonthSelect').value = activeMonth;
  onCycleModalMonthChange();
  renderSavedCyclesList();
  openModal('cycleModal');
}

function onCycleModalMonthChange() {
  const ym = document.getElementById('cycleMonthSelect').value;
  if (!ym) return;
  const { startISO, endISO } = getAppReportingMonthBounds(ym);
  document.getElementById('cycleStartInput').value = startISO;
  document.getElementById('cycleEndInput').value = endISO;
  previewCycleWeeksUI();
}

function previewCycleWeeksUI() {
  const startISO = document.getElementById('cycleStartInput').value;
  const endISO = document.getElementById('cycleEndInput').value;
  const box = document.getElementById('cycleWeeksPreview');
  if (!startISO || !endISO) {
    box.innerHTML = '<span style="color:#dc2626;">⚠️ حدد تاريخ البداية وتاريخ النهاية.</span>';
    return;
  }
  if (startISO > endISO) {
    box.innerHTML = '<span style="color:#dc2626;">⚠️ تاريخ البداية يجب أن يكون قبل تاريخ النهاية!</span>';
    return;
  }
  const totalDays = diffAppDaysISO(startISO, endISO) + 1;
  let rows = `<div style="font-weight:900;color:#5b21b6;margin-bottom:4px;">📅 معاينة توزيع الأسابيع (${totalDays} يوماً):</div>`;
  for (let w = 0; w < 5; w++) {
    const ws = addAppDaysISO(startISO, w * 7);
    if (ws > endISO) {
      rows += `<div class="cycle-wk-row"><strong>W${w + 1}</strong><span style="color:#94a3b8;">(فارغ — خارج نطاق الدورة)</span></div>`;
    } else {
      const rawEnd = addAppDaysISO(ws, 6);
      const we = (w === 4) ? endISO : (rawEnd <= endISO ? rawEnd : endISO);
      const dCnt = diffAppDaysISO(ws, we) + 1;
      rows += `<div class="cycle-wk-row"><strong>W${w + 1}</strong><span dir="ltr">${fmtShortDate(ws)} → ${fmtShortDate(we)} (${dCnt}d)</span></div>`;
    }
  }
  box.innerHTML = rows;
}

function saveManualCycleSettings() {
  const ym = document.getElementById('cycleMonthSelect').value;
  const startISO = document.getElementById('cycleStartInput').value;
  const endISO = document.getElementById('cycleEndInput').value;
  if (!ym || !startISO || !endISO) return showToast('⚠️ يرجى تحديد الشهر وتاريخي البداية والنهاية');
  if (startISO > endISO) return showToast('⚠️ تاريخ البداية يجب أن يسبق تاريخ النهاية');

  reportingCycles[ym] = { start: startISO, end: endISO };
  saveAllState();
  document.getElementById('reportMonthPicker').value = ym;
  updateCycleBadgesUI();
  onDateChange();
  renderSavedCyclesList();
  closeModal('cycleModal');
  showToast(`✅ تم حفظ حدود دورة ${ym}: ${fmtShortDate(startISO)} → ${fmtShortDate(endISO)}`);
}

function resetManualCycleForMonth() {
  const ym = document.getElementById('cycleMonthSelect').value;
  if (!ym) return;
  delete reportingCycles[ym];
  saveAllState();
  onCycleModalMonthChange();
  renderSavedCyclesList();
  updateCycleBadgesUI();
  onDateChange();
  showToast(`🔄 تمت إعادة دورة ${ym} إلى الوضع الافتراضي (26 → 25)`);
}

function selectSavedCycle(ym) {
  document.getElementById('cycleMonthSelect').value = ym;
  onCycleModalMonthChange();
}

function deleteSavedCycle(ym) {
  delete reportingCycles[ym];
  saveAllState();
  renderSavedCyclesList();
  onCycleModalMonthChange();
  updateCycleBadgesUI();
  onDateChange();
  showToast(`🗑️ تم حذف الضبط اليدوي لدورة ${ym}`);
}

function renderSavedCyclesList() {
  const listEl = document.getElementById('savedCyclesList');
  if (!listEl) return;
  const entries = Object.entries(reportingCycles).sort((a, b) => b[0].localeCompare(a[0]));
  if (!entries.length) {
    listEl.innerHTML = '<div style="font-size:12px;color:#64748b;">لا توجد دورات مضبوطة يدوياً بعد — يُستخدم النطاق الافتراضي (26 → 25).</div>';
    return;
  }
  listEl.innerHTML = entries.map(([ym, c]) => `<div class="mini-item">
    <span onclick="selectSavedCycle('${ym}')" style="cursor:pointer;">🗓️ <strong>${ym}</strong>: <span dir="ltr">${fmtShortDate(c.start)} → ${fmtShortDate(c.end)}</span></span>
    <button class="btn-action btn-pdf" style="padding:4px 8px;" onclick="deleteSavedCycle('${ym}')">حذف</button>
  </div>`).join('');
}

function refreshAllViews() {
  const dateStr = document.getElementById('workDate').value;
  const dayCases = allCases.filter(c => c.date === dateStr);
  document.getElementById('nextSerialBadge').textContent = `الحالة القادمة: #${dayCases.length + 1}`;
  document.getElementById('totalDbBadge').textContent = `الذاكرة: ${allCases.length}`;

  // تحديث شارة الإنذار الوبائي اليومية eDEWS
  const dailyEdewsCount = dayCases.filter(c => c.caseType === 'New' && EDEWS_DAILY_IDS.includes(c.diagId)).length;
  const badge = document.getElementById('edewsAlertBadge');
  badge.classList.toggle('hidden', dailyEdewsCount === 0);
  badge.textContent = `🚨 eDEWS اليوم: ${dailyEdewsCount}`;

  renderDailyLog();
  renderOpsUI();
  renderReports();
  if (!document.getElementById('tab-analytics').classList.contains('hidden')) renderAnalytics();
}

// -------------------- منطق الإدخال السريع والقواعد السريرية --------------------
function selectOption(group, val) {
  currentForm[group] = val;
  document.querySelectorAll(`.choice-btn[data-group="${group}"]`).forEach(b => {
    b.classList.toggle('selected', b.getAttribute('data-val') === val);
  });

  if (group === 'caseType') {
    currentForm.benType = val;
    const radio = document.querySelector(`input[name="benType"][value="${val}"]`);
    if (radio) radio.checked = true;
  }

  // إظهار الخيارات التلقائية المرتبطة بالعمر والجنس
  document.getElementById('elderlyToggleWrap').classList.toggle('hidden', currentForm.ageGroup !== '>= 50 years');
  if (currentForm.ageGroup !== '>= 50 years') document.getElementById('chkElderly65').checked = false;

  const isUnder5 = UNDER_5_AGES.includes(currentForm.ageGroup);
  document.getElementById('vitAWrap').classList.toggle('hidden', !isUnder5);
  if (!isUnder5) document.getElementById('chkVitA').checked = false;

  const isFemale5Plus = currentForm.gender === 'Female' && currentForm.ageGroup && !isUnder5;
  document.getElementById('restrictedDrugToggleWrap').classList.toggle('hidden', !isFemale5Plus);
  if (!isFemale5Plus) {
    document.getElementById('chkRestrictedDrugs').checked = false;
    document.getElementById('inlineDrugsBox').classList.add('hidden');
  }

  renderDiagList();
  updateLivePreview();
}

function setBenType(v) { currentForm.benType = v; updateLivePreview(); }

function togglePin(field) {
  pinned[field] = !pinned[field];
  saveAllState();
  updatePinButtonsUI();
}

function updatePinButtonsUI() {
  const b1 = document.getElementById('pinCaseTypeBtn');
  const b2 = document.getElementById('pinSpecialGroupBtn');
  b1.classList.toggle('pinned', pinned.caseType);
  b1.textContent = pinned.caseType ? '📌 مُثبّت' : '📌 تثبيت';
  b2.classList.toggle('pinned', pinned.specialGroup);
  b2.textContent = pinned.specialGroup ? '📌 مُثبّت' : '📌 تثبيت';
}

function toggleInlineReferral() {
  document.getElementById('inlineReferralBox').classList.toggle('hidden', !document.getElementById('chkReferral').checked);
}

function toggleInlineDrugs() {
  document.getElementById('inlineDrugsBox').classList.toggle('hidden', !document.getElementById('chkRestrictedDrugs').checked);
}

function selectDiagnosis(id) {
  if (currentForm.gender && currentForm.ageGroup && !isDiagnosisCellAllowed(id, currentForm.ageGroup, currentForm.gender)) {
    const dObj = DIAGNOSES.find(x => x.id === id);
    showToast(`⚠️ غير مسموح حسب قيود ECHO: #${id} (${dObj.ruleHint})`);
    return;
  }
  currentForm.diagId = id;
  if (id === 48 || id === 49) selectOption('gender', 'Female');
  if (id === 14) selectOption('ageGroup', '0-6 months');
  const d = DIAGNOSES.find(x => x.id === id);
  document.getElementById('selectedDiagBadge').textContent = d ? `#${d.id} ${d.name}` : 'لم يتم الاختيار';
  renderDiagList();
  renderQuickPicks();
  updateLivePreview();
}

function renderQuickPicks() {
  const counts = {};
  allCases.forEach(c => { counts[c.diagId] = (counts[c.diagId] || 0) + 1; });
  let topIds = Object.keys(counts).map(Number).sort((a, b) => counts[b] - counts[a]).slice(0, 6);
  DEFAULT_TOP_DIAGS.forEach(id => { if (topIds.length < 6 && !topIds.includes(id)) topIds.push(id); });

  document.getElementById('quickPicksContainer').innerHTML = topIds.map(id => {
    const d = DIAGNOSES.find(x => x.id === id);
    return `<div class="quick-chip ${currentForm.diagId === id ? 'selected' : ''}" onclick="selectDiagnosis(${id})">
      <span class="quick-chip-num">#${id}</span><span>${d.name}</span>${counts[id] ? `<small>(${counts[id]})</small>` : ''}
    </div>`;
  }).join('');
}

function renderDiagList() {
  const q = (document.getElementById('diagSearch').value || '').trim().toLowerCase();
  const filtered = DIAGNOSES.filter(d => !q || String(d.id).startsWith(q) || d.name.toLowerCase().includes(q));
  document.getElementById('diagListContainer').innerHTML = filtered.map(d => {
    const allowed = (!currentForm.gender || !currentForm.ageGroup) || isDiagnosisCellAllowed(d.id, currentForm.ageGroup, currentForm.gender);
    return `<div class="diag-item ${currentForm.diagId === d.id ? 'selected' : ''} ${allowed ? '' : 'ineligible'}" onclick="selectDiagnosis(${d.id})">
      <div class="diag-left"><span class="diag-num">${d.id}</span><span>${d.name}</span></div>
      <div class="row-gap">
        ${d.edewsDaily ? `<span class="tag-edews">🚨 eDEWS</span>` : ''}
        ${d.ruleHint ? `<span class="tag-rule">${d.ruleHint}</span>` : ''}
      </div>
    </div>`;
  }).join('');
}

function updateLivePreview() {
  const d = DIAGNOSES.find(x => x.id === currentForm.diagId);
  const pills = [
    `الجنس: ${currentForm.gender || '—'}`,
    `العمر: ${currentForm.ageGroup || '—'}${document.getElementById('chkElderly65').checked ? ' (>65)' : ''}`,
    `الحالة: ${currentForm.caseType} / مستفيد: ${currentForm.benType}`,
    `الفئة: ${currentForm.specialGroup}`,
    `التشخيص: ${d ? `#${d.id} ${d.name}` : '—'}`
  ];
  if (document.getElementById('chkVitA').checked) pills.push('💊 Vit A');
  if (document.getElementById('chkReferral').checked) pills.push('🚑 إحالة');
  document.getElementById('livePreviewPills').innerHTML = pills.map(p => `<span class="pill">${p}</span>`).join('');
}

function saveCase() {
  if (!currentForm.gender) return showToast('⚠️ اختر الجنس أولاً');
  if (!currentForm.ageGroup) return showToast('⚠️ اختر الفئة العمرية أولاً');
  if (!currentForm.diagId) return showToast('⚠️ اختر التشخيص أولاً');
  if (!isDiagnosisCellAllowed(currentForm.diagId, currentForm.ageGroup, currentForm.gender)) {
    return showToast('⚠️ التشخيص لا يتطابق مع الفئة العمرية/الجنس في نموذج ECHO');
  }

  let referralObj = null;
  if (document.getElementById('chkReferral').checked) {
    const refType = document.getElementById('inlineRefType').value;
    if (!isReferralCellAllowed(refType, currentForm.ageGroup, currentForm.gender)) {
      return showToast('⚠️ نوع الإحالة المختار غير مسموح لهذه الفئة العمرية أو الجنس');
    }
    referralObj = {
      type: refType,
      cash: document.getElementById('inlineRefCash').checked,
      comment: document.getElementById('inlineRefComment').value.trim()
    };
  }

  const drugs = document.getElementById('chkRestrictedDrugs').checked
    ? [...document.querySelectorAll('.drug-chk:checked')].map(el => el.value)
    : [];

  const dateStr = document.getElementById('workDate').value;
  const diagObj = DIAGNOSES.find(x => x.id === currentForm.diagId);
  const recordData = {
    date: dateStr,
    gender: currentForm.gender === 'Male' ? 'Male' : 'Female',
    ageGroup: currentForm.ageGroup,
    caseType: currentForm.caseType,
    benType: currentForm.benType,
    specialGroup: currentForm.specialGroup,
    diagId: diagObj.id,
    diagName: diagObj.name,
    elderly65: document.getElementById('chkElderly65').checked,
    vitA: document.getElementById('chkVitA').checked,
    referral: referralObj,
    restrictedDrugs: drugs
  };

  if (editingUid) {
    const idx = allCases.findIndex(c => c.uid === editingUid);
    if (idx !== -1) {
      allCases[idx] = { ...allCases[idx], ...recordData, updatedAt: Date.now() };
      recalculateDailySerials();
      saveAllState();
      cancelEditCase();
      refreshAllViews();
      showToast('✅ تم تحديث الحالة بنجاح');
      return;
    }
  }

  const timeStr = new Date().toTimeString().slice(0, 5);
  allCases.push({
    uid: makeUniqueUid('c'),
    serial: allCases.filter(c => c.date === dateStr).length + 1,
    time: timeStr,
    deviceId: getOrCreateDeviceId(),
    enteredBy: getCurrentMemberName(),
    updatedAt: Date.now(),
    ...recordData
  });
  saveAllState();

  // فحص التنبيه الوبائي الفوري eDEWS
  if (recordData.caseType === 'New' && EDEWS_DAILY_IDS.includes(diagObj.id)) {
    alert(`🚨 تنبيه ترصد وبائي فوري (eDEWS Daily Warning):\n\nتم تسجيل حالة جديدة مشتبهة: #${diagObj.id} ${diagObj.name}\nيرجى استكمال استمارة التبليغ الفوري حسب بروتوكول ECHO/eDEWS.`);
  }

  resetFormAfterSave();
  refreshAllViews();
  renderQuickPicks();
  showToast(`✅ تم حفظ الحالة بنجاح (#${allCases[allCases.length - 1].serial})`);
}

function resetFormAfterSave() {
  currentForm.gender = '';
  currentForm.ageGroup = '';
  if (!pinned.caseType) { currentForm.caseType = 'New'; currentForm.benType = 'New'; }
  if (!pinned.specialGroup) currentForm.specialGroup = 'Host';
  currentForm.diagId = null;

  document.querySelectorAll('.choice-btn[data-group="gender"], .choice-btn[data-group="ageGroup"]').forEach(b => b.classList.remove('selected'));
  selectOption('caseType', currentForm.caseType);
  selectOption('specialGroup', currentForm.specialGroup);
  document.getElementById('diagSearch').value = '';
  document.getElementById('selectedDiagBadge').textContent = 'لم يتم الاختيار';
  document.getElementById('chkElderly65').checked = false;
  document.getElementById('chkVitA').checked = false;
  document.getElementById('chkReferral').checked = false;
  document.getElementById('inlineReferralBox').classList.add('hidden');
  document.getElementById('inlineRefComment').value = '';
  document.getElementById('inlineRefCash').checked = false;
  document.getElementById('chkRestrictedDrugs').checked = false;
  document.getElementById('inlineDrugsBox').classList.add('hidden');
  document.querySelectorAll('.drug-chk').forEach(el => el.checked = false);
  renderDiagList();
  updateLivePreview();
}

function startEditCase(uid) {
  const c = allCases.find(x => x.uid === uid);
  if (!c) return;
  editingUid = uid;
  document.getElementById('workDate').value = c.date;
  selectOption('gender', c.gender);
  selectOption('ageGroup', c.ageGroup);
  selectOption('caseType', c.caseType);
  setBenType(c.benType || c.caseType);
  const rb = document.querySelector(`input[name="benType"][value="${c.benType || c.caseType}"]`);
  if (rb) rb.checked = true;
  selectOption('specialGroup', c.specialGroup);
  selectDiagnosis(c.diagId);

  document.getElementById('chkElderly65').checked = !!c.elderly65;
  document.getElementById('chkVitA').checked = !!c.vitA;
  document.getElementById('chkReferral').checked = !!c.referral;
  toggleInlineReferral();
  if (c.referral) {
    document.getElementById('inlineRefType').value = c.referral.type;
    document.getElementById('inlineRefComment').value = c.referral.comment || '';
    document.getElementById('inlineRefCash').checked = !!c.referral.cash;
  }
  const hasDrugs = c.restrictedDrugs && c.restrictedDrugs.length > 0;
  document.getElementById('chkRestrictedDrugs').checked = hasDrugs;
  toggleInlineDrugs();
  document.querySelectorAll('.drug-chk').forEach(el => {
    el.checked = hasDrugs && c.restrictedDrugs.includes(el.value);
  });

  document.getElementById('editModeBanner').classList.remove('hidden');
  document.getElementById('editModeText').textContent = `✏️ جاري تعديل الحالة #${c.serial} (${c.date})`;
  document.getElementById('mainSaveBtn').textContent = `💾 حفظ التعديل على الحالة #${c.serial}`;
  document.getElementById('mainSaveBtn').classList.add('edit-active');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function cancelEditCase() {
  editingUid = null;
  document.getElementById('editModeBanner').classList.add('hidden');
  document.getElementById('mainSaveBtn').textContent = '✅ حفظ الحالة وإضافتها للسجل التسلسلي بالأسفل';
  document.getElementById('mainSaveBtn').classList.remove('edit-active');
  resetFormAfterSave();
}

function quickToggleGender(uid) {
  const c = allCases.find(x => x.uid === uid);
  if (!c) return;
  const nextG = c.gender === 'Female' ? 'Male' : 'Female';
  if (!isDiagnosisCellAllowed(c.diagId, c.ageGroup, nextG)) {
    return showToast('⚠️ لا يمكن تبديل الجنس لهذا التشخيص حسب قواعد الاستمارة');
  }
  c.gender = nextG;
  saveAllState();
  refreshAllViews();
}

function deleteCase(uid) {
  if (editingUid === uid) cancelEditCase();
  allCases = allCases.filter(c => c.uid !== uid);
  recalculateDailySerials();
  saveAllState();
  refreshAllViews();
  renderQuickPicks();
  if (activeBatchPreviewTarget && !document.getElementById('batchPreviewModal').classList.contains('hidden')) {
    renderBatchPreviewContent();
  }
  if (!document.getElementById('backupModal').classList.contains('hidden')) {
    document.getElementById('modalTotalCases').textContent = allCases.length;
    updateBackupScopePreview();
    renderMergedBatchesUI();
  }
  showToast('🗑️ تم حذف الحالة');
}

function clearCurrentDayCases() {
  const d = document.getElementById('workDate').value;
  const dayCnt = allCases.filter(c => c.date === d).length;
  if (!dayCnt) return showToast(`لا توجد حالات مسجلة في يوم ${d}`);
  if (!confirm(`مسح جميع حالات يوم ${d} (${dayCnt} حالة)؟\n(يمكنك التراجع فوراً عبر زر التراجع التلقائي)`)) return;
  captureUndoSnapshot(`مسح حالات يوم ${d} (${dayCnt} حالة)`);
  allCases = allCases.filter(c => c.date !== d);
  saveAllState();
  refreshAllViews();
  renderQuickPicks();
  if (!document.getElementById('backupModal').classList.contains('hidden')) {
    renderMergedBatchesUI();
  }
  showToast(`🗑️ تم مسح ${dayCnt} حالة ليوم ${d} — يمكنك التراجع فوراً`);
}

// -------------------- السجل اليومي --------------------
function syncLogScope() { renderDailyLog(); }

function getCasesForLogScope() {
  const scope = document.getElementById('logScopeSelect').value;
  const d = document.getElementById('workDate').value;
  const repMonth = getAppReportingMonthForDate(d);
  if (scope === 'all') return allCases;
  if (scope === 'month') return allCases.filter(c => getAppReportingMonthForDate(c.date) === repMonth);
  if (scope === 'week') {
    const wk = getReportingWeekNumber(d);
    return allCases.filter(c => getAppReportingMonthForDate(c.date) === repMonth && getReportingWeekNumber(c.date) === wk);
  }
  return allCases.filter(c => c.date === d);
}

function renderDailyLog() {
  const list = getCasesForLogScope().slice().reverse();
  document.getElementById('countLog').textContent = list.length;
  const tbody = document.getElementById('dailyLogTbody');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="10" style="padding:16px;color:#64748b;">لا توجد حالات مسجلة في هذا النطاق بعد.</td></tr>`;
    return;
  }
  tbody.innerHTML = list.map(c => {
    const extras = [];
    if (c.vitA) extras.push('💊VitA');
    if (c.elderly65) extras.push('👴>65');
    if (c.referral) extras.push('🚑Ref');
    if (c.restrictedDrugs && c.restrictedDrugs.length) extras.push(`💉(${c.restrictedDrugs.length})`);
    const safeUid = escapeJsAttr(c.uid);
    return `<tr>
      <td><span class="badge-serial">#${c.serial}</span>${c.enteredBy ? `<div><span class="member-tag">${escapeHtmlAttr(c.enteredBy)}</span></div>` : ''}</td>
      <td>${escapeHtmlAttr(c.time)}</td>
      <td>${escapeHtmlAttr(c.date)}</td>
      <td><span onclick="quickToggleGender('${safeUid}')" style="cursor:pointer;font-weight:900;color:${c.gender==='Female'?'#9d174d':'#1e40af'}">${c.gender==='Female'?'👩 F':'👨 M'}</span></td>
      <td dir="ltr">${escapeHtmlAttr(c.ageGroup)}</td>
      <td>${escapeHtmlAttr(c.caseType)} <small style="color:#64748b;">(${escapeHtmlAttr(c.benType || c.caseType)})</small></td>
      <td>${escapeHtmlAttr(c.specialGroup)}</td>
      <td dir="ltr" style="text-align:left;"><strong>#${c.diagId}</strong> ${escapeHtmlAttr(c.diagName)}</td>
      <td>${extras.join(' ') || '—'}</td>
      <td>
        <button class="btn-action btn-edit" style="padding:4px 7px;" onclick="startEditCase('${safeUid}')">✏️</button>
        <button class="btn-action btn-pdf" style="padding:4px 7px;" onclick="deleteCase('${safeUid}')">🗑️</button>
      </td>
    </tr>`;
  }).join('');
}

// -------------------- التبويب 2: الإحالات، الفرز، GHO والملاحظات --------------------
function renderOpsUI() {
  const d = document.getElementById('workDate').value;
  const ops = normalizeDailyOpsEntry(dailyOps[d], getOrCreateDeviceId(), getCurrentMemberName());
  document.getElementById('opsTriageF').value = ops.triageF || 0;
  document.getElementById('opsTriageM').value = ops.triageM || 0;
  document.getElementById('opsTriageTot').value = (Number(ops.triageF) || 0) + (Number(ops.triageM) || 0);
  document.getElementById('opsGhoF').value = ops.ghoF || 0;
  document.getElementById('opsGhoM').value = ops.ghoM || 0;
  document.getElementById('opsGhoTot').value = (Number(ops.ghoF) || 0) + (Number(ops.ghoM) || 0);

  // عرض تفصيل مساهمات الفريق للفرز والتدريب إذا شارك أكثر من جهاز في نفس اليوم
  const bdBox = document.getElementById('opsTeamBreakdownBox');
  if (bdBox) {
    const contributors = Object.entries(ops.byDevice || {}).filter(([, v]) => (v.triageF + v.triageM + v.ghoF + v.ghoM) > 0);
    if (contributors.length > 1) {
      bdBox.classList.remove('hidden');
      bdBox.innerHTML = `<div class="section-title" style="margin-bottom:6px;"><span>👥 تفصيل مساهمة الفريق ليوم ${escapeHtmlAttr(d)} (مجموع تلقائي بدون تداخل)</span></div>` +
        contributors.map(([, v]) => `<div class="mini-item"><span>👤 <strong>${escapeHtmlAttr(v.name)}</strong></span><span>الفرز: F=${v.triageF} / M=${v.triageM} | GHO: F=${v.ghoF} / M=${v.ghoM}</span></div>`).join('');
    } else {
      bdBox.classList.add('hidden');
    }
  }

  const dayRefs = standaloneRefs.filter(r => r.date === d);
  document.getElementById('standaloneReferralsList').innerHTML = dayRefs.map(r => {
    const rt = REFERRAL_TYPES.find(x => x.id === r.type);
    return `<div class="mini-item">
      <span>🚑 <strong>${escapeHtmlAttr(rt ? rt.ar : r.type)}</strong> | ${escapeHtmlAttr(r.gender)} | ${escapeHtmlAttr(r.ageGroup)} ${r.cash ? '| 💵 نقدية' : ''} — ${escapeHtmlAttr(r.comment || 'بدون ملاحظة')}</span>
      <button class="btn-action btn-pdf" style="padding:4px 8px;" onclick="deleteStandaloneRef('${escapeJsAttr(r.uid)}')">حذف</button>
    </div>`;
  }).join('') || `<div style="font-size:12px;color:#64748b;margin-top:6px;">لا توجد إحالات مستقلة ليوم ${escapeHtmlAttr(d)}</div>`;

  const cmts = Object.entries(diagComments).filter(([, v]) => v.hfmd || v.hfam);
  document.getElementById('savedCommentsList').innerHTML = cmts.map(([id, v]) => {
    const diag = DIAGNOSES.find(x => x.id === Number(id));
    return `<div class="mini-item">
      <span><strong>#${Number(id)} ${escapeHtmlAttr(diag ? diag.name : '')}</strong> — HFMD: ${escapeHtmlAttr(v.hfmd || '-')} | HFAM: ${escapeHtmlAttr(v.hfam || '-')}</span>
      <button class="btn-action btn-pdf" style="padding:4px 8px;" onclick="deleteDiagComment(${Number(id)})">حذف</button>
    </div>`;
  }).join('');
}

function saveDailyOps() {
  const d = document.getElementById('workDate').value;
  const myDev = getOrCreateDeviceId();
  const myName = getCurrentMemberName();
  const entry = normalizeDailyOpsEntry(dailyOps[d], myDev, myName);

  const newTF = Math.max(0, Number(document.getElementById('opsTriageF').value) || 0);
  const newTM = Math.max(0, Number(document.getElementById('opsTriageM').value) || 0);
  const newGF = Math.max(0, Number(document.getElementById('opsGhoF').value) || 0);
  const newGM = Math.max(0, Number(document.getElementById('opsGhoM').value) || 0);

  let otherTF = 0, otherTM = 0, otherGF = 0, otherGM = 0;
  Object.entries(entry.byDevice || {}).forEach(([dev, v]) => {
    if (dev === myDev) return;
    otherTF += Number(v.triageF) || 0;
    otherTM += Number(v.triageM) || 0;
    otherGF += Number(v.ghoF) || 0;
    otherGM += Number(v.ghoM) || 0;
  });

  if (newTF < otherTF || newTM < otherTM || newGF < otherGF || newGM < otherGM) {
    // تعديل يدوي مباشر من المنسق لتصحيح الإجمالي
    entry.byDevice = {
      [myDev]: { name: myName, triageF: newTF, triageM: newTM, ghoF: newGF, ghoM: newGM, updatedAt: Date.now() }
    };
  } else {
    entry.byDevice[myDev] = {
      name: myName,
      triageF: newTF - otherTF,
      triageM: newTM - otherTM,
      ghoF: newGF - otherGF,
      ghoM: newGM - otherGM,
      updatedAt: Date.now()
    };
  }

  dailyOps[d] = recalcDailyOpsTotals(entry);
  saveAllState();
  renderOpsUI();
  renderReports();
}

function addStandaloneReferral() {
  const type = document.getElementById('saRefType').value;
  const gender = document.getElementById('saRefGender').value;
  const ageGroup = document.getElementById('saRefAge').value;
  if (!isReferralCellAllowed(type, ageGroup, gender)) {
    return showToast('⚠️ نوع الإحالة غير متوافق مع الفئة العمرية أو الجنس حسب ECHO');
  }
  standaloneRefs.push({
    uid: makeUniqueUid('ref'),
    deviceId: getOrCreateDeviceId(),
    enteredBy: getCurrentMemberName(),
    updatedAt: Date.now(),
    date: document.getElementById('workDate').value,
    type, gender, ageGroup,
    cash: document.getElementById('saRefCash').value === '1',
    comment: document.getElementById('saRefComment').value.trim()
  });
  document.getElementById('saRefComment').value = '';
  saveAllState();
  renderOpsUI();
  renderReports();
  showToast('✅ تم تسجيل الإحالة');
}

function deleteStandaloneRef(uid) {
  standaloneRefs = standaloneRefs.filter(r => r.uid !== uid);
  saveAllState();
  renderOpsUI();
  renderReports();
}

function saveDiagComment() {
  const id = document.getElementById('cmtDiagSelect').value;
  diagComments[id] = {
    hfmd: document.getElementById('cmtHfmd').value.trim(),
    hfam: document.getElementById('cmtHfam').value.trim()
  };
  saveAllState();
  renderOpsUI();
  renderReports();
  showToast('✅ تم حفظ الملاحظة للتقرير الشهري');
}

function deleteDiagComment(id) {
  delete diagComments[id];
  saveAllState();
  renderOpsUI();
  renderReports();
}

// -------------------- تصفية النطاق الزمني (يومي / W1-W5 / شهري / مخصص) --------------------
function onReportScopeChange() {
  const s = document.getElementById('reportScope').value;
  document.getElementById('customRangeWrap').classList.toggle('hidden', s !== 'custom');
  renderReports();
}

function getScopeFilterPredicate(scopeOverride) {
  const scope = scopeOverride || document.getElementById('reportScope').value;
  const workDate = document.getElementById('workDate').value;
  const monthVal = document.getElementById('reportMonthPicker').value || getAppReportingMonthForDate(workDate);
  const { startISO: mStart, endISO: mEnd } = getAppReportingMonthBounds(monthVal);
  const rStart = document.getElementById('rangeStart').value;
  const rEnd = document.getElementById('rangeEnd').value;

  let label = '';
  let fn = () => true;

  if (scope === 'day') {
    label = `DAILY: ${workDate} (${getArabicDayName(workDate)})`;
    fn = d => d === workDate;
  } else if (['W1','W2','W3','W4','W5'].includes(scope)) {
    const wIdx = Number(scope.slice(1)) - 1;
    const { wkStart, wkEnd, isEmpty } = getAppReportingWeekBounds(monthVal, wIdx);
    label = isEmpty
      ? `WEEKLY (${scope}) - ${monthVal} (خارج نطاق 26–25)`
      : `WEEKLY (${scope}): ${fmtShortDate(wkStart)} → ${fmtShortDate(wkEnd)}`;
    fn = d => !isEmpty && d >= wkStart && d <= wkEnd;
  } else if (scope === 'month') {
    label = `MONTHLY CONSOLIDATED (${monthVal}): ${fmtShortDate(mStart)} → ${fmtShortDate(mEnd)}`;
    fn = d => d >= mStart && d <= mEnd;
  } else if (scope === 'custom') {
    label = `CUSTOM RANGE: ${rStart} → ${rEnd}`;
    fn = d => (!rStart || d >= rStart) && (!rEnd || d <= rEnd);
  } else {
    label = `ALL SAVED RECORDS (CUMULATIVE)`;
    fn = () => true;
  }
  return { scope, label, matchDate: fn };
}

// -------------------- تجميع كافة بيانات الاستمارة الرسمية --------------------
function buildReportDataset(scopeOverride) {
  const { scope, label, matchDate } = getScopeFilterPredicate(scopeOverride);
  const cases = allCases.filter(c => matchDate(c.date));
  const refs = [
    ...cases.filter(c => c.referral).map(c => ({
      date: c.date, type: c.referral.type, gender: c.gender,
      ageGroup: c.ageGroup, cash: c.referral.cash, comment: c.referral.comment
    })),
    ...standaloneRefs.filter(r => matchDate(r.date))
  ];

  let triageF = 0, triageM = 0, ghoF = 0, ghoM = 0;
  Object.entries(dailyOps).forEach(([d, v]) => {
    if (matchDate(d)) {
      triageF += Number(v.triageF) || 0;
      triageM += Number(v.triageM) || 0;
      ghoF += Number(v.ghoF) || 0;
      ghoM += Number(v.ghoM) || 0;
    }
  });

  // eDEWS Daily & Weekly exact ECHO formulas
  const edewsDaily = cases.filter(c => c.caseType === 'New' && EDEWS_DAILY_IDS.includes(c.diagId)).length;
  const activeNotifiableWeeks = new Set(
    cases.filter(c => c.caseType === 'New' && c.diagId >= EDEWS_WEEKLY_MIN_ID && c.diagId <= EDEWS_WEEKLY_MAX_ID)
      .map(c => getAppReportingMonthForDate(c.date) + '_' + getReportingWeekNumber(c.date))
  );
  const edewsWeekly = scope === 'day' || ['W1','W2','W3','W4','W5'].includes(scope)
    ? (activeNotifiableWeeks.size > 0 ? 1 : 0)
    : activeNotifiableWeeks.size;

  return { scope, label, cases, refs, triageF, triageM, ghoF, ghoM, edewsDaily, edewsWeekly };
}

// -------------------- بناء الاستمارة الرسمية بنفس شكل وألوان القالب الرسمي 100% --------------------
function renderReports() {
  updateCycleBadgesUI();
  const ds = buildReportDataset();
  const { scope, cases, refs, triageF, triageM, ghoF, ghoM, edewsDaily, edewsWeekly, label } = ds;

  const workDate = document.getElementById('workDate').value;
  const monthVal = document.getElementById('reportMonthPicker').value || getAppReportingMonthForDate(workDate);
  const { startISO: mStart, endISO: mEnd } = getAppReportingMonthBounds(monthVal);

  let formHeading = 'DAILY MORBIDITY FORM';
  let formDateDisplay = fmtShortDate(workDate);
  if (['W1', 'W2', 'W3', 'W4', 'W5'].includes(scope)) {
    const wIdx = Number(scope.slice(1)) - 1;
    const wb = getAppReportingWeekBounds(monthVal, wIdx);
    formHeading = `WEEKLY MORBIDITY FORM (${scope})`;
    formDateDisplay = wb.isEmpty ? 'Out of Cycle' : `${fmtShortDate(wb.wkStart)} - ${fmtShortDate(wb.wkEnd)}`;
  } else if (scope === 'month') {
    formHeading = 'MONTHLY MORBIDITY FORM';
    formDateDisplay = `${fmtShortDate(mStart)} - ${fmtShortDate(mEnd)}`;
  } else if (scope === 'custom') {
    formHeading = 'CUSTOM MORBIDITY FORM';
    formDateDisplay = `${fmtShortDate(document.getElementById('rangeStart').value)} - ${fmtShortDate(document.getElementById('rangeEnd').value)}`;
  } else if (scope === 'all') {
    formHeading = 'CUMULATIVE MORBIDITY FORM';
    formDateDisplay = 'All Saved Records';
  }

  // 1. Beneficiaries Table (NEW BENEFICIARIES #B7DDE8 + FOLLOW UP #FBD4B4 + Total #C4BD97)
  let benRowsHtml = '';
  const benSums = new Array(15).fill(0);
  ['Female', 'Male'].forEach(g => {
    const chk = g === 'Female' ? isFemaleCase : isMaleCase;
    let newB = 0, fuB = 0;
    const nArr = AGE_GROUPS.map((ag, i) => {
      const totalAge = cases.filter(c => chk(c) && c.ageGroup === ag).length;
      const nb = Math.min(totalAge, cases.filter(c => chk(c) && c.ageGroup === ag && (c.benType || c.caseType) === 'New').length);
      newB += nb; benSums[i] += nb; return nb;
    });
    benSums[6] += newB;
    const fArr = AGE_GROUPS.map((ag, i) => {
      const totalAge = cases.filter(c => chk(c) && c.ageGroup === ag).length;
      const fb = Math.max(0, totalAge - nArr[i]);
      fuB += fb; benSums[7 + i] += fb; return fb;
    });
    benSums[13] += fuB;
    benSums[14] += (newB + fuB);
    benRowsHtml += `<tr>
      <td class="tpl-sand">${g[0]}</td>
      ${nArr.map(nz).join('')}
      <td class="tpl-tan">${newB}</td>
      ${fArr.map(nz).join('')}
      <td class="tpl-tan">${fuB}</td>
      <td class="tpl-tan">${newB + fuB}</td>
    </tr>`;
  });

  // 2. Morbidity Matrix (1-55 + Category A-E #C6D9F0 red titles + Subcat a-b #DDD9C3 red titles + Blocked #C4BD97 + Total #95B3D7)
  const diagRowValues = {};
  DIAGNOSES.forEach(d => {
    const dCases = cases.filter(c => c.diagId === d.id);
    const arr = [];
    AGE_GROUPS.forEach(ag => {
      arr.push(dCases.filter(c => c.caseType === 'New' && c.ageGroup === ag && isFemaleCase(c)).length);
      arr.push(dCases.filter(c => c.caseType === 'New' && c.ageGroup === ag && isMaleCase(c)).length);
    });
    AGE_GROUPS.forEach(ag => {
      arr.push(dCases.filter(c => c.caseType === 'Follow up' && c.ageGroup === ag && isFemaleCase(c)).length);
      arr.push(dCases.filter(c => c.caseType === 'Follow up' && c.ageGroup === ag && isMaleCase(c)).length);
    });
    const tf = dCases.filter(isFemaleCase).length;
    const tm = dCases.filter(isMaleCase).length;
    arr.push(tf, tm, tf + tm);
    diagRowValues[d.id] = arr;
  });

  const sumIds = ids => {
    const s = new Array(27).fill(0);
    ids.forEach(id => diagRowValues[id].forEach((v, i) => s[i] += v));
    return s;
  };
  const rangeIds = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const sub_a = sumIds(rangeIds(1, 29));
  const sub_b = sumIds(rangeIds(30, 34));
  const cat_A = sumIds(rangeIds(1, 34));
  const cat_B = sumIds(rangeIds(35, 47));
  const cat_C = sumIds(rangeIds(48, 49));
  const cat_D = sumIds(rangeIds(50, 52));
  const cat_E = sumIds(rangeIds(53, 55));
  const grandTot = sumIds(rangeIds(1, 55));

  const renderSubtotalRow = (code, title, arr, cls) =>
    `<tr class="${cls}"><td>${code}</td><td class="diag-name-cell">${title}</td>${arr.map(v => `<td>${v}</td>`).join('')}<td></td><td></td></tr>`;

  let matBody = '';
  DIAGNOSES.forEach(d => {
    if (d.id === 1) {
      matBody += renderSubtotalRow('A', 'Communicable Diseases', cat_A, 'tpl-cat-row');
      matBody += renderSubtotalRow('a', 'Notifiable Diseases', sub_a, 'tpl-subcat-row');
    } else if (d.id === 30) {
      matBody += renderSubtotalRow('b', 'Other Infectious / Communicable Diseases', sub_b, 'tpl-subcat-row');
    } else if (d.id === 35) {
      matBody += renderSubtotalRow('B', 'Non-Communicable Diseases', cat_B, 'tpl-cat-row');
    } else if (d.id === 48) {
      matBody += renderSubtotalRow('C', 'Reproductive Health (Not include Routine Preventive services)', cat_C, 'tpl-cat-row');
    } else if (d.id === 50) {
      matBody += renderSubtotalRow('D', 'Trauma-Related Injuries', cat_D, 'tpl-cat-row');
    } else if (d.id === 53) {
      matBody += renderSubtotalRow('E', 'Others', cat_E, 'tpl-cat-row');
    }

    const vals = diagRowValues[d.id];
    const cellsHtml = vals.map((v, idx) => {
      if (idx < 24) {
        const ag = AGE_GROUPS[Math.floor((idx % 12) / 2)];
        const gen = idx % 2 === 0 ? 'Female' : 'Male';
        if (!isDiagnosisCellAllowed(d.id, ag, gen)) return `<td class="tpl-blocked">.</td>`;
        return nz(v);
      }
      if (idx === 24 || idx === 25) return `<td class="tpl-tot-fm">${v}</td>`;
      return `<td class="tpl-tot-all">${v}</td>`;
    }).join('');
    const cmt = diagComments[d.id] || {};
    matBody += `<tr><td><b>${d.id}</b></td><td class="diag-name-cell">${escapeHtmlAttr(d.name)}</td>${cellsHtml}<td class="cmt-cell">${escapeHtmlAttr(cmt.hfmd || '')}</td><td class="cmt-cell">${escapeHtmlAttr(cmt.hfam || '')}</td></tr>`;
  });
  matBody += `<tr class="tpl-grand-row"><td colspan="2">Total</td>${grandTot.map(v => `<td>${v}</td>`).join('')}<td></td><td></td></tr>`;

  // 3. Referrals Table (Rows 78-89: #C4BD97 headers, #D8D8D8 row labels, #DDD9C3 F/M total, #C4BD97 All total & blocked cells)
  const cashSums = new Array(15).fill(0);
  const refRowsHtml = REFERRAL_TYPES.map(rt => {
    const rList = refs.filter(r => r.type === rt.id);
    const cells = [];
    let rf = 0, rm = 0;
    AGE_GROUPS.forEach((ag, i) => {
      const fCnt = rList.filter(r => r.ageGroup === ag && isFemaleCase(r)).length;
      const mCnt = rList.filter(r => r.ageGroup === ag && isMaleCase(r)).length;
      rf += fCnt; rm += mCnt;
      const fCash = rList.filter(r => r.ageGroup === ag && isFemaleCase(r) && r.cash).length;
      const mCash = rList.filter(r => r.ageGroup === ag && isMaleCase(r) && r.cash).length;
      cashSums[i * 2] += fCash; cashSums[i * 2 + 1] += mCash;

      cells.push(isReferralCellAllowed(rt.id, ag, 'Female') ? nz(fCnt) : `<td class="tpl-blocked">.</td>`);
      cells.push(isReferralCellAllowed(rt.id, ag, 'Male') ? nz(mCnt) : `<td class="tpl-blocked">.</td>`);
    });
    const rCashF = rList.filter(r => isFemaleCase(r) && r.cash).length;
    const rCashM = rList.filter(r => isMaleCase(r) && r.cash).length;
    cashSums[12] += rCashF; cashSums[13] += rCashM; cashSums[14] += (rCashF + rCashM);
    const cmts = rList.map(r => r.comment).filter(Boolean).join('; ');
    return `<tr><td class="tpl-gray-lbl">${escapeHtmlAttr(rt.label)}</td>${cells.join('')}<td class="tpl-tot-fm">${rf}</td><td class="tpl-tot-fm">${rm}</td><td class="tpl-tot-all">${rf + rm}</td><td class="cmt-cell">${escapeHtmlAttr(cmts)}</td></tr>`;
  }).join('');

  // 4. Special Groups Table (IDPs, Migrants, Disability as in template.xlsx)
  const spRowsHtml = ['IDPs', 'Migrants', 'Disability'].map(sg => {
    const uF = cases.filter(c => c.specialGroup === sg && UNDER_18_AGES.includes(c.ageGroup) && isFemaleCase(c)).length;
    const uM = cases.filter(c => c.specialGroup === sg && UNDER_18_AGES.includes(c.ageGroup) && isMaleCase(c)).length;
    const oF = cases.filter(c => c.specialGroup === sg && OVER_18_AGES.includes(c.ageGroup) && isFemaleCase(c)).length;
    const oM = cases.filter(c => c.specialGroup === sg && OVER_18_AGES.includes(c.ageGroup) && isMaleCase(c)).length;
    return `<tr><td style="text-align:left;font-weight:800;padding-left:6px;">${sg}</td>${nz(uF)}${nz(uM)}${nz(oF)}${nz(oM)}<td class="tpl-tot-all">${uF + uM + oF + oM}</td></tr>`;
  }).join('');

  // 5. Restricted-Use Drugs (5 Drugs)
  const drugCounts = RESTRICTED_DRUGS.map(dr => cases.filter(c => c.restrictedDrugs && c.restrictedDrugs.includes(dr.id)).length);
  const drugTotal = drugCounts.reduce((a, b) => a + b, 0);

  // 6. IMCI + Elderly (>65 Yrs) + GHO
  const vitA_06F = cases.filter(c => c.vitA && c.ageGroup === '0-6 months' && isFemaleCase(c)).length;
  const vitA_06M = cases.filter(c => c.vitA && c.ageGroup === '0-6 months' && isMaleCase(c)).length;
  const vitA_759F = cases.filter(c => c.vitA && c.ageGroup === '7-59 months' && isFemaleCase(c)).length;
  const vitA_759M = cases.filter(c => c.vitA && c.ageGroup === '7-59 months' && isMaleCase(c)).length;

  const imci_06F = grandTot[0] + grandTot[12];
  const imci_06M = grandTot[1] + grandTot[13];
  const imci_759F = grandTot[2] + grandTot[14];
  const imci_759M = grandTot[3] + grandTot[15];

  const eldF = cases.filter(c => c.elderly65 && isFemaleCase(c)).length;
  const eldM = cases.filter(c => c.elderly65 && isMaleCase(c)).length;

  const logoHtml = (typeof ECHO_OFFICIAL_LOGO_URI !== 'undefined' && ECHO_OFFICIAL_LOGO_URI)
    ? `<img src="${ECHO_OFFICIAL_LOGO_URI}" alt="Official Logo" class="echo-logo-img">`
    : '';

  document.getElementById('printableReportArea').innerHTML = `
    <div class="echo-canvas">
      <!-- Top Strip (Rows 2-5 of template.xlsx) -->
      <div class="echo-top-strip">
        <div class="echo-brand-block">
          <div>
            <div class="echo-brand-title">Morbidity-IMCI<br>Daily Form</div>
            <div class="echo-brand-sub">${escapeHtmlAttr(facility.project || 'ECHO 23028')}</div>
          </div>
          ${logoHtml}
        </div>
        <div>
          <table class="morbidity-table">
            <thead>
              <tr>
                <th rowspan="2" class="tpl-sand">Gender</th>
                <th colspan="6" class="tpl-ben-new">NEW BENEFICIARIES</th>
                <th rowspan="2" class="tpl-tan">Total</th>
                <th colspan="6" class="tpl-ben-fu">FOLLOW UP</th>
                <th rowspan="2" class="tpl-tan">Total</th>
                <th rowspan="2" class="tpl-tan">Total</th>
              </tr>
              <tr>
                ${AGE_LABELS_SHORT.map(a => `<th class="tpl-ben-new">${a}</th>`).join('')}
                ${AGE_LABELS_SHORT.map(a => `<th class="tpl-ben-fu">${a}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${benRowsHtml}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Meta, Main Banner & Triage Strip (Rows 8-10 of template.xlsx) -->
      <div class="echo-meta-strip">
        <div class="echo-meta-left">
          <table>
            <tr><td class="echo-meta-lbl">COLLECTION SITE:</td><td>${escapeHtmlAttr(facility.shortName || '—')}</td></tr>
            <tr><td class="echo-meta-lbl">DATE:</td><td>${escapeHtmlAttr(formDateDisplay)}</td></tr>
            <tr><td class="echo-meta-lbl">COLLECTED BY:</td><td>${escapeHtmlAttr(facility.doctor || '—')}</td></tr>
          </table>
        </div>
        <div class="echo-meta-center">
          <div class="echo-form-main-title">${formHeading}</div>
          <div class="echo-form-scope-sub">${label} | Total Consultations: ${cases.length}</div>
          <div class="echo-form-note">NOTE: ONLY 1 MAIN DIAGNOSIS PER PATIENT.</div>
        </div>
        <div class="echo-meta-triage">
          <div class="echo-triage-caption">Total Cases triaged at HC entry by HF Triage Nurse</div>
          <table>
            <thead><tr><th class="tpl-tan">Female</th><th class="tpl-tan">Male</th><th class="tpl-tan">Total</th></tr></thead>
            <tbody><tr>${nz(triageF)}${nz(triageM)}<td class="tpl-tan">${triageF + triageM}</td></tr></tbody>
          </table>
        </div>
      </div>

      <!-- Main Morbidity Table (Rows 11-75 of template.xlsx) -->
      <div class="table-scroll">
        <table class="morbidity-table">
          <thead>
            <tr>
              <th rowspan="3" class="tpl-sand">SN</th>
              <th rowspan="3" class="tpl-sand">DIAGNOSIS</th>
              <th colspan="12" class="tpl-morb-new">NEW CASES</th>
              <th colspan="12" class="tpl-morb-fu">FOLLOW UP CASES</th>
              <th colspan="3" rowspan="2" class="tpl-sand">TOTAL</th>
              <th rowspan="3" class="tpl-sand">HFMD comments</th>
              <th rowspan="3" class="tpl-sand">HFAM comments</th>
            </tr>
            <tr>
              ${AGE_LABELS_SHORT.map(a => `<th colspan="2" class="tpl-morb-new">${a}</th>`).join('')}
              ${AGE_LABELS_SHORT.map(a => `<th colspan="2" class="tpl-morb-fu">${a}</th>`).join('')}
            </tr>
            <tr>
              ${AGE_GROUPS.map(() => `<th class="tpl-morb-new">F</th><th class="tpl-morb-new">M</th>`).join('')}
              ${AGE_GROUPS.map(() => `<th class="tpl-morb-fu">F</th><th class="tpl-morb-fu">M</th>`).join('')}
              <th class="tpl-sand">F</th><th class="tpl-sand">M</th><th class="tpl-tan">Total</th>
            </tr>
          </thead>
          <tbody>${matBody}</tbody>
        </table>
      </div>

      <!-- Bottom Split: Referrals + Special Groups & Restricted-Use Drugs (Rows 78-89) -->
      <div class="echo-split-bottom">
        <div>
          <table class="morbidity-table">
            <thead>
              <tr>
                <th rowspan="2" class="tpl-tan">REFERRALS</th>
                ${AGE_LABELS_SHORT.map(a => `<th colspan="2" class="tpl-tan">${a}</th>`).join('')}
                <th colspan="2" class="tpl-tan">Total</th>
                <th rowspan="2" class="tpl-tan">Total</th>
                <th rowspan="2" class="tpl-tan">COMMENTS<br>(CASE DETAILS)</th>
              </tr>
              <tr>
                ${AGE_GROUPS.map(() => `<th class="tpl-tan">F</th><th class="tpl-tan">M</th>`).join('')}
                <th class="tpl-tan">F</th><th class="tpl-tan">M</th>
              </tr>
            </thead>
            <tbody>
              ${refRowsHtml}
              <tr>
                <td class="tpl-gray-lbl">Total Referred cases who received cash assistance</td>
                ${cashSums.slice(0, 12).map(nz).join('')}
                <td class="tpl-tot-fm">${cashSums[12]}</td>
                <td class="tpl-tot-fm">${cashSums[13]}</td>
                <td class="tpl-tot-all">${cashSums[14]}</td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;">
          <table class="morbidity-table">
            <thead>
              <tr>
                <th rowspan="2" style="background:#fff;font-weight:900;">Special Groups</th>
                <th colspan="2" class="tpl-tan">0 - 18 Y</th>
                <th colspan="2" class="tpl-tan">&ge; 18 Y</th>
                <th rowspan="2" class="tpl-tan">Total</th>
              </tr>
              <tr>
                <th class="tpl-tan">F</th><th class="tpl-tan">M</th>
                <th class="tpl-tan">F</th><th class="tpl-tan">M</th>
              </tr>
            </thead>
            <tbody>${spRowsHtml}</tbody>
          </table>

          <table class="morbidity-table">
            <thead>
              <tr><th colspan="7" class="tpl-tan">Number of people treated for the restricted use indication</th></tr>
              <tr>
                <th class="tpl-tan">Drug</th>
                ${RESTRICTED_DRUGS.map(d => `<th style="background:#fff;white-space:normal;font-size:8.5px;">${d.short}</th>`).join('')}
                <th class="tpl-tan">Total</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td class="tpl-tan">Female</td>
                ${drugCounts.map(nz).join('')}
                <td class="tpl-tan">${drugTotal}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- eDEWS Warnings Strip (Row 90 / Row 192) -->
      <div class="edews-bar">
        <div class="edews-box ${edewsDaily > 0 ? 'alert-on' : ''}">
          <span class="edews-lbl">eDEWS daily warning (#5, #6, #7, #8, #11, #12, #17, #18 New Cases)</span>
          <span class="edews-num">${edewsDaily}</span>
        </div>
        <div class="edews-box ${edewsWeekly > 0 ? 'alert-on' : ''}">
          <span class="edews-lbl">eDEWS weekly warning (Notifiable Diseases #1 - #29)</span>
          <span class="edews-num">${edewsWeekly}</span>
        </div>
      </div>

      <!-- IMCI, Elderly >65 & GHO Trained Strip (Rows 94-98) -->
      <div class="echo-imci-strip">
        <table class="morbidity-table">
          <thead>
            <tr>
              <th rowspan="2" class="tpl-tan">IMCI</th>
              <th colspan="2" class="tpl-tan">0-6 m.o.</th>
              <th colspan="2" class="tpl-tan">&gt; 6-59 m.o.</th>
              <th colspan="2" class="tpl-tan">TOTAL</th>
            </tr>
            <tr>
              <th class="tpl-tan">female</th><th class="tpl-tan">male</th>
              <th class="tpl-tan">female</th><th class="tpl-tan">male</th>
              <th class="tpl-tan">female</th><th class="tpl-tan">male</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="tpl-gray-lbl">Patients receiving Vitamin A</td>
              ${nz(vitA_06F)}${nz(vitA_06M)}${nz(vitA_759F)}${nz(vitA_759M)}
              <td class="tpl-tot-all">${vitA_06F + vitA_759F}</td>
              <td class="tpl-tot-all">${vitA_06M + vitA_759M}</td>
            </tr>
            <tr>
              <td class="tpl-gray-lbl">Total # of IMCI consultations</td>
              ${nz(imci_06F)}${nz(imci_06M)}${nz(imci_759F)}${nz(imci_759M)}
              <td class="tpl-tot-all">${imci_06F + imci_759F}</td>
              <td class="tpl-tot-all">${imci_06M + imci_759M}</td>
            </tr>
          </tbody>
        </table>

        <table class="morbidity-table">
          <thead>
            <tr><th colspan="3" style="background:#fff;white-space:normal;font-size:9px;">Total Consultation cases of Elderly people (&gt;65 Yrs)</th></tr>
            <tr><th class="tpl-tan">female</th><th class="tpl-tan">male</th><th class="tpl-tan">Total</th></tr>
          </thead>
          <tbody><tr>${nz(eldF)}${nz(eldM)}<td class="tpl-tan">${eldF + eldM}</td></tr></tbody>
        </table>

        <table class="morbidity-table">
          <thead>
            <tr><th colspan="3" style="background:#fff;white-space:normal;font-size:9px;">Number of GHO trained (on job coaching)</th></tr>
            <tr><th class="tpl-tan">female</th><th class="tpl-tan">male</th><th class="tpl-tan">Total</th></tr>
          </thead>
          <tbody><tr>${nz(ghoF)}${nz(ghoM)}<td class="tpl-tan">${ghoF + ghoM}</td></tr></tbody>
        </table>
      </div>
    </div>
  `;
}

// -------------------- التبويب 4: لوحة التحليل والإنذار الوبائي --------------------
function renderAnalytics() {
  const ds = buildReportDataset();
  const { cases, refs, edewsDaily, edewsWeekly, label } = ds;
  const fCnt = cases.filter(isFemaleCase).length;
  const u5Cnt = cases.filter(c => UNDER_5_AGES.includes(c.ageGroup)).length;
  const idpCnt = cases.filter(c => c.specialGroup === 'IDPs').length;

  const diagMap = {};
  cases.forEach(c => { diagMap[c.diagId] = (diagMap[c.diagId] || 0) + 1; });
  const top8 = Object.entries(diagMap).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const maxVal = top8.length ? top8[0][1] : 1;

  const edewsList = DIAGNOSES.filter(d => EDEWS_DAILY_IDS.includes(d.id)).map(d => ({
    d, cnt: cases.filter(c => c.caseType === 'New' && c.diagId === d.id).length
  }));

  document.getElementById('analyticsContainer').innerHTML = `
    <div class="card"><strong>📊 التحليل الوبائي للنطاق: ${label}</strong></div>
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-val">${cases.length}</div><div class="kpi-lbl">إجمالي الاستشارات</div></div>
      <div class="kpi-card"><div class="kpi-val">${cases.length ? Math.round((fCnt/cases.length)*100) : 0}%</div><div class="kpi-lbl">نسبة الإناث (${fCnt})</div></div>
      <div class="kpi-card"><div class="kpi-val">${u5Cnt}</div><div class="kpi-lbl">أطفال IMCI (&lt;5 سنوات)</div></div>
      <div class="kpi-card"><div class="kpi-val" style="color:${edewsDaily>0?'#dc2626':'#16a34a'}">${edewsDaily}</div><div class="kpi-lbl">تنبيهات eDEWS اليومية (الأسبوعي: ${edewsWeekly})</div></div>
    </div>
    <div class="grid-2-resp">
      <div class="card">
        <div class="section-title"><span>🔥 أعلى 8 تشخيصات مسجلة</span><span>نازحون (IDPs): ${idpCnt} | إحالات: ${refs.length}</span></div>
        ${top8.length ? top8.map(([id, cnt]) => {
          const d = DIAGNOSES.find(x => x.id === Number(id));
          return `<div class="bar-row"><span style="width:170px;direction:ltr;text-align:left;">#${id} ${d.name}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.round((cnt/maxVal)*100)}%"></div></div><strong>${cnt}</strong></div>`;
        }).join('') : '<p style="color:#64748b;">لا توجد بيانات في هذا النطاق بعد.</p>'}
      </div>
      <div class="card">
        <div class="section-title"><span>🚨 مرصد أمراض التبليغ اليومي الفوري (eDEWS Daily)</span></div>
        ${edewsList.map(x => `<div class="mini-item" style="${x.cnt>0?'background:#fee2e2;border-color:#dc2626;color:#991b1b;':''}">
          <span dir="ltr"><strong>#${x.d.id}</strong> ${x.d.name}</span><strong>${x.cnt} حالة جديدة</strong>
        </div>`).join('')}
      </div>
    </div>
    ${(() => {
      const mMap = {};
      cases.forEach(c => {
        const who = (c.enteredBy && c.enteredBy.trim()) ? c.enteredBy.trim() : 'غير محدد';
        mMap[who] = (mMap[who] || 0) + 1;
      });
      const mList = Object.entries(mMap).sort((a, b) => b[1] - a[1]);
      if (!mList.length) return '';
      const mMax = mList[0][1] || 1;
      return `<div class="card">
        <div class="section-title"><span>👥 توزيع الحالات المسجلة حسب أعضاء الفريق (${mList.length})</span></div>
        ${mList.map(([name, cnt]) => `<div class="bar-row"><span style="width:160px;">👤 ${escapeHtmlAttr(name)}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.round((cnt/mMax)*100)}%"></div></div><strong>${cnt} حالة</strong></div>`).join('')}
      </div>`;
    })()}
  `;
}

// -------------------- التصدير المزدوج: حفظ مباشر في الجهاز + إرسال / مشاركة نسخة --------------------
function base64ToBlob(b64, type) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type });
}

function sanitizeExportFilename(filename) {
  return String(filename || 'ECHO23028_File')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'ECHO23028_File';
}

function writeBlobToCordovaDir(dirUrl, fileName, blob) {
  return new Promise((resolve, reject) => {
    window.resolveLocalFileSystemURL(dirUrl, dirEntry => {
      dirEntry.getFile(fileName, { create: true, exclusive: false }, fileEntry => {
        fileEntry.createWriter(writer => {
          writer.onwriteend = () => resolve(fileEntry.nativeURL || (dirUrl + fileName));
          writer.onerror = err => reject(err);
          writer.write(blob);
        }, reject);
      }, reject);
    }, reject);
  });
}

// حفظ الملف مباشرة في مجلد التنزيلات العام (Download) عبر Android MediaStore API + دعم المتصفح
async function saveBase64FileToDevice(pureBase64, filename, mimeType) {
  const safeName = sanitizeExportFilename(filename);

  // 1. داخل تطبيق الأندرويد (Cordova) عبر إضافة DownloadSaver (تحفظ في Download العام على أندرويد 10-15 بدون تعارض Scoped Storage)
  if (window.DownloadSaver && typeof window.DownloadSaver.saveBase64 === 'function') {
    try {
      const res = await new Promise((resolve, reject) => {
        window.DownloadSaver.saveBase64(safeName, mimeType || 'application/octet-stream', pureBase64, resolve, reject);
      });
      const savedName = (res && res.fileName) ? res.fileName : safeName;
      showToast(`✅ تم الحفظ في التنزيلات (Download): ${savedName}`);
      alert(`✅ تم حفظ الملف في مجلد التنزيلات بنجاح!\n\nاسم الملف:\n${savedName}\n\nالمسار:\nالتخزين الداخلي / Download`);
      return true;
    } catch (e) {
      // في حال فشل الحفظ المباشر ننتقل للبديل التالي
    }
  }

  const blob = base64ToBlob(pureBase64, mimeType);

  // 2. محاولة الحفظ في Download للأجهزة القديمة جداً (أندرويد 8-9) بدون الحفظ في مسار Android/data المحمي
  if (window.cordova && window.resolveLocalFileSystemURL && window.cordova.file && window.cordova.file.externalRootDirectory) {
    try {
      await writeBlobToCordovaDir(window.cordova.file.externalRootDirectory + 'Download/', safeName, blob);
      showToast(`✅ تم حفظ الملف في مجلد التنزيلات (Download): ${safeName}`);
      alert(`✅ تم حفظ الملف في مجلد التنزيلات بنجاح!\n\nاسم الملف:\n${safeName}\n\nالمسار:\nالتخزين الداخلي / Download`);
      return true;
    } catch (e) {}
  }

  // 3. إذا كانت النسخة قديمة بدون إضافة DownloadSaver -> افتح نافذة المشاركة/الحفظ بدلاً من إخفائه في Android/data
  if (window.cordova && window.plugins && window.plugins.socialsharing) {
    await shareBase64File(pureBase64, safeName, mimeType, 'حفظ الملف في الجهاز (اختر مدير الملفات أو التنزيلات)');
    return true;
  }

  // 4. في المتصفح (جوال أو كمبيوتر) -> تنزيل مباشر لمجلد Downloads
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 2500);
  showToast('📥 تم حفظ الملف في مجلد التنزيلات (Download): ' + safeName);
  return true;
}

// إرسال / مشاركة نسخة من الملف (واتساب / تيليجرام / بريد)
async function shareBase64File(pureBase64, filename, mimeType, chooserTitle) {
  const safeName = sanitizeExportFilename(filename);

  if (window.plugins && window.plugins.socialsharing) {
    const title = chooserTitle || 'إرسال نسخة عبر واتساب أو تطبيق آخر';
    window.plugins.socialsharing.shareWithOptions(
      { message: safeName, subject: safeName, files: [`df:${safeName};data:${mimeType};base64,${pureBase64}`], chooserTitle: title },
      () => showToast('✅ تمت مشاركة النسخة بنجاح'),
      () => window.plugins.socialsharing.shareWithOptions(
        { message: safeName, subject: safeName, files: [`df:${safeName};base64,${pureBase64}`], chooserTitle: title },
        () => showToast('✅ تمت مشاركة النسخة بنجاح'),
        () => window.plugins.socialsharing.share(null, safeName, `data:${mimeType};base64,${pureBase64}`, null)
      )
    );
    return;
  }

  const blob = base64ToBlob(pureBase64, mimeType);
  try {
    const file = new File([blob], safeName, { type: mimeType });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: safeName });
      return showToast('✅ تم إرسال النسخة بنجاح');
    }
  } catch (e) { if (e && e.name === 'AbortError') return; }

  // متصفح كمبيوتر لا يدعم Web Share -> تنزيل مباشر كنسخة جاهزة للإرسال
  await saveBase64FileToDevice(pureBase64, safeName, mimeType);
}

// -------------------- تصدير ملف Excel الرسمي المطابق للقالب 100% (حفظ في الجهاز / إرسال نسخة) --------------------
let pendingExcelExportMode = 'save';

async function exportOfficialExcel(mode, skipQualityCheck) {
  const actionMode = mode === 'share' ? 'share' : 'save';
  const tpl = await resolveTemplateSource();
  if (!tpl) {
    pendingExportAfterTemplateUpload = true;
    pendingExcelExportMode = actionMode;
    await openTemplateModal();
    showToast('📂 اختر ملف القالب الرسمي (.xlsx) مرة واحدة وسيتم تعبئته وتصديره تلقائياً');
    return;
  }

  const targetMonth = document.getElementById('reportMonthPicker').value || getAppReportingMonthForDate(document.getElementById('workDate').value);
  const cycleBounds = getAppReportingMonthBounds(targetMonth);

  if (!skipQualityCheck) {
    const qc = runPreExportQualityCheck(targetMonth, cycleBounds);
    if (qc.shouldPromptBeforeExport) {
      openQualityCheckModal(actionMode, targetMonth, cycleBounds, qc);
      return;
    }
    showToast('✅ اجتاز التقرير فحص الجودة بنجاح — جاري تجهيز Excel...');
  }

  const overlay = document.getElementById('captureOverlay');
  const statusEl = document.getElementById('captureStatusText');
  statusEl.textContent = `جاري تعبئة القالب الرسمي (${(tpl.meta && tpl.meta.name) || 'ECHO 23028'}) بجميع الألوان والشعارات والمعادلات...`;
  overlay.classList.remove('hidden');

  try {
    const { pureBase64, filename } = await exportExactOfficialEchoExcel(
      allCases, dailyOps, standaloneRefs, diagComments, facility, targetMonth, cycleBounds
    );
    overlay.classList.add('hidden');
    const xlsxMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (actionMode === 'share') {
      await shareBase64File(pureBase64, filename, xlsxMime, 'إرسال نسخة من تقرير Excel الرسمي');
    } else {
      await saveBase64FileToDevice(pureBase64, filename, xlsxMime);
    }
  } catch (err) {
    overlay.classList.add('hidden');
    if (err && err.code === 'NO_TEMPLATE') {
      pendingExportAfterTemplateUpload = true;
      pendingExcelExportMode = actionMode;
      await openTemplateModal();
      return;
    }
    showToast('⚠️ تعذر تصدير القالب الرسمي: ' + (err.message || err));
  }
}

// -------------------- إدارة القالب الرسمي المرفوع داخل التطبيق --------------------
let pendingExportAfterTemplateUpload = false;

async function refreshTemplateStatusUI() {
  const statusEl = document.getElementById('templateStatusText');
  const delBtn = document.getElementById('btnDeleteTemplate');
  const hdrBtn = document.getElementById('btnTemplateMgr');

  const tpl = await resolveTemplateSource();
  if (!tpl) {
    if (statusEl) statusEl.innerHTML = '⚠️ <strong>لم يتم رفع القالب الرسمي بعد.</strong><br><small>ارفع ملف <code>جديد اكسل.xlsx</code> بالأسفل مرة واحدة ليُحفظ للأبد.</small>';
    if (delBtn) delBtn.classList.add('hidden');
    if (hdrBtn) { hdrBtn.textContent = '📄 رفع القالب'; hdrBtn.style.background = '#d97706'; }
    return null;
  }

  const m = tpl.meta || {};
  const sizeKB = m.size ? (m.size / 1024).toFixed(0) + ' KB' : '';
  const sheetsInfo = Array.isArray(m.sheets) && m.sheets.length ? ` | الأوراق: ${m.sheets.join(', ')}` : '';
  const srcLabel = tpl.source === 'uploaded' ? 'محفوظ في ذاكرة التطبيق (أوفلاين)' : 'مضمّن افتراضياً مع التطبيق';

  if (statusEl) {
    statusEl.innerHTML = `✅ <strong>${m.name || 'القالب الرسمي.xlsx'}</strong> ${sizeKB ? `(${sizeKB})` : ''}<br><small style="color:#0f766e;">${srcLabel}${sheetsInfo}</small>`;
  }
  if (delBtn) delBtn.classList.toggle('hidden', tpl.source !== 'uploaded');
  if (hdrBtn) { hdrBtn.textContent = '📄 القالب ✅'; hdrBtn.style.background = '#0d9488'; }
  return tpl;
}

async function openTemplateModal() {
  openModal('templateModal');
  await refreshTemplateStatusUI();
}

function handleTemplateUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  const NativeReader = (window.FileReader && window.FileReader.REAL_READER) ? window.FileReader.REAL_READER : window.FileReader;
  const reader = new NativeReader();
  reader.onload = async ev => {
    try {
      const bytes = new Uint8Array(ev.target.result);
      const info = await inspectEchoTemplateBytes(bytes);
      const meta = {
        name: file.name,
        size: bytes.byteLength,
        sheets: info.sheetNames,
        weeks: info.weekSheets,
        savedAt: new Date().toISOString()
      };
      await saveUploadedTemplateToIDB(meta, bytes);
      await refreshTemplateStatusUI();
      showToast(`✅ تم حفظ القالب الرسمي (${file.name}) بنجاح — ${info.sheetNames.length} أوراق`);
      if (pendingExportAfterTemplateUpload) {
        pendingExportAfterTemplateUpload = false;
        closeModal('templateModal');
        await exportOfficialExcel(pendingExcelExportMode);
      }
    } catch (err) {
      showToast('⚠️ ' + (err.message || 'تعذر قراءة ملف القالب'));
    }
    e.target.value = '';
  };
  reader.readAsArrayBuffer(file);
}

async function deleteSavedTemplate() {
  if (!confirm('حذف القالب الرسمي المحفوظ من ذاكرة التطبيق؟')) return;
  await clearUploadedTemplateFromIDB();
  await refreshTemplateStatusUI();
  showToast('🗑️ تم حذف القالب المحفوظ');
}

async function exportOfficialExcelFromModal(mode) {
  closeModal('templateModal');
  await exportOfficialExcel(mode || 'save');
}

// -------------------- مركز دمج الفريق والنسخ الاحتياطي الأوفلاين (JSON) --------------------
function getBackupExportFilter(scope) {
  const workDate = document.getElementById('workDate').value;
  const repMonth = getAppReportingMonthForDate(workDate);
  if (scope === 'day') {
    return { tag: workDate, match: d => d === workDate };
  }
  if (scope === 'week') {
    const wk = getReportingWeekNumber(workDate);
    return { tag: `${repMonth}_${wk}`, match: d => getAppReportingMonthForDate(d) === repMonth && getReportingWeekNumber(d) === wk };
  }
  if (scope === 'month') {
    return { tag: repMonth, match: d => getAppReportingMonthForDate(d) === repMonth };
  }
  return { tag: `Full_${workDate}`, match: () => true };
}

function buildTeamExportPayload(scope) {
  const { tag, match } = getBackupExportFilter(scope);
  const myDev = getOrCreateDeviceId();
  const myName = getCurrentMemberName();

  const expCases = allCases.filter(c => match(c.date)).map(c => ({
    ...c,
    deviceId: c.deviceId || myDev,
    enteredBy: c.enteredBy || myName
  }));
  const expRefs = standaloneRefs.filter(r => match(r.date)).map(r => ({
    ...r,
    deviceId: r.deviceId || myDev,
    enteredBy: r.enteredBy || myName
  }));
  const expOps = {};
  Object.entries(dailyOps).forEach(([dt, v]) => {
    if (match(dt)) expOps[dt] = normalizeDailyOpsEntry(v, myDev, myName);
  });

  return {
    tag,
    payload: {
      schemaVersion: 3,
      exportedAt: new Date().toISOString(),
      exportScope: scope,
      sender: { deviceId: myDev, name: myName },
      facility,
      allCases: expCases,
      dailyOps: expOps,
      standaloneRefs: expRefs,
      diagComments,
      reportingCycles,
      ...(scope === 'all' ? { mergeBatches } : {})
    }
  };
}

function updateBackupScopePreview() {
  const scopeEl = document.getElementById('backupExportScope');
  const scope = scopeEl ? scopeEl.value : 'all';
  const { match } = getBackupExportFilter(scope);
  const cnt = allCases.filter(c => match(c.date)).length;
  const el = document.getElementById('modalScopeCount');
  if (el) el.textContent = cnt;
}

function openBackupModal() {
  document.getElementById('modalTotalCases').textContent = allCases.length;
  document.getElementById('backupPasteArea').value = '';
  const nameInput = document.getElementById('teamMemberNameInput');
  if (nameInput) nameInput.value = getCurrentMemberName();
  const idBadge = document.getElementById('deviceIdBadge');
  if (idBadge) idBadge.textContent = getOrCreateDeviceId();
  updateBackupScopePreview();
  updateUndoBannersUI();
  populateBatchCycleFilter(true);
  renderMergedBatchesUI();
  openModal('backupModal');
}

function toSafeAsciiTag(str) {
  const map = {
    'أ':'A','إ':'I','آ':'A','ا':'a','ب':'b','ت':'t','ث':'th','ج':'j','ح':'h','خ':'kh',
    'د':'d','ذ':'dh','ر':'r','ز':'z','س':'s','ش':'sh','ص':'s','ض':'d','ط':'t','ظ':'z',
    'ع':'a','غ':'gh','ف':'f','ق':'q','ك':'k','ل':'l','م':'m','ن':'n','ه':'h','و':'w',
    'ي':'y','ى':'a','ة':'h','ئ':'e','ؤ':'o'
  };
  const trans = String(str || '').split('').map(ch => map[ch] ?? ch).join('');
  return trans.replace(/[^a-zA-Z0-9-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20);
}

async function exportBackupJSON(mode) {
  const actionMode = mode === 'save' ? 'save' : 'share';
  const scope = (document.getElementById('backupExportScope') && document.getElementById('backupExportScope').value) || 'all';
  const { tag, payload } = buildTeamExportPayload(scope);
  const senderTag = toSafeAsciiTag(getCurrentMemberName()) || getOrCreateDeviceId().slice(-6);
  const fname = `ECHO23028_Team_${senderTag}_${tag}.json`;
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload, null, 2))));
  if (actionMode === 'save') {
    await saveBase64FileToDevice(b64, fname, 'application/json');
  } else {
    await shareBase64File(b64, fname, 'application/json', 'إرسال ملف بيانات الفريق (.json)');
  }
}

function copyBackupToClipboard() {
  const scope = (document.getElementById('backupExportScope') && document.getElementById('backupExportScope').value) || 'all';
  const { payload } = buildTeamExportPayload(scope);
  const txt = JSON.stringify(payload);
  document.getElementById('backupPasteArea').value = txt;
  if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => showToast('📋 تم نسخ كود الفريق للحافظة — الصقه في واتساب')).catch(() => {});
}

function formatArabicDateTimeShort(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return String(isoStr).slice(0, 16).replace('T', ' ');
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${day}/${m}/${y} ${hh}:${mm}`;
}

function detectSourceType(sourceLabel, parsed) {
  if (parsed && parsed.importedFromExcel) return 'excel';
  const nm = String(sourceLabel || '').toLowerCase();
  if (/\.(xlsx|xls|xlsm|csv)$/.test(nm)) return 'excel';
  if (nm.includes('نص ملصق')) return 'text';
  return 'json';
}

function normalizeSenderKey(name) {
  return String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function normalizeFileStem(fname) {
  return String(fname || '')
    .toLowerCase()
    .replace(/\.(json|xlsx|xls|xlsm|csv|txt)$/i, '')
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectDatesFromParsedSource(parsed) {
  const ds = new Set();
  if (!parsed || typeof parsed !== 'object') return ds;
  const rawObj = (typeof parsed.snapshot === 'string')
    ? (() => { try { return JSON.parse(parsed.snapshot); } catch (e) { return parsed; } })()
    : parsed;
  const arr = Array.isArray(rawObj)
    ? rawObj
    : (Array.isArray(rawObj.allCases) ? rawObj.allCases
      : Array.isArray(rawObj.cases) ? rawObj.cases
      : Array.isArray(rawObj.records) ? rawObj.records
      : Array.isArray(rawObj.data) ? rawObj.data : []);
  arr.forEach(r => {
    if (!r || typeof r !== 'object') return;
    const rawD = r.date ?? r['Date'] ?? r['التاريخ'];
    if (rawD !== null && rawD !== undefined && rawD !== '') {
      ds.add(excelValueToIsoDate(rawD, ''));
    }
  });
  if (rawObj && !Array.isArray(rawObj)) {
    if (Array.isArray(rawObj.standaloneRefs)) {
      rawObj.standaloneRefs.forEach(r => {
        if (r && r.date) ds.add(String(r.date).slice(0, 10));
      });
    }
    if (rawObj.dailyOps && typeof rawObj.dailyOps === 'object') {
      Object.entries(rawObj.dailyOps).forEach(([dt, v]) => {
        if (!v) return;
        const tot = (Number(v.triageF) || 0) + (Number(v.triageM) || 0) + (Number(v.ghoF) || 0) + (Number(v.ghoM) || 0);
        if (tot > 0 || (v.byDevice && Object.keys(v.byDevice).length > 0)) {
          ds.add(String(dt).slice(0, 10));
        }
      });
    }
  }
  ds.delete('');
  return ds;
}

// دمج مصدر واحد (ملف JSON أو Excel أو نص) مع تتبع كامل لكل نسخة مدمجة (batchId)
function mergeSingleSourceIntoState(parsed, sourceLabel, mode, keepFacility, opts) {
  const options = opts || {};
  const batchId = options.batchId || makeUniqueUid('BATCH');
  const sourceType = options.sourceType || detectSourceType(sourceLabel, parsed);
  const preserveBatchIds = Boolean(options.preserveExistingBatchIds);
  const skipBatchCreate = Boolean(options.skipBatchCreate);

  const stats = {
    batchId,
    file: sourceLabel,
    sender: (parsed && parsed.sender && parsed.sender.name) || (parsed && parsed.facility && parsed.facility.doctor) || sourceLabel,
    casesAdded: 0,
    casesUpdated: 0,
    casesSkipped: 0,
    refsAdded: 0,
    opsDaysMerged: 0,
    commentsMerged: 0
  };

  const srcDevId = (parsed && parsed.sender && parsed.sender.deviceId) || ('SRC_' + sourceLabel.replace(/\W+/g, '').slice(0, 12));
  const srcName = stats.sender;
  const touchedDates = new Set();
  const opsContrib = {};
  const commentChanges = {};
  const updatedCaseBackups = [];

  if (parsed && typeof parsed.snapshot === 'string') {
    try { parsed = JSON.parse(parsed.snapshot); } catch (e) {}
  }
  const rawList = Array.isArray(parsed)
    ? parsed
    : (Array.isArray(parsed.allCases) ? parsed.allCases
      : Array.isArray(parsed.cases) ? parsed.cases
      : Array.isArray(parsed.records) ? parsed.records
      : Array.isArray(parsed.data) ? parsed.data : []);
  const cleanCases = rawList.map((r, i) => normalizeRecord(r, i, srcDevId, srcName)).filter(Boolean);

  const uidIndex = new Map();
  const legacyKeySet = new Set();
  allCases.forEach((c, idx) => {
    if (c.uid) uidIndex.set(String(c.uid), idx);
    legacyKeySet.add(`${c.deviceId || 'L'}_${c.date}_${c.time}_${c.gender}_${c.ageGroup}_${c.diagId}_${c.serial}`);
  });

  cleanCases.forEach(item => {
    const hasUid = item._hasExplicitUid;
    delete item._hasExplicitUid;

    if (hasUid && uidIndex.has(item.uid)) {
      const existingIdx = uidIndex.get(item.uid);
      const existing = allCases[existingIdx];
      if ((item.updatedAt || 0) > (existing.updatedAt || 0)) {
        if (updatedCaseBackups.length < 300) {
          updatedCaseBackups.push({ uid: existing.uid, prev: JSON.parse(JSON.stringify(existing)), nextUpdatedAt: item.updatedAt });
        }
        const keepBatch = existing.batchId || '';
        allCases[existingIdx] = { ...existing, ...item, batchId: keepBatch, _lastUpdateBatchId: batchId };
        touchedDates.add(item.date);
        stats.casesUpdated++;
      } else {
        stats.casesSkipped++;
      }
      return;
    }

    const legacyKey = `${item.deviceId || srcDevId}_${item.date}_${item.time}_${item.gender}_${item.ageGroup}_${item.diagId}_${item.serial}`;
    if (!hasUid && legacyKeySet.has(legacyKey)) {
      stats.casesSkipped++;
      return;
    }

    if (!hasUid) item.uid = `${srcDevId}_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    if (!preserveBatchIds || !item.batchId) {
      item.batchId = batchId;
    }
    allCases.push(item);
    uidIndex.set(item.uid, allCases.length - 1);
    legacyKeySet.add(legacyKey);
    touchedDates.add(item.date);
    stats.casesAdded++;
  });

  if (parsed && !Array.isArray(parsed)) {
    if (parsed.facility && (mode === 'replace' || !keepFacility)) {
      facility = { ...facility, ...parsed.facility };
      syncFacilityUI();
    }

    if (parsed.dailyOps && typeof parsed.dailyOps === 'object') {
      Object.entries(parsed.dailyOps).forEach(([dt, incRaw]) => {
        const incNorm = normalizeDailyOpsEntry(incRaw, srcDevId, srcName);
        const incDevs = Object.entries(incNorm.byDevice || {});
        if (!incDevs.length) return;

        const curNorm = normalizeDailyOpsEntry(dailyOps[dt], getOrCreateDeviceId(), getCurrentMemberName());
        let changed = false;
        incDevs.forEach(([dev, v]) => {
          const sumV = (v.triageF || 0) + (v.triageM || 0) + (v.ghoF || 0) + (v.ghoM || 0);
          if (sumV === 0 && !curNorm.byDevice[dev]) return;
          const prev = curNorm.byDevice[dev] ? JSON.parse(JSON.stringify(curNorm.byDevice[dev])) : null;
          if (!prev || (v.updatedAt || 0) >= (prev.updatedAt || 0)) {
            curNorm.byDevice[dev] = { ...v, batchId: preserveBatchIds && v.batchId ? v.batchId : batchId };
            if (!opsContrib[dt]) opsContrib[dt] = {};
            opsContrib[dt][dev] = { prev };
            changed = true;
            touchedDates.add(dt);
          }
        });
        if (changed) {
          dailyOps[dt] = recalcDailyOpsTotals(curNorm);
          stats.opsDaysMerged++;
        }
      });
    }

    if (Array.isArray(parsed.standaloneRefs)) {
      const refIdxMap = new Map();
      standaloneRefs.forEach((r, idx) => {
        const key = r.uid || `${r.date}_${r.type}_${r.gender}_${r.ageGroup}_${r.comment || ''}`;
        refIdxMap.set(key, idx);
      });
      parsed.standaloneRefs.forEach(r => {
        if (!r || !r.date || !r.type) return;
        const cleanRef = {
          uid: r.uid || `${srcDevId}_ref_${r.date}_${r.type}_${r.gender}_${r.ageGroup}_${(r.comment || '').slice(0, 12)}`,
          deviceId: r.deviceId || srcDevId,
          enteredBy: r.enteredBy || srcName,
          updatedAt: Number(r.updatedAt) || 0,
          date: String(r.date).slice(0, 10),
          type: r.type,
          gender: r.gender === 'Male' ? 'Male' : 'Female',
          ageGroup: r.ageGroup || '19-49 years',
          cash: Boolean(r.cash),
          comment: String(r.comment || ''),
          batchId: (preserveBatchIds && r.batchId) ? String(r.batchId) : batchId
        };
        if (refIdxMap.has(cleanRef.uid)) {
          const exIdx = refIdxMap.get(cleanRef.uid);
          if ((cleanRef.updatedAt || 0) > (standaloneRefs[exIdx].updatedAt || 0)) {
            standaloneRefs[exIdx] = { ...cleanRef, batchId: standaloneRefs[exIdx].batchId || cleanRef.batchId };
          }
        } else {
          standaloneRefs.push(cleanRef);
          refIdxMap.set(cleanRef.uid, standaloneRefs.length - 1);
          touchedDates.add(cleanRef.date);
          stats.refsAdded++;
        }
      });
    }

    if (parsed.diagComments && typeof parsed.diagComments === 'object') {
      Object.entries(parsed.diagComments).forEach(([diagId, v]) => {
        if (!v || (!v.hfmd && !v.hfam)) return;
        const cur = diagComments[diagId] || { hfmd: '', hfam: '' };
        const mergeTxt = (a, b) => {
          const sA = String(a || '').trim();
          const sB = String(b || '').trim();
          if (!sB) return sA;
          if (!sA) return sB;
          if (sA.includes(sB)) return sA;
          return `${sA} | ${sB}`;
        };
        const nextHfmd = mergeTxt(cur.hfmd, v.hfmd);
        const nextHfam = mergeTxt(cur.hfam, v.hfam);
        if (nextHfmd !== cur.hfmd || nextHfam !== cur.hfam) {
          commentChanges[diagId] = {
            prevHfmd: cur.hfmd || '',
            prevHfam: cur.hfam || '',
            newHfmd: nextHfmd,
            newHfam: nextHfam
          };
          diagComments[diagId] = { hfmd: nextHfmd, hfam: nextHfam };
          stats.commentsMerged++;
        }
      });
    }

    if (parsed.reportingCycles && typeof parsed.reportingCycles === 'object') {
      Object.entries(parsed.reportingCycles).forEach(([ym, c]) => {
        if (c && c.start && c.end && !reportingCycles[ym]) {
          reportingCycles[ym] = { start: c.start, end: c.end };
        }
      });
    }
  }

  let batchEntry = null;
  if (!skipBatchCreate && (stats.casesAdded > 0 || stats.casesUpdated > 0 || stats.refsAdded > 0 || stats.opsDaysMerged > 0 || stats.commentsMerged > 0)) {
    const sortedDates = Array.from(touchedDates).filter(Boolean).sort();
    const cycleSet = new Set();
    sortedDates.forEach(dt => cycleSet.add(getAppReportingMonthForDate(dt)));
    batchEntry = {
      id: batchId,
      mergedAt: new Date().toISOString(),
      sourceType,
      fileName: sourceLabel,
      senderDeviceId: srcDevId,
      senderName: srcName,
      note: '',
      dateMin: sortedDates[0] || '',
      dateMax: sortedDates[sortedDates.length - 1] || '',
      cycles: Array.from(cycleSet).sort(),
      casesAdded: stats.casesAdded,
      casesUpdated: stats.casesUpdated,
      casesSkipped: stats.casesSkipped,
      refsAdded: stats.refsAdded,
      opsDays: stats.opsDaysMerged,
      commentsMerged: stats.commentsMerged,
      opsContrib,
      commentChanges,
      updatedCaseBackups
    };
  }

  return { stats, batchEntry };
}

function parseSmartBackupText(rawText) {
  let txt = String(rawText || '').replace(/^\uFEFF/, '').replace(/\u0000/g, '').trim();
  if (!txt) throw new Error('الملف فارغ');

  // محاولة فك Base64 إذا كان النص بصيغة data:application/json;base64,...
  if (/^data:[^;]*;base64,/i.test(txt)) {
    const b64 = txt.split(',')[1] || '';
    txt = decodeURIComponent(escape(atob(b64.trim())));
  }

  let parsed = null;
  try {
    parsed = JSON.parse(txt);
  } catch (e1) {
    // محاولة استخراج كود JSON من داخل رسالة واتساب أو نص محيط به
    const firstObj = txt.indexOf('{');
    const lastObj = txt.lastIndexOf('}');
    const firstArr = txt.indexOf('[');
    const lastArr = txt.lastIndexOf(']');
    let candidate = '';
    if (firstObj !== -1 && lastObj > firstObj && (firstArr === -1 || firstObj < firstArr)) {
      candidate = txt.slice(firstObj, lastObj + 1);
    } else if (firstArr !== -1 && lastArr > firstArr) {
      candidate = txt.slice(firstArr, lastArr + 1);
    }
    if (!candidate) throw new Error('الملف لا يحتوي على بيانات JSON صالحة');
    parsed = JSON.parse(candidate);
  }

  // في حال كان JSON مشفّراً كنص مزدوج
  if (typeof parsed === 'string') {
    parsed = JSON.parse(parsed);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('بنية ملف النسخة الاحتياطية غير معروفة');
  }
  return parsed;
}

function decodeBytesToText(bytes) {
  // UTF-16 LE BOM (FF FE) or UTF-16 BE BOM (FE FF)
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  try { return decodeURIComponent(escape(out)); } catch (e) { return out; }
}

function readFileAsUint8Array(file) {
  if (file && typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer().then(buf => new Uint8Array(buf)).catch(() => readFileViaFileReader(file));
  }
  return readFileViaFileReader(file);
}

function readFileViaFileReader(file) {
  return new Promise((resolve, reject) => {
    const NativeReader = (window.FileReader && window.FileReader.REAL_READER) ? window.FileReader.REAL_READER : window.FileReader;
    const reader = new NativeReader();
    reader.onload = ev => {
      if (ev.target.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(ev.target.result));
      } else {
        resolve(null);
      }
    };
    reader.onerror = () => reject(new Error('تعذر قراءة محتوى الملف من الجهاز'));
    reader.readAsArrayBuffer(file);
  });
}

function readFileAsTextFallback(file) {
  if (file && typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const NativeReader = (window.FileReader && window.FileReader.REAL_READER) ? window.FileReader.REAL_READER : window.FileReader;
    const reader = new NativeReader();
    reader.onload = ev => resolve(String(ev.target.result || ''));
    reader.onerror = () => reject(new Error('تعذر قراءة النص من الملف'));
    reader.readAsText(file);
  });
}

function isRecognizedBackupObject(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) return obj.length > 0;
  return (
    Array.isArray(obj.allCases) ||
    Array.isArray(obj.cases) ||
    Array.isArray(obj.records) ||
    Array.isArray(obj.data) ||
    Boolean(obj.dailyOps && typeof obj.dailyOps === 'object') ||
    Array.isArray(obj.standaloneRefs) ||
    Boolean(obj.diagComments && typeof obj.diagComments === 'object') ||
    typeof obj.snapshot === 'string'
  );
}

function computeBytesHash32(bytes, fallbackSeed) {
  let h = 0x811c9dc5;
  if (bytes && bytes.length) {
    const step = Math.max(1, Math.floor(bytes.length / 4096));
    for (let i = 0; i < bytes.length; i += step) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= (bytes.length & 0xffffffff);
    h = Math.imul(h, 0x01000193) >>> 0;
  } else {
    const s = String(fallbackSeed || 'XLS');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return h.toString(36).toUpperCase().padStart(7, '0');
}

function getSheetCellObj(ws, colNum1, rowNum1) {
  if (!ws) return null;
  const colLet = (typeof colNumToLet === 'function')
    ? colNumToLet(colNum1)
    : (() => { let n = colNum1, s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; })();
  return ws[`${colLet}${rowNum1}`] || null;
}

function readSheetNum(ws, colNum1, rowNum1) {
  const cell = getSheetCellObj(ws, colNum1, rowNum1);
  if (!cell || cell.v === null || cell.v === undefined || cell.v === '') return 0;
  const n = Number(cell.v);
  return (isFinite(n) && n > 0) ? Math.round(n) : 0;
}

function readSheetStr(ws, colNum1, rowNum1) {
  const cell = getSheetCellObj(ws, colNum1, rowNum1);
  if (!cell) return '';
  if (cell.v !== null && cell.v !== undefined && String(cell.v).trim() !== '') return String(cell.v).trim();
  if (cell.w && String(cell.w).trim() !== '') return String(cell.w).trim();
  return '';
}

function findWorkbookSheetByKey(wb, targetKey) {
  if (!wb || !Array.isArray(wb.SheetNames)) return '';
  const want = String(targetKey || '').trim().toLowerCase();
  return wb.SheetNames.find(n => String(n || '').trim().toLowerCase() === want) || '';
}

function isOfficialEchoWorkbook(wb) {
  if (!wb || !Array.isArray(wb.SheetNames)) return false;
  const targets = ['w1', 'w2', 'w3', 'w4', 'w5', 'monthly'];
  const checkSheet = wb.SheetNames.find(n => targets.includes(String(n || '').trim().toLowerCase()));
  if (!checkSheet) return false;
  const ws = wb.Sheets[checkSheet];
  if (!ws) return false;
  const a13 = readSheetStr(ws, 1, 13).toUpperCase();
  const a15 = readSheetStr(ws, 1, 15);
  const b15 = readSheetStr(ws, 2, 15).toLowerCase();
  return (a13 === 'A' && (a15 === '1' || a15 === '1.0')) || b15.includes('upper respiratory');
}

function parseOfficialEchoExcelWorkbook(wb, fname, bytes) {
  const diagRows = (typeof ECHO_DIAG_ROWS !== 'undefined') ? ECHO_DIAG_ROWS : [
    15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,
    45,46,47,48,49, 51,52,53,54,55,56,57,58,59,60,61,62,63, 65,66, 68,69,70, 72,73,74
  ];
  const refRowsMap = (typeof ECHO_REF_ROWS !== 'undefined') ? ECHO_REF_ROWS : {
    emergency_hosp: 81, sc: 82, ctc: 83, covid19: 84,
    pregnancy: 85, delivery: 86, mental_health: 87, other: 88
  };
  const drugColsMap = (typeof ECHO_DRUG_COLS !== 'undefined') ? ECHO_DRUG_COLS : {
    nifedipine: 26, methyldopa: 28, misoprostol: 30, hydralazine: 32, magnesium_sulfate: 33
  };

  const fileHash = computeBytesHash32(bytes, fname);
  const srcDevId = `XLS_${fileHash}`;
  const weekNames = ['W1', 'W2', 'W3', 'W4', 'W5'].map(w => findWorkbookSheetByKey(wb, w)).filter(Boolean);

  let detectedSite = '';
  let detectedDoctor = '';
  const allExtractedCases = [];
  const extractedDailyOps = {};
  const extractedRefs = [];
  const extractedComments = {};
  const fallbackToday = (document.getElementById('workDate') && document.getElementById('workDate').value) || new Date().toISOString().split('T')[0];

  const extractBlock = (ws, sheetTag, slotTag, colOff, rowShift, blockDateISO, isSummaryBlock) => {
    const siteVal = readSheetStr(ws, 3 + colOff, (isSummaryBlock ? 111 : 8));
    const docVal = readSheetStr(ws, 3 + colOff, (isSummaryBlock ? 113 : 10));
    if (siteVal && !detectedSite) detectedSite = siteVal;
    if (docVal && !detectedDoctor) detectedDoctor = docVal;
    const senderLabel = docVal || detectedDoctor || fname.replace(/\.xlsx?$/i, '');

    // 1. Read Morbidity Matrix (55 diagnoses x 24 New/FU F/M age cells)
    const dayCases = [];
    for (let dIdx = 0; dIdx < DIAGNOSES.length; dIdx++) {
      const diagObj = DIAGNOSES[dIdx];
      const row = diagRows[dIdx] + rowShift;
      for (let i = 0; i < 24; i++) {
        const cnt = readSheetNum(ws, 4 + i + colOff, row);
        if (cnt <= 0) continue;
        const caseType = i < 12 ? 'New' : 'Follow up';
        const ag = AGE_GROUPS[Math.floor((i % 12) / 2)];
        const gender = (i % 2 === 0) ? 'Female' : 'Male';
        for (let seq = 0; seq < cnt; seq++) {
          dayCases.push({
            uid: `${srcDevId}_${sheetTag}_${slotTag}_${blockDateISO}_d${diagObj.id}_${i}_${seq}`,
            serial: 0,
            date: blockDateISO,
            time: '08:00',
            gender,
            ageGroup: ag,
            caseType,
            benType: caseType,
            specialGroup: 'Host',
            diagId: diagObj.id,
            diagName: diagObj.name,
            elderly65: false,
            vitA: false,
            referral: null,
            restrictedDrugs: [],
            deviceId: srcDevId,
            enteredBy: senderLabel,
            updatedAt: 1
          });
        }
      }
    }

    // 2. Reconstruct New Beneficiaries vs Follow-up Beneficiaries (Row 4/5 or 107/108)
    // لا نُعيد توزيع المستفيدين إلا إذا كان جدول NEW BENEFICIARIES مُعبّأً فعلاً (> 0)؛ وإلا يبقى benType = caseType
    const benRowF = isSummaryBlock ? 107 : 4;
    const benRowM = isSummaryBlock ? 108 : 5;
    const newBenCols = [5, 7, 9, 11, 13, 15];
    let totalNewBenCells = 0;
    for (let agIdx = 0; agIdx < 6; agIdx++) {
      totalNewBenCells += readSheetNum(ws, newBenCols[agIdx] + colOff, benRowF);
      totalNewBenCells += readSheetNum(ws, newBenCols[agIdx] + colOff, benRowM);
    }
    if (totalNewBenCells > 0) {
      [['Female', benRowF], ['Male', benRowM]].forEach(([gen, rBen]) => {
        for (let agIdx = 0; agIdx < 6; agIdx++) {
          const nbTarget = readSheetNum(ws, newBenCols[agIdx] + colOff, rBen);
          const matches = dayCases.filter(c => c.gender === gen && c.ageGroup === AGE_GROUPS[agIdx]);
          if (!matches.length) continue;
          matches.sort((a, b) => (a.caseType === 'New' ? 0 : 1) - (b.caseType === 'New' ? 0 : 1));
          for (let mIdx = 0; mIdx < matches.length; mIdx++) {
            matches[mIdx].benType = (mIdx < nbTarget) ? 'New' : 'Follow up';
          }
        }
      });
    }

    // 3. Reconstruct Special Groups (IDPs, Migrants, Disability)
    const specShift = isSummaryBlock ? 102 : 0;
    [['IDPs', 81 + specShift], ['Migrants', 82 + specShift], ['Disability', 83 + specShift]].forEach(([sg, rSg]) => {
      [
        [26, UNDER_18_AGES, 'Female'],
        [27, UNDER_18_AGES, 'Male'],
        [28, OVER_18_AGES, 'Female'],
        [29, OVER_18_AGES, 'Male']
      ].forEach(([colSg, ageArr, gen]) => {
        const cnt = readSheetNum(ws, colSg + colOff, rSg);
        if (cnt <= 0) return;
        let left = cnt;
        for (let cIdx = 0; cIdx < dayCases.length && left > 0; cIdx++) {
          const c = dayCases[cIdx];
          if (c.specialGroup === 'Host' && c.gender === gen && ageArr.includes(c.ageGroup)) {
            c.specialGroup = sg;
            left--;
          }
        }
      });
    });

    // 4. Reconstruct Elderly >65 (Row 95 daily / Row 198 weekly / Row 98 monthly)
    const eldRow = isSummaryBlock ? 198 : (sheetTag === 'Monthly' ? 98 : 95);
    [['Female', 17], ['Male', 19]].forEach(([gen, colE]) => {
      const cnt = readSheetNum(ws, colE + colOff, eldRow);
      if (cnt <= 0) return;
      let left = cnt;
      for (let cIdx = 0; cIdx < dayCases.length && left > 0; cIdx++) {
        const c = dayCases[cIdx];
        if (!c.elderly65 && c.ageGroup === '>= 50 years' && c.gender === gen) {
          c.elderly65 = true;
          left--;
        }
      }
    });

    // 5. Reconstruct Vitamin A (Row 94 daily / Row 197 weekly / Row 97 monthly)
    const vitRow = isSummaryBlock ? 197 : (sheetTag === 'Monthly' ? 97 : 94);
    [
      [4, '0-6 months', 'Female'],
      [6, '0-6 months', 'Male'],
      [8, '7-59 months', 'Female'],
      [10, '7-59 months', 'Male']
    ].forEach(([colV, ag, gen]) => {
      const cnt = readSheetNum(ws, colV + colOff, vitRow);
      if (cnt <= 0) return;
      let left = cnt;
      for (let cIdx = 0; cIdx < dayCases.length && left > 0; cIdx++) {
        const c = dayCases[cIdx];
        if (!c.vitA && c.ageGroup === ag && c.gender === gen) {
          c.vitA = true;
          left--;
        }
      }
    });

    // 6. Reconstruct Restricted-Use Drugs (Row 87 daily/monthly / Row 189 weekly)
    const drugRow = isSummaryBlock ? 189 : 87;
    Object.entries(drugColsMap).forEach(([drugId, colD]) => {
      const cnt = readSheetNum(ws, colD + colOff, drugRow);
      if (cnt <= 0) return;
      const elig = dayCases.filter(c => c.gender === 'Female' && !UNDER_5_AGES.includes(c.ageGroup));
      elig.sort((a, b) => ((a.diagId === 48 || a.diagId === 49) ? 0 : 1) - ((b.diagId === 48 || b.diagId === 49) ? 0 : 1));
      let left = cnt;
      for (let cIdx = 0; cIdx < elig.length && left > 0; cIdx++) {
        if (!elig[cIdx].restrictedDrugs.includes(drugId)) {
          elig[cIdx].restrictedDrugs.push(drugId);
          left--;
        }
      }
    });

    // 7. Read Referrals (Rows 81..88 daily/monthly, +102 weekly)
    const refShift = isSummaryBlock ? 102 : 0;
    let blockRefCount = 0;
    REFERRAL_TYPES.forEach(rt => {
      const rRef = refRowsMap[rt.id] + refShift;
      const comment = readSheetStr(ws, 19 + colOff, rRef);
      let firstCommentUsed = false;
      for (let i = 0; i < 12; i++) {
        const cnt = readSheetNum(ws, 4 + i + colOff, rRef);
        if (cnt <= 0) continue;
        const ag = AGE_GROUPS[Math.floor(i / 2)];
        const gender = (i % 2 === 0) ? 'Female' : 'Male';
        for (let seq = 0; seq < cnt; seq++) {
          extractedRefs.push({
            uid: `${srcDevId}_${sheetTag}_${slotTag}_${blockDateISO}_ref_${rt.id}_${i}_${seq}`,
            deviceId: srcDevId,
            enteredBy: senderLabel,
            updatedAt: 1,
            date: blockDateISO,
            type: rt.id,
            gender,
            ageGroup: ag,
            cash: false,
            comment: !firstCommentUsed ? comment : ''
          });
          firstCommentUsed = true;
          blockRefCount++;
        }
      }
    });

    // 8. Read Triage Nurse (Row 10 / Row 113) & GHO Trained (Row 95 / Row 198 / Row 98)
    const triageRow = isSummaryBlock ? 113 : 10;
    const tf = readSheetNum(ws, 32 + colOff, triageRow);
    const tm = readSheetNum(ws, 33 + colOff, triageRow);
    const gf = readSheetNum(ws, 24 + colOff, eldRow);
    const gm = readSheetNum(ws, 26 + colOff, eldRow);
    if (tf + tm + gf + gm > 0) {
      if (!extractedDailyOps[blockDateISO]) {
        extractedDailyOps[blockDateISO] = { triageF: 0, triageM: 0, ghoF: 0, ghoM: 0, byDevice: {} };
      }
      const curDev = extractedDailyOps[blockDateISO].byDevice[srcDevId] || {
        name: senderLabel, triageF: 0, triageM: 0, ghoF: 0, ghoM: 0, updatedAt: 1
      };
      curDev.triageF += tf;
      curDev.triageM += tm;
      curDev.ghoF += gf;
      curDev.ghoM += gm;
      extractedDailyOps[blockDateISO].byDevice[srcDevId] = curDev;
      recalcDailyOpsTotals(extractedDailyOps[blockDateISO]);
    }

    dayCases.forEach(c => allExtractedCases.push(c));
    return { cases: dayCases.length, refs: blockRefCount, ops: tf + tm + gf + gm };
  };

  // Extract from all 5 daily tables of W1..W5 (with weekly summary fallback if daily tables are empty)
  for (let wIdx = 0; wIdx < weekNames.length; wIdx++) {
    const shName = weekNames[wIdx];
    const ws = wb.Sheets[shName];
    const day0Cell = getSheetCellObj(ws, 3, 9);
    const day0Date = excelValueToIsoDate(day0Cell ? day0Cell.v : null, addAppDaysISO(fallbackToday, wIdx * 7));

    let weekDailyTotal = 0;
    for (let k = 0; k < 5; k++) {
      const off = k * 36;
      const dtCell = getSheetCellObj(ws, 3 + off, 9);
      const slotDate = excelValueToIsoDate(dtCell ? dtCell.v : null, addAppDaysISO(day0Date, k));
      const res = extractBlock(ws, shName, `d${k}`, off, 0, slotDate, false);
      weekDailyTotal += res.cases + res.refs + res.ops;
    }

    // Fallback: if all 5 daily blocks in this week sheet were empty, read Weekly Summary block (rows 118..177)
    if (weekDailyTotal === 0) {
      const wkRangeStr = readSheetStr(ws, 3, 112);
      const wkStartFallback = wkRangeStr ? excelValueToIsoDate(wkRangeStr.split('-')[0], day0Date) : day0Date;
      extractBlock(ws, shName, 'wk', 0, 103, wkStartFallback, true);
    }
  }

  // Read Monthly comments (HFMD col 31 / HFAM col 33) + fallback if all W1..W5 sheets were empty
  const monthlySheetKey = findWorkbookSheetByKey(wb, 'Monthly');
  if (monthlySheetKey && wb.Sheets[monthlySheetKey]) {
    const mWs = wb.Sheets[monthlySheetKey];
    const mSite = readSheetStr(mWs, 3, 8);
    const mDoc = readSheetStr(mWs, 3, 10);
    if (mSite && !detectedSite) detectedSite = mSite;
    if (mDoc && !detectedDoctor) detectedDoctor = mDoc;

    for (let dIdx = 0; dIdx < DIAGNOSES.length; dIdx++) {
      const diagId = DIAGNOSES[dIdx].id;
      const row = diagRows[dIdx];
      const hfmd = readSheetStr(mWs, 31, row);
      const hfam = readSheetStr(mWs, 33, row);
      if (hfmd || hfam) extractedComments[diagId] = { hfmd, hfam };
    }

    if (allExtractedCases.length === 0 && extractedRefs.length === 0 && Object.keys(extractedDailyOps).length === 0) {
      const mDateCell = getSheetCellObj(mWs, 3, 9);
      const mDate = excelValueToIsoDate(mDateCell ? mDateCell.v : null, fallbackToday);
      extractBlock(mWs, 'Monthly', 'm', 0, 0, mDate, false);
    }
  }

  const finalSender = detectedDoctor || detectedSite || fname.replace(/\.xlsx?$/i, '');
  const payload = {
    schemaVersion: 3,
    importedFromExcel: true,
    sender: { deviceId: srcDevId, name: finalSender },
    facility: detectedSite ? { shortName: detectedSite, doctor: detectedDoctor || facility.doctor } : undefined,
    allCases: allExtractedCases,
    dailyOps: extractedDailyOps,
    standaloneRefs: extractedRefs,
    diagComments: extractedComments
  };

  if (
    allExtractedCases.length === 0 &&
    extractedRefs.length === 0 &&
    Object.keys(extractedDailyOps).length === 0 &&
    Object.keys(extractedComments).length === 0
  ) {
    return { name: fname, error: 'ملف الإكسل الرسمي (ECHO) فارغ ولا يحتوي على أي حالات أو بيانات مسجلة للدمج' };
  }
  return { name: fname, parsed: payload };
}

async function readExcelWorkbookSafely(bytes) {
  // المحاولة 1: القراءة المباشرة عبر SheetJS (الأسرع للملفات القياسية)
  try {
    return XLSX.read(bytes, { type: 'array' });
  } catch (primaryErr) {
    // المحاولة 2: إصلاح وإعادة ضغط بنية الـ ZIP عبر JSZip تلقائياً
    // تعالج أخطاء مثل (Bad compressed size) الناتجة عن تعديل الملف ببرامج الجوال أو استخدام Data Descriptor أو STORE للصور
    if (typeof JSZip === 'undefined') throw primaryErr;

    const isZip = bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04;
    if (!isZip) throw primaryErr;

    const repackWithJSZip = async (stripMedia) => {
      const srcZip = await JSZip.loadAsync(bytes);
      const cleanZip = new JSZip();
      const entryNames = Object.keys(srcZip.files);
      for (let i = 0; i < entryNames.length; i++) {
        const entryName = entryNames[i];
        const entryObj = srcZip.files[entryName];
        if (!entryObj || entryObj.dir) continue;
        if (stripMedia && /^xl\/media\//i.test(entryName)) continue;
        const data = await entryObj.async('uint8array');
        cleanZip.file(entryName, data, {
          binary: true,
          compression: 'DEFLATE',
          compressionOptions: { level: 6 }
        });
      }
      const repacked = await cleanZip.generateAsync({
        type: 'uint8array',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 }
      });
      return XLSX.read(repacked, { type: 'array' });
    };

    try {
      return await repackWithJSZip(false);
    } catch (repackErr1) {
      // المحاولة 3: إذا استمر الخطأ بسبب صورة مضمنة غير قياسية داخل xl/media، نعيد الحزم بدون الصور (لا تؤثر على قراءة الجداول)
      try {
        return await repackWithJSZip(true);
      } catch (repackErr2) {
        const detail = (primaryErr && primaryErr.message) ? primaryErr.message : String(primaryErr);
        throw new Error(`تعذر فك ضغط ملف الإكسل تلقائياً (${detail}). افتحه في تطبيق Excel وأعد حفظه بصيغة .xlsx ثم حاول الدمج مجدداً.`);
      }
    }
  }
}

async function readSingleRestoreFile(file) {
  const fname = (file && file.name) ? file.name : 'ملف_غير_مسمى';
  try {
    let bytes = null;
    try { bytes = await readFileAsUint8Array(file); } catch (e) {}

    // فحص البايتات الأولى لمعرفة نوع الملف الحقيقي حتى لو غيّر أندرويد أو واتساب الامتداد
    const isZipMagic = bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04;
    const isOleMagic = bytes && bytes.length >= 4 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0;
    const looksExcelByName = /\.(xlsx|xls|xlsm|csv)$/i.test(fname);

    // 1. ملفات Excel حقيقية (XLSX / XLS / XLSM)
    if (isZipMagic || isOleMagic || /\.(xlsx|xls|xlsm)$/i.test(fname)) {
      if (typeof XLSX === 'undefined') {
        return { name: fname, error: 'مكتبة قراءة Excel غير محمّلة' };
      }
      if (!bytes || !bytes.length) {
        return { name: fname, error: 'تعذر قراءة بيانات ملف الإكسل من الجهاز' };
      }
      const wb = await readExcelWorkbookSafely(bytes);
      const sheetNames = wb.SheetNames || [];
      if (!sheetNames.length) {
        return { name: fname, error: 'ملف الإكسل لا يحتوي على أي أوراق عمل' };
      }

      // أ) استيراد ودمج مباشر لملفات تقارير ECHO 23028 الرسمية (W1..W5 + Monthly)
      if (isOfficialEchoWorkbook(wb)) {
        const echoRes = parseOfficialEchoExcelWorkbook(wb, fname, bytes);
        if (echoRes && !echoRes.error) echoRes.sourceType = 'excel';
        return echoRes;
      }

      // ب) استيراد ملفات Excel الجدولية العادية (صف لكل حالة بالعربية أو الإنجليزية)
      for (let s = 0; s < sheetNames.length; s++) {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetNames[s]]);
        if (rows && rows.length) {
          const validPreview = rows.map((r, i) => normalizeRecord(r, i)).filter(Boolean);
          if (validPreview.length > 0) {
            return { name: fname, parsed: rows, sourceType: 'excel' };
          }
        }
      }
      return { name: fname, error: 'لم يتم العثور على صفوف حالات متوافقة داخل ملف الإكسل (تأكد أنه تقرير ECHO الرسمي أو جدول يحتوي على أعمدة التشخيص والعمر والجنس)' };
    }

    // 2. قراءة كنص ومحاولة تحليل JSON أولاً (يعمل حتى لو كان الملف بدون امتداد أو بامتداد .txt / .bin / .json)
    let textContent = '';
    if (bytes && bytes.length > 0) {
      textContent = decodeBytesToText(bytes);
    } else {
      textContent = await readFileAsTextFallback(file);
    }

    try {
      const parsed = parseSmartBackupText(textContent);
      if (!isRecognizedBackupObject(parsed)) {
        return { name: fname, error: 'ملف JSON لا يحتوي على بنية بيانات تطبيق Morbidity Pro' };
      }
      return { name: fname, parsed, sourceType: 'json' };
    } catch (jsonErr) {
      // 3. محاولة أخيرة كـ CSV إذا كان امتداده .csv
      if (looksExcelByName && typeof XLSX !== 'undefined' && bytes && bytes.length) {
        try {
          const wb = XLSX.read(bytes, { type: 'array' });
          const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
          if (rows && rows.length) return { name: fname, parsed: rows, sourceType: 'excel' };
        } catch (eCsv) {}
      }
      return { name: fname, error: jsonErr.message || 'صيغة الملف غير مدعومة (استخدم ملفات .xlsx أو .json من التطبيق)' };
    }
  } catch (err) {
    return { name: fname, error: (err && err.message) ? err.message : 'تعذر قراءة الملف من الهاتف' };
  }
}

function renderMergeReportUI(resultsList, errorList, mode) {
  const box = document.getElementById('mergeReportBox');
  const content = document.getElementById('mergeReportContent');
  if (!box || !content) return;

  const totAdded = resultsList.reduce((a, r) => a + r.casesAdded, 0);
  const totUpdated = resultsList.reduce((a, r) => a + r.casesUpdated, 0);
  const totSkipped = resultsList.reduce((a, r) => a + r.casesSkipped, 0);
  const totRefs = resultsList.reduce((a, r) => a + r.refsAdded, 0);
  const totOps = resultsList.reduce((a, r) => a + r.opsDaysMerged, 0);

  const summaryHtml = resultsList.length ? `
    <div class="merge-summary-banner">
      ${mode === 'replace' ? '🔄 تم استبدال البيانات:' : '🤝 اكتمل الدمج الجماعي:'}
      +${totAdded} حالة جديدة${totUpdated ? ` | ✏️ ${totUpdated} محدّثة` : ''}${totSkipped ? ` | ⏭️ ${totSkipped} مكررة` : ''}${totRefs ? ` | 🚑 +${totRefs} إحالة` : ''}${totOps ? ` | 🩺 ${totOps} يوم فرز` : ''}
      — الإجمالي الآن: ${allCases.length} حالة
    </div>` : '';

  const okRows = resultsList.map(r => `<div class="merge-file-row">
    <strong>📄 ${escapeHtmlAttr(r.file)}</strong> <span class="member-tag">👤 ${escapeHtmlAttr(r.sender)}</span><br>
    ✅ جديد: <b>${r.casesAdded}</b> | ✏️ محدّث: <b>${r.casesUpdated}</b> | ⏭️ مكرر: <b>${r.casesSkipped}</b> | 🚑 إحالات: <b>${r.refsAdded}</b> | 🩺 أيام فرز/GHO: <b>${r.opsDaysMerged}</b>
  </div>`).join('');

  const errRows = (errorList || []).map(e => `<div class="merge-file-err">
    <strong>⚠️ ${escapeHtmlAttr(e.name)}</strong><br>${escapeHtmlAttr(e.error)}
  </div>`).join('');

  content.innerHTML = summaryHtml + okRows + errRows;
  box.classList.remove('hidden');
  setTimeout(() => { try { box.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {} }, 80);
}

// -------------------- نظام التراجع الفوري (Auto-Undo) --------------------
function saveUndoSnapshotToIDB(snapshotStr) {
  try {
    const req = indexedDB.open('ECHO23028_DB', 1);
    req.onupgradeneeded = e => e.target.result.createObjectStore('store');
    req.onsuccess = e => {
      try {
        const tx = e.target.result.transaction('store', 'readwrite');
        tx.objectStore('store').put(snapshotStr, 'last_undo_snapshot');
      } catch (eTx) {}
    };
  } catch (e) {}
}

function clearUndoSnapshotFromIDB() {
  try {
    const req = indexedDB.open('ECHO23028_DB', 1);
    req.onupgradeneeded = e => e.target.result.createObjectStore('store');
    req.onsuccess = e => {
      try {
        const tx = e.target.result.transaction('store', 'readwrite');
        tx.objectStore('store').delete('last_undo_snapshot');
      } catch (eTx) {}
    };
  } catch (e) {}
}

function loadUndoSnapshotFromIDB() {
  try {
    const req = indexedDB.open('ECHO23028_DB', 1);
    req.onupgradeneeded = e => e.target.result.createObjectStore('store');
    req.onsuccess = e => {
      try {
        const tx = e.target.result.transaction('store', 'readonly');
        const g = tx.objectStore('store').get('last_undo_snapshot');
        g.onsuccess = () => {
          if (g.result && typeof g.result === 'string') {
            try {
              const parsed = JSON.parse(g.result);
              if (parsed && parsed.meta && parsed.state) {
                lastUndoSnapshotStr = g.result;
                lastUndoMeta = parsed.meta;
                updateUndoBannersUI();
              }
            } catch (eP) {}
          }
        };
      } catch (eTx) {}
    };
  } catch (e) {}
}

function captureUndoSnapshot(actionLabel) {
  const meta = {
    label: String(actionLabel || 'آخر عملية'),
    at: new Date().toISOString()
  };
  const payload = {
    meta,
    state: {
      allCases,
      dailyOps,
      standaloneRefs,
      diagComments,
      facility,
      reportingCycles,
      mergeBatches
    }
  };
  try {
    lastUndoSnapshotStr = JSON.stringify(payload);
    lastUndoMeta = meta;
    saveUndoSnapshotToIDB(lastUndoSnapshotStr);
    updateUndoBannersUI();
  } catch (e) {}
}

function updateUndoBannersUI() {
  const gBar = document.getElementById('globalUndoBar');
  const gTxt = document.getElementById('globalUndoText');
  const bBar = document.getElementById('autoUndoBanner');
  const bLbl = document.getElementById('autoUndoLabel');
  const bTime = document.getElementById('autoUndoTime');

  const hasUndo = Boolean(lastUndoMeta && lastUndoMeta.label);
  if (gBar) gBar.classList.toggle('hidden', !hasUndo);
  if (bBar) bBar.classList.toggle('hidden', !hasUndo);

  if (hasUndo) {
    const timeStr = formatArabicDateTimeShort(lastUndoMeta.at);
    if (gTxt) gTxt.textContent = `↩️ متاح تراجع: ${lastUndoMeta.label} (${timeStr})`;
    if (bLbl) bLbl.textContent = `↩️ آخر عملية: ${lastUndoMeta.label}`;
    if (bTime) bTime.textContent = `🕒 ${timeStr} — اضغط «تراجع فوري» لاستعادة الوضع السابق بالكامل.`;
  }
}

function performAutoUndo() {
  if (!lastUndoSnapshotStr || !lastUndoMeta) {
    return showToast('لا توجد عملية سابقة للتراجع عنها');
  }
  const msg = `↩️ هل تريد التراجع عن آخر عملية؟\n\n«${lastUndoMeta.label}»\n\nسيتم استعادة البيانات كما كانت قبلها تماماً.`;
  if (!confirm(msg)) return;

  try {
    const parsed = JSON.parse(lastUndoSnapshotStr);
    const st = parsed && parsed.state;
    if (!st) throw new Error('اللقطة الاحتياطية غير مكتملة');

    allCases = Array.isArray(st.allCases) ? st.allCases : [];
    dailyOps = (st.dailyOps && typeof st.dailyOps === 'object') ? st.dailyOps : {};
    standaloneRefs = Array.isArray(st.standaloneRefs) ? st.standaloneRefs : [];
    diagComments = (st.diagComments && typeof st.diagComments === 'object') ? st.diagComments : {};
    if (st.facility && typeof st.facility === 'object') facility = st.facility;
    reportingCycles = (st.reportingCycles && typeof st.reportingCycles === 'object') ? st.reportingCycles : {};
    mergeBatches = Array.isArray(st.mergeBatches) ? st.mergeBatches : [];

    lastUndoSnapshotStr = '';
    lastUndoMeta = null;
    clearUndoSnapshotFromIDB();

    recalculateDailySerials();
    saveAllState();
    syncFacilityUI();
    refreshAllViews();
    renderQuickPicks();
    updateUndoBannersUI();

    ['batchPreviewModal', 'batchEditModal', 'replaceColleagueModal'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.add('hidden');
    });
    if (!document.getElementById('backupModal').classList.contains('hidden')) {
      document.getElementById('modalTotalCases').textContent = allCases.length;
      updateBackupScopePreview();
      populateBatchCycleFilter(false);
      renderMergedBatchesUI();
    }
    showToast('↩️ تم التراجع واستعادة البيانات السابقة بنجاح');
  } catch (err) {
    showToast('⚠️ تعذر التراجع: ' + (err.message || err));
  }
}

function dismissUndoBanner() {
  lastUndoSnapshotStr = '';
  lastUndoMeta = null;
  clearUndoSnapshotFromIDB();
  updateUndoBannersUI();
}

// -------------------- حساب الإحصائيات الحية للنسخة المدمجة --------------------
function getBatchLiveData(batch) {
  const bid = batch.id;
  const cases = allCases.filter(c => c.batchId === bid);
  const refs = standaloneRefs.filter(r => r.batchId === bid);
  const opsDays = [];
  if (batch.opsContrib && typeof batch.opsContrib === 'object') {
    Object.entries(batch.opsContrib).forEach(([dt, devs]) => {
      const entry = dailyOps[dt];
      if (!entry || !entry.byDevice) return;
      Object.keys(devs || {}).forEach(dev => {
        const dv = entry.byDevice[dev];
        if (dv && dv.batchId === bid) {
          opsDays.push({ date: dt, dev, name: dv.name, triageF: dv.triageF, triageM: dv.triageM, ghoF: dv.ghoF, ghoM: dv.ghoM });
        }
      });
    });
  }
  const dateSet = new Set();
  cases.forEach(c => { if (c.date) dateSet.add(c.date); });
  refs.forEach(r => { if (r.date) dateSet.add(r.date); });
  opsDays.forEach(o => { if (o.date) dateSet.add(o.date); });
  const liveDates = Array.from(dateSet).sort();
  const cycleSet = new Set();
  liveDates.forEach(dt => cycleSet.add(getAppReportingMonthForDate(dt)));
  if (!cycleSet.size && Array.isArray(batch.cycles)) {
    batch.cycles.forEach(cy => { if (cy) cycleSet.add(cy); });
  }
  return {
    cases,
    refs,
    opsDays,
    liveDates,
    dateMin: liveDates[0] || batch.dateMin || '',
    dateMax: liveDates[liveDates.length - 1] || batch.dateMax || '',
    cycles: Array.from(cycleSet).sort()
  };
}

function getLegacyDeviceGroups(cycleFilter) {
  const myDev = getOrCreateDeviceId();
  const groups = {};
  const ensure = (dev, name) => {
    const k = dev || 'UNKNOWN';
    if (!groups[k]) {
      groups[k] = { deviceId: k, senderName: name || k, cases: [], refs: [], opsDays: [], dateSet: new Set() };
    }
    if (name && (!groups[k].senderName || groups[k].senderName === k)) groups[k].senderName = name;
    return groups[k];
  };

  allCases.forEach(c => {
    if (c.batchId || !c.deviceId || c.deviceId === myDev) return;
    if (cycleFilter !== 'all' && getAppReportingMonthForDate(c.date) !== cycleFilter) return;
    const g = ensure(c.deviceId, c.enteredBy);
    g.cases.push(c);
    g.dateSet.add(c.date);
  });
  standaloneRefs.forEach(r => {
    if (r.batchId || !r.deviceId || r.deviceId === myDev) return;
    if (cycleFilter !== 'all' && getAppReportingMonthForDate(r.date) !== cycleFilter) return;
    const g = ensure(r.deviceId, r.enteredBy);
    g.refs.push(r);
    g.dateSet.add(r.date);
  });
  Object.entries(dailyOps).forEach(([dt, entry]) => {
    if (cycleFilter !== 'all' && getAppReportingMonthForDate(dt) !== cycleFilter) return;
    if (!entry || !entry.byDevice) return;
    Object.entries(entry.byDevice).forEach(([dev, v]) => {
      if (!v || v.batchId || dev === myDev) return;
      const tot = (Number(v.triageF) || 0) + (Number(v.triageM) || 0) + (Number(v.ghoF) || 0) + (Number(v.ghoM) || 0);
      if (tot <= 0) return;
      const g = ensure(dev, v.name);
      g.opsDays.push({ date: dt, dev, name: v.name, triageF: v.triageF, triageM: v.triageM, ghoF: v.ghoF, ghoM: v.ghoM });
      g.dateSet.add(dt);
    });
  });

  return Object.values(groups).map(g => {
    const dates = Array.from(g.dateSet).sort();
    return {
      ...g,
      liveDates: dates,
      dateMin: dates[0] || '',
      dateMax: dates[dates.length - 1] || ''
    };
  }).sort((a, b) => (b.dateMax || '').localeCompare(a.dateMax || ''));
}

// -------------------- كشف تعارض واستبدال نسخة الزميل السابقة --------------------
function findColleagueConflicts(sourcesArray) {
  const conflicts = [];
  const existingBatches = Array.isArray(mergeBatches) ? mergeBatches : [];
  if (!existingBatches.length) return conflicts;

  sourcesArray.forEach((src, srcIndex) => {
    const parsed = src.parsed || {};
    const srcDevId = (parsed && parsed.sender && parsed.sender.deviceId) || '';
    const srcSenderRaw = (parsed && parsed.sender && parsed.sender.name) || (parsed && parsed.facility && parsed.facility.doctor) || '';
    const srcSenderKey = normalizeSenderKey(srcSenderRaw);
    const srcStem = normalizeFileStem(src.name);
    const srcDates = collectDatesFromParsedSource(parsed);
    if (!srcDates.size) return;

    const rawCasesArr = Array.isArray(parsed)
      ? parsed
      : (Array.isArray(parsed.allCases) ? parsed.allCases
        : Array.isArray(parsed.cases) ? parsed.cases
        : Array.isArray(parsed.records) ? parsed.records
        : Array.isArray(parsed.data) ? parsed.data : []);

    existingBatches.forEach(batch => {
      const live = getBatchLiveData(batch);
      if (live.cases.length === 0 && live.refs.length === 0 && live.opsDays.length === 0) return;

      // تجاهل إذا كان نفس ملف الإكسل حرفياً (نفس البصمة الرقمية XLS_<hash>) — يتولاه منع التكرار العادي
      if (srcDevId && srcDevId.startsWith('XLS_') && srcDevId === batch.senderDeviceId) return;

      const overlapDates = live.liveDates.filter(dt => srcDates.has(dt));
      if (!overlapDates.length) return;

      const sameDev = Boolean(srcDevId && batch.senderDeviceId && srcDevId === batch.senderDeviceId);
      const batchSenderKey = normalizeSenderKey(batch.senderName);
      const sameSender = Boolean(srcSenderKey && batchSenderKey && srcSenderKey === batchSenderKey);
      const sameStem = Boolean(srcStem && batch.fileName && srcStem === normalizeFileStem(batch.fileName) && srcStem.length >= 4);

      if (sameDev || sameSender || sameStem) {
        const isFullBatch = live.liveDates.every(dt => srcDates.has(dt));
        conflicts.push({
          batchId: batch.id,
          batchFileName: batch.fileName,
          batchSenderName: batch.senderName,
          batchMergedAt: batch.mergedAt,
          existingLiveCount: live.cases.length,
          existingRefsCount: live.refs.length,
          existingDates: live.liveDates,
          srcIndex,
          srcName: src.name,
          srcSender: srcSenderRaw || batch.senderName,
          incomingCaseCount: rawCasesArr.length,
          overlapDates,
          isFullBatch
        });
      }
    });
  });

  return conflicts;
}

function removeMergedBatchCore(batchId) {
  const bIdx = mergeBatches.findIndex(b => b.id === batchId);
  const batch = bIdx !== -1 ? mergeBatches[bIdx] : null;
  const removed = { cases: 0, refs: 0, ops: 0 };

  const beforeC = allCases.length;
  allCases = allCases.filter(c => c.batchId !== batchId);
  removed.cases = beforeC - allCases.length;

  const beforeR = standaloneRefs.length;
  standaloneRefs = standaloneRefs.filter(r => r.batchId !== batchId);
  removed.refs = beforeR - standaloneRefs.length;

  if (batch) {
    if (Array.isArray(batch.updatedCaseBackups) && batch.updatedCaseBackups.length) {
      batch.updatedCaseBackups.forEach(bk => {
        const idx = allCases.findIndex(c => c.uid === bk.uid);
        if (idx !== -1 && allCases[idx]._lastUpdateBatchId === batchId) {
          allCases[idx] = bk.prev;
        }
      });
    }

    if (batch.opsContrib && typeof batch.opsContrib === 'object') {
      Object.entries(batch.opsContrib).forEach(([dt, devs]) => {
        const entry = dailyOps[dt];
        if (!entry || !entry.byDevice) return;
        let touched = false;
        Object.entries(devs || {}).forEach(([dev, info]) => {
          const cur = entry.byDevice[dev];
          if (cur && cur.batchId === batchId) {
            if (info && info.prev) entry.byDevice[dev] = info.prev;
            else delete entry.byDevice[dev];
            touched = true;
            removed.ops++;
          }
        });
        if (touched) {
          recalcDailyOpsTotals(entry);
          if (Object.keys(entry.byDevice).length === 0 && (entry.triageF + entry.triageM + entry.ghoF + entry.ghoM === 0)) {
            delete dailyOps[dt];
          }
        }
      });
    }

    if (batch.commentChanges && typeof batch.commentChanges === 'object') {
      Object.entries(batch.commentChanges).forEach(([diagId, ch]) => {
        const cur = diagComments[diagId];
        if (!cur) return;
        let hfmd = cur.hfmd || '';
        let hfam = cur.hfam || '';
        if (hfmd === ch.newHfmd) hfmd = ch.prevHfmd || '';
        if (hfam === ch.newHfam) hfam = ch.prevHfam || '';
        if (!hfmd && !hfam) delete diagComments[diagId];
        else diagComments[diagId] = { hfmd, hfam };
      });
    }
    if (bIdx !== -1) mergeBatches.splice(bIdx, 1);
  }
  return removed;
}

function removeDatesFromBatchCore(batchId, dateList) {
  const targetSet = new Set(dateList || []);
  const batch = mergeBatches.find(b => b.id === batchId);
  if (!batch || !targetSet.size) return { cases: 0, refs: 0, ops: 0 };

  const removed = { cases: 0, refs: 0, ops: 0 };
  const beforeC = allCases.length;
  allCases = allCases.filter(c => !(c.batchId === batchId && targetSet.has(c.date)));
  removed.cases = beforeC - allCases.length;

  const beforeR = standaloneRefs.length;
  standaloneRefs = standaloneRefs.filter(r => !(r.batchId === batchId && targetSet.has(r.date)));
  removed.refs = beforeR - standaloneRefs.length;

  if (batch.opsContrib && typeof batch.opsContrib === 'object') {
    targetSet.forEach(dt => {
      const devs = batch.opsContrib[dt];
      const entry = dailyOps[dt];
      if (!devs || !entry || !entry.byDevice) return;
      let touched = false;
      Object.entries(devs).forEach(([dev, info]) => {
        const cur = entry.byDevice[dev];
        if (cur && cur.batchId === batchId) {
          if (info && info.prev) entry.byDevice[dev] = info.prev;
          else delete entry.byDevice[dev];
          touched = true;
          removed.ops++;
        }
      });
      delete batch.opsContrib[dt];
      if (touched) {
        recalcDailyOpsTotals(entry);
        if (Object.keys(entry.byDevice).length === 0 && (entry.triageF + entry.triageM + entry.ghoF + entry.ghoM === 0)) {
          delete dailyOps[dt];
        }
      }
    });
  }

  const live = getBatchLiveData(batch);
  if (live.cases.length === 0 && live.refs.length === 0 && live.opsDays.length === 0) {
    mergeBatches = mergeBatches.filter(b => b.id !== batchId);
  } else {
    batch.dateMin = live.dateMin;
    batch.dateMax = live.dateMax;
    batch.cycles = live.cycles;
  }
  return removed;
}

function openReplaceColleagueModal(conflicts) {
  const listEl = document.getElementById('replaceConflictList');
  if (listEl) {
    listEl.innerHTML = conflicts.map(c => {
      const oldSpan = c.existingDates.length === 1
        ? fmtShortDate(c.existingDates[0])
        : `${fmtShortDate(c.existingDates[0])} → ${fmtShortDate(c.existingDates[c.existingDates.length - 1])}`;
      const ovSpan = c.overlapDates.map(fmtShortDate).join('، ');
      const scopeMsg = c.isFullBatch
        ? 'سيتم استبدال النسخة السابقة بالكامل بالنسخة الجديدة.'
        : `النسخة السابقة تحتوي أياماً أخرى؛ سيتم استبدال التواريخ المتداخلة فقط (${ovSpan}) والإبقاء على بقية الأيام.`;
      return `<div class="conflict-pair-card">
        <div class="conflict-old">🗑️ السابقة: ${escapeHtmlAttr(c.batchFileName)} (${escapeHtmlAttr(c.batchSenderName)}) — ${c.existingLiveCount} حالة | ${oldSpan}</div>
        <div class="conflict-new">🆕 الجديدة: ${escapeHtmlAttr(c.srcName)} (${escapeHtmlAttr(c.srcSender)}) — ${c.incomingCaseCount} حالة</div>
        <div class="conflict-scope-note">ℹ️ ${scopeMsg}</div>
      </div>`;
    }).join('');
  }
  openModal('replaceColleagueModal');
}

function confirmReplaceColleagueAction(strategy) {
  closeModal('replaceColleagueModal');
  const ctx = pendingMergeContext;
  pendingMergeContext = null;
  if (!ctx || strategy === 'cancel') {
    showToast('تم إلغاء عملية الاستيراد');
    return;
  }
  if (strategy === 'replace') {
    executeMergeWithOptions(ctx.sourcesArray, ctx.errorList, {
      mode: ctx.mode,
      keepFacility: ctx.keepFacility,
      replaceConflicts: ctx.conflicts
    });
  } else {
    executeMergeWithOptions(ctx.sourcesArray, ctx.errorList, {
      mode: ctx.mode,
      keepFacility: ctx.keepFacility,
      replaceConflicts: []
    });
  }
}

function executeMergeWithOptions(sourcesArray, errorList, opts) {
  const mode = (opts && opts.mode) || 'merge';
  const keepFacility = opts && opts.keepFacility !== undefined ? opts.keepFacility : true;
  const replaceConflicts = (opts && Array.isArray(opts.replaceConflicts)) ? opts.replaceConflicts : [];

  const undoLabel = mode === 'replace'
    ? 'استبدال كامل للبيانات'
    : (replaceConflicts.length > 0
      ? `استبدال نسخة الزميل ودمج ${sourcesArray.length} ملف`
      : `دمج ${sourcesArray.length} ملف (${sourcesArray[0].name.slice(0, 22)})`);
  captureUndoSnapshot(undoLabel);

  const replacedBatchesCount = new Set();
  if (mode === 'replace') {
    allCases = [];
    dailyOps = {};
    standaloneRefs = [];
    diagComments = {};
    mergeBatches = [];
  } else if (replaceConflicts.length > 0) {
    const planByBatch = {};
    replaceConflicts.forEach(c => {
      if (!planByBatch[c.batchId]) {
        planByBatch[c.batchId] = { full: false, dates: new Set() };
      }
      if (c.isFullBatch) planByBatch[c.batchId].full = true;
      c.overlapDates.forEach(dt => planByBatch[c.batchId].dates.add(dt));
    });
    Object.entries(planByBatch).forEach(([bid, plan]) => {
      if (plan.full) removeMergedBatchCore(bid);
      else removeDatesFromBatchCore(bid, Array.from(plan.dates));
      replacedBatchesCount.add(bid);
    });
  }

  const restoreExactBatches = (
    mode === 'replace' &&
    sourcesArray.length === 1 &&
    sourcesArray[0].parsed &&
    !Array.isArray(sourcesArray[0].parsed) &&
    Array.isArray(sourcesArray[0].parsed.mergeBatches) &&
    sourcesArray[0].parsed.mergeBatches.length > 0
  );

  const results = [];
  sourcesArray.forEach(src => {
    const { stats, batchEntry } = mergeSingleSourceIntoState(
      src.parsed,
      src.name,
      mode,
      keepFacility,
      {
        sourceType: src.sourceType,
        preserveExistingBatchIds: restoreExactBatches,
        skipBatchCreate: restoreExactBatches
      }
    );
    results.push(stats);
    if (batchEntry) mergeBatches.unshift(batchEntry);
  });

  if (restoreExactBatches) {
    mergeBatches = sourcesArray[0].parsed.mergeBatches.slice();
  }

  allCases.sort((a, b) => (a.date + ' ' + a.time).localeCompare(b.date + ' ' + b.time));
  recalculateDailySerials();
  saveAllState();
  refreshAllViews();
  renderQuickPicks();

  document.getElementById('modalTotalCases').textContent = allCases.length;
  updateBackupScopePreview();
  populateBatchCycleFilter(false);
  renderMergedBatchesUI();
  updateUndoBannersUI();
  renderMergeReportUI(results, errorList || [], mode);

  const totAdded = results.reduce((a, r) => a + r.casesAdded, 0);
  const totOps = results.reduce((a, r) => a + r.opsDaysMerged, 0);
  const repNote = replacedBatchesCount.size ? ` (مع استبدال ${replacedBatchesCount.size} نسخة سابقة)` : '';
  showToast(`✅ تم دمج ${results.length} ملف بنجاح${repNote} (+${totAdded} حالة${totOps ? ` | ${totOps} يوم فرز` : ''} | الإجمالي: ${allCases.length})`);
}

function applyBatchRestoredSources(sourcesArray, errorList) {
  const errs = errorList || [];
  const mode = document.querySelector('input[name="restoreMode"]:checked').value;
  const keepFacility = document.getElementById('chkKeepFacilityOnMerge') ? document.getElementById('chkKeepFacilityOnMerge').checked : true;

  if (!sourcesArray.length) {
    renderMergeReportUI([], errs, mode);
    showToast('⚠️ لم يتم العثور على ملفات صالحة للدمج — راجع التفاصيل بالأسفل');
    return;
  }

  if (mode === 'merge') {
    const conflicts = findColleagueConflicts(sourcesArray);
    if (conflicts.length > 0) {
      const autoReplace = document.getElementById('chkAutoReplaceSameSender') && document.getElementById('chkAutoReplaceSameSender').checked;
      if (autoReplace) {
        executeMergeWithOptions(sourcesArray, errs, { mode, keepFacility, replaceConflicts: conflicts });
        return;
      }
      pendingMergeContext = { sourcesArray, errorList: errs, mode, keepFacility, conflicts };
      openReplaceColleagueModal(conflicts);
      return;
    }
  }

  executeMergeWithOptions(sourcesArray, errs, { mode, keepFacility, replaceConflicts: [] });
}

async function handleUniversalRestore(e) {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  const loaded = await Promise.all(files.map(readSingleRestoreFile));
  e.target.value = '';
  const valid = loaded.filter(x => x && x.parsed && !x.error);
  const failed = loaded.filter(x => !x || x.error);
  applyBatchRestoredSources(valid, failed);
}

function restoreFromText() {
  try {
    const parsed = parseSmartBackupText(document.getElementById('backupPasteArea').value);
    if (!isRecognizedBackupObject(parsed)) {
      return showToast('⚠️ النص الملصق لا يحتوي على بيانات صالحة للتطبيق');
    }
    applyBatchRestoredSources([{ name: 'نص ملصق من الحافظة', parsed, sourceType: 'text' }], []);
  } catch (err) {
    showToast('⚠️ ' + (err.message || 'النص الملصق غير صالح (تأكد من نسخ كود JSON كاملاً)'));
  }
}

// -------------------- واجهة سجل النسخ المدمجة لكل دورة --------------------
function populateBatchCycleFilter(preferCurrent) {
  const sel = document.getElementById('batchCycleFilter');
  if (!sel) return;
  const prevVal = sel.value || 'all';
  const curCycle = (document.getElementById('reportMonthPicker') && document.getElementById('reportMonthPicker').value)
    || getAppReportingMonthForDate((document.getElementById('workDate') && document.getElementById('workDate').value) || '');

  const cycleSet = new Set();
  if (curCycle) cycleSet.add(curCycle);
  mergeBatches.forEach(b => {
    const live = getBatchLiveData(b);
    live.cycles.forEach(cy => { if (cy) cycleSet.add(cy); });
  });
  const myDev = getOrCreateDeviceId();
  allCases.forEach(c => {
    if (!c.batchId && c.deviceId && c.deviceId !== myDev) {
      cycleSet.add(getAppReportingMonthForDate(c.date));
    }
  });

  const sortedCycles = Array.from(cycleSet).sort().reverse();
  sel.innerHTML = `<option value="all">كل الدورات (${mergeBatches.length})</option>` +
    sortedCycles.map(cy => `<option value="${escapeHtmlAttr(cy)}">دورة ${escapeHtmlAttr(cy)}</option>`).join('');

  if (preferCurrent && curCycle) {
    const hasInCur = mergeBatches.some(b => getBatchLiveData(b).cycles.includes(curCycle)) || getLegacyDeviceGroups(curCycle).length > 0;
    sel.value = hasInCur ? curCycle : 'all';
  } else if (prevVal === 'all' || cycleSet.has(prevVal)) {
    sel.value = prevVal;
  } else {
    sel.value = 'all';
  }
}

function renderMergedBatchesUI() {
  const listEl = document.getElementById('mergedBatchesList');
  const countEl = document.getElementById('mergedBatchesCountBadge');
  const filterEl = document.getElementById('batchCycleFilter');
  const legacyWrap = document.getElementById('legacyDevicesSection');
  const legacyList = document.getElementById('legacyDevicesList');
  if (!listEl) return;

  const cycleFilter = filterEl ? filterEl.value : 'all';
  const filtered = mergeBatches
    .map(b => ({ batch: b, live: getBatchLiveData(b) }))
    .filter(({ live }) => cycleFilter === 'all' || live.cycles.includes(cycleFilter))
    .sort((a, b) => String(b.batch.mergedAt || '').localeCompare(String(a.batch.mergedAt || '')));

  if (countEl) countEl.textContent = filtered.length;

  if (!filtered.length) {
    listEl.innerHTML = `<div style="font-size:12px;color:#64748b;padding:8px;text-align:center;">
      ${cycleFilter === 'all' ? 'لا توجد نسخ مدمجة مسجلة بعد — عند دمج أي ملف (JSON / Excel / نص) سيظهر هنا تلقائياً مع خيارات المعاينة والتعديل والحذف.' : `لا توجد نسخ مدمجة مسجلة ضمن دورة ${escapeHtmlAttr(cycleFilter)}.`}
    </div>`;
  } else {
    listEl.innerHTML = filtered.map(({ batch, live }) => {
      const typeLabel = batch.sourceType === 'excel' ? '📊 Excel' : (batch.sourceType === 'text' ? '📝 نص' : '📄 JSON');
      const cardCls = batch.sourceType === 'excel' ? 'batch-excel' : (batch.sourceType === 'text' ? 'batch-text' : '');
      const isEmpty = live.cases.length === 0 && live.refs.length === 0 && live.opsDays.length === 0;
      const dateSpan = live.dateMin
        ? (live.dateMin === live.dateMax ? fmtShortDate(live.dateMin) : `${fmtShortDate(live.dateMin)} → ${fmtShortDate(live.dateMax)}`)
        : '—';
      const multiCycleBadge = live.cycles.length > 1
        ? `<span class="batch-pill batch-pill-warn">⚠️ عدة دورات: ${escapeHtmlAttr(live.cycles.join('، '))}</span>`
        : (live.cycles.length === 1 ? `<span class="batch-pill batch-pill-teal">🗓️ ${escapeHtmlAttr(live.cycles[0])}</span>` : '');

      return `<div class="batch-card ${cardCls} ${isEmpty ? 'batch-empty' : ''}">
        <div class="batch-card-head">
          <div class="batch-file-title">
            <span class="batch-type-tag">${typeLabel}</span>
            ${escapeHtmlAttr(batch.fileName)}
          </div>
          <span class="member-tag">👤 ${escapeHtmlAttr(batch.senderName || 'غير محدد')}</span>
        </div>
        <div class="batch-meta-pills">
          <span class="batch-pill">🕒 دُمج: ${escapeHtmlAttr(formatArabicDateTimeShort(batch.mergedAt))}</span>
          <span class="batch-pill">📅 التواريخ: ${escapeHtmlAttr(dateSpan)}</span>
          <span class="batch-pill batch-pill-teal">✅ حالات حالية: ${live.cases.length}</span>
          ${live.refs.length ? `<span class="batch-pill">🚑 إحالات: ${live.refs.length}</span>` : ''}
          ${live.opsDays.length ? `<span class="batch-pill">🩺 فرز/GHO: ${live.opsDays.length} يوم</span>` : ''}
          ${batch.casesSkipped ? `<span class="batch-pill">⏭️ مكرر: ${batch.casesSkipped}</span>` : ''}
          ${multiCycleBadge}
        </div>
        ${batch.note ? `<div class="batch-note-line">📝 ${escapeHtmlAttr(batch.note)}</div>` : ''}
        <div class="batch-actions">
          <button type="button" class="btn-action btn-facility" onclick="openBatchPreviewModal('${escapeJsAttr(batch.id)}', false)">👁️ معاينة</button>
          <button type="button" class="btn-action btn-edit" onclick="openBatchEditModal('${escapeJsAttr(batch.id)}', false)">✏️ تعديل</button>
          <button type="button" class="btn-action btn-pdf" onclick="deleteMergedBatch('${escapeJsAttr(batch.id)}')">🗑️ حذف النسخة</button>
        </div>
      </div>`;
    }).join('');
  }

  const legacyGroups = getLegacyDeviceGroups(cycleFilter);
  if (legacyWrap && legacyList) {
    legacyWrap.classList.toggle('hidden', legacyGroups.length === 0);
    if (legacyGroups.length > 0) {
      legacyList.innerHTML = legacyGroups.map(g => {
        const span = g.dateMin
          ? (g.dateMin === g.dateMax ? fmtShortDate(g.dateMin) : `${fmtShortDate(g.dateMin)} → ${fmtShortDate(g.dateMax)}`)
          : '—';
        return `<div class="batch-card legacy-group-card">
          <div class="batch-card-head">
            <div class="batch-file-title"><span class="batch-type-tag">📦 سابق</span> 👤 ${escapeHtmlAttr(g.senderName)}</div>
            <span class="device-pill" style="font-size:10px;padding:2px 7px;">${escapeHtmlAttr(g.deviceId)}</span>
          </div>
          <div class="batch-meta-pills">
            <span class="batch-pill">📅 ${escapeHtmlAttr(span)}</span>
            <span class="batch-pill batch-pill-teal">حالات: ${g.cases.length}</span>
            ${g.refs.length ? `<span class="batch-pill">🚑 إحالات: ${g.refs.length}</span>` : ''}
            ${g.opsDays.length ? `<span class="batch-pill">🩺 فرز/GHO: ${g.opsDays.length} يوم</span>` : ''}
          </div>
          <div class="batch-actions">
            <button type="button" class="btn-action btn-facility" onclick="openBatchPreviewModal('${escapeJsAttr(g.deviceId)}', true)">👁️ معاينة</button>
            <button type="button" class="btn-action btn-edit" onclick="openBatchEditModal('${escapeJsAttr(g.deviceId)}', true)">✏️ تعديل</button>
            <button type="button" class="btn-action btn-pdf" onclick="deleteLegacyDeviceGroup('${escapeJsAttr(g.deviceId)}')">🗑️ حذف</button>
          </div>
        </div>`;
      }).join('');
    }
  }
}

function getRecordsForTarget(target) {
  if (!target) return { title: '', senderName: '', note: '', cases: [], refs: [], opsDays: [], liveDates: [] };
  if (!target.isLegacy) {
    const batch = mergeBatches.find(b => b.id === target.id);
    if (!batch) return null;
    const live = getBatchLiveData(batch);
    return {
      batch,
      title: batch.fileName,
      senderName: batch.senderName,
      note: batch.note || '',
      ...live
    };
  }
  const cy = target.cycle || 'all';
  const groups = getLegacyDeviceGroups(cy);
  const g = groups.find(x => x.deviceId === target.id);
  if (!g) return null;
  return {
    batch: null,
    title: `بيانات الجهاز السابق: ${g.deviceId}`,
    senderName: g.senderName,
    note: '',
    cases: g.cases,
    refs: g.refs,
    opsDays: g.opsDays,
    liveDates: g.liveDates,
    dateMin: g.dateMin,
    dateMax: g.dateMax
  };
}

function openBatchPreviewModal(id, isLegacy) {
  const cy = (document.getElementById('batchCycleFilter') && document.getElementById('batchCycleFilter').value) || 'all';
  activeBatchPreviewTarget = { id, isLegacy: Boolean(isLegacy), cycle: cy };
  renderBatchPreviewContent();
  openModal('batchPreviewModal');
}

function renderBatchPreviewContent() {
  const info = getRecordsForTarget(activeBatchPreviewTarget);
  if (!info) {
    closeModal('batchPreviewModal');
    return;
  }
  const titleEl = document.getElementById('batchPreviewTitle');
  const sumEl = document.getElementById('batchPreviewSummary');
  const tbody = document.getElementById('batchPreviewTbody');
  const extrasEl = document.getElementById('batchPreviewExtras');

  if (titleEl) titleEl.textContent = `👁️ معاينة: ${info.title}`;
  const fCnt = info.cases.filter(isFemaleCase).length;
  const mCnt = info.cases.length - fCnt;
  const span = info.dateMin ? (info.dateMin === info.dateMax ? fmtShortDate(info.dateMin) : `${fmtShortDate(info.dateMin)} → ${fmtShortDate(info.dateMax)}`) : '—';
  if (sumEl) {
    sumEl.innerHTML = [
      `👤 المُرسل: ${escapeHtmlAttr(info.senderName)}`,
      `📅 التواريخ: ${escapeHtmlAttr(span)}`,
      `📊 الحالات: ${info.cases.length} (إناث ${fCnt} / ذكور ${mCnt})`,
      info.refs.length ? `🚑 الإحالات: ${info.refs.length}` : '',
      info.opsDays.length ? `🩺 أيام الفرز/GHO: ${info.opsDays.length}` : ''
    ].filter(Boolean).map(t => `<span class="batch-pill">${t}</span>`).join('');
  }

  if (tbody) {
    const sorted = info.cases.slice().sort((a, b) => (a.date + ' ' + a.time).localeCompare(b.date + ' ' + b.time));
    tbody.innerHTML = sorted.length
      ? sorted.map((c, idx) => `<tr>
          <td><strong>${idx + 1}</strong></td>
          <td>${escapeHtmlAttr(c.date)}</td>
          <td>${escapeHtmlAttr(c.time)}</td>
          <td style="font-weight:900;color:${c.gender==='Female'?'#9d174d':'#1e40af'}">${c.gender==='Female'?'👩 F':'👨 M'}</td>
          <td dir="ltr">${escapeHtmlAttr(c.ageGroup)}</td>
          <td>${escapeHtmlAttr(c.caseType)}</td>
          <td>${escapeHtmlAttr(c.specialGroup)}</td>
          <td dir="ltr" style="text-align:left;"><strong>#${c.diagId}</strong> ${escapeHtmlAttr(c.diagName)}</td>
          <td>
            <button class="btn-action btn-edit" style="padding:3px 6px;" onclick="closeModal('batchPreviewModal'); closeModal('backupModal'); startEditCase('${escapeJsAttr(c.uid)}');">✏️</button>
            <button class="btn-action btn-pdf" style="padding:3px 6px;" onclick="deleteCase('${escapeJsAttr(c.uid)}')">🗑️</button>
          </td>
        </tr>`).join('')
      : `<tr><td colspan="9" style="padding:14px;color:#64748b;">لا توجد حالات متبقية في هذه النسخة.</td></tr>`;
  }

  if (extrasEl) {
    const refRows = info.refs.map(r => `<div class="mini-item"><span>🚑 ${escapeHtmlAttr(r.date)} | ${escapeHtmlAttr(r.type)} | ${escapeHtmlAttr(r.gender)} | ${escapeHtmlAttr(r.ageGroup)} ${r.comment ? `— ${escapeHtmlAttr(r.comment)}` : ''}</span></div>`).join('');
    const opsRows = info.opsDays.map(o => `<div class="mini-item"><span>🩺 ${escapeHtmlAttr(o.date)} | الفرز: F=${o.triageF} / M=${o.triageM} | GHO: F=${o.ghoF} / M=${o.ghoM}</span></div>`).join('');
    extrasEl.innerHTML = refRows + opsRows;
  }
}

function openBatchEditModal(id, isLegacy) {
  const cy = (document.getElementById('batchCycleFilter') && document.getElementById('batchCycleFilter').value) || 'all';
  activeBatchEditTarget = { id, isLegacy: Boolean(isLegacy), cycle: cy };
  const info = getRecordsForTarget(activeBatchEditTarget);
  if (!info) return showToast('تعذر العثور على بيانات النسخة');

  document.getElementById('batchEditTitle').textContent = isLegacy ? '✏️ تعديل مساهمة جهاز سابق' : '✏️ تعديل النسخة المدمجة';
  document.getElementById('batchEditInfo').textContent = `📄 ${info.title} | الحالات الحالية: ${info.cases.length} | الإحالات: ${info.refs.length} | أيام الفرز/GHO: ${info.opsDays.length}`;
  document.getElementById('batchEditSenderInput').value = info.senderName || '';
  document.getElementById('batchEditNoteWrap').classList.toggle('hidden', Boolean(isLegacy));
  document.getElementById('batchEditNoteInput').value = info.note || '';

  const fromSel = document.getElementById('batchEditFromDate');
  const countByDate = {};
  info.cases.forEach(c => { countByDate[c.date] = (countByDate[c.date] || 0) + 1; });
  fromSel.innerHTML = `<option value="">— بدون تغيير التاريخ —</option>` +
    (info.liveDates.length ? `<option value="__ALL__">📌 جميع تواريخ النسخة (${info.cases.length} حالة)</option>` : '') +
    info.liveDates.map(dt => `<option value="${escapeHtmlAttr(dt)}">${escapeHtmlAttr(dt)} (${countByDate[dt] || 0} حالة)</option>`).join('');
  document.getElementById('batchEditToDate').value = info.dateMin || (document.getElementById('workDate') && document.getElementById('workDate').value) || '';

  openModal('batchEditModal');
}

function saveBatchEdit() {
  if (!activeBatchEditTarget) return;
  const info = getRecordsForTarget(activeBatchEditTarget);
  if (!info) return closeModal('batchEditModal');

  const newSender = document.getElementById('batchEditSenderInput').value.trim();
  const newNote = document.getElementById('batchEditNoteInput').value.trim();
  const fromDate = document.getElementById('batchEditFromDate').value;
  const toDate = document.getElementById('batchEditToDate').value;

  if (fromDate && !toDate) {
    return showToast('⚠️ حدد التاريخ الجديد الصحيح لنقل الحالات إليه');
  }

  captureUndoSnapshot(`تعديل النسخة: ${info.title}`);

  const shiftMatch = dt => {
    if (!fromDate || !toDate) return false;
    return fromDate === '__ALL__' ? true : (dt === fromDate);
  };

  let movedCases = 0;
  const nowTs = Date.now();

  const targetCaseSet = new Set(info.cases.map(c => c.uid));
  allCases.forEach(c => {
    if (!targetCaseSet.has(c.uid)) return;
    if (newSender) c.enteredBy = newSender;
    if (shiftMatch(c.date) && c.date !== toDate) {
      c.date = toDate;
      c.updatedAt = nowTs;
      movedCases++;
    }
  });

  const targetRefSet = new Set(info.refs.map(r => r.uid));
  standaloneRefs.forEach(r => {
    if (!targetRefSet.has(r.uid)) return;
    if (newSender) r.enteredBy = newSender;
    if (shiftMatch(r.date) && r.date !== toDate) {
      r.date = toDate;
      r.updatedAt = nowTs;
    }
  });

  const destPrevRecorded = {};
  info.opsDays.forEach(o => {
    const srcEntry = dailyOps[o.date];
    if (!srcEntry || !srcEntry.byDevice || !srcEntry.byDevice[o.dev]) return;
    const devObj = srcEntry.byDevice[o.dev];
    if (newSender) devObj.name = newSender;

    if (shiftMatch(o.date) && o.date !== toDate) {
      const movedObj = JSON.parse(JSON.stringify(devObj));
      movedObj.updatedAt = nowTs;

      // استعادة القيمة السابقة في اليوم المصدر (إن وجدت في opsContrib) بدلاً من مسحها بالكامل
      const srcContrib = (info.batch && info.batch.opsContrib && info.batch.opsContrib[o.date])
        ? info.batch.opsContrib[o.date][o.dev]
        : null;
      if (srcContrib && srcContrib.prev) {
        srcEntry.byDevice[o.dev] = JSON.parse(JSON.stringify(srcContrib.prev));
      } else {
        delete srcEntry.byDevice[o.dev];
      }
      recalcDailyOpsTotals(srcEntry);
      if (Object.keys(srcEntry.byDevice).length === 0 && (srcEntry.triageF + srcEntry.triageM + srcEntry.ghoF + srcEntry.ghoM === 0)) {
        delete dailyOps[o.date];
      }

      const dstEntry = normalizeDailyOpsEntry(dailyOps[toDate], getOrCreateDeviceId(), getCurrentMemberName());
      const destKey = `${toDate}__${o.dev}`;
      if (!Object.prototype.hasOwnProperty.call(destPrevRecorded, destKey)) {
        // التقاط الحالة الأصلية لليوم الهدف قبل أي نقل (تُحفظ كـ prev في opsContrib لسلامة الحذف لاحقاً)
        const existingAtDest = dstEntry.byDevice[o.dev] ? JSON.parse(JSON.stringify(dstEntry.byDevice[o.dev])) : null;
        destPrevRecorded[destKey] = (existingAtDest && info.batch && existingAtDest.batchId === info.batch.id)
          ? ((info.batch.opsContrib && info.batch.opsContrib[toDate] && info.batch.opsContrib[toDate][o.dev]) ? info.batch.opsContrib[toDate][o.dev].prev : null)
          : existingAtDest;
      }

      if (dstEntry.byDevice[o.dev]) {
        dstEntry.byDevice[o.dev].triageF += movedObj.triageF;
        dstEntry.byDevice[o.dev].triageM += movedObj.triageM;
        dstEntry.byDevice[o.dev].ghoF += movedObj.ghoF;
        dstEntry.byDevice[o.dev].ghoM += movedObj.ghoM;
        dstEntry.byDevice[o.dev].name = movedObj.name;
        dstEntry.byDevice[o.dev].updatedAt = nowTs;
        if (movedObj.batchId) dstEntry.byDevice[o.dev].batchId = movedObj.batchId;
      } else {
        dstEntry.byDevice[o.dev] = movedObj;
      }
      dailyOps[toDate] = recalcDailyOpsTotals(dstEntry);

      if (info.batch && info.batch.opsContrib) {
        if (info.batch.opsContrib[o.date]) {
          delete info.batch.opsContrib[o.date][o.dev];
          if (Object.keys(info.batch.opsContrib[o.date]).length === 0) delete info.batch.opsContrib[o.date];
        }
        if (!info.batch.opsContrib[toDate]) info.batch.opsContrib[toDate] = {};
        info.batch.opsContrib[toDate][o.dev] = { prev: destPrevRecorded[destKey] };
      }
    }
  });

  if (info.batch) {
    if (newSender) info.batch.senderName = newSender;
    info.batch.note = newNote;
    const live = getBatchLiveData(info.batch);
    info.batch.dateMin = live.dateMin;
    info.batch.dateMax = live.dateMax;
    info.batch.cycles = live.cycles;
  }

  allCases.sort((a, b) => (a.date + ' ' + a.time).localeCompare(b.date + ' ' + b.time));
  recalculateDailySerials();
  saveAllState();
  refreshAllViews();
  renderQuickPicks();
  populateBatchCycleFilter(false);
  renderMergedBatchesUI();
  updateUndoBannersUI();
  closeModal('batchEditModal');
  activeBatchEditTarget = null;
  showToast(`✅ تم حفظ التعديل بنجاح${movedCases ? ` (نُقلت ${movedCases} حالة إلى ${toDate})` : ''}`);
}

function deleteMergedBatch(batchId) {
  const batch = mergeBatches.find(b => b.id === batchId);
  if (!batch) return;
  const live = getBatchLiveData(batch);
  const confirmMsg = `🗑️ حذف النسخة المدمجة بالكامل؟\n\nالملف: ${batch.fileName}\nالمُرسل: ${batch.senderName}\n\nسيتم حذف:\n• ${live.cases.length} حالة\n• ${live.refs.length} إحالة\n• ${live.opsDays.length} يوم فرز/GHO\n\n(لن تتأثر بياناتك أو بقية الزملاء — ويتاح زر التراجع الفوري بعد الحذف)`;
  if (!confirm(confirmMsg)) return;

  captureUndoSnapshot(`حذف النسخة: ${batch.fileName} (${live.cases.length} حالة)`);
  const rem = removeMergedBatchCore(batchId);
  recalculateDailySerials();
  saveAllState();
  refreshAllViews();
  renderQuickPicks();

  document.getElementById('modalTotalCases').textContent = allCases.length;
  updateBackupScopePreview();
  populateBatchCycleFilter(false);
  renderMergedBatchesUI();
  updateUndoBannersUI();
  showToast(`🗑️ تم حذف النسخة (-${rem.cases} حالة${rem.refs ? ` | -${rem.refs} إحالة` : ''}) — متاح تراجع فوري`);
}

function deleteLegacyDeviceGroup(devId) {
  const cy = (document.getElementById('batchCycleFilter') && document.getElementById('batchCycleFilter').value) || 'all';
  const g = getLegacyDeviceGroups(cy).find(x => x.deviceId === devId);
  if (!g) return;
  const cyLbl = cy === 'all' ? 'جميع الدورات' : `دورة ${cy}`;
  if (!confirm(`🗑️ حذف بيانات الجهاز السابق (${g.senderName} / ${devId}) في ${cyLbl}؟\n\n• ${g.cases.length} حالة\n• ${g.refs.length} إحالة\n• ${g.opsDays.length} يوم فرز/GHO\n\n(يمكنك التراجع فوراً بعد الحذف)`)) return;

  captureUndoSnapshot(`حذف مساهمة سابقة: ${g.senderName} (${g.cases.length} حالة)`);
  const cSet = new Set(g.cases.map(c => c.uid));
  const rSet = new Set(g.refs.map(r => r.uid));
  allCases = allCases.filter(c => !cSet.has(c.uid));
  standaloneRefs = standaloneRefs.filter(r => !rSet.has(r.uid));
  g.opsDays.forEach(o => {
    const e = dailyOps[o.date];
    if (e && e.byDevice && e.byDevice[devId]) {
      delete e.byDevice[devId];
      recalcDailyOpsTotals(e);
      if (Object.keys(e.byDevice).length === 0 && (e.triageF + e.triageM + e.ghoF + e.ghoM === 0)) delete dailyOps[o.date];
    }
  });

  recalculateDailySerials();
  saveAllState();
  refreshAllViews();
  renderQuickPicks();
  document.getElementById('modalTotalCases').textContent = allCases.length;
  updateBackupScopePreview();
  populateBatchCycleFilter(false);
  renderMergedBatchesUI();
  updateUndoBannersUI();
  showToast(`🗑️ تم حذف ${g.cases.length} حالة للجهاز السابق — متاح تراجع فوري`);
}

// -------------------- فحص الجودة السريع قبل تصدير Excel --------------------
function runPreExportQualityCheck(targetMonth, cycleBounds) {
  const startISO = cycleBounds.startISO;
  const endISO = cycleBounds.endISO;
  const findings = [];
  let critCount = 0;
  let warnCount = 0;
  let infoCount = 0;

  const monthCases = allCases.filter(c => c.date >= startISO && c.date <= endISO);
  const monthRefs = [
    ...monthCases.filter(c => c.referral && c.referral.type),
    ...standaloneRefs.filter(r => r.date >= startISO && r.date <= endISO)
  ];
  const outsideCases = allCases.filter(c => c.date < startISO || c.date > endISO);

  const casesByDate = {};
  monthCases.forEach(c => {
    casesByDate[c.date] = (casesByDate[c.date] || 0) + 1;
  });
  const activeDates = Object.keys(casesByDate).sort();

  if (monthCases.length === 0) {
    critCount++;
    findings.push({
      level: 'crit',
      title: 'لا توجد أي حالات مسجلة داخل هذه الدورة!',
      desc: `النطاق المختار (${fmtShortDate(startISO)} → ${fmtShortDate(endISO)}) فارغ تماماً، وسيتم تصدير ملف Excel بأصفار.`
    });
  }

  const invalidEcho = monthCases.filter(c => !isDiagnosisCellAllowed(c.diagId, c.ageGroup, c.gender));
  if (invalidEcho.length > 0) {
    critCount++;
    findings.push({
      level: 'crit',
      title: `حالات غير متوافقة مع قيود ECHO السريرية (${invalidEcho.length})`,
      desc: 'راجع هذه الحالات للتأكد من مطابقة العمر والجنس مع التشخيص الرسمي.',
      chips: invalidEcho.slice(0, 8).map(c => `${fmtShortDate(c.date)} #${c.diagId} (${c.gender}/${c.ageGroup})`)
    });
  }

  const edewsCases = monthCases.filter(c => c.caseType === 'New' && EDEWS_DAILY_IDS.includes(c.diagId));
  if (edewsCases.length > 0) {
    critCount++;
    const eMap = {};
    edewsCases.forEach(c => {
      const k = `#${c.diagId} ${c.diagName}`;
      eMap[k] = (eMap[k] || 0) + 1;
    });
    findings.push({
      level: 'crit',
      title: `تنبيهات eDEWS يومية فورية داخل الدورة (${edewsCases.length} حالة جديدة)`,
      desc: 'تأكد من استكمال استمارات التبليغ الفوري لهذه الأمراض قبل رفع التقرير.',
      chips: Object.entries(eMap).map(([k, v]) => `${k}: ${v}`)
    });
  }

  const triageLowDays = [];
  const triageMissingDays = [];
  let totalTriage = 0;
  activeDates.forEach(dt => {
    const op = dailyOps[dt];
    const tTot = op ? ((Number(op.triageF) || 0) + (Number(op.triageM) || 0)) : 0;
    totalTriage += tTot;
    const cCnt = casesByDate[dt];
    if (tTot > 0 && tTot < cCnt) {
      triageLowDays.push(`${fmtShortDate(dt)}: الفرز ${tTot} < الاستشارات ${cCnt}`);
    } else if (tTot === 0) {
      triageMissingDays.push(fmtShortDate(dt));
    }
  });
  if (triageLowDays.length > 0) {
    warnCount++;
    findings.push({
      level: 'warn',
      title: `أيام فيها الفرز التمريضي أقل من عدد الاستشارات (${triageLowDays.length})`,
      desc: 'عادةً يكون عدد الفرز التمريضي عند المدخل مساوياً أو أكبر من عدد استشارات العيادة.',
      chips: triageLowDays
    });
  }
  if (triageMissingDays.length > 0 && monthCases.length > 0) {
    infoCount++;
    findings.push({
      level: 'info',
      title: `أيام نشطة بدون إدخال أرقام الفرز التمريضي (${triageMissingDays.length})`,
      desc: 'إذا كان المرفق يوثّق أرقام ممرض الفرز، أدخلها من تبويب «الإحالات والفرز».',
      chips: triageMissingDays.slice(0, 10).concat(triageMissingDays.length > 10 ? [`+${triageMissingDays.length - 10} أخرى`] : [])
    });
  }

  if (outsideCases.length > 0) {
    warnCount++;
    const outCycles = {};
    outsideCases.forEach(c => {
      const cy = getAppReportingMonthForDate(c.date);
      outCycles[cy] = (outCycles[cy] || 0) + 1;
    });
    findings.push({
      level: 'warn',
      title: `توجد حالات خارج الدورة المختارة (${outsideCases.length} حالة)`,
      desc: 'لن تُضمّن هذه الحالات في ملف Excel الحالي. تحقق من تاريخها أو من حدود الدورة إذا كان هناك خطأ في إدخال زميل.',
      chips: Object.entries(outCycles).sort().map(([cy, cnt]) => `دورة ${cy}: ${cnt} حالة`),
      actionHtml: `<button type="button" class="btn-action btn-share" style="padding:4px 9px;font-size:11px;align-self:flex-start;margin-top:3px;" onclick="closeModal('qualityCheckModal'); openBackupModal();">👥 فتح سجل النسخ المدمجة</button>`
    });
  }

  const weeksOver5 = [];
  for (let w = 0; w < 5; w++) {
    const ws = addAppDaysISO(startISO, w * 7);
    if (ws > endISO) break;
    const rawEnd = addAppDaysISO(ws, 6);
    const we = w === 4 ? endISO : (rawEnd <= endISO ? rawEnd : endISO);
    const wkActiveSet = new Set();
    activeDates.forEach(dt => { if (dt >= ws && dt <= we) wkActiveSet.add(dt); });
    Object.entries(dailyOps).forEach(([dt, v]) => {
      if (dt >= ws && dt <= we && v && ((Number(v.triageF) || 0) + (Number(v.triageM) || 0) + (Number(v.ghoF) || 0) + (Number(v.ghoM) || 0) > 0)) {
        wkActiveSet.add(dt);
      }
    });
    if (wkActiveSet.size > 5) {
      weeksOver5.push(`W${w + 1}: ${wkActiveSet.size} أيام نشطة`);
    }
  }
  if (weeksOver5.length > 0) {
    warnCount++;
    findings.push({
      level: 'warn',
      title: 'أسابيع تحتوي على أكثر من 5 أيام مسجلة',
      desc: 'القالب الرسمي يتسع لـ 5 جداول يومية فقط في كل أسبوع؛ لذا ستُدمج الأيام الإضافية (6 و7) في الجدول الخامس.',
      chips: weeksOver5
    });
  }

  const todayISO = new Date().toISOString().split('T')[0];
  const checkEnd = endISO < todayISO ? endISO : todayISO;
  const emptyWorkDays = [];
  if (monthCases.length > 0 && startISO <= checkEnd) {
    let cur = startISO;
    let guard = 0;
    while (cur <= checkEnd && guard < 40) {
      const [yy, mm, dd] = cur.split('-').map(Number);
      const dow = new Date(Date.UTC(yy, mm - 1, dd)).getUTCDay();
      if (dow !== 5 && dow !== 6 && !casesByDate[cur]) {
        emptyWorkDays.push(fmtShortDate(cur));
      }
      cur = addAppDaysISO(cur, 1);
      guard++;
    }
  }
  if (emptyWorkDays.length > 0 && emptyWorkDays.length <= 20) {
    infoCount++;
    findings.push({
      level: 'info',
      title: `أيام عمل (الأحد–الخميس) بدون حالات مسجلة (${emptyWorkDays.length})`,
      desc: 'ملاحظة للتأكد من عدم نسيان استيراد ملف يوم محدد من أحد أعضاء الفريق.',
      chips: emptyWorkDays.slice(0, 12).concat(emptyWorkDays.length > 12 ? [`+${emptyWorkDays.length - 12} أخرى`] : [])
    });
  }

  if (critCount === 0 && warnCount === 0 && infoCount === 0) {
    findings.push({
      level: 'ok',
      title: 'جميع الفحوصات سليمة!',
      desc: 'لا توجد أخطاء أو تعارضات أو تحذيرات في بيانات هذه الدورة — الملف جاهز للتصدير والرفع.'
    });
  }

  const cycleBatchesCount = mergeBatches.filter(b => getBatchLiveData(b).cycles.includes(targetMonth)).length;
  return {
    targetMonth,
    startISO,
    endISO,
    totalCases: monthCases.length,
    totalRefs: monthRefs.length,
    totalTriage,
    activeDaysCount: activeDates.length,
    cycleBatchesCount,
    critCount,
    warnCount,
    infoCount,
    findings,
    shouldPromptBeforeExport: critCount > 0 || warnCount > 0
  };
}

function openQualityCheckModal(mode, targetMonthArg, cycleBoundsArg, qcArg) {
  const targetMonth = targetMonthArg || document.getElementById('reportMonthPicker').value || getAppReportingMonthForDate(document.getElementById('workDate').value);
  const cycleBounds = cycleBoundsArg || getAppReportingMonthBounds(targetMonth);
  const qc = qcArg || runPreExportQualityCheck(targetMonth, cycleBounds);
  const isManualCheck = mode === 'check';
  pendingQualityExport = isManualCheck ? null : { mode: mode === 'share' ? 'share' : 'save' };

  document.getElementById('qcModalTitle').textContent = isManualCheck
    ? `✅ فحص جودة دورة ${targetMonth}`
    : `✅ فحص الجودة السريع قبل ${mode === 'share' ? 'إرسال' : 'حفظ'} Excel (${targetMonth})`;

  document.getElementById('qcSummaryBanner').innerHTML = [
    `<span class="batch-pill batch-pill-teal">📅 ${fmtShortDate(qc.startISO)} → ${fmtShortDate(qc.endISO)}</span>`,
    `<span class="batch-pill">📊 الاستشارات: ${qc.totalCases}</span>`,
    `<span class="batch-pill">🚑 الإحالات: ${qc.totalRefs}</span>`,
    `<span class="batch-pill">🩺 الفرز: ${qc.totalTriage}</span>`,
    `<span class="batch-pill">📆 أيام نشطة: ${qc.activeDaysCount}</span>`,
    qc.cycleBatchesCount ? `<span class="batch-pill">🗂️ نسخ مدمجة: ${qc.cycleBatchesCount}</span>` : ''
  ].filter(Boolean).join('');

  const iconFor = lvl => lvl === 'crit' ? '🚨' : (lvl === 'warn' ? '⚠️' : (lvl === 'info' ? 'ℹ️' : '✅'));
  document.getElementById('qcFindingsList').innerHTML = qc.findings.map(f => `<div class="qc-item qc-${f.level}">
    <div class="qc-item-head"><span>${iconFor(f.level)} ${escapeHtmlAttr(f.title)}</span></div>
    <div>${escapeHtmlAttr(f.desc)}</div>
    ${Array.isArray(f.chips) && f.chips.length ? `<div class="qc-details-chips">${f.chips.map(ch => `<span class="qc-chip">${escapeHtmlAttr(ch)}</span>`).join('')}</div>` : ''}
    ${f.actionHtml || ''}
  </div>`).join('');

  const proceedBtn = document.getElementById('qcProceedBtn');
  if (proceedBtn) {
    if (isManualCheck) {
      proceedBtn.textContent = '📥 حفظ Excel الآن';
      pendingQualityExport = { mode: 'save' };
    } else if (mode === 'share') {
      proceedBtn.textContent = '📤 متابعة وإرسال نسخة Excel الآن';
    } else {
      proceedBtn.textContent = '📥 متابعة وحفظ Excel بالجهاز الآن';
    }
  }

  openModal('qualityCheckModal');
}

function proceedExportFromQualityCheck() {
  const ctx = pendingQualityExport || { mode: 'save' };
  pendingQualityExport = null;
  closeModal('qualityCheckModal');
  exportOfficialExcel(ctx.mode, true);
}


// -------------------- استخراج الحالات من صورة السجل الورقي (Gemini Vision فائق السرعة + استيراد سريع) --------------------
let scanOriginalImageSrc = '';
let scanRotationDeg = 0;
let scanImageBase64 = '';
let scanImageMime = 'image/jpeg';
let scanReviewRows = [];
let activeScanAbortController = null;
let activeScanTimerInterval = null;

function escapeHtmlAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeJsAttr(str) {
  return escapeHtmlAttr(
    String(str ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
  );
}

function getSavedGeminiApiKey() {
  try { return (localStorage.getItem(KEYS.GEMINI_KEY) || '').trim(); } catch (e) { return ''; }
}

const DEFAULT_GEMINI_MODELS = [
  { id: 'gemini-4-helium', label: 'gemini-4-helium (الافتراضي - الأفضل للخط اليدوي)' },
  { id: 'gemini-helium', label: 'gemini-helium (البديل الأول)' },
  { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash (البديل الثاني - سريع ودقيق)' },
  { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite (البديل الثالث - خفيف)' }
];

const DEPRECATED_GEMINI_MODELS = new Set([
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-2.0-flash-exp',
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro-vision'
]);

function getSavedGeminiModel() {
  try {
    let saved = (localStorage.getItem(KEYS.GEMINI_MODEL) || '').trim();
    if (!saved || DEPRECATED_GEMINI_MODELS.has(saved)) {
      saved = 'gemini-4-helium';
      localStorage.setItem(KEYS.GEMINI_MODEL, saved);
    }
    return saved;
  } catch (e) {
    return 'gemini-4-helium';
  }
}

function populateGeminiModelSelect(extraIds, selectedId) {
  const sel = document.getElementById('geminiModelSelect');
  if (!sel) return;
  const seen = new Set();
  const list = [];

  const pushOpt = (id, label) => {
    const clean = String(id || '').replace(/^models\//, '').trim();
    if (!clean || seen.has(clean) || DEPRECATED_GEMINI_MODELS.has(clean)) return;
    seen.add(clean);
    list.push({ id: clean, label: label || clean });
  };

  // وضع النماذج الأربعة المعتمدة أولاً دائماً بالترتيب المحدد
  DEFAULT_GEMINI_MODELS.forEach(m => pushOpt(m.id, m.label));

  if (Array.isArray(extraIds)) {
    extraIds.forEach(m => {
      if (typeof m === 'string') pushOpt(m, m);
      else if (m && m.id) pushOpt(m.id, m.label || m.id);
    });
  }

  const target = String(selectedId || getSavedGeminiModel()).replace(/^models\//, '').trim();
  if (target && !seen.has(target)) pushOpt(target, target);

  sel.innerHTML = list.map(m =>
    `<option value="${escapeHtmlAttr(m.id)}">${escapeHtmlAttr(m.label)}</option>`
  ).join('');
  sel.value = seen.has(target) ? target : list[0].id;
}

async function fetchAvailableGeminiModels(showFeedback) {
  const apiKey = (document.getElementById('geminiApiKeyInput') && document.getElementById('geminiApiKeyInput').value.trim()) || getSavedGeminiApiKey();
  if (!apiKey) {
    if (showFeedback) showToast('⚠️ الصق مفتاح Gemini API أولاً ثم اضغط 🔄 لجلب النماذج المتاحة');
    return [];
  }
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data && data.error && data.error.message) ? data.error.message : `HTTP ${res.status}`;
      if (showFeedback) showToast('⚠️ تعذر جلب النماذج: ' + msg);
      return [];
    }
    const rawModels = Array.isArray(data.models) ? data.models : [];
    const usable = rawModels
      .filter(m => {
        const name = String(m.name || '').replace(/^models\//, '');
        const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!methods.includes('generateContent')) return false;
        if (!/^gemini/i.test(name)) return false;
        if (/(embedding|aqa|imagen|veo|tts|audio|robotics|computer-use|image|nano-banana|transcribe|omni|customtools)/i.test(name)) return false;
        if (DEPRECATED_GEMINI_MODELS.has(name)) return false;
        return true;
      })
      .map(m => {
        const id = String(m.name || '').replace(/^models\//, '');
        return { id, label: m.displayName ? `${id} — ${m.displayName}` : id };
      });

    usable.sort((a, b) => {
      const score = id => {
        if (id === 'gemini-4-helium') return 1000;
        if (id === 'gemini-helium') return 950;
        if (id === 'gemini-3.8-flash') return 900;
        if (id === 'gemini-3.5-flash-lite') return 850;
        let s = 0;
        if (/helium/i.test(id)) s += 80;
        if (/flash/i.test(id)) s += 55;
        if (/lite/i.test(id)) s -= 5;
        if (/pro/i.test(id)) s += 25;
        const ver = id.match(/gemini-(\d+(?:\.\d+)?)/i);
        if (ver) s += parseFloat(ver[1]) * 10;
        if (/(preview|exp)/i.test(id)) s -= 3;
        return s;
      };
      return score(b.id) - score(a.id);
    });

    if (usable.length) {
      try { localStorage.setItem(KEYS.GEMINI_MODELS_CACHE, JSON.stringify(usable)); } catch (e) {}
      const current = getSavedGeminiModel();
      const chosen = usable.some(m => m.id === current) ? current : usable[0].id;
      populateGeminiModelSelect(usable, chosen);
      if (showFeedback) showToast(`✅ تم تحديث القائمة: ${usable.length} نموذج متاح لمفتاحك`);
    } else if (showFeedback) {
      showToast('⚠️ لم يتم العثور على نماذج جديدة — استخدم الخيارات الافتراضية');
    }
    return usable.map(m => m.id);
  } catch (err) {
    if (showFeedback) showToast('⚠️ تعذر الاتصال لجلب النماذج: ' + (err.message || err));
    return [];
  }
}

function updateScanApiStatusUI() {
  const key = getSavedGeminiApiKey();
  const badge = document.getElementById('scanApiStatusBadge');
  if (!badge) return;
  if (key) {
    badge.textContent = '✅ محفوظ (' + key.slice(0, 6) + '...)';
    badge.style.background = '#0f766e';
  } else {
    badge.textContent = 'غير مضبوط';
    badge.style.background = '#475569';
  }
}

function openScanRegisterModal() {
  const workDate = document.getElementById('workDate').value || new Date().toISOString().split('T')[0];
  const dtInput = document.getElementById('scanTargetDate');
  if (dtInput) dtInput.value = workDate;

  const keyInput = document.getElementById('geminiApiKeyInput');
  if (keyInput) keyInput.value = getSavedGeminiApiKey();

  let cachedModels = [];
  try { cachedModels = JSON.parse(localStorage.getItem(KEYS.GEMINI_MODELS_CACHE) || '[]'); } catch (e) {}
  populateGeminiModelSelect(cachedModels, getSavedGeminiModel());

  updateScanApiStatusUI();
  openModal('scanRegisterModal');
}

function switchScanMode(mode) {
  const isApi = mode !== 'paste';
  document.getElementById('scanModeApi').classList.toggle('hidden', !isApi);
  document.getElementById('scanModePaste').classList.toggle('hidden', isApi);
  document.getElementById('scanTabBtnApi').classList.toggle('active', isApi);
  document.getElementById('scanTabBtnPaste').classList.toggle('active', !isApi);
}

function toggleGeminiKeyVisibility() {
  const inp = document.getElementById('geminiApiKeyInput');
  if (!inp) return;
  inp.type = inp.type === 'password' ? 'text' : 'password';
}

function saveGeminiApiSettings(silent) {
  const key = (document.getElementById('geminiApiKeyInput').value || '').trim();
  const model = (document.getElementById('geminiModelSelect').value || 'gemini-4-helium').trim();
  try {
    if (key) localStorage.setItem(KEYS.GEMINI_KEY, key);
    else localStorage.removeItem(KEYS.GEMINI_KEY);
    localStorage.setItem(KEYS.GEMINI_MODEL, model);
  } catch (e) {}
  updateScanApiStatusUI();
  if (!silent) {
    showToast(key ? '✅ تم حفظ مفتاح Gemini API وإعدادات النموذج في جهازك' : '🗑️ تم مسح مفتاح Gemini API');
  }
}

function getScanCompressionProfile() {
  const modeEl = document.getElementById('scanSpeedMode');
  const isAccurate = !modeEl || modeEl.value !== 'fast';
  return isAccurate
    ? { maxSide: 1750, quality: 0.82, label: 'دقة عالية' }
    : { maxSide: 1280, quality: 0.72, label: 'سريع ومضغوط' };
}

function renderCanvasToScanPreview(imgObj, rotationDeg) {
  const profile = getScanCompressionProfile();
  const rot = ((rotationDeg % 360) + 360) % 360;
  const swap = (rot === 90 || rot === 270);
  let w = imgObj.naturalWidth || imgObj.width;
  let h = imgObj.naturalHeight || imgObj.height;
  const scale = Math.min(1, profile.maxSide / Math.max(w, h));
  w = Math.max(1, Math.round(w * scale));
  h = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = swap ? h : w;
  canvas.height = swap ? w : h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(imgObj, -w / 2, -h / 2, w, h);

  const dataUrl = canvas.toDataURL('image/jpeg', profile.quality);
  scanImageBase64 = dataUrl.split(',')[1] || '';
  scanImageMime = 'image/jpeg';

  const previewImg = document.getElementById('scanPreviewImg');
  if (previewImg) previewImg.src = dataUrl;
  const sizeKB = Math.max(1, Math.round((scanImageBase64.length * 3) / 4 / 1024));
  const sizeEl = document.getElementById('scanImageSizeInfo');
  if (sizeEl) {
    sizeEl.textContent = `📦 حجم الصورة الجاهزة للإرسال: ${sizeKB} KB (${canvas.width}×${canvas.height} — ${profile.label})`;
  }
  document.getElementById('scanImagePreviewWrap').classList.remove('hidden');
}

function rerenderOriginalScanImage() {
  if (!scanOriginalImageSrc) return;
  const img = new Image();
  img.onload = () => renderCanvasToScanPreview(img, scanRotationDeg);
  img.src = scanOriginalImageSrc;
}

function onScanSpeedModeChange() {
  if (scanOriginalImageSrc) rerenderOriginalScanImage();
}

function handleRegisterImageSelected(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;

  const NativeReader = (window.FileReader && window.FileReader.REAL_READER) ? window.FileReader.REAL_READER : window.FileReader;
  const reader = new NativeReader();
  reader.onload = ev => {
    scanOriginalImageSrc = ev.target.result;
    scanRotationDeg = 0;
    const img = new Image();
    img.onload = () => {
      renderCanvasToScanPreview(img, 0);
      showToast('✅ تم ضغط وتجهيز صورة السجل للرفع السريع');
    };
    img.onerror = () => showToast('⚠️ تعذر فتح الصورة المختارة');
    img.src = scanOriginalImageSrc;
  };
  reader.onerror = () => showToast('⚠️ تعذر قراءة ملف الصورة');
  reader.readAsDataURL(file);
}

function rotateScanPreview(deltaDeg) {
  if (!scanOriginalImageSrc && !scanImageBase64) return;
  scanRotationDeg = ((scanRotationDeg + deltaDeg) % 360 + 360) % 360;
  if (scanOriginalImageSrc) {
    rerenderOriginalScanImage();
  } else {
    const img = new Image();
    img.onload = () => renderCanvasToScanPreview(img, deltaDeg);
    img.src = `data:${scanImageMime};base64,${scanImageBase64}`;
  }
}

function clearScanPreview() {
  scanOriginalImageSrc = '';
  scanRotationDeg = 0;
  scanImageBase64 = '';
  const img = document.getElementById('scanPreviewImg');
  if (img) img.src = '';
  const sizeEl = document.getElementById('scanImageSizeInfo');
  if (sizeEl) sizeEl.textContent = '';
  document.getElementById('scanImagePreviewWrap').classList.add('hidden');
}

function buildRegisterExtractionPrompt(compactMode) {
  const diagRefList = DIAGNOSES.map(d => `${d.id}:${d.name}`).join('; ');
  if (compactMode) {
    // أمر مختصر عالي السرعة: يقلّل عدد التوكنات الناتجة بنحو 65% بينما يتولى التطبيق تحويل العمر والملاحظات محلياً
    return [
      'Extract every filled patient row from this handwritten Arabic/English clinic register image (may be rotated; read RTL rows top-to-bottom). Skip blank rows.',
      'IGNORE columns: م (SN), تاريخ الزيارة (date), إسم المريض (name), العنوان (address), الإحالة إن قررت (referral), فرز التغذية (nutrition).',
      'EXTRACT ONLY these compact JSON keys per row:',
      '- g: "M" (ذكر) or "F" (أنثى) from الجنس column.',
      '- a: exact age text from العمر column (e.g. "4m","3y","25","70").',
      '- t: "N" (جديدة) or "F" (سابقة) from نوع الحالة column.',
      '- d: closest ECHO diagnosis ID integer (1-55) from التشخيص column. Rules: 14=0-6m only; 48,49=Female >=5y only; 54=<5y or Female 5-49y.',
      '- rd: brief handwritten diagnosis text (1-3 words).',
      '- n: text from ملاحظات column ONLY if non-empty (omit or "" if blank).',
      '- c: 0 ONLY if handwriting is unclear (omit if clear).',
      'ECHO IDs: ' + diagRefList,
      'Return ONLY a compact JSON array, no markdown or extra text. Example: [{"g":"F","a":"3y","t":"N","d":1,"rd":"URTI"}]'
    ].join('\n');
  }

  return [
    'أنت مساعد طبي متخصص في تفريغ السجل الورقي اليومي للعيادات الخارجية إلى نظام ترصد الأمراض ECHO 23028.',
    'الصورة المرفقة لجدول سجل طبي ورقي مكتوب بخط اليد (اقرأه بالاتجاه الصحيح من اليمين إلى اليسار وتجاهل الصفوف الفارغة).',
    'تجاهل تماماً الأعمدة: (م)، (تاريخ الزيارة)، (إسم المريض)، (العنوان)، (الإحالة إن قررت)، (فرز التغذية).',
    'استخرج لكل صف ممتلئ مفاتيح JSON المختصرة التالية فقط:',
    '- g: "M" للذكر أو "F" للأنثى (من عمود الجنس).',
    '- a: العمر كما هو مكتوب (مثال: "4 شهور" أو "25" أو "70").',
    '- t: "N" لحالة جديدة أو "F" لحالة سابقة (من عمود نوع الحالة).',
    '- d: رقم التشخيص الرسمي (1 إلى 55) من القائمة أدناه (قيود: 14 لعمر 0-6 أشهر فقط، 48 و49 للإناث >=5 سنوات فقط، 54 للأطفال <5 سنوات أو إناث 5-49 سنة).',
    '- rd: نص التشخيص المختصر المكتوب بيد الطبيب.',
    '- n: نص عمود ملاحظات إن وُجد (اتركه "" إذا كان فارغاً وسيُحسب Host تلقائياً).',
    '- c: ضع 0 فقط إذا كان الخط غير واضح.',
    'التشخيصات (1-55): ' + diagRefList,
    'أعد مصفوفة JSON صالحة فقط بدون أي نص إضافي، مثال: [{"g":"F","a":"3 سنوات","t":"N","d":1,"rd":"URTI","n":""}]'
  ].join('\n');
}

function copyRegisterPromptToClipboard() {
  const promptText = buildRegisterExtractionPrompt(false);
  const fallbackCopy = () => {
    const ta = document.createElement('textarea');
    ta.value = promptText;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { document.execCommand('copy'); showToast('📋 تم نسخ أمر الاستخراج — أرسله مع صورة السجل في Gemini'); }
    catch (e) { showToast('⚠️ تعذر النسخ التلقائي'); }
    document.body.removeChild(ta);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(promptText)
      .then(() => showToast('📋 تم نسخ أمر الاستخراج — أرسله مع صورة السجل في Gemini'))
      .catch(fallbackCopy);
  } else {
    fallbackCopy();
  }
}

function normalizeDigitsToAscii(str) {
  return String(str ?? '')
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

function parseRawAgeToEchoGroup(rawAge, aiAgeGroup, aiElderly65) {
  const s = normalizeDigitsToAscii(rawAge).toLowerCase().trim();
  const validGroups = AGE_GROUPS;

  if (s) {
    if (/(رضيع|مولود|حديث\s*ولاد|neonate|newborn)/.test(s)) {
      return { ageGroup: '0-6 months', elderly65: false };
    }
    if (/(نصف\s*سنة|نص\s*سنة|نصف\s*عام)/.test(s)) {
      return { ageGroup: '0-6 months', elderly65: false };
    }
    if (/(سنة\s*ونصف|سنه\s*ونص|سنتين|سنتان|عامين|عامان)/.test(s)) {
      return { ageGroup: '7-59 months', elderly65: false };
    }

    const numM = s.match(/(\d+(?:\.\d+)?)/);
    if (numM) {
      const val = parseFloat(numM[1]);
      if (/(يوم|ايام|أيام|\bd\b|\bday|\bdays|اسبوع|أسبوع|اسابيع|أسابيع|\bw\b|\bwk|\bweek|\d+d\b|\d+w\b)/.test(s)) {
        return { ageGroup: '0-6 months', elderly65: false };
      }
      if (/(شهر|شهور|اشهر|أشهر|\bش\b|\bm\b|\bmo\b|\bmos\b|\bmonth|\bmonths|\d+m\b|\d+mo\b)/.test(s) && !/(سنة|سنه|سنوات|عام|\by\b|\byr|\byear|\d+y\b)/.test(s)) {
        if (val <= 6) return { ageGroup: '0-6 months', elderly65: false };
        if (val <= 59) return { ageGroup: '7-59 months', elderly65: false };
        const yrs = val / 12;
        if (yrs <= 14) return { ageGroup: '5-14 years', elderly65: false };
        if (yrs <= 18) return { ageGroup: '15-18 years', elderly65: false };
        if (yrs <= 49) return { ageGroup: '19-49 years', elderly65: false };
        return { ageGroup: '>= 50 years', elderly65: yrs > 65 };
      }
      if (val <= 0.5) return { ageGroup: '0-6 months', elderly65: false };
      if (val < 5) return { ageGroup: '7-59 months', elderly65: false };
      if (val <= 14) return { ageGroup: '5-14 years', elderly65: false };
      if (val <= 18) return { ageGroup: '15-18 years', elderly65: false };
      if (val <= 49) return { ageGroup: '19-49 years', elderly65: false };
      return { ageGroup: '>= 50 years', elderly65: val > 65 };
    }
  }

  const aiClean = String(aiAgeGroup || '').trim();
  if (validGroups.includes(aiClean)) {
    return { ageGroup: aiClean, elderly65: Boolean(aiElderly65) && aiClean === '>= 50 years' };
  }
  return { ageGroup: '19-49 years', elderly65: Boolean(aiElderly65) };
}

function parseSpecialGroupFromNote(rawNote, aiSpecialGroup) {
  const n = String(rawNote || '').toLowerCase().trim();
  if (n && n !== '-' && n !== '—' && n !== 'لا يوجد' && n !== 'لايوجد') {
    if (/(نازح|نزوح|مخيم|idp|displaced)/.test(n)) return 'IDPs';
    if (/(مهاجر|هجرة|هجر|لاجئ|اثيوبي|إثيوبي|صومالي|أجنبي|اجنبي|migrant|refugee)/.test(n)) return 'Migrants';
    if (/(اعاق|إعاق|معاق|ذوي|مقعد|كفيف|أصم|اصم|شلل\s*دائم|disab|pwd)/.test(n)) return 'Disability';
    if (/(مضيف|مقيم|محلي|host)/.test(n)) return 'Host';
  }
  const aiG = String(aiSpecialGroup || '').toLowerCase().trim();
  if (aiG.includes('idp') || aiG.includes('نازح')) return 'IDPs';
  if (aiG.includes('mig') || aiG.includes('مهاجر')) return 'Migrants';
  if (aiG.includes('dis') || aiG.includes('اعاق') || aiG.includes('إعاق')) return 'Disability';
  return 'Host';
}

const DIAG_KEYWORD_RULES = [
  { id: 1, re: /(\burti\b|upper\s*resp|common\s*cold|pharyngitis|tonsillitis|rhinitis|sinusitis|otitis|نزلة\s*برد|زكام|رشح|التهاب\s*(حلق|لوز|اذن|أذن|انف|أنف)|تنفسي\s*علوي)/i },
  { id: 2, re: /(\blrti\b|lower\s*resp|pneumonia|bronchitis|bronchiolitis|التهاب\s*(رئوي|شعب|قصبات|صدر)|تنفسي\s*سفلي)/i },
  { id: 3, re: /(\bili\b|influenza|\bflu\b|انفلونزا|إنفلونزا)/i },
  { id: 4, re: /(\bsari\b|severe\s*acute\s*resp)/i },
  { id: 5, re: /(covid|كوفيد|كورونا)/i },
  { id: 6, re: /(pertussis|whooping|سعال\s*ديكي)/i },
  { id: 7, re: /(diphtheria|دفتيريا|خناق)/i },
  { id: 8, re: /(\bawd\b|cholera|watery\s*diarrh|كوليرا|اسهال\s*مائي|إسهال\s*مائي)/i },
  { id: 10, re: /(bloody\s*diarrh|dysentery|اسهال\s*دموي|إسهال\s*دموي|زحار|ديزنتاريا)/i },
  { id: 9, re: /(\bage\b|\badd\b|gastroenteritis|acute\s*diarrh|diarrhea|diarrhoea|نزلة\s*معوية|اسهال|إسهال)/i },
  { id: 11, re: /(\bafp\b|flaccid\s*paralysis|شلل\s*رخو)/i },
  { id: 12, re: /(measles|حصبة|حصبه)/i },
  { id: 13, re: /(hepatitis|jaundice|التهاب\s*كبد|يرقان|صفار)/i },
  { id: 14, re: /(tetanus|كزاز)/i },
  { id: 15, re: /(mumps|نكاف)/i },
  { id: 16, re: /(malaria|ملاريا)/i },
  { id: 17, re: /(dengue|ضنك)/i },
  { id: 18, re: /(haemorrhagic|hemorrhagic|حمى\s*نزفية)/i },
  { id: 19, re: /(typhoid|paratyphoid|تيفوئيد|تيفود)/i },
  { id: 20, re: /(brucell|مالطية|بروسيلا)/i },
  { id: 21, re: /(meningitis|سحايا)/i },
  { id: 22, re: /(\btb\b|tuberculosis|سل\s*رئوي|السل|درن)/i },
  { id: 23, re: /(leishman|لشمانيا)/i },
  { id: 24, re: /(schisto|بلهارسيا)/i },
  { id: 25, re: /(rabies|سعار)/i },
  { id: 26, re: /(chicken\s*pox|varicella|جدري|عنقز)/i },
  { id: 27, re: /(scabies|pediculosis|lice|جرب|قمل)/i },
  { id: 28, re: /(\bhiv\b|\baids\b|ايدز|إيدز)/i },
  { id: 29, re: /(guinea\s*worm)/i },
  { id: 30, re: /(abscess|cellulitis|impetigo|tinea|fungal|pyoderma|boil|furuncle|خراج|دمل|فطريات|عدوى\s*جلدية|التهاب\s*جلد)/i },
  { id: 31, re: /(conjunctivitis|eye\s*infect|رمد|التهاب\s*(عين|ملتحمة))/i },
  { id: 32, re: /(worm|helminth|giardia|amoeb|ameb|parasit|ديدان|أميبا|اميبا|جيارديا|طفيليات)/i },
  { id: 33, re: /(\buti\b|urinary\s*tract|cystitis|pyelonephritis|التهاب\s*(مسالك|بول)|مسالك\s*بولية)/i },
  { id: 35, re: /(anemia|anaemia|فقر\s*دم|انيميا|أنيميا)/i },
  { id: 36, re: /(eczema|dermatitis|urticaria|psoriasis|allergy|rash|اكزيما|إكزيما|حساسية\s*جلد|طفح\s*جلدي|حكة)/i },
  { id: 37, re: /(cataract|eye\s*disease|ضعف\s*نظر|امراض\s*عيون)/i },
  { id: 38, re: /(dental|tooth|caries|gingivitis|اسنان|أسنان|ضرس|لثة|تسوس)/i },
  { id: 39, re: /(gastritis|\bpud\b|\bgerd\b|peptic|dyspepsia|ulcer|heartburn|قرحة|التهاب\s*معدة|حموضة|معدة|قولون)/i },
  { id: 40, re: /(renal|kidney|nephro|stone|colic|كلى|كلوي|حصوة)/i },
  { id: 41, re: /(heart|\bihd\b|\bchf\b|cardiac|قلب)/i },
  { id: 42, re: /(\bhtn\b|hypertension|ارتفاع\s*ضغط|ضغط\s*دم|ضغط)/i },
  { id: 43, re: /(\bdm\b|diabetes|سكري|سكر)/i },
  { id: 44, re: /(asthma|ربو|حساسية\s*صدر)/i },
  { id: 45, re: /(\bcopd\b|chronic\s*obstructive|انسداد\s*رئوي)/i },
  { id: 46, re: /(\bmsk\b|arthritis|back\s*pain|\blbp\b|myalgia|arthralgia|osteoarth|مفاصل|ظهر|روماتيزم|عضلات|عظام)/i },
  { id: 48, re: /(\banc\b|pregnan|hyperemesis|eclampsia|abortion|miscarriage|حمل|حامل|اجهاض|إجهاض|وحم)/i },
  { id: 49, re: /(\bgyn\b|gynec|vaginitis|\bpid\b|dysmenorrhea|menorrhagia|leukorrhea|نسائية|افرازات|إفرازات|دورة\s*شهرية)/i },
  { id: 50, re: /(wound|injury|trauma|laceration|fracture|sprain|جرح|اصابة|إصابة|كسر|رضوض|حادث)/i },
  { id: 51, re: /(burn|حرق|حروق)/i },
  { id: 52, re: /(bite|scorpion|snake|لدغة|عضة|عقرب|ثعبان)/i },
  { id: 53, re: /(mental|depression|anxiety|psychosis|epilepsy|نفسي|اكتئاب|قلق|صرع)/i },
  { id: 54, re: /(\bsam\b|\bmam\b|malnutrition|سوء\s*تغذية|هزال)/i }
];

function resolveDiagnosisIdFromText(aiDiagId, rawDiag) {
  const numId = Number(aiDiagId);
  if (Number.isInteger(numId) && numId >= 1 && numId <= 55) {
    return { diagId: numId, matched: true };
  }
  const txt = String(rawDiag || '').trim();
  if (txt) {
    const exact = DIAGNOSES.find(d => d.name.toLowerCase() === txt.toLowerCase());
    if (exact) return { diagId: exact.id, matched: true };
    for (const rule of DIAG_KEYWORD_RULES) {
      if (rule.re.test(txt)) return { diagId: rule.id, matched: true };
    }
  }
  return { diagId: 55, matched: false };
}

function normalizeScannedRow(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const rawGen = String(raw.g ?? raw.gender ?? raw['الجنس'] ?? '').toLowerCase().trim();
  let gender = 'Female';
  let genUnclear = false;
  if (/^(m|male|ذكر|ذ)/.test(rawGen)) gender = 'Male';
  else if (/^(f|female|انثى|أنثى|أ|ا)/.test(rawGen)) gender = 'Female';
  else genUnclear = true;

  const rawAge = String(raw.a ?? raw.rawAge ?? raw.age ?? raw['العمر'] ?? '').trim();
  const ageRes = parseRawAgeToEchoGroup(rawAge, raw.ageGroup, raw.elderly65);

  const rawType = String(raw.t ?? raw.caseType ?? raw.type ?? raw['نوع الحالة'] ?? 'N').toLowerCase().trim();
  const caseType = (rawType === 'f' || /(follow|fu|old|repeat|سابق|متابع|متكرر)/.test(rawType)) ? 'Follow up' : 'New';

  const rawNote = String(raw.n ?? raw.rawNote ?? raw.note ?? raw.notes ?? raw['ملاحظات'] ?? '').trim();
  const specialGroup = parseSpecialGroupFromNote(rawNote, raw.specialGroup);

  const rawDiag = String(raw.rd ?? raw.rawDiag ?? raw.diagnosis ?? raw.diagName ?? raw['التشخيص'] ?? '').trim();
  const diagRes = resolveDiagnosisIdFromText(raw.d ?? raw.diagId, rawDiag);

  const lowConf = raw.c === 0 || raw.c === false || String(raw.confidence || '').toLowerCase() === 'low' || genUnclear || !diagRes.matched;

  return {
    checked: true,
    gender,
    rawAge,
    ageGroup: ageRes.ageGroup,
    elderly65: ageRes.elderly65,
    caseType,
    rawNote,
    specialGroup,
    rawDiag,
    diagId: diagRes.diagId,
    lowConf
  };
}

function extractJsonArrayFromAiText(text) {
  let cleaned = String(text || '').trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  let parsed = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e1) {
    const startArr = cleaned.indexOf('[');
    const endArr = cleaned.lastIndexOf(']');
    if (startArr !== -1 && endArr > startArr) {
      parsed = JSON.parse(cleaned.slice(startArr, endArr + 1));
    } else {
      const startObj = cleaned.indexOf('{');
      const endObj = cleaned.lastIndexOf('}');
      if (startObj !== -1 && endObj > startObj) {
        parsed = JSON.parse(cleaned.slice(startObj, endObj + 1));
      } else {
        throw new Error('لم يتم العثور على مصفوفة JSON صالحة في النص');
      }
    }
  }

  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.cases)) return parsed.cases;
  if (parsed && Array.isArray(parsed.rows)) return parsed.rows;
  if (parsed && Array.isArray(parsed.data)) return parsed.data;
  if (parsed && Array.isArray(parsed.allCases)) return parsed.allCases;
  throw new Error('صيغة JSON لا تحتوي على قائمة حالات');
}

function loadExtractedRowsIntoReview(rawArray, elapsedSec, modelUsed) {
  const normalized = (rawArray || []).map(normalizeScannedRow).filter(Boolean);
  if (!normalized.length) {
    showToast('⚠️ لم يتم العثور على أي حالات مكتوبة في السجل');
    return;
  }
  scanReviewRows = normalized;
  renderScanReviewTable();
  const sec = document.getElementById('scanReviewSection');
  sec.classList.remove('hidden');
  setTimeout(() => { try { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {} }, 80);
  const timingInfo = elapsedSec ? ` خلال ${elapsedSec} ث` : '';
  const modelInfo = modelUsed ? ` (${modelUsed})` : '';
  showToast(`✅ تم استخراج ${normalized.length} حالة${timingInfo}${modelInfo}`);
}

function cancelGeminiRegisterScan() {
  if (activeScanAbortController) {
    try { activeScanAbortController.abort(); } catch (e) {}
  }
}

function getSavedScanTimingStats(modeKey) {
  const defaults = modeKey === 'accurate'
    ? { avgMs: 22000, avgRows: 18 }
    : { avgMs: 11000, avgRows: 18 };
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.GEMINI_SCAN_STATS) || '{}');
    const st = raw && raw[modeKey];
    if (st && st.avgMs >= 3000 && st.avgMs <= 115000) {
      return {
        avgMs: Number(st.avgMs) || defaults.avgMs,
        avgRows: Math.max(5, Number(st.avgRows) || defaults.avgRows)
      };
    }
  } catch (e) {}
  return defaults;
}

function recordScanTimingStats(modeKey, actualMs, rowCount) {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.GEMINI_SCAN_STATS) || '{}');
    const prev = getSavedScanTimingStats(modeKey);
    const clampedMs = Math.min(110000, Math.max(3000, actualMs));
    const nextAvgMs = Math.round(prev.avgMs * 0.6 + clampedMs * 0.4);
    const nextAvgRows = rowCount > 0 ? Math.round(prev.avgRows * 0.65 + rowCount * 0.35) : prev.avgRows;
    raw[modeKey] = { avgMs: nextAvgMs, avgRows: Math.max(5, nextAvgRows) };
    localStorage.setItem(KEYS.GEMINI_SCAN_STATS, JSON.stringify(raw));
  } catch (e) {}
}

function countCompletedJsonObjects(text) {
  let inStr = false;
  let esc = false;
  let depth = 0;
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0) count++;
      }
    }
  }
  return count;
}

function formatArabicEtaSeconds(sec) {
  const s = Math.max(1, Math.round(sec));
  if (s === 1) return 'ثانية واحدة';
  if (s === 2) return 'ثانيتان';
  if (s <= 10) return `${s} ثوانٍ`;
  return `${s} ثانية`;
}

function updateScanProgressUI(pct, stageText, etaText, elapsedSec, liveRows) {
  const box = document.getElementById('scanProgressBox');
  const stageEl = document.getElementById('scanStageLabel');
  const pctEl = document.getElementById('scanPctBadge');
  const fillEl = document.getElementById('scanProgressFill');
  const etaEl = document.getElementById('scanEtaText');
  const elapEl = document.getElementById('scanElapsedText');
  const rowsEl = document.getElementById('scanLiveRowsBadge');

  if (box) box.classList.remove('hidden');
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  if (stageEl && stageText !== undefined) stageEl.textContent = stageText;
  if (pctEl) pctEl.textContent = `${clamped}%`;
  if (fillEl) fillEl.style.width = `${clamped}%`;
  if (etaEl && etaText !== undefined) etaEl.textContent = etaText;
  if (elapEl && elapsedSec !== undefined) elapEl.textContent = `⏱️ المنقضي: ${elapsedSec} ث`;
  if (rowsEl) {
    if (liveRows > 0) {
      rowsEl.classList.remove('hidden');
      rowsEl.textContent = `📋 تم استخراج: ${liveRows} حالة`;
    } else {
      rowsEl.classList.add('hidden');
    }
  }
}

function extractTextPartsFromGeminiChunk(chunkObj) {
  let outText = '';
  let hasThought = false;
  const parts = (chunkObj && chunkObj.candidates && chunkObj.candidates[0] &&
    chunkObj.candidates[0].content && chunkObj.candidates[0].content.parts) || [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p || !p.text) continue;
    if (p.thought === true) {
      hasThought = true;
    } else {
      outText += p.text;
    }
  }
  return { outText, hasThought };
}

function getThinkingPresetMap() {
  return {
    minimal: { thinkingLevel: 'minimal' },
    low: { thinkingLevel: 'low' },
    budget0: { thinkingBudget: 0 },
    budget512: { thinkingBudget: 512 },
    budget1024: { thinkingBudget: 1024 },
    none: null
  };
}

function getCachedThinkingPreset(modelName, modeKey) {
  try {
    const cache = JSON.parse(localStorage.getItem(KEYS.GEMINI_THINKING_CACHE) || '{}');
    const val = cache && cache[`${modelName}__${modeKey}`];
    if (val && Object.prototype.hasOwnProperty.call(getThinkingPresetMap(), val)) return val;
  } catch (e) {}
  return '';
}

function saveCachedThinkingPreset(modelName, modeKey, presetKey) {
  try {
    const cache = JSON.parse(localStorage.getItem(KEYS.GEMINI_THINKING_CACHE) || '{}');
    cache[`${modelName}__${modeKey}`] = presetKey;
    localStorage.setItem(KEYS.GEMINI_THINKING_CACHE, JSON.stringify(cache));
  } catch (e) {}
}

function buildThinkingPresetQueue(cleanModel, isFast) {
  const modeKey = isFast ? 'fast' : 'accurate';
  const isGen3Plus = /^gemini-(?:[3-9]|flash-latest|pro-latest|helium|neon|argon|carbon|hydrogen)/i.test(cleanModel);
  const baseOrder = isFast
    ? (isGen3Plus ? ['minimal', 'low', 'budget0', 'none'] : ['budget0', 'minimal', 'low', 'none'])
    : (isGen3Plus ? ['low', 'budget1024', 'none'] : ['budget1024', 'low', 'none']);

  const cached = getCachedThinkingPreset(cleanModel, modeKey);
  const out = [];
  if (cached) out.push(cached);
  baseOrder.forEach(k => { if (!out.includes(k)) out.push(k); });
  return { modeKey, order: out };
}

async function callGeminiStreamOrFallback(apiKey, modelName, baseBody, thinkingBudget, signal, onStreamEvent) {
  const cleanModel = String(modelName || '').replace(/^models\//, '').trim();
  const canStream = typeof ReadableStream !== 'undefined' && typeof TextDecoder !== 'undefined';
  const isFast = thinkingBudget === 0;
  const presetMap = getThinkingPresetMap();
  const { modeKey, order: presetOrder } = buildThinkingPresetQueue(cleanModel, isFast);

  const makeReqBody = (thinkingCfg, includeJsonMime) => {
    const genCfg = { temperature: 0.1 };
    if (includeJsonMime) genCfg.responseMimeType = 'application/json';
    if (thinkingCfg) genCfg.thinkingConfig = thinkingCfg;
    return {
      contents: baseBody.contents,
      generationConfig: genCfg
    };
  };

  const runOnce = async (thinkingCfg, includeJsonMime, useStream) => {
    const methodPath = useStream ? 'streamGenerateContent?alt=sse&' : 'generateContent?';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:${methodPath}key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeReqBody(thinkingCfg, includeJsonMime)),
      signal
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const apiMsg = (errData && errData.error && errData.error.message) ? errData.error.message : `HTTP ${res.status}`;
      const err = new Error(apiMsg);
      err.status = res.status;
      err.model = cleanModel;
      throw err;
    }

    if (useStream && res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let fullText = '';

      const processLine = (rawLine) => {
        const line = rawLine.replace(/\r$/, '').trim();
        if (!line.startsWith('data:')) return;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr || jsonStr === '[DONE]') return;
        try {
          const obj = JSON.parse(jsonStr);
          const { outText, hasThought } = extractTextPartsFromGeminiChunk(obj);
          if (hasThought && !fullText && onStreamEvent) {
            onStreamEvent({ phase: 'thinking', rows: 0 });
          }
          if (outText) {
            fullText += outText;
            if (onStreamEvent) {
              onStreamEvent({ phase: 'streaming', rows: countCompletedJsonObjects(fullText), chars: fullText.length });
            }
          }
        } catch (e) {}
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (let i = 0; i < lines.length; i++) processLine(lines[i]);
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        buffer.split('\n').forEach(processLine);
      }
      return { aiText: fullText, model: cleanModel };
    }

    const data = await res.json().catch(() => ({}));
    const { outText } = extractTextPartsFromGeminiChunk(data);
    return { aiText: outText, model: cleanModel };
  };

  const executeWithThinkingFallback = async (useStream) => {
    let lastErr = null;
    for (let i = 0; i < presetOrder.length; i++) {
      const presetKey = presetOrder[i];
      const cfg = presetMap[presetKey];
      try {
        const res = await runOnce(cfg, true, useStream);
        saveCachedThinkingPreset(cleanModel, modeKey, presetKey);
        return res;
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        lastErr = err;
        const msg = String((err && err.message) || '');
        // إذا كان الخطأ 400 (مثل Request contains an invalid argument) نجرب الإعداد التالي تلقائياً
        const isApiKeyErr = /(api key|api_key|permission|quota|billing)/i.test(msg);
        if (err && err.status === 400 && !isApiKeyErr) {
          continue;
        }
        throw err;
      }
    }

    // محاولة أخيرة بدون responseMimeType إذا كان النموذج يرفضها مع الصور
    if (lastErr && lastErr.status === 400 && !/(api key|api_key|permission|quota|billing)/i.test(String(lastErr.message || ''))) {
      const res = await runOnce(null, false, useStream);
      saveCachedThinkingPreset(cleanModel, modeKey, 'none');
      return res;
    }
    throw lastErr;
  };

  if (canStream) {
    try {
      return await executeWithThinkingFallback(true);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      const status = err && err.status;
      if (status === 400 || status === 401 || status === 403 || status === 404 || status === 429) {
        throw err;
      }
      return await executeWithThinkingFallback(false);
    }
  }
  return await executeWithThinkingFallback(false);
}

async function runGeminiRegisterScan() {
  const apiKey = (document.getElementById('geminiApiKeyInput').value || '').trim() || getSavedGeminiApiKey();
  const selectedModel = (document.getElementById('geminiModelSelect').value || getSavedGeminiModel()).trim();
  if (!apiKey) {
    showToast('⚠️ أدخل مفتاح Gemini API أولاً، أو استخدم تبويب «استيراد سريع بدون API»');
    return;
  }
  if (!scanImageBase64) {
    showToast('⚠️ اختر أو صوّر صفحة السجل الورقي أولاً');
    return;
  }
  saveGeminiApiSettings(true);

  const isAccurate = !document.getElementById('scanSpeedMode') || document.getElementById('scanSpeedMode').value !== 'fast';
  const modeKey = isAccurate ? 'accurate' : 'fast';
  const thinkingBudget = isAccurate ? 1024 : 0;
  const imgKB = Math.max(20, Math.round((scanImageBase64.length * 3) / 4 / 1024));
  const stats = getSavedScanTimingStats(modeKey);
  const estTotalMs = Math.max(6000, stats.avgMs + Math.round(imgKB * 8));
  const expectedRows = stats.avgRows || 18;

  const btn = document.getElementById('btnRunAiScan');
  const cancelBtn = document.getElementById('btnCancelAiScan');
  const errBox = document.getElementById('scanProgressText');
  const progBox = document.getElementById('scanProgressBox');

  btn.disabled = true;
  btn.textContent = '⏳ جاري التحليل...';
  if (cancelBtn) cancelBtn.classList.remove('hidden');
  if (errBox) errBox.classList.add('hidden');
  if (progBox) progBox.classList.remove('hidden');

  const startedAt = Date.now();
  let currentModelLabel = selectedModel;
  let phase = 'uploading';
  let firstStreamAt = 0;
  let liveRows = 0;
  let maxPctReached = 3;

  const tickProgress = () => {
    const now = Date.now();
    const elapsedMs = now - startedAt;
    const elapsedSec = Math.floor(elapsedMs / 1000);
    let targetPct = maxPctReached;
    let stageText = '';
    let etaText = '';

    if (phase === 'switching') {
      targetPct = Math.max(maxPctReached, 15);
      stageText = '🔄 جاري التبديل تلقائياً إلى نموذج متاح لمفتاحك...';
      etaText = '⏳ جاري إعادة الاتصال...';
    } else if (phase === 'finalizing') {
      targetPct = 100;
      stageText = `✅ اكتمل الاستخراج عبر ${currentModelLabel}!`;
      etaText = '✅ المتبقي: 0 ث';
    } else if (phase === 'streaming') {
      const streamElapsed = Math.max(400, now - firstStreamAt);
      const rowRatio = liveRows > 0 ? Math.min(1, liveRows / Math.max(expectedRows, liveRows + 2)) : 0.08;
      targetPct = 42 + rowRatio * 52;

      let remSec = 0;
      if (liveRows >= 2) {
        const msPerRow = streamElapsed / liveRows;
        const estRemRows = Math.max(1, expectedRows - liveRows);
        const byRowsSec = (estRemRows * msPerRow) / 1000;
        const byClockSec = Math.max(1, (estTotalMs - elapsedMs) / 1000);
        remSec = Math.round(byRowsSec * 0.65 + byClockSec * 0.35);
      } else {
        remSec = Math.max(2, Math.ceil((estTotalMs - elapsedMs) / 1000));
      }

      stageText = `✨ 2/3 جاري استخراج الصفوف عبر ${currentModelLabel}...`;
      etaText = remSec <= 2 || liveRows >= expectedRows
        ? '⏳ قارب على الانتهاء (بضع ثوانٍ)...'
        : `⏳ المتبقي تقريباً: ${formatArabicEtaSeconds(remSec)}`;
    } else if (phase === 'thinking') {
      const waitFrac = 1 - Math.exp(-elapsedMs / (estTotalMs * 0.55));
      targetPct = 18 + waitFrac * 26;
      const remSec = Math.ceil((estTotalMs - elapsedMs) / 1000);
      stageText = `🧠 1/3 جاري قراءة خط اليد وتحليل الجدول (${currentModelLabel})...`;
      etaText = remSec > 2
        ? `⏳ المتبقي تقريباً: ${formatArabicEtaSeconds(remSec)}`
        : '⏳ جاري تجهيز الصفوف للاستخراج...';
    } else {
      const uploadStageMs = Math.max(1200, Math.min(4000, imgKB * 12));
      const waitFrac = 1 - Math.exp(-elapsedMs / (estTotalMs * 0.55));
      targetPct = 5 + waitFrac * 36;
      const remSec = Math.ceil((estTotalMs - elapsedMs) / 1000);
      stageText = elapsedMs < uploadStageMs
        ? `📤 1/3 جاري رفع صورة السجل (${imgKB} KB)...`
        : `🔍 1/3 جاري تحليل الجدول وقراءة الحالات (${currentModelLabel})...`;
      etaText = remSec > 2
        ? `⏳ المتبقي تقريباً: ${formatArabicEtaSeconds(remSec)}`
        : '⏳ بانتظار استجابة الخادم (بضع ثوانٍ)...';
    }

    maxPctReached = Math.max(maxPctReached, Math.min(phase === 'finalizing' ? 100 : 96, targetPct));
    updateScanProgressUI(maxPctReached, stageText, etaText, elapsedSec, liveRows);
  };

  tickProgress();
  clearInterval(activeScanTimerInterval);
  activeScanTimerInterval = setInterval(tickProgress, 400);

  activeScanAbortController = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  let timedOut = false;
  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    if (activeScanAbortController) activeScanAbortController.abort();
  }, 120000);

  const baseBody = {
    contents: [{
      parts: [
        { text: buildRegisterExtractionPrompt(true) },
        { inlineData: { mimeType: scanImageMime, data: scanImageBase64 } }
      ]
    }]
  };

  try {
    const tried = new Set();
    const queue = [selectedModel, 'gemini-4-helium', 'gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
    let fetchedLiveList = false;
    let selectedModelUnavailable = false;
    let successResult = null;
    let lastError = null;

    while (queue.length > 0) {
      const candidate = String(queue.shift() || '').replace(/^models\//, '').trim();
      if (!candidate || tried.has(candidate)) continue;
      tried.add(candidate);

      currentModelLabel = candidate;
      phase = 'uploading';
      firstStreamAt = 0;
      liveRows = 0;
      tickProgress();

      try {
        successResult = await callGeminiStreamOrFallback(
          apiKey,
          candidate,
          baseBody,
          thinkingBudget,
          activeScanAbortController ? activeScanAbortController.signal : undefined,
          (ev) => {
            if (ev.phase === 'thinking' && phase !== 'streaming') {
              phase = 'thinking';
            } else if (ev.phase === 'streaming') {
              if (!firstStreamAt) firstStreamAt = Date.now();
              phase = 'streaming';
              if (ev.rows > liveRows) liveRows = ev.rows;
            }
            tickProgress();
          }
        );
        break;
      } catch (err) {
        if (err && err.name === 'AbortError') {
          throw new Error(timedOut ? 'انتهت مهلة الاتصال (120 ثانية) — جرّب «وضع السرعة الفائقة» أو تحقق من سرعة الإنترنت' : 'تم إلغاء عملية الاستخراج');
        }
        lastError = err;
        const msg = String(err.message || '');
        const isModelUnavailable = err.status === 404 ||
          /(no longer available|not found|not supported|deprecated|please update your code to use models\/)/i.test(msg);
        const isQuotaOrBusy = err.status === 429 || err.status === 503 ||
          /(quota|rate limit|resource_exhausted|overloaded|temporarily unavailable|too many requests)/i.test(msg);

        if (!isModelUnavailable && !isQuotaOrBusy) {
          throw err;
        }
        if (candidate === selectedModel && isModelUnavailable) {
          selectedModelUnavailable = true;
        }

        phase = 'switching';
        tickProgress();

        const recMatch = msg.match(/use\s+models\/([a-zA-Z0-9._-]+)/i);
        if (recMatch && recMatch[1] && !tried.has(recMatch[1])) {
          queue.unshift(recMatch[1]);
        }

        if (queue.length === 0 && !fetchedLiveList) {
          fetchedLiveList = true;
          const liveModels = await fetchAvailableGeminiModels(false);
          liveModels.slice(0, 4).forEach(m => { if (!tried.has(m)) queue.push(m); });
        }
      }
    }

    if (!successResult) {
      throw lastError || new Error('تعذر إيجاد نموذج Gemini متاح لهذا المفتاح');
    }

    // تحديث النموذج المحفوظ فقط إذا كان النموذج الأصلي غير متاح نهائياً (وليس عند انتهاء الحصة المؤقت 429)
    if (successResult.model && successResult.model !== selectedModel && selectedModelUnavailable) {
      try { localStorage.setItem(KEYS.GEMINI_MODEL, successResult.model); } catch (e) {}
      let cached = [];
      try { cached = JSON.parse(localStorage.getItem(KEYS.GEMINI_MODELS_CACHE) || '[]'); } catch (e) {}
      populateGeminiModelSelect(cached, successResult.model);
    }

    const aiText = String(successResult.aiText || '');
    if (!aiText.trim()) throw new Error('لم يُرجع النموذج أي نص — تأكد من وضوح الصورة وحاول مجدداً');

    const rows = extractJsonArrayFromAiText(aiText);
    const totalMs = Date.now() - startedAt;
    const elapsedSec = Math.max(1, Math.round(totalMs / 1000));
    recordScanTimingStats(modeKey, totalMs, rows.length);

    phase = 'finalizing';
    liveRows = rows.length;
    updateScanProgressUI(100, `✅ 3/3 اكتمل التحليل! تم استخراج ${rows.length} حالة (${successResult.model})`, '✅ المتبقي: 0 ث', elapsedSec, rows.length);

    loadExtractedRowsIntoReview(rows, elapsedSec, successResult.model);
  } catch (err) {
    if (progBox) progBox.classList.add('hidden');
    if (errBox) {
      errBox.classList.remove('hidden');
      errBox.textContent = '⚠️ ' + (err.message || err);
    }
    showToast('⚠️ ' + (err.message || err));
  } finally {
    clearTimeout(timeoutHandle);
    clearInterval(activeScanTimerInterval);
    activeScanTimerInterval = null;
    activeScanAbortController = null;
    btn.disabled = false;
    btn.textContent = '✨ استخراج جميع الحالات من الصورة الآن';
    if (cancelBtn) cancelBtn.classList.add('hidden');
  }
}

function parsePastedRegisterResult() {
  const txt = (document.getElementById('scanPasteJsonArea').value || '').trim();
  if (!txt) return showToast('⚠️ الصق نتيجة JSON من Gemini أولاً');
  try {
    const rows = extractJsonArrayFromAiText(txt);
    loadExtractedRowsIntoReview(rows);
  } catch (err) {
    showToast('⚠️ تعذر قراءة النتيجة: ' + (err.message || 'تأكد من نسخ مصفوفة JSON كاملة'));
  }
}

function renderScanReviewTable() {
  const tbody = document.getElementById('scanReviewTbody');
  const countEl = document.getElementById('scanReviewCount');
  const warnBadge = document.getElementById('scanWarnCountBadge');
  const commitBtn = document.getElementById('btnCommitScannedCases');
  if (!tbody) return;

  const diagOptionsHtml = DIAGNOSES.map(d => `<option value="${d.id}">#${d.id} ${escapeHtmlAttr(d.name)}</option>`).join('');
  let warnCount = 0;
  let checkedCount = 0;

  tbody.innerHTML = scanReviewRows.map((row, idx) => {
    const eligible = isDiagnosisCellAllowed(row.diagId, row.ageGroup, row.gender);
    const hasWarn = !eligible || row.lowConf;
    if (hasWarn) warnCount++;
    if (row.checked) checkedCount++;

    const ageOpts = AGE_GROUPS.map(ag => `<option value="${ag}" ${row.ageGroup === ag ? 'selected' : ''}>${ag}</option>`).join('');
    const spOpts = ['Host', 'IDPs', 'Migrants', 'Disability'].map(sp => `<option value="${sp}" ${row.specialGroup === sp ? 'selected' : ''}>${sp}</option>`).join('');
    const diagOptsSelected = diagOptionsHtml.replace(`value="${row.diagId}"`, `value="${row.diagId}" selected`);

    return `<tr class="${hasWarn ? 'scan-row-warn' : ''}">
      <td><input type="checkbox" ${row.checked ? 'checked' : ''} onchange="updateScanRowField(${idx}, 'checked', this.checked)"></td>
      <td><strong>${idx + 1}</strong></td>
      <td>
        <select onchange="updateScanRowField(${idx}, 'gender', this.value)">
          <option value="Female" ${row.gender === 'Female' ? 'selected' : ''}>👩 Female</option>
          <option value="Male" ${row.gender === 'Male' ? 'selected' : ''}>👨 Male</option>
        </select>
      </td>
      <td>
        ${row.rawAge ? `<span class="scan-raw-hint" title="${escapeHtmlAttr(row.rawAge)}">📝 ${escapeHtmlAttr(row.rawAge)}</span>` : ''}
        <select dir="ltr" onchange="updateScanRowField(${idx}, 'ageGroup', this.value)">${ageOpts}</select>
      </td>
      <td>
        <input type="checkbox" ${row.elderly65 ? 'checked' : ''} ${row.ageGroup !== '>= 50 years' ? 'disabled' : ''} onchange="updateScanRowField(${idx}, 'elderly65', this.checked)" title="أكبر من 65 سنة">
      </td>
      <td>
        <select onchange="updateScanRowField(${idx}, 'caseType', this.value)">
          <option value="New" ${row.caseType === 'New' ? 'selected' : ''}>🆕 New</option>
          <option value="Follow up" ${row.caseType === 'Follow up' ? 'selected' : ''}>🔄 Follow up</option>
        </select>
      </td>
      <td>
        ${row.rawNote ? `<span class="scan-raw-hint" title="${escapeHtmlAttr(row.rawNote)}">📝 ${escapeHtmlAttr(row.rawNote)}</span>` : `<span class="scan-raw-hint">(فارغ ← Host)</span>`}
        <select onchange="updateScanRowField(${idx}, 'specialGroup', this.value)">${spOpts}</select>
      </td>
      <td>
        ${row.rawDiag ? `<span class="scan-raw-hint" title="${escapeHtmlAttr(row.rawDiag)}">📝 ${escapeHtmlAttr(row.rawDiag)}</span>` : ''}
        <select dir="ltr" onchange="updateScanRowField(${idx}, 'diagId', Number(this.value))">${diagOptsSelected}</select>
        ${!eligible ? '<div class="scan-warn-tag">⚠️ غير متوافق مع العمر/الجنس في ECHO</div>' : (row.lowConf ? '<div class="scan-warn-tag" style="background:#d97706;">🔎 راجع القراءة</div>' : '')}
      </td>
      <td><button class="btn-action btn-pdf" style="padding:3px 7px;" onclick="deleteScanReviewRow(${idx})">🗑️</button></td>
    </tr>`;
  }).join('');

  if (countEl) countEl.textContent = scanReviewRows.length;
  if (warnBadge) {
    warnBadge.classList.toggle('hidden', warnCount === 0);
    warnBadge.textContent = `⚠️ صفوف تحتاج مراجعة: ${warnCount}`;
  }
  if (commitBtn) {
    commitBtn.textContent = `✅ اعتماد وإضافة (${checkedCount}) حالة إلى سجل اليوم`;
  }
}

function updateScanRowField(idx, field, val) {
  const row = scanReviewRows[idx];
  if (!row) return;
  row[field] = val;
  if (field === 'ageGroup' && val !== '>= 50 years') row.elderly65 = false;
  if (field === 'diagId' || field === 'gender' || field === 'ageGroup') row.lowConf = false;
  renderScanReviewTable();
}

function toggleAllScanRows(checked) {
  scanReviewRows.forEach(r => { r.checked = Boolean(checked); });
  renderScanReviewTable();
}

function addEmptyScanReviewRow() {
  scanReviewRows.push({
    checked: true,
    gender: 'Female',
    rawAge: '',
    ageGroup: '19-49 years',
    elderly65: false,
    caseType: 'New',
    rawNote: '',
    specialGroup: 'Host',
    rawDiag: '',
    diagId: 1,
    lowConf: false
  });
  document.getElementById('scanReviewSection').classList.remove('hidden');
  renderScanReviewTable();
}

function deleteScanReviewRow(idx) {
  scanReviewRows.splice(idx, 1);
  if (!scanReviewRows.length) {
    document.getElementById('scanReviewSection').classList.add('hidden');
  }
  renderScanReviewTable();
}

function clearScanReviewRows() {
  scanReviewRows = [];
  document.getElementById('scanReviewSection').classList.add('hidden');
  renderScanReviewTable();
}

function commitScannedCasesToLog() {
  const selected = scanReviewRows.filter(r => r.checked);
  if (!selected.length) return showToast('⚠️ لم يتم تحديد أي حالة للإضافة');

  for (let i = 0; i < selected.length; i++) {
    const r = selected[i];
    if (!isDiagnosisCellAllowed(r.diagId, r.ageGroup, r.gender)) {
      const dObj = DIAGNOSES.find(x => x.id === r.diagId);
      showToast(`⚠️ عدّل الصف غير المتوافق أولاً: #${r.diagId} (${dObj ? dObj.name : ''}) مع ${r.gender} / ${r.ageGroup}`);
      return;
    }
  }

  const targetDate = (document.getElementById('scanTargetDate') && document.getElementById('scanTargetDate').value)
    || document.getElementById('workDate').value
    || new Date().toISOString().split('T')[0];

  captureUndoSnapshot(`اعتماد ${selected.length} حالة من صورة السجل (${targetDate})`);

  const nowTime = new Date().toTimeString().slice(0, 5);
  const myDev = getOrCreateDeviceId();
  const myName = getCurrentMemberName();
  const nowTs = Date.now();
  const edewsTriggered = [];

  selected.forEach((r, idx) => {
    const diagObj = DIAGNOSES.find(d => d.id === Number(r.diagId)) || DIAGNOSES[DIAGNOSES.length - 1];
    const rec = {
      uid: `${myDev}_scan_${nowTs}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      serial: 0,
      date: targetDate,
      time: nowTime,
      deviceId: myDev,
      enteredBy: myName,
      updatedAt: nowTs,
      gender: r.gender === 'Male' ? 'Male' : 'Female',
      ageGroup: r.ageGroup,
      caseType: r.caseType === 'Follow up' ? 'Follow up' : 'New',
      benType: r.caseType === 'Follow up' ? 'Follow up' : 'New',
      specialGroup: ['Host', 'IDPs', 'Migrants', 'Disability'].includes(r.specialGroup) ? r.specialGroup : 'Host',
      diagId: diagObj.id,
      diagName: diagObj.name,
      elderly65: Boolean(r.elderly65) && r.ageGroup === '>= 50 years',
      vitA: false,
      referral: null,
      restrictedDrugs: []
    };
    allCases.push(rec);
    if (rec.caseType === 'New' && EDEWS_DAILY_IDS.includes(rec.diagId)) {
      edewsTriggered.push(`#${rec.diagId} ${rec.diagName}`);
    }
  });

  recalculateDailySerials();
  saveAllState();

  if (document.getElementById('workDate').value !== targetDate) {
    document.getElementById('workDate').value = targetDate;
    onDateChange();
  } else {
    refreshAllViews();
  }
  renderQuickPicks();

  clearScanReviewRows();
  clearScanPreview();
  const pasteBox = document.getElementById('scanPasteJsonArea');
  if (pasteBox) pasteBox.value = '';
  closeModal('scanRegisterModal');

  showToast(`✅ تمت إضافة ${selected.length} حالة من السجل الورقي بنجاح ليوم ${targetDate}`);
  if (edewsTriggered.length > 0) {
    alert(`🚨 تنبيه ترصد وبائي فوري (eDEWS Daily Warning):\n\nتضمن السجل المستخرج ${edewsTriggered.length} حالة جديدة ذات تبليغ فوري:\n- ${edewsTriggered.join('\n- ')}\n\nيرجى استكمال إجراءات التبليغ الفوري حسب بروتوكول eDEWS.`);
  }
}

window.addEventListener('DOMContentLoaded', initApp);
