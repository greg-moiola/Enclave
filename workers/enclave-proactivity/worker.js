// Enclave Proactivity Worker
// Independent service: does not modify notification, scheduler, AI or voice Workers.
// Required secret: FIREBASE_SERVICE_ACCOUNT_JSON (dedicated Firebase service-account JSON).
// Cron: */15 * * * *

const PROJECT_ID = "enclave-v2";
const DB = `projects/${PROJECT_ID}/databases/(default)/documents`;
const FIRESTORE = `https://firestore.googleapis.com/v1/${DB}`;
const FCM = `https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`;

let cachedToken = null;
let tokenExpiresAt = 0;

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function encodeJSON(value) {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

function pemToArrayBuffer(pem) {
  const clean = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function getGoogleAccessToken(serviceAccount) {
  if (cachedToken && Date.now() < tokenExpiresAt - 60000) return cachedToken;
  if (!serviceAccount?.client_email || !serviceAccount?.private_key) {
    throw new Error("Il service account Firebase non contiene i campi necessari.");
  }

  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encodeJSON({ alg: "RS256", typ: "JWT" })}.${encodeJSON({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  })}`;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned)
  );

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${base64url(new Uint8Array(signature))}`
    })
  });
  const result = await response.json();
  if (!response.ok) throw new Error("Autenticazione Google fallita: " + (result.error_description || result.error || response.status));
  cachedToken = result.access_token;
  tokenExpiresAt = Date.now() + Number(result.expires_in || 3600) * 1000;
  return cachedToken;
}

async function firestore(path, token, init = {}) {
  const endpoint = path.startsWith(":") ? `${FIRESTORE}${path}` : `${FIRESTORE}/${path}`;
  const response = await fetch(endpoint, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers || {})
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 404) return null;
    throw new Error(`Firestore ${response.status}: ${body.error?.message || "richiesta non riuscita"}`);
  }
  return body;
}

function field(fields, name) {
  const value = fields?.[name];
  if (!value) return null;
  if (Object.hasOwn(value, "stringValue")) return value.stringValue;
  if (Object.hasOwn(value, "booleanValue")) return value.booleanValue;
  if (Object.hasOwn(value, "integerValue")) return Number(value.integerValue);
  if (Object.hasOwn(value, "timestampValue")) return Date.parse(value.timestampValue);
  if (Object.hasOwn(value, "nullValue")) return null;
  if (value.arrayValue) return (value.arrayValue.values || []).map(item => item.stringValue).filter(Boolean);
  if (value.mapValue) return decodeFields(value.mapValue.fields || {});
  return null;
}

function decodeFields(fields) {
  const result = {};
  for (const [key, value] of Object.entries(fields || {})) result[key] = field({ [key]: value }, key);
  return result;
}

async function listCollection(path, token, maxPages = 2) {
  const documents = [];
  let pageToken = "";
  for (let page = 0; page < maxPages; page++) {
    const query = new URLSearchParams({ pageSize: "100" });
    if (pageToken) query.set("pageToken", pageToken);
    const result = await firestore(`${path}?${query}`, token);
    if (!result) break;
    documents.push(...(result.documents || []));
    pageToken = result.nextPageToken || "";
    if (!pageToken) break;
  }
  return documents;
}

async function getEnabledUsers(token) {
  const result = await firestore(":runQuery", token, {
    method: "POST",
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "users" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "enclaveAIProactivitySettings.enabled" },
            op: "EQUAL",
            value: { booleanValue: true }
          }
        },
        limit: 200
      }
    })
  });
  return (Array.isArray(result) ? result : [])
    .filter(row => row.document)
    .map(row => row.document);
}

function parseClock(value, fallback) {
  const match = /^(\d{2}):(\d{2})$/.exec(value || "");
  if (!match) return fallback;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? hour * 60 + minute : fallback;
}

function localParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function isQuietNow(settings, now) {
  if (settings.quietHoursEnabled === false) return false;
  const zone = typeof settings.timeZone === "string" ? settings.timeZone : "UTC";
  let parts;
  try {
    parts = localParts(now, zone);
  } catch {
    parts = localParts(now, "UTC");
  }
  const current = Number(parts.hour) * 60 + Number(parts.minute);
  const start = parseClock(settings.quietStart, 22 * 60);
  const end = parseClock(settings.quietEnd, 8 * 60);
  if (start === end) return false;
  return start < end
    ? current >= start && current < end
    : current >= start || current < end;
}

function localDayKey(date, timeZone) {
  try {
    const p = localParts(date, timeZone || "UTC");
    return `${p.year}-${p.month}-${p.day}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function displayDate(timestamp, timeZone) {
  try {
    return new Intl.DateTimeFormat("it-IT", {
      timeZone: timeZone || "UTC",
      dateStyle: "short",
      timeStyle: "short"
    }).format(new Date(timestamp));
  } catch {
    return new Intl.DateTimeFormat("it-IT", {
      timeZone: "UTC",
      dateStyle: "short",
      timeStyle: "short"
    }).format(new Date(timestamp));
  }
}

function cleanText(value, max = 180) {
  return String(value || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

function chooseSuggestion(calendarDocs, taskDocs, settings, now) {
  const level = ["low", "balanced", "high"].includes(settings.level) ? settings.level : "balanced";
  const frequency = ["low", "normal", "high"].includes(settings.frequency) ? settings.frequency : "normal";
  const levelHours = { low: 2, balanced: 8, high: 24 }[level];
  const frequencyFactor = { low: 0.75, normal: 1, high: 1.5 }[frequency];
  const eventWindow = levelHours * frequencyFactor * 60 * 60 * 1000;
  const taskWindow = ({ low: 3, balanced: 12, high: 24 }[level]) * frequencyFactor * 60 * 60 * 1000;

  const candidates = [];
  for (const doc of calendarDocs) {
    const data = decodeFields(doc.fields);
    const startAt = Number(data.startAt);
    const title = cleanText(data.title);
    if (!title || !Number.isFinite(startAt)) continue;
    const delta = startAt - now;
    if (delta > 0 && delta <= eventWindow) {
      candidates.push({
        kind: "calendar",
        sourceId: doc.name.split("/").pop(),
        dueAt: startAt,
        title,
        body: `Tra poco hai “${title}” in calendario (${displayDate(startAt, settings.timeZone)}). Vuoi prepararti?`
      });
    }
  }

  for (const doc of taskDocs) {
    const data = decodeFields(doc.fields);
    const dueAt = Number(data.dueAt);
    const title = cleanText(data.title);
    if (!title || data.status !== "open" || !Number.isFinite(dueAt)) continue;
    const delta = dueAt - now;
    if (delta >= 0 && delta <= taskWindow) {
      candidates.push({
        kind: "task",
        sourceId: doc.name.split("/").pop(),
        dueAt,
        title,
        body: `“${title}” ha una scadenza vicina (${displayDate(dueAt, settings.timeZone)}). Vuoi dedicarle un momento?`
      });
    }
  }

  candidates.sort((a, b) => a.dueAt - b.dueAt);
  return candidates[0] || null;
}

async function claimSuggestion(uid, dayKey, suggestion, token) {
  const safeId = String(suggestion.sourceId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
  const logId = `${dayKey}_${suggestion.kind}_${safeId}`;
  const documentName = `${DB}/users/${encodeURIComponent(uid)}/enclaveAIProactivityLog/${encodeURIComponent(logId)}`;
  const response = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:commit`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      writes: [{
        update: {
          name: documentName,
          fields: {
            dayKey: { stringValue: dayKey },
            kind: { stringValue: suggestion.kind },
            sourceId: { stringValue: suggestion.sourceId },
            status: { stringValue: "pending" },
            createdAt: { timestampValue: new Date().toISOString() }
          }
        },
        currentDocument: { exists: false }
      }]
    })
  });
  if (response.status === 409 || response.status === 400) {
    const body = await response.json().catch(() => ({}));
    if (/exists|precondition/i.test(body.error?.message || "")) return false;
    throw new Error(`Firestore claim ${response.status}: ${body.error?.message || "richiesta non riuscita"}`);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(`Firestore claim ${response.status}: ${body.error?.message || "richiesta non riuscita"}`);
  }
  return true;
}

async function finishSuggestion(uid, dayKey, suggestion, status, token) {
  const safeId = String(suggestion.sourceId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
  const path = `users/${encodeURIComponent(uid)}/enclaveAIProactivityLog/${encodeURIComponent(`${dayKey}_${suggestion.kind}_${safeId}`)}`;
  await firestore(`${path}?updateMask.fieldPaths=status`, token, {
    method: "PATCH",
    body: JSON.stringify({ fields: { status: { stringValue: status } } })
  });
}

async function sendPush(tokens, suggestion, accessToken) {
  let sent = 0;
  for (const tokenValue of [...new Set(tokens)]) {
    const response = await fetch(FCM, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          token: tokenValue,
          notification: { title: "EnclaveAI", body: cleanText(suggestion.body, 180) },
          data: { type: "proactivity", suggestionType: suggestion.kind },
          webpush: { fcmOptions: { link: "https://greg-moiola.github.io/Enclave/" } }
        }
      })
    });
    if (response.ok) sent++;
  }
  return sent;
}

async function processUser(document, token, now) {
  const uid = document.name.split("/").pop();
  const data = decodeFields(document.fields);
  const settings = data.enclaveAIProactivitySettings || {};
  if (settings.enabled !== true) return "disabled";
  if (isQuietNow(settings, now)) return "quiet-hours";

  const fcmTokens = Array.isArray(data.fcmTokens) ? data.fcmTokens.filter(Boolean) : [];
  if (!fcmTokens.length) return "no-device";

  const dayKey = localDayKey(now, settings.timeZone);
  const todayLogsResult = await firestore(`users/${encodeURIComponent(uid)}:runQuery`, token, {
    method: "POST",
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "enclaveAIProactivityLog" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "dayKey" },
            op: "EQUAL",
            value: { stringValue: dayKey }
          }
        },
        limit: 50
      }
    })
  });
  const todayLogs = (Array.isArray(todayLogsResult) ? todayLogsResult : []).filter(row => row.document);
  const configuredLimit = settings.dailyLimit === null || settings.dailyLimit === "unlimited"
    ? null
    : Number(settings.dailyLimit);
  const dailyLimit = configuredLimit === null
    ? Infinity
    : Math.max(0, configuredLimit);
  if (todayLogs.length >= dailyLimit) return "daily-limit";

  const [calendarDocs, taskDocs] = await Promise.all([
    listCollection(`users/${encodeURIComponent(uid)}/enclaveCalendar`, token, 2),
    listCollection(`users/${encodeURIComponent(uid)}/enclaveTasks`, token, 2)
  ]);
  const suggestion = chooseSuggestion(calendarDocs, taskDocs, settings, now);
  if (!suggestion) return "no-suggestion";

  if (!(await claimSuggestion(uid, dayKey, suggestion, token))) return "already-sent";
  try {
    const sent = await sendPush(fcmTokens, suggestion, token);
    await finishSuggestion(uid, dayKey, suggestion, sent > 0 ? "sent" : "failed", token);
    return sent > 0 ? "sent" : "push-failed";
  } catch (error) {
    await finishSuggestion(uid, dayKey, suggestion, "failed", token).catch(() => {});
    throw error;
  }
}

async function runProactivity(env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    throw new Error("Manca il secret FIREBASE_SERVICE_ACCOUNT_JSON.");
  }
  const serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const token = await getGoogleAccessToken(serviceAccount);
  const users = await getEnabledUsers(token);
  const summary = { users: users.length, sent: 0, skipped: 0, errors: 0, reasons: {} };
  for (const document of users) {
    try {
      const result = await processUser(document, token, new Date());
      summary.reasons[result] = (summary.reasons[result] || 0) + 1;
      if (result === "sent") summary.sent++;
      else summary.skipped++;
      console.log("PROACTIVITY_USER_RESULT", JSON.stringify({ result }));
    } catch (error) {
      summary.errors++;
      summary.reasons.error = (summary.reasons.error || 0) + 1;
      console.error("PROACTIVITY_USER_ERROR", error.message);
    }
  }
  console.log("PROACTIVITY_RUN", JSON.stringify(summary));
  return summary;
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runProactivity(env).catch(error => {
      console.error("PROACTIVITY_ERROR", error.message);
    }));
  },

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        service: "enclave-proactivity",
        status: "online",
        version: "0.1.0"
      }, {
        headers: { "Cache-Control": "no-store" }
      });
    }
    return new Response("Not found", { status: 404 });
  }
};
