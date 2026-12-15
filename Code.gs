/**
 * RuMLeEx Interview Intelligence Toolkit — Google Sheets collector.
 * Run setup() once, then deploy this project as a Web App.
 */
const PROPERTY_KEY = "RUMLEEX_RESPONSE_SPREADSHEET_ID";
const FORM_CONFIG = {
  F1: { title: "Form 1 · Interviewee Data Collection", stage: "Pre-interview" },
  F2: { title: "Form 2 · Background & Profession Research", stage: "Pre-interview" },
  F3: { title: "Form 3 · Interview Question Planner", stage: "Question preparation" },
  F4: { title: "Form 4 · During-Interview Working Sheet", stage: "During interview" },
  F5: { title: "Form 5 · Story, Quote & Content Capture", stage: "During interview" },
  F6: { title: "Form 6 · Post-Interview Analysis", stage: "Post-interview" },
  F7: { title: "Form 7 · Portfolio Creation & Approval", stage: "Post-interview" },
  F8: { title: "Form 8 · Digital Content & Monetisation Planner", stage: "Post-interview" }
};

function setup() {
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty(PROPERTY_KEY);
  let ss;
  if (id) {
    ss = SpreadsheetApp.openById(id);
  } else {
    ss = SpreadsheetApp.create("RuMLeEx Interview Toolkit Responses");
    props.setProperty(PROPERTY_KEY, ss.getId());
  }
  let sheet = ss.getSheetByName("Responses");
  if (!sheet) sheet = ss.insertSheet("Responses");
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["Timestamp", "Form ID", "Form title", "Stage", "Interviewee / project", "Contact email", "Consent", "Responses JSON"]);
    sheet.setFrozenRows(1);
  }
  Logger.log("Response spreadsheet: " + ss.getUrl());
  return ss.getUrl();
}

function cleanText(value, maxLength) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, maxLength);
}

// Prevent user-supplied text from being interpreted as a spreadsheet formula.
function safeCell(value, maxLength) {
  const text = cleanText(value, maxLength);
  return /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
}

function allowSubmission(key) {
  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock();
  lock.waitLock(1000);
  try {
    const cacheKey = "submit:" + Utilities.base64EncodeWebSafe(
      Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key)
    ).slice(0, 40);
    const count = Number(cache.get(cacheKey) || 0);
    if (count >= 8) return false;
    cache.put(cacheKey, String(count + 1), 600);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  try {
    const p = (e && e.parameter) ? e.parameter : {};

    // Honeypot: quietly accept bot submissions without storing them.
    if (p.website) return html_("Submission received.");
    if (p.consent !== "yes") return html_("Consent is required.");

    const formId = String(p.formId || "").trim();
    const config = FORM_CONFIG[formId];
    if (!config || p.formTitle !== config.title || p.stage !== config.stage) {
      return html_("Invalid form submission.");
    }

    const guest = cleanText(p.guest, 300);
    const contact = cleanText(p.contact, 254);
    if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
      return html_("Please check the contact email address.");
    }

    const responses = String(p.responses || "{}");
    if (responses.length > 45000) return html_("Response is too long. Please shorten it and try again.");
    let parsed;
    try {
      parsed = JSON.parse(responses);
    } catch (_) {
      return html_("Invalid response data.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        Object.keys(parsed).length > 30 ||
        Object.values(parsed).some(value => typeof value !== "string" || value.length > 5000)) {
      return html_("Invalid response data.");
    }

    const rateKey = (contact || guest || "anonymous").toLowerCase();
    if (!allowSubmission(rateKey)) {
      return html_("Submission limit reached. Please wait before sending another response.");
    }

    const spreadsheetId = PropertiesService.getScriptProperties().getProperty(PROPERTY_KEY);
    if (!spreadsheetId) return html_("The response sheet has not been set up. Ask the site owner to run setup().");

    const ss = SpreadsheetApp.openById(spreadsheetId);
    const sheet = ss.getSheetByName("Responses") || ss.insertSheet("Responses");
    sheet.appendRow([
      new Date(),
      formId,
      config.title,
      config.stage,
      safeCell(guest, 300),
      safeCell(contact, 254),
      "yes",
      responses
    ]);
    return html_("Thank you. Your response has been received.");
  } catch (err) {
    console.error("Submission failed: " + String(err && err.message || err));
    return html_("Unable to save the response. Please contact RuMLeEx.");
  }
}

function html_(message) {
  return HtmlService.createHtmlOutput(
    '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="font:16px Arial,sans-serif;padding:24px;color:#222"><p>' + message + '</p></body></html>'
  );
}
