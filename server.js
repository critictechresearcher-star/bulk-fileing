const express = require("express");
const cors = require("cors");
const path = require("path");
require("dotenv").config();

const app = express();
const PORT = Number(process.env.PORT || 4000);
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PROVIDER = String(process.env.GST_PROVIDER || "rapidapi").trim().toLowerCase();

const serverCache = new Map();

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname)));

const GST_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

function isValidMod36(gstin) {
  if (!GSTIN_REGEX.test(gstin)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const cp = GST_CHARSET.indexOf(gstin[i]);
    if (cp === -1) return false;
    const product = cp * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  const expected = GST_CHARSET[(36 - (sum % 36)) % 36];
  return gstin[14] === expected;
}

/**
 * Normalize FY strings so "2026-27" and "2026-2027" always match cleanly.
 */
function canonicalFy(fyStr) {
  const m = String(fyStr || "").trim().match(/^(\d{4})\s*-\s*(\d{2,4})$/);
  if (!m) return String(fyStr || "").trim();
  const start = Number(m[1]);
  return `${start}-${start + 1}`;
}

function shortFy(fyStr) {
  const full = canonicalFy(fyStr);
  const m = full.match(/^(\d{4})-(\d{4})$/);
  if (!m) return full;
  return `${m[1]}-${m[2].slice(2)}`;
}

/**
 * Recursively flatten nested filingStatus arrays returned by RapidAPI / GSTN APIs.
 * Some APIs return filingStatus as [[{fy, taxp, dof, rtntype, status}, ...]].
 */
function extractReturnsList(obj) {
  if (!obj) return [];

  const candidates = [
    obj.EFiledlist,
    obj.filingStatus,
    obj.returns,
    obj.data?.EFiledlist,
    obj.data?.filingStatus,
    obj.data?.returns,
    obj.taxpayerInfo?.filingStatus,
    obj.result?.EFiledlist,
    obj.result?.filingStatus
  ];

  for (const cand of candidates) {
    if (Array.isArray(cand)) {
      const flat = cand.flat(3).filter((item) => item && typeof item === "object");
      if (flat.length) return flat;
    }
  }
  return [];
}

/**
 * Strictly maps official GSTN profile + return fields without confusing
 * Effective Registration Date (rgdt) with Last Updated Date (lstupdt) or E-Way Bill dates.
 */
function normalizeProviderResponse(profileRaw, returnsRaw, requestedFy) {
  const root = profileRaw?.data || profileRaw?.result || profileRaw || {};
  const p = root.taxpayerInfo || root.taxpayer || root;

  const allReturns = [
    ...extractReturnsList(returnsRaw),
    ...extractReturnsList(profileRaw)
  ];

  // Deduplicate return rows by fy + rtntype + period + dof
  const seen = new Set();
  const dedupedReturns = [];
  for (const r of allReturns) {
    const rtntype = String(r.rtntype || r.returnType || r.rtn_typ || "").trim();
    const taxp = String(r.taxp || r.taxPeriod || r.ret_prd || "").trim();
    const retPrd = String(r.ret_prd || r.returnPeriod || "").trim();
    const fy = canonicalFy(r.fy || r.financialYear || requestedFy);
    const dof = String(r.dof || r.dateOfFiling || r.filingDate || "").trim();
    const status = String(r.status || r.sts || "Filed").trim();
    const arn = String(r.arn || "").trim();

    if (!rtntype && !taxp && !retPrd) continue;
    const key = `${fy}|${rtntype}|${taxp || retPrd}|${dof}`;
    if (seen.has(key)) continue;
    seen.add(key);

    dedupedReturns.push({
      fy,
      rtntype,
      taxp: taxp || retPrd,
      ret_prd: retPrd,
      dof,
      status,
      arn,
      mof: String(r.mof || r.modeOfFiling || "").trim()
    });
  }

  // Filter to requested FY if FY tags are present (keep all if provider omits FY)
  const targetFy = canonicalFy(requestedFy);
  const fyFiltered = dedupedReturns.filter((r) => !r.fy || canonicalFy(r.fy) === targetFy);
  const finalReturns = fyFiltered.length ? fyFiltered : dedupedReturns;

  // Detect filing frequency from taxpayer profile or return history
  const rawType = String(p.dty || p.taxpayerType || "Regular").trim();
  let filingFreq = String(p.filingFrequency || p.freq || "").trim();
  if (!filingFreq) {
    if (rawType.toLowerCase().includes("comp")) {
      filingFreq = "Quarterly";
    } else if (finalReturns.some((r) => String(r.rtntype).toUpperCase().includes("IFF"))) {
      filingFreq = "Quarterly (QRMP)";
    } else {
      filingFreq = "Monthly";
    }
  }

  return {
    legalName: p.lgnm || p.legalName || p.legal_name || "Unknown",
    tradeName: p.tradeNam || p.tradeName || p.trade_name || p.lgnm || "Unknown",
    // Effective Date of Registration ONLY from rgdt / registrationDate (never lstupdt)
    regDate: p.rgdt || p.registrationDate || p.dateOfRegistration || p.reg_date || "",
    lastUpdated: p.lstupdt || p.lastUpdated || p.last_updated || "",
    cancelDate: p.cxdt || p.cancellationDate || "",
    regStatus: p.sts || p.status || p.gstinStatus || "Unknown",
    taxpayerType: rawType,
    filingFreq,
    stateName: p.stj || p.state || "",
    returns: finalReturns,
    rawProviderData: {
      provider: PROVIDER,
      profile: profileRaw,
      returns: returnsRaw !== profileRaw ? returnsRaw : undefined
    }
  };
}

/**
 * Provider 1: RapidAPI (e.g. gst-return-status.p.rapidapi.com)
 */
async function fetchFromRapidApi(gstin, fy) {
  const apiKey = process.env.RAPIDAPI_KEY;
  const host = (process.env.RAPIDAPI_HOST || "gst-return-status.p.rapidapi.com").trim();
  const pathTemplate = (process.env.RAPIDAPI_PATH_TEMPLATE || "/free/gstin/{gstin}").trim();

  if (!apiKey) {
    throw { status: 500, message: "RAPIDAPI_KEY is not configured in .env" };
  }

  const endpointPath = pathTemplate
    .replace("{gstin}", encodeURIComponent(gstin))
    .replace("{fy}", encodeURIComponent(canonicalFy(fy)))
    .replace("{fy_short}", encodeURIComponent(shortFy(fy)));

  const url = `https://${host}${endpointPath.startsWith("/") ? "" : "/"}${endpointPath}`;
  const res = await fetch(url, {
    method: "GET",
    headers: {
      "x-rapidapi-key": apiKey,
      "x-rapidapi-host": host
    }
  });

  if (res.status === 429) throw { status: 429, message: "RapidAPI rate limit exceeded" };
  if (res.status === 401 || res.status === 403) {
    throw { status: res.status, message: "RapidAPI key invalid or not subscribed to this host" };
  }
  if (!res.ok) {
    const txt = await res.text();
    throw { status: res.status, message: `RapidAPI error (${res.status}): ${txt.slice(0, 180)}` };
  }

  const data = await res.json();
  return { profileRaw: data, returnsRaw: data };
}

/**
 * Provider 2: Two-Endpoint REST / GSP API (gstinapi.in, MasterGST, Custom)
 */
async function fetchFromCustomRestApi(gstin, fy) {
  const apiKey = process.env.GST_API_KEY;
  const baseUrl = (process.env.GST_API_BASE_URL || "").replace(/\/$/, "");
  const profilePath = (process.env.GST_PROFILE_PATH || "/search?gstin={gstin}").trim();
  const returnsPath = (process.env.GST_RETURNS_PATH || "/returns?gstin={gstin}&fy={fy_short}").trim();

  if (!apiKey || !baseUrl) {
    throw { status: 500, message: "GST_API_BASE_URL and GST_API_KEY must be configured in .env" };
  }

  const fill = (tpl) =>
    baseUrl +
    tpl
      .replace("{gstin}", encodeURIComponent(gstin))
      .replace("{fy}", encodeURIComponent(canonicalFy(fy)))
      .replace("{fy_short}", encodeURIComponent(shortFy(fy)));

  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
    "x-api-key": apiKey
  };

  const [profileRes, returnsRes] = await Promise.all([
    fetch(fill(profilePath), { headers }),
    fetch(fill(returnsPath), { headers })
  ]);

  if (profileRes.status === 429 || returnsRes.status === 429) {
    throw { status: 429, message: "Upstream GST API rate limit exceeded" };
  }
  if (!profileRes.ok) {
    throw { status: profileRes.status, message: `Profile API error (HTTP ${profileRes.status})` };
  }

  const profileRaw = await profileRes.json();
  const returnsRaw = returnsRes.ok ? await returnsRes.json() : { EFiledlist: [] };
  return { profileRaw, returnsRaw };
}

/* =========================================================
 * ROUTES
 * ========================================================= */
app.get("/api/health", (_req, res) => {
  const apiKeyConfigured =
    PROVIDER === "rapidapi"
      ? Boolean(process.env.RAPIDAPI_KEY && !process.env.RAPIDAPI_KEY.includes("your_"))
      : Boolean(process.env.GST_API_KEY && process.env.GST_API_BASE_URL && !process.env.GST_API_KEY.includes("your_"));

  res.json({
    ok: true,
    provider: PROVIDER,
    apiKeyConfigured,
    rapidApiHost: PROVIDER === "rapidapi" ? process.env.RAPIDAPI_HOST || "gst-return-status.p.rapidapi.com" : undefined,
    cacheEntries: serverCache.size
  });
});

app.post("/api/gst-check", async (req, res) => {
  try {
    if (process.env.APP_AUTH_TOKEN) {
      const auth = req.headers.authorization || "";
      if (auth !== `Bearer ${process.env.APP_AUTH_TOKEN}`) {
        return res.status(401).json({ error: "Unauthorized — invalid APP_AUTH_TOKEN" });
      }
    }

    const gstin = String(req.body?.gstin || "").trim().toUpperCase();
    const fy = canonicalFy(req.body?.fy || "2026-2027");

    if (!isValidMod36(gstin)) {
      return res.status(400).json({ error: "Invalid GSTIN format or Mod-36 checksum" });
    }

    const cacheKey = `${PROVIDER}_${gstin}_${fy}`;
    const cached = serverCache.get(cacheKey);
    if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) {
      return res.json(cached.payload);
    }

    const { profileRaw, returnsRaw } =
      PROVIDER === "rapidapi"
        ? await fetchFromRapidApi(gstin, fy)
        : await fetchFromCustomRestApi(gstin, fy);

    const payload = normalizeProviderResponse(profileRaw, returnsRaw, fy);
    serverCache.set(cacheKey, { savedAt: Date.now(), payload });

    return res.json(payload);
  } catch (err) {
    const status = err?.status || 502;
    const message = err?.message || "Upstream GST lookup failed";
    console.error("GST proxy error:", message);
    return res.status(status).json({ error: message });
  }
});

app.listen(PORT, () => {
  console.log(`GST Bulk Checker v2 running at http://localhost:${PORT} (Provider: ${PROVIDER})`);
});
