(() => {
  "use strict";

  /* =========================================================
   * 1. REFERENCE TABLES & MOD-36 GSTIN VALIDATION ENGINE
   * ========================================================= */
  const GST_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
  const CACHE_STORAGE_KEY = "gst_bulk_checker_cache_v2";
  const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

  const STATE_CODES = {
    "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab",
    "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
    "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh",
    "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh",
    "13": "Nagaland", "14": "Manipur", "15": "Mizoram",
    "16": "Tripura", "17": "Meghalaya", "18": "Assam",
    "19": "West Bengal", "20": "Jharkhand", "21": "Odisha",
    "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
    "25": "Daman & Diu", "26": "Dadra & Nagar Haveli", "27": "Maharashtra",
    "28": "Andhra Pradesh (Old)", "29": "Karnataka", "30": "Goa",
    "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu",
    "34": "Puducherry", "35": "Andaman & Nicobar", "36": "Telangana",
    "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
    "99": "Centre Jurisdiction"
  };

  const ENTITY_TYPES = {
    C: "Company", P: "Proprietorship / Individual", F: "Partnership / LLP",
    H: "HUF", T: "Trust", A: "AOP", B: "BOI", G: "Government", L: "Local Authority"
  };

  const MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];

  const MONTH_LOOKUP = {
    jan: 1, january: 1, "01": 1, "1": 1,
    feb: 2, february: 2, "02": 2, "2": 2,
    mar: 3, march: 3, "03": 3, "3": 3,
    apr: 4, april: 4, "04": 4, "4": 4,
    may: 5, "05": 5, "5": 5,
    jun: 6, june: 6, "06": 6, "6": 6,
    jul: 7, july: 7, "07": 7, "7": 7,
    aug: 8, august: 8, "08": 8, "8": 8,
    sep: 9, sept: 9, september: 9, "09": 9, "9": 9,
    oct: 10, october: 10, "10": 10,
    nov: 11, november: 11, "11": 11,
    dec: 12, december: 12, "12": 12,
    q1: 6, "apr-jun": 6,
    q2: 9, "jul-sep": 9,
    q3: 12, "oct-dec": 12,
    q4: 3, "jan-mar": 3
  };

  function computeMod36CheckDigit(gstin14) {
    let sum = 0;
    for (let i = 0; i < 14; i++) {
      const codePoint = GST_CHARSET.indexOf(gstin14[i]);
      if (codePoint === -1) return null;
      const factor = i % 2 === 0 ? 1 : 2;
      const product = codePoint * factor;
      sum += Math.floor(product / 36) + (product % 36);
    }
    const checkCodePoint = (36 - (sum % 36)) % 36;
    return GST_CHARSET[checkCodePoint];
  }

  function validateGstin(raw) {
    const gstin = String(raw || "").trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
    if (!gstin) return { gstin: "", valid: false, reason: "Empty value" };
    if (gstin.length !== 15) return { gstin, valid: false, reason: `Invalid length (${gstin.length}/15)` };
    if (!GSTIN_REGEX.test(gstin)) return { gstin, valid: false, reason: "Invalid GSTIN format" };

    const stateCode = gstin.slice(0, 2);
    if (!STATE_CODES[stateCode]) return { gstin, valid: false, reason: `Unknown state code (${stateCode})` };

    const expectedCheck = computeMod36CheckDigit(gstin.slice(0, 14));
    if (gstin[14] !== expectedCheck) {
      return { gstin, valid: false, reason: `Checksum mismatch (expected ${expectedCheck})` };
    }

    return {
      gstin,
      valid: true,
      stateCode,
      stateName: STATE_CODES[stateCode],
      pan: gstin.slice(2, 12),
      entityType: ENTITY_TYPES[gstin[5]] || "Other"
    };
  }

  /* =========================================================
   * 2. APPLICATION STATE & DOM REFERENCES
   * ========================================================= */
  const state = {
    rawTokens: [],
    validQueue: [],
    duplicates: [],
    invalids: [],
    results: [],
    activeFilter: "all",
    searchQuery: "",
    isRunning: false,
    isPaused: false,
    stopRequested: false
  };

  const els = {
    fySelect: document.getElementById("fySelect"),
    modeSelect: document.getElementById("modeSelect"),
    modeBanner: document.getElementById("modeBanner"),
    modeBannerText: document.getElementById("modeBannerText"),
    testHealthBtn: document.getElementById("testHealthBtn"),
    proxySettings: document.getElementById("proxySettings"),
    proxyUrl: document.getElementById("proxyUrl"),
    proxyToken: document.getElementById("proxyToken"),
    rpmInput: document.getElementById("rpmInput"),
    healthBadge: document.getElementById("healthBadge"),
    healthMessage: document.getElementById("healthMessage"),
    loadSampleBtn: document.getElementById("loadSampleBtn"),
    clearInputBtn: document.getElementById("clearInputBtn"),
    dropZone: document.getElementById("dropZone"),
    fileInput: document.getElementById("fileInput"),
    browseBtn: document.getElementById("browseBtn"),
    fileStatus: document.getElementById("fileStatus"),
    gstinInput: document.getElementById("gstinInput"),
    preTotal: document.getElementById("preTotal"),
    preValid: document.getElementById("preValid"),
    preDupes: document.getElementById("preDupes"),
    preInvalid: document.getElementById("preInvalid"),
    useCacheCheckbox: document.getElementById("useCacheCheckbox"),
    clearCacheBtn: document.getElementById("clearCacheBtn"),
    runBtn: document.getElementById("runBtn"),
    pauseBtn: document.getElementById("pauseBtn"),
    stopBtn: document.getElementById("stopBtn"),
    progressWrapper: document.getElementById("progressWrapper"),
    progressText: document.getElementById("progressText"),
    progressPercent: document.getElementById("progressPercent"),
    progressFill: document.getElementById("progressFill"),
    kpiProcessed: document.getElementById("kpiProcessed"),
    kpiCompliant: document.getElementById("kpiCompliant"),
    kpiOverdue: document.getElementById("kpiOverdue"),
    kpiCancelled: document.getElementById("kpiCancelled"),
    kpiErrors: document.getElementById("kpiErrors"),
    kpiCached: document.getElementById("kpiCached"),
    filterPills: document.getElementById("filterPills"),
    searchInput: document.getElementById("searchInput"),
    retryFailedBtn: document.getElementById("retryFailedBtn"),
    exportCsvBtn: document.getElementById("exportCsvBtn"),
    exportXlsxBtn: document.getElementById("exportXlsxBtn"),
    resultsBody: document.getElementById("resultsBody"),
    drawerBackdrop: document.getElementById("drawerBackdrop"),
    inspectDrawer: document.getElementById("inspectDrawer"),
    drawerTitle: document.getElementById("drawerTitle"),
    drawerSubtitle: document.getElementById("drawerSubtitle"),
    drawerContent: document.getElementById("drawerContent"),
    closeDrawerBtn: document.getElementById("closeDrawerBtn")
  };

  /* =========================================================
   * 3. MODE-ISOLATED LOCAL CACHE (24h TTL)
   * ========================================================= */
  function readCache() {
    try {
      return JSON.parse(localStorage.getItem(CACHE_STORAGE_KEY) || "{}");
    } catch {
      return {};
    }
  }

  function makeCacheKey(mode, gstin, fy) {
    return `${mode}__${gstin}__${fy}`;
  }

  function getCachedRecord(mode, gstin, fy) {
    if (!els.useCacheCheckbox.checked) return null;
    const store = readCache();
    const entry = store[makeCacheKey(mode, gstin, fy)];
    if (!entry) return null;
    if (Date.now() - entry.savedAt > CACHE_TTL_MS) return null;
    return entry.data;
  }

  function saveCachedRecord(mode, gstin, fy, data) {
    try {
      const store = readCache();
      store[makeCacheKey(mode, gstin, fy)] = { savedAt: Date.now(), data };
      localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(store));
    } catch {
      // Ignore storage quota errors
    }
  }

  /* =========================================================
   * 4. BACKEND CONNECTION HEALTH CHECK
   * ========================================================= */
  function getHealthUrl() {
    const raw = els.proxyUrl.value.trim();
    try {
      const u = new URL(raw);
      return `${u.origin}/api/health`;
    } catch {
      return "http://localhost:4000/api/health";
    }
  }

  async function checkBackendHealth() {
    els.healthBadge.className = "badge badge-neutral";
    els.healthBadge.textContent = "Checking...";
    els.healthMessage.classList.add("hidden");

    try {
      const res = await fetch(getHealthUrl(), { method: "GET" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = await res.json();

      if (info.apiKeyConfigured) {
        els.healthBadge.className = "badge badge-green";
        els.healthBadge.textContent = `Connected (${info.provider})`;
        els.healthMessage.className = "health-msg ok";
        els.healthMessage.textContent = `Backend is running on ${getHealthUrl()} with provider "${info.provider}" and API key configured. Ready for live GSTN checks.`;
      } else {
        els.healthBadge.className = "badge badge-amber";
        els.healthBadge.textContent = "Server Up — Missing API Key";
        els.healthMessage.className = "health-msg err";
        els.healthMessage.textContent = `Backend server is running, but API key is missing in .env (Provider: ${info.provider}). Add your key to .env and restart "npm start".`;
      }
      els.healthMessage.classList.remove("hidden");
    } catch {
      els.healthBadge.className = "badge badge-red";
      els.healthBadge.textContent = "Server Offline";
      els.healthMessage.className = "health-msg err";
      els.healthMessage.textContent = `Cannot reach ${getHealthUrl()}. Open terminal inside gst-bulk-checker-v2 folder, run "npm install" and "npm start", then open http://localhost:4000.`;
      els.healthMessage.classList.remove("hidden");
    }
  }

  /* =========================================================
   * 5. PORTAL-ACCURATE PERIOD & COMPLIANCE ENGINE
   * ========================================================= */
  function parseFyStartYear(fy) {
    const m = String(fy || "").match(/(\d{4})/);
    return m ? Number(m[1]) : new Date().getFullYear();
  }

  /**
   * Parses BOTH Government Portal text periods ("October" + FY "2026-2027")
   * AND numeric MMYYYY periods ("102026") into a sortable YYYYMM integer + display label.
   */
  function parseReturnPeriod(ret, fallbackFy) {
    const rawPeriod = String(ret.taxp || ret.ret_prd || "").trim();
    const rowFy = String(ret.fy || fallbackFy || "").trim();
    const fyStart = parseFyStartYear(rowFy);

    // Format A: 6-digit MMYYYY (e.g., 102026 or 012027)
    if (/^\d{6}$/.test(rawPeriod)) {
      const mm = Number(rawPeriod.slice(0, 2));
      const yyyy = Number(rawPeriod.slice(2, 6));
      if (mm >= 1 && mm <= 12) {
        return {
          sortVal: yyyy * 100 + mm,
          label: `${MONTH_NAMES[mm - 1]} ${yyyy}`,
          monthName: MONTH_NAMES[mm - 1],
          year: yyyy,
          month: mm
        };
      }
    }

    // Format B: Month name or Quarter label from GST Portal ("October", "Oct", "Q2", etc.)
    const key = rawPeriod.toLowerCase().replace(/[^a-z0-9-]/g, "");
    const mm = MONTH_LOOKUP[key];
    if (mm) {
      // Indian Financial Year: April(4)..December(12) = fyStart; Jan(1)..March(3) = fyStart + 1
      const yyyy = mm >= 4 ? fyStart : fyStart + 1;
      const isQuarter = key.startsWith("q") || key.includes("-");
      return {
        sortVal: yyyy * 100 + mm,
        label: isQuarter ? `${rawPeriod} (${rowFy})` : `${MONTH_NAMES[mm - 1]} ${yyyy}`,
        monthName: MONTH_NAMES[mm - 1],
        year: yyyy,
        month: mm
      };
    }

    // Format C: "Oct 2026" / "October 2026"
    const textMatch = rawPeriod.match(/^([A-Za-z]+)\s+(\d{4})$/);
    if (textMatch) {
      const mNum = MONTH_LOOKUP[textMatch[1].toLowerCase()];
      const yyyy = Number(textMatch[2]);
      if (mNum) {
        return {
          sortVal: yyyy * 100 + mNum,
          label: `${MONTH_NAMES[mNum - 1]} ${yyyy}`,
          monthName: MONTH_NAMES[mNum - 1],
          year: yyyy,
          month: mNum
        };
      }
    }

    return { sortVal: 0, label: rawPeriod || "—", monthName: rawPeriod || "—", year: 0, month: 0 };
  }

  function normalizeReturnType(rawType) {
    return String(rawType || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  function isFiledRow(ret) {
    const s = String(ret.status || "Filed").trim().toLowerCase();
    return s === "" || s.includes("filed") || s === "submitted";
  }

  function latestReturnByTypes(returns, allowedTypes, fallbackFy) {
    const matches = (returns || [])
      .filter((r) => isFiledRow(r) && allowedTypes.includes(normalizeReturnType(r.rtntype)))
      .map((r) => ({ ...r, _parsed: parseReturnPeriod(r, fallbackFy) }))
      .sort((a, b) => b._parsed.sortVal - a._parsed.sortVal);
    return matches[0] || null;
  }

  /**
   * Computes expected latest filed YYYYMM dynamically based on today's date & selected FY.
   * Example: On 21 Dec 2026, GSTR-3B for Nov 2026 was due 20 Dec 2026 (so Oct/Nov 2026 expected).
   */
  function getExpectedThreshold(fy, isQuarterly) {
    const fyStart = parseFyStartYear(fy);
    const fyEndSort = (fyStart + 1) * 100 + 3; // March of next year

    const now = new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth() + 1;
    const curDay = now.getDate();

    // Determine current active Indian FY start year
    const activeFyStart = curMonth >= 4 ? curYear : curYear - 1;

    // Past Financial Year -> full year up to March must be filed
    if (fyStart < activeFyStart) {
      return fyEndSort;
    }

    // Current Financial Year -> calculate latest period whose due date has passed
    // Give 1 month grace window so taxpayers aren't falsely flagged before 20th of next month
    let dueYear = curYear;
    let dueMonth = curDay >= 21 ? curMonth - 1 : curMonth - 2;
    while (dueMonth <= 0) {
      dueMonth += 12;
      dueYear -= 1;
    }

    if (isQuarterly) {
      // Latest completed quarter end (Mar=3, Jun=6, Sep=9, Dec=12) on or before dueMonth
      const qMonth = Math.floor(dueMonth / 3) * 3;
      if (qMonth === 0) return (dueYear - 1) * 100 + 12;
      return dueYear * 100 + qMonth;
    }

    return dueYear * 100 + dueMonth;
  }

  function parseIndianDate(ddmmyyyy) {
    const m = String(ddmmyyyy || "").match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (!m) return null;
    const dt = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  function evaluateCompliance(profile, fy) {
    const regStatus = String(profile.regStatus || "Unknown").trim();
    const taxpayerType = String(profile.taxpayerType || "Regular").trim();
    const filingFreq = String(profile.filingFreq || "Monthly").trim();
    const returns = Array.isArray(profile.returns) ? profile.returns : [];

    const latestGstr1 = latestReturnByTypes(returns, ["GSTR1", "GSTR1IFF", "IFF"], fy);
    const latestGstr3b = latestReturnByTypes(returns, ["GSTR3B", "CMP08", "GSTR4"], fy);

    if (regStatus.toLowerCase().includes("cancel") || regStatus.toLowerCase().includes("suspend")) {
      return {
        category: "cancelled",
        label: "Cancelled (ITC Risk)",
        badgeClass: "badge-red",
        latestGstr1,
        latestGstr3b
      };
    }

    // Newly registered within last 45 days with no returns yet
    const regDt = parseIndianDate(profile.regDate);
    if (returns.length === 0 && regDt) {
      const daysSinceReg = (Date.now() - regDt.getTime()) / (1000 * 60 * 60 * 24);
      if (daysSinceReg >= 0 && daysSinceReg <= 45) {
        return {
          category: "new",
          label: "New Registration",
          badgeClass: "badge-blue",
          latestGstr1,
          latestGstr3b
        };
      }
    }

    const isComp = taxpayerType.toLowerCase().includes("comp");
    const isQrmp = filingFreq.toLowerCase().includes("quarter") || filingFreq.toLowerCase().includes("qrmp");

    if (isComp) {
      const expected = getExpectedThreshold(fy, true);
      const isOk = latestGstr3b && latestGstr3b._parsed.sortVal >= expected;
      return {
        category: isOk ? "compliant" : "overdue",
        label: isOk ? "Compliant (Comp.)" : "Overdue (Comp.)",
        badgeClass: isOk ? "badge-green" : "badge-amber",
        latestGstr1,
        latestGstr3b
      };
    }

    if (isQrmp) {
      const expected = getExpectedThreshold(fy, true);
      const isOk = latestGstr3b && latestGstr3b._parsed.sortVal >= expected;
      return {
        category: isOk ? "compliant" : "overdue",
        label: isOk ? "Compliant (QRMP)" : "Overdue (QRMP)",
        badgeClass: isOk ? "badge-green" : "badge-amber",
        latestGstr1,
        latestGstr3b
      };
    }

    // Regular Monthly taxpayer
    const expectedMonthly = getExpectedThreshold(fy, false);
    const g1Ok = latestGstr1 && latestGstr1._parsed.sortVal >= expectedMonthly;
    const g3Ok = latestGstr3b && latestGstr3b._parsed.sortVal >= expectedMonthly;

    if (g1Ok && g3Ok) {
      return {
        category: "compliant",
        label: "Compliant",
        badgeClass: "badge-green",
        latestGstr1,
        latestGstr3b
      };
    }

    return {
      category: "overdue",
      label: "Overdue / Defaulter",
      badgeClass: "badge-amber",
      latestGstr1,
      latestGstr3b
    };
  }

  /* =========================================================
   * 6. SANDBOX DEMO DATA (Strictly Offline Test Mode)
   * ========================================================= */
  function buildSampleBatch() {
    return [
      "33CJJPT6602B1ZF", // Portal-matched format example (October 2026-2027)
      "33AAACC1206D1Z" + computeMod36CheckDigit("33AAACC1206D1Z"),
      "29AABCM4512K1Z" + computeMod36CheckDigit("29AABCM4512K1Z"),
      "07AADCP7821M1Z" + computeMod36CheckDigit("07AADCP7821M1Z"),
      "36AABCV8841H1Z" + computeMod36CheckDigit("36AABCV8841H1Z"),
      "33CJJPT6602B1ZF", // Duplicate test
      "33CJJPT6602B1ZA"  // Bad checksum test
    ];
  }

  function getDemoApiResponse(gstin, fy) {
    const fyStart = parseFyStartYear(fy);
    const fyFull = `${fyStart}-${fyStart + 1}`;

    if (gstin === "33CJJPT6602B1ZF") {
      return {
        legalName: "SAMPLE PORTAL RECORD (SANDBOX MODE)",
        tradeName: "Sample Portal Record (Switch to Live Mode for real data)",
        regStatus: "Active",
        regDate: "Verify in Live Mode",
        lastUpdated: "—",
        taxpayerType: "Regular",
        filingFreq: "Monthly",
        returns: [
          { fy: fyFull, rtntype: "GSTR3B", taxp: "October", dof: `20/11/${fyStart}`, status: "Filed", arn: "SANDBOX-DEMO" },
          { fy: fyFull, rtntype: "GSTR1", taxp: "October", dof: `20/11/${fyStart}`, status: "Filed", arn: "SANDBOX-DEMO" }
        ],
        rawProviderData: { note: "Offline Sandbox Mode — connect server.js + API key for real GSTN data" }
      };
    }

    if (gstin.startsWith("36AABCV8841H1Z")) {
      return {
        legalName: "SAMPLE CANCELLED VENDOR PVT LTD",
        tradeName: "Sample Cancelled Vendor",
        regStatus: "Cancelled",
        regDate: "18/01/2018",
        cancelDate: `15/09/${fyStart}`,
        taxpayerType: "Regular",
        filingFreq: "Monthly",
        returns: [
          { fy: fyFull, rtntype: "GSTR3B", taxp: "August", dof: `18/09/${fyStart}`, status: "Filed", arn: "SANDBOX-DEMO" }
        ]
      };
    }

    if (gstin.startsWith("07AADCP7821M1Z")) {
      return {
        legalName: "SAMPLE COMPOSITION DEALER",
        tradeName: "Sample Composition Trader",
        regStatus: "Active",
        regDate: "11/02/2021",
        taxpayerType: "Composition",
        filingFreq: "Quarterly",
        returns: [
          { fy: fyFull, rtntype: "CMP08", taxp: "Q2", dof: `17/10/${fyStart}`, status: "Filed", arn: "SANDBOX-DEMO" }
        ]
      };
    }

    if (gstin.startsWith("29AABCM4512K1Z")) {
      return {
        legalName: "SAMPLE QRMP QUARTERLY VENDOR",
        tradeName: "Sample QRMP Vendor",
        regStatus: "Active",
        regDate: "22/04/2020",
        taxpayerType: "Regular",
        filingFreq: "Quarterly (QRMP)",
        returns: [
          { fy: fyFull, rtntype: "GSTR1", taxp: "September", dof: `12/10/${fyStart}`, status: "Filed", arn: "SANDBOX-DEMO" },
          { fy: fyFull, rtntype: "GSTR3B", taxp: "September", dof: `21/10/${fyStart}`, status: "Filed", arn: "SANDBOX-DEMO" }
        ]
      };
    }

    return {
      legalName: `SANDBOX DEMO VENDOR (${gstin})`,
      tradeName: "Demo Mode — Not Real GSTN Data",
      regStatus: "Active",
      regDate: "Demo Mode",
      taxpayerType: "Regular",
      filingFreq: "Monthly",
      returns: [
        { fy: fyFull, rtntype: "GSTR1", taxp: "November", dof: `10/12/${fyStart}`, status: "Filed", arn: "SANDBOX-DEMO" },
        { fy: fyFull, rtntype: "GSTR3B", taxp: "November", dof: `19/12/${fyStart}`, status: "Filed", arn: "SANDBOX-DEMO" }
      ]
    };
  }

  /* =========================================================
   * 7. LIVE PROXY FETCH WITH EXPONENTIAL BACKOFF RETRIES
   * ========================================================= */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function fetchGstData(gstin, fy) {
    const mode = els.modeSelect.value;

    if (mode === "demo") {
      await sleep(120);
      return getDemoApiResponse(gstin, fy);
    }

    const url = els.proxyUrl.value.trim();
    const token = els.proxyToken.value.trim();
    const backoffDelays = [1000, 2000, 4000];

    for (let attempt = 0; attempt <= backoffDelays.length; attempt++) {
      try {
        const headers = { "Content-Type": "application/json" };
        if (token) headers.Authorization = `Bearer ${token}`;

        const res = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ gstin, fy })
        });

        if (res.status === 429 || res.status >= 500) {
          if (attempt < backoffDelays.length) {
            await sleep(backoffDelays[attempt]);
            continue;
          }
          let errMsg = `HTTP ${res.status} from proxy`;
          try {
            const errJson = await res.json();
            if (errJson.error) errMsg = errJson.error;
          } catch {}
          throw new Error(errMsg);
        }

        if (!res.ok) {
          let errMsg = `HTTP ${res.status}`;
          try {
            const errJson = await res.json();
            if (errJson.error) errMsg = errJson.error;
          } catch {}
          throw new Error(errMsg);
        }

        return await res.json();
      } catch (err) {
        if (err.name === "TypeError") {
          if (attempt < 1) {
            await sleep(800);
            continue;
          }
          throw new Error(`Cannot connect to ${url} — start server.js using "npm start"`);
        }
        throw err;
      }
    }
  }

  /* =========================================================
   * 8. INPUT PARSING & PRE-VALIDATION
   * ========================================================= */
  function analyzeTextInput(rawText) {
    const tokens = rawText
      .split(/[\r\n,;\t\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    const seen = new Set();
    const validQueue = [];
    const duplicates = [];
    const invalids = [];

    for (const token of tokens) {
      const normalized = token.toUpperCase().replace(/[^0-9A-Z]/g, "");
      if (!normalized) continue;

      if (seen.has(normalized)) {
        duplicates.push({ gstin: normalized, reason: "Duplicate row" });
        continue;
      }
      seen.add(normalized);

      const check = validateGstin(normalized);
      if (check.valid) {
        validQueue.push(check);
      } else {
        invalids.push(check);
      }
    }

    state.rawTokens = tokens;
    state.validQueue = validQueue;
    state.duplicates = duplicates;
    state.invalids = invalids;

    els.preTotal.textContent = tokens.length;
    els.preValid.textContent = validQueue.length;
    els.preDupes.textContent = duplicates.length;
    els.preInvalid.textContent = invalids.length;
    els.runBtn.disabled = validQueue.length === 0 && invalids.length === 0;
  }

  function handleUploadedFile(file) {
    if (!file) return;
    const reader = new FileReader();

    reader.onload = (e) => {
      try {
        let extracted = [];
        if (file.name.toLowerCase().endsWith(".txt")) {
          extracted = String(e.target.result).split(/[\r\n,;\t\s]+/).filter(Boolean);
        } else {
          const data = new Uint8Array(e.target.result);
          const workbook = XLSX.read(data, { type: "array" });
          const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
          const rows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: "" });

          if (rows.length > 0) {
            const headers = rows[0].map((h) => String(h).toLowerCase());
            const gstCol = headers.findIndex((h) => h.includes("gst"));

            if (gstCol !== -1) {
              for (let r = 1; r < rows.length; r++) {
                const val = String(rows[r][gstCol] || "").trim();
                if (val) extracted.push(val);
              }
            } else {
              for (const row of rows) {
                for (const cell of row) {
                  const clean = String(cell || "").trim().toUpperCase();
                  if (/^[0-9A-Z]{15}$/.test(clean)) extracted.push(clean);
                }
              }
            }
          }
        }

        els.fileStatus.textContent = `Loaded ${extracted.length} GSTINs from ${file.name}`;
        els.gstinInput.value = extracted.join("\n");
        analyzeTextInput(els.gstinInput.value);
      } catch (err) {
        els.fileStatus.textContent = `Error reading file: ${err.message}`;
      }
    };

    if (file.name.toLowerCase().endsWith(".txt")) {
      reader.readAsText(file);
    } else {
      reader.readAsArrayBuffer(file);
    }
  }

  /* =========================================================
   * 9. BULK QUEUE PROCESSOR
   * ========================================================= */
  async function runBulkProcess(itemsToProcess, isRetryRun = false) {
    if (state.isRunning) return;
    state.isRunning = true;
    state.isPaused = false;
    state.stopRequested = false;

    const fy = els.fySelect.value;
    const mode = els.modeSelect.value;
    const rpm = Math.max(5, Number(els.rpmInput.value) || 30);
    const delayMs = mode === "live" ? Math.ceil(60000 / rpm) : 60;

    if (!isRetryRun) {
      state.results = state.invalids.map((inv) => ({
        gstin: inv.gstin,
        stateName: "—",
        legalName: "—",
        tradeName: inv.reason,
        regDate: "—",
        taxpayerType: "—",
        filingFreq: "—",
        regStatus: "Invalid",
        compliance: { category: "invalid", label: "Invalid GSTIN", badgeClass: "badge-neutral" },
        cached: false,
        failed: false,
        raw: null
      }));
    }

    els.runBtn.disabled = true;
    els.pauseBtn.classList.remove("hidden");
    els.stopBtn.classList.remove("hidden");
    els.progressWrapper.classList.remove("hidden");
    els.pauseBtn.textContent = "Pause";

    let completed = 0;
    const total = itemsToProcess.length;

    const updateProgress = () => {
      const pct = total ? Math.round((completed / total) * 100) : 100;
      els.progressText.textContent = state.isPaused
        ? `Paused at ${completed} / ${total}`
        : `Processing ${completed} / ${total} GSTINs (FY ${fy} • ${mode.toUpperCase()})...`;
      els.progressPercent.textContent = `${pct}%`;
      els.progressFill.style.width = `${pct}%`;
    };

    updateProgress();
    renderAll();

    for (const item of itemsToProcess) {
      while (state.isPaused && !state.stopRequested) {
        updateProgress();
        await sleep(200);
      }
      if (state.stopRequested) break;

      let record = null;
      let cached = false;

      try {
        const cachedData = getCachedRecord(mode, item.gstin, fy);
        if (cachedData) {
          record = cachedData;
          cached = true;
        } else {
          record = await fetchGstData(item.gstin, fy);
          saveCachedRecord(mode, item.gstin, fy, record);
        }

        const compliance = evaluateCompliance(record, fy);
        upsertResult({
          gstin: item.gstin,
          pan: item.pan,
          entityType: item.entityType,
          stateName: record.stateName || item.stateName,
          legalName: record.legalName || "—",
          tradeName: record.tradeName || record.legalName || "—",
          regDate: record.regDate || "—",
          lastUpdated: record.lastUpdated || "—",
          cancelDate: record.cancelDate || "",
          taxpayerType: record.taxpayerType || "Regular",
          filingFreq: record.filingFreq || "Monthly",
          regStatus: record.regStatus || "Unknown",
          compliance,
          cached,
          failed: false,
          raw: record
        });
      } catch (err) {
        upsertResult({
          gstin: item.gstin,
          pan: item.pan,
          entityType: item.entityType,
          stateName: item.stateName,
          legalName: "Lookup Failed",
          tradeName: err.message || "API Error",
          regDate: "—",
          taxpayerType: "—",
          filingFreq: "—",
          regStatus: "Error",
          compliance: { category: "invalid", label: "Retry Needed", badgeClass: "badge-red" },
          cached: false,
          failed: true,
          meta: item,
          raw: null
        });
      }

      completed++;
      updateProgress();
      renderAll();

      if (!cached && completed < total && !state.stopRequested) {
        await sleep(delayMs);
      }
    }

    state.isRunning = false;
    state.isPaused = false;
    els.runBtn.disabled = false;
    els.pauseBtn.classList.add("hidden");
    els.stopBtn.classList.add("hidden");
    els.progressText.textContent = state.stopRequested
      ? `Stopped after ${completed} / ${total} GSTINs`
      : `Completed ${completed} / ${total} GSTINs`;
    renderAll();
  }

  function upsertResult(row) {
    const idx = state.results.findIndex((r) => r.gstin === row.gstin);
    if (idx >= 0) {
      state.results[idx] = row;
    } else {
      state.results.push(row);
    }
  }

  /* =========================================================
   * 10. RENDERING: KPIS, TABLE & INSPECTION DRAWER
   * ========================================================= */
  function renderAll() {
    const rows = state.results;
    const count = (cat) => rows.filter((r) => r.compliance.category === cat).length;

    els.kpiProcessed.textContent = rows.length;
    els.kpiCompliant.textContent = count("compliant");
    els.kpiOverdue.textContent = count("overdue");
    els.kpiCancelled.textContent = count("cancelled");
    els.kpiErrors.textContent = count("invalid");
    els.kpiCached.textContent = rows.filter((r) => r.cached).length;

    const failedRows = rows.filter((r) => r.failed);
    els.retryFailedBtn.classList.toggle("hidden", failedRows.length === 0 || state.isRunning);
    els.exportCsvBtn.disabled = rows.length === 0;
    els.exportXlsxBtn.disabled = rows.length === 0;

    const q = state.searchQuery.toLowerCase();
    const filtered = rows.filter((r) => {
      const matchCat = state.activeFilter === "all" || r.compliance.category === state.activeFilter;
      const matchText =
        !q ||
        r.gstin.toLowerCase().includes(q) ||
        r.tradeName.toLowerCase().includes(q) ||
        r.legalName.toLowerCase().includes(q);
      return matchCat && matchText;
    });

    if (!filtered.length) {
      els.resultsBody.innerHTML = `<tr class="empty-row"><td colspan="9">No matching records found.</td></tr>`;
      return;
    }

    els.resultsBody.innerHTML = filtered
      .map((r) => {
        const g1 = r.compliance.latestGstr1
          ? `<strong>${escapeHtml(r.compliance.latestGstr1._parsed.label)}</strong><div class="muted">Filed: ${escapeHtml(r.compliance.latestGstr1.dof || "—")}</div>`
          : "—";

        const g3 = r.compliance.latestGstr3b
          ? `<strong>${escapeHtml(r.compliance.latestGstr3b.rtntype)}: ${escapeHtml(r.compliance.latestGstr3b._parsed.label)}</strong><div class="muted">Filed: ${escapeHtml(r.compliance.latestGstr3b.dof || "—")}</div>`
          : "—";

        const cacheTag = r.cached ? `<span class="cache-tag">Cached</span>` : "";
        const nameCell = r.failed
          ? `<div class="err-detail"><strong>Lookup Failed</strong><br>${escapeHtml(r.tradeName)}</div>`
          : `<strong>${escapeHtml(r.tradeName)}</strong><div class="muted">${escapeHtml(r.legalName)}</div>`;

        return `
          <tr>
            <td class="mono"><strong>${escapeHtml(r.gstin)}</strong>${cacheTag}</td>
            <td>${nameCell}</td>
            <td>${escapeHtml(r.stateName)}</td>
            <td class="mono">${escapeHtml(r.regDate || "—")}</td>
            <td><strong>${escapeHtml(r.regStatus)}</strong><div class="muted">${escapeHtml(r.taxpayerType)} • ${escapeHtml(r.filingFreq)}</div></td>
            <td>${g1}</td>
            <td>${g3}</td>
            <td><span class="badge ${r.compliance.badgeClass}">${escapeHtml(r.compliance.label)}</span></td>
            <td>
              ${
                r.raw
                  ? `<button type="button" class="btn btn-outline btn-sm" data-inspect="${escapeHtml(r.gstin)}">Inspect</button>`
                  : `<span class="muted">—</span>`
              }
            </td>
          </tr>
        `;
      })
      .join("");
  }

  function openInspector(gstin) {
    const row = state.results.find((r) => r.gstin === gstin);
    if (!row || !row.raw) return;

    const fy = els.fySelect.value;
    els.drawerTitle.textContent = row.tradeName;
    els.drawerSubtitle.textContent = `${row.gstin} • ${row.stateName}`;

    const sortedReturns = [...(row.raw.returns || [])]
      .map((ret) => ({ ...ret, _parsed: parseReturnPeriod(ret, fy) }))
      .sort((a, b) => b._parsed.sortVal - a._parsed.sortVal);

    const returnsHtml = sortedReturns.length
      ? `
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>FY</th><th>Return</th><th>Tax Period</th><th>Date of Filing</th><th>Status</th></tr>
            </thead>
            <tbody>
              ${sortedReturns
                .map(
                  (ret) => `
                  <tr>
                    <td>${escapeHtml(ret.fy || fy)}</td>
                    <td><strong>${escapeHtml(ret.rtntype)}</strong></td>
                    <td>${escapeHtml(ret.taxp || ret._parsed.monthName)}</td>
                    <td class="mono">${escapeHtml(ret.dof || "—")}</td>
                    <td><span class="badge badge-green">${escapeHtml(ret.status || "Filed")}</span></td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>`
      : `<p class="muted">No filed returns returned by API for FY ${escapeHtml(fy)}.</p>`;

    const rawPreview = JSON.stringify(row.raw.rawProviderData || row.raw, null, 2);

    els.drawerContent.innerHTML = `
      <div>
        <span class="badge ${row.compliance.badgeClass}">${escapeHtml(row.compliance.label)}</span>
      </div>
      <div class="detail-grid">
        <div class="detail-item"><span>Legal Name</span><strong>${escapeHtml(row.legalName)}</strong></div>
        <div class="detail-item"><span>PAN / Entity</span><strong>${escapeHtml(row.pan || "—")} (${escapeHtml(row.entityType || "—")})</strong></div>
        <div class="detail-item"><span>Effective Date of Registration</span><strong class="mono">${escapeHtml(row.regDate || "—")}</strong></div>
        <div class="detail-item"><span>Last Updated (GSTN)</span><strong class="mono">${escapeHtml(row.lastUpdated || "—")}</strong></div>
        <div class="detail-item"><span>Registration Status</span><strong>${escapeHtml(row.regStatus)}${row.cancelDate ? ` (Cancelled: ${escapeHtml(row.cancelDate)})` : ""}</strong></div>
        <div class="detail-item"><span>Taxpayer Type / Freq</span><strong>${escapeHtml(row.taxpayerType)} • ${escapeHtml(row.filingFreq)}</strong></div>
      </div>
      <div>
        <h4 style="margin-bottom:8px;">Portal-Matched Return Filing History (FY ${escapeHtml(fy)})</h4>
        ${returnsHtml}
      </div>
      <details class="raw-json">
        <summary>View Raw API JSON Response (for accuracy verification)</summary>
        <pre>${escapeHtml(rawPreview)}</pre>
      </details>
    `;

    els.drawerBackdrop.classList.remove("hidden");
    els.inspectDrawer.classList.remove("hidden");
    els.inspectDrawer.setAttribute("aria-hidden", "false");
  }

  function closeInspector() {
    els.drawerBackdrop.classList.add("hidden");
    els.inspectDrawer.classList.add("hidden");
    els.inspectDrawer.setAttribute("aria-hidden", "true");
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* =========================================================
   * 11. MULTI-SHEET EXCEL & CSV EXPORT
   * ========================================================= */
  function buildExportRows() {
    return state.results.map((r) => ({
      GSTIN: r.gstin,
      "Trade Name": r.tradeName,
      "Legal Name": r.legalName,
      State: r.stateName,
      "Effective Registration Date": r.regDate || "",
      "Last Updated Date": r.lastUpdated || "",
      "Registration Status": r.regStatus,
      "Taxpayer Type": r.taxpayerType,
      "Filing Frequency": r.filingFreq,
      "Latest GSTR-1 / IFF Period": r.compliance.latestGstr1 ? r.compliance.latestGstr1._parsed.label : "",
      "Latest GSTR-1 Filed Date": r.compliance.latestGstr1 ? r.compliance.latestGstr1.dof : "",
      "Latest GSTR-3B / CMP-08": r.compliance.latestGstr3b
        ? `${r.compliance.latestGstr3b.rtntype} (${r.compliance.latestGstr3b._parsed.label})`
        : "",
      "Latest GSTR-3B Filed Date": r.compliance.latestGstr3b ? r.compliance.latestGstr3b.dof : "",
      "Compliance Status": r.compliance.label,
      Source: r.cached ? "Local Cache" : els.modeSelect.value.toUpperCase()
    }));
  }

  function exportExcel() {
    const wb = XLSX.utils.book_new();
    const fy = els.fySelect.value;

    const summaryData = [
      { Metric: "Financial Year", Value: fy },
      { Metric: "Data Mode", Value: els.modeSelect.value.toUpperCase() },
      { Metric: "Report Generated", Value: new Date().toLocaleString() },
      { Metric: "Total Rows Processed", Value: state.results.length },
      { Metric: "Compliant Vendors", Value: state.results.filter((r) => r.compliance.category === "compliant").length },
      { Metric: "Overdue / Defaulters", Value: state.results.filter((r) => r.compliance.category === "overdue").length },
      { Metric: "Cancelled (ITC Risk)", Value: state.results.filter((r) => r.compliance.category === "cancelled").length },
      { Metric: "Duplicates Removed Locally", Value: state.duplicates.length },
      { Metric: "Invalid GSTINs Blocked Locally", Value: state.invalids.length }
    ];

    const issuesData = [
      ...state.invalids.map((x) => ({ GSTIN: x.gstin, Issue: "Invalid Format / Checksum", Details: x.reason })),
      ...state.duplicates.map((x) => ({ GSTIN: x.gstin, Issue: "Duplicate Removed", Details: x.reason }))
    ];

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryData), "Executive Summary");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buildExportRows()), "Compliance Report");
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(issuesData.length ? issuesData : [{ Info: "No invalid or duplicate GSTINs" }]),
      "Invalid & Duplicates"
    );

    XLSX.writeFile(wb, `GST_Compliance_Report_FY_${fy}.xlsx`);
  }

  function exportCsv() {
    const ws = XLSX.utils.json_to_sheet(buildExportRows());
    const csv = XLSX.utils.sheet_to_csv(ws);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `GST_Compliance_Report_FY_${els.fySelect.value}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  /* =========================================================
   * 12. UI MODE SYNC & EVENT LISTENERS
   * ========================================================= */
  function syncModeUI() {
    const isLive = els.modeSelect.value === "live";
    els.proxySettings.classList.toggle("hidden", !isLive);
    els.testHealthBtn.classList.toggle("hidden", !isLive);

    if (isLive) {
      els.modeBanner.className = "mode-banner mode-live";
      els.modeBannerText.innerHTML =
        `<strong>Live Backend Proxy Mode:</strong> Fetches real Registration Date &amp; Return Filing History via <code>server.js</code>. Make sure <code>npm start</code> is running.`;
    } else {
      els.modeBanner.className = "mode-banner mode-demo";
      els.modeBannerText.innerHTML =
        `<strong>Sandbox / Demo Mode (Offline):</strong> Shows sample test data only — dates and filing history are NOT live government portal data. Switch to <strong>Live Backend Proxy</strong> for real accuracy.`;
    }
  }

  els.modeSelect.addEventListener("change", syncModeUI);
  els.testHealthBtn.addEventListener("click", checkBackendHealth);
  els.gstinInput.addEventListener("input", () => analyzeTextInput(els.gstinInput.value));

  els.loadSampleBtn.addEventListener("click", () => {
    const sample = buildSampleBatch();
    els.gstinInput.value = sample.join("\n");
    els.fileStatus.textContent = `Loaded ${sample.length} sample GSTINs`;
    analyzeTextInput(els.gstinInput.value);
  });

  els.clearInputBtn.addEventListener("click", () => {
    els.gstinInput.value = "";
    els.fileStatus.textContent = "";
    els.fileInput.value = "";
    analyzeTextInput("");
  });

  els.browseBtn.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", (e) => handleUploadedFile(e.target.files[0]));

  els.dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    els.dropZone.classList.add("drag-over");
  });
  els.dropZone.addEventListener("dragleave", () => els.dropZone.classList.remove("drag-over"));
  els.dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    els.dropZone.classList.remove("drag-over");
    handleUploadedFile(e.dataTransfer.files[0]);
  });

  els.clearCacheBtn.addEventListener("click", () => {
    localStorage.removeItem(CACHE_STORAGE_KEY);
    alert("Local 24-hour GST cache cleared.");
  });

  els.runBtn.addEventListener("click", () => runBulkProcess(state.validQueue, false));

  els.pauseBtn.addEventListener("click", () => {
    state.isPaused = !state.isPaused;
    els.pauseBtn.textContent = state.isPaused ? "Resume" : "Pause";
  });

  els.stopBtn.addEventListener("click", () => {
    state.stopRequested = true;
  });

  els.retryFailedBtn.addEventListener("click", () => {
    const failedItems = state.results.filter((r) => r.failed && r.meta).map((r) => r.meta);
    if (failedItems.length) runBulkProcess(failedItems, true);
  });

  els.filterPills.addEventListener("click", (e) => {
    const btn = e.target.closest(".pill");
    if (!btn) return;
    els.filterPills.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    state.activeFilter = btn.dataset.filter;
    renderAll();
  });

  els.searchInput.addEventListener("input", () => {
    state.searchQuery = els.searchInput.value.trim();
    renderAll();
  });

  els.resultsBody.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-inspect]");
    if (btn) openInspector(btn.dataset.inspect);
  });

  els.closeDrawerBtn.addEventListener("click", closeInspector);
  els.drawerBackdrop.addEventListener("click", closeInspector);
  els.exportXlsxBtn.addEventListener("click", exportExcel);
  els.exportCsvBtn.addEventListener("click", exportCsv);

  // Auto-detect origin if served via http://localhost:4000
  if (window.location.protocol.startsWith("http")) {
    els.proxyUrl.value = `${window.location.origin}/api/gst-check`;
  }
  syncModeUI();
})();
