/**
 * Staff Access Bridge — Launch Welcome Emails, Invitations & Delivery Log
 *
 * Security Guarantees:
 * - Zero secrets, Administration gate codes, Login OTPs, or single-use ALN invite codes
 *   are stored in Google Apps Script code, Script Properties display outputs, HTML templates,
 *   URL query strings, or Google Sheet cells.
 * - Authorizes every call using Session.getActiveUser().getEmail() (never getEffectiveUser())
 *   plus the dedicated SHEET_INVITATION_BRIDGE_SECRET header verified server-side.
 * - Single shared bridge helper (`callSheetBridgeApi_`) for Administration & State Team dialogs.
 * - Logs sanitized non-secret outcomes to the "Invitation Log" tab (formula-injection safe).
 *   Note: Sheet tab/range protection is operator-UX convenience only; all authorization lives server-side.
 */

var INVITATION_LOG_TAB_NAME = 'Invitation Log';
var INVITATION_LOG_HEADERS = [
  'Timestamp (IST)',
  'Sender Email',
  'Recipient Name',
  'Recipient Email',
  'State / UT',
  'Status',
  'Detail'
];

var STAGING_URL_HOSTS = [
  'staging',
  'a.run.app',
  'localhost',
  '127.0.0.1',
  'example.org',
  'example.com'
];

var CANONICAL_STATE_CATALOG_GAS = [
  { canonicalName: 'Andhra Pradesh', lgdCode: '28', lgdNumericCode: '028', stateGateCode: '148', isoCode: 'AP' },
  { canonicalName: 'Arunachal Pradesh', lgdCode: '12', lgdNumericCode: '012', stateGateCode: '123', isoCode: 'AR' },
  { canonicalName: 'Assam', lgdCode: '18', lgdNumericCode: '018', stateGateCode: '129', isoCode: 'AS' },
  { canonicalName: 'Bihar', lgdCode: '10', lgdNumericCode: '010', stateGateCode: '121', isoCode: 'BR' },
  { canonicalName: 'Chhattisgarh', lgdCode: '22', lgdNumericCode: '022', stateGateCode: '144', isoCode: 'CG' },
  { canonicalName: 'Delhi', lgdCode: '07', lgdNumericCode: '007', stateGateCode: '117', isoCode: 'DL' },
  { canonicalName: 'Goa', lgdCode: '30', lgdNumericCode: '030', stateGateCode: '151', isoCode: 'GA' },
  { canonicalName: 'Gujarat', lgdCode: '24', lgdNumericCode: '024', stateGateCode: '146', isoCode: 'GJ' },
  { canonicalName: 'Haryana', lgdCode: '06', lgdNumericCode: '006', stateGateCode: '116', isoCode: 'HR' },
  { canonicalName: 'Himachal Pradesh', lgdCode: '02', lgdNumericCode: '002', stateGateCode: '112', isoCode: 'HP' },
  { canonicalName: 'Jharkhand', lgdCode: '20', lgdNumericCode: '020', stateGateCode: '142', isoCode: 'JH' },
  { canonicalName: 'Karnataka', lgdCode: '29', lgdNumericCode: '029', stateGateCode: '149', isoCode: 'KA' },
  { canonicalName: 'Kerala', lgdCode: '32', lgdNumericCode: '032', stateGateCode: '153', isoCode: 'KL' },
  { canonicalName: 'Madhya Pradesh', lgdCode: '23', lgdNumericCode: '023', stateGateCode: '145', isoCode: 'MP' },
  { canonicalName: 'Maharashtra', lgdCode: '27', lgdNumericCode: '027', stateGateCode: '147', isoCode: 'MH' },
  { canonicalName: 'Manipur', lgdCode: '14', lgdNumericCode: '014', stateGateCode: '125', isoCode: 'MN' },
  { canonicalName: 'Meghalaya', lgdCode: '17', lgdNumericCode: '017', stateGateCode: '128', isoCode: 'ML' },
  { canonicalName: 'Mizoram', lgdCode: '15', lgdNumericCode: '015', stateGateCode: '126', isoCode: 'MZ' },
  { canonicalName: 'Nagaland', lgdCode: '13', lgdNumericCode: '013', stateGateCode: '124', isoCode: 'NL' },
  { canonicalName: 'Odisha', lgdCode: '21', lgdNumericCode: '021', stateGateCode: '143', isoCode: 'OD' },
  { canonicalName: 'Punjab', lgdCode: '03', lgdNumericCode: '003', stateGateCode: '113', isoCode: 'PB' },
  { canonicalName: 'Rajasthan', lgdCode: '08', lgdNumericCode: '008', stateGateCode: '118', isoCode: 'RJ' },
  { canonicalName: 'Sikkim', lgdCode: '11', lgdNumericCode: '011', stateGateCode: '122', isoCode: 'SK' },
  { canonicalName: 'Tamil Nadu', lgdCode: '33', lgdNumericCode: '033', stateGateCode: '154', isoCode: 'TN' },
  { canonicalName: 'Telangana', lgdCode: '36', lgdNumericCode: '036', stateGateCode: '157', isoCode: 'TS' },
  { canonicalName: 'Tripura', lgdCode: '16', lgdNumericCode: '016', stateGateCode: '127', isoCode: 'TR' },
  { canonicalName: 'Uttar Pradesh', lgdCode: '09', lgdNumericCode: '009', stateGateCode: '119', isoCode: 'UP' },
  { canonicalName: 'Uttarakhand', lgdCode: '05', lgdNumericCode: '005', stateGateCode: '115', isoCode: 'UK' },
  { canonicalName: 'West Bengal', lgdCode: '19', lgdNumericCode: '019', stateGateCode: '141', isoCode: 'WB' },
  { canonicalName: 'Andaman and Nicobar Islands', lgdCode: '35', lgdNumericCode: '035', stateGateCode: '156', isoCode: 'AN' },
  { canonicalName: 'Chandigarh', lgdCode: '04', lgdNumericCode: '004', stateGateCode: '114', isoCode: 'CH' },
  { canonicalName: 'Dadra and Nagar Haveli and Daman and Diu', lgdCode: '38', lgdNumericCode: '038', stateGateCode: '159', isoCode: 'DD' },
  { canonicalName: 'Jammu and Kashmir', lgdCode: '01', lgdNumericCode: '001', stateGateCode: '111', isoCode: 'JK' },
  { canonicalName: 'Ladakh', lgdCode: '37', lgdNumericCode: '037', stateGateCode: '158', isoCode: 'LA' },
  { canonicalName: 'Lakshadweep', lgdCode: '31', lgdNumericCode: '031', stateGateCode: '152', isoCode: 'LD' },
  { canonicalName: 'Puducherry', lgdCode: '34', lgdNumericCode: '034', stateGateCode: '155', isoCode: 'PY' },
  { canonicalName: 'Andaman & Nicobar Islands', lgdCode: '35', lgdNumericCode: '035', stateGateCode: '156', isoCode: 'AN' }
];

function getStateCodeInvitationCatalog_() {
  var list = [];
  var seen = {};
  for (var i = 0; i < CANONICAL_STATE_CATALOG_GAS.length; i++) {
    var entry = CANONICAL_STATE_CATALOG_GAS[i];
    if (seen[entry.lgdNumericCode]) continue;
    seen[entry.lgdNumericCode] = true;
    list.push(entry);
  }
  return list;
}

function resolveCanonicalStateEntryGas_(rawState) {
  if (!rawState || typeof rawState !== 'string') return null;
  var norm = rawState.trim().toLowerCase();
  if (!norm) return null;
  for (var i = 0; i < CANONICAL_STATE_CATALOG_GAS.length; i++) {
    var entry = CANONICAL_STATE_CATALOG_GAS[i];
    if (
      entry.canonicalName.toLowerCase() === norm ||
      entry.isoCode.toLowerCase() === norm ||
      entry.stateGateCode === norm ||
      entry.lgdNumericCode === norm
    ) {
      return entry;
    }
  }
  return null;
}

function sanitizeSheetCellText_(raw) {
  if (raw === null || raw === undefined) return '';
  var s = String(raw).replace(/[\r\n\t]+/g, ' ').trim();
  if (!s) return '';
  // Redact any accidental credential/OTP pattern before writing to Sheet cells
  s = s.replace(/ALN-[A-Z0-9-]+/gi, '[REDACTED_CODE]').replace(/\b\d{6}\b/g, '[REDACTED_OTP]');
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function sanitizeBridgeErrorDetail_(raw) {
  if (!raw) return '';
  var msg = typeof raw === 'string' ? raw : (raw.message ? String(raw.message) : String(raw));
  return msg
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/bearer\s+[a-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:secret|token|key|bridge|password|otp)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/ALN-[A-Z0-9-]+/gi, '[REDACTED_CODE]')
    .replace(/\b\d{6}\b/g, '[REDACTED_OTP]')
    .trim()
    .slice(0, 140);
}

function formatTimestampIst_(d) {
  try {
    if (typeof Utilities !== 'undefined' && Utilities && typeof Utilities.formatDate === 'function') {
      return Utilities.formatDate(d || new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm:ss') + ' IST';
    }
  } catch (e) {}
  return (d || new Date()).toISOString();
}

function isAppsScriptAuthError_(err) {
  var msg = err ? String(err.message || err) : '';
  return /Required permissions|do not have permission|Authorization is required/i.test(msg);
}

function resolveUserInfoEmailFromOAuthToken_() {
  if (typeof ScriptApp === 'undefined' || !ScriptApp || typeof ScriptApp.getOAuthToken !== 'function') {
    return '';
  }
  if (typeof UrlFetchApp === 'undefined' || !UrlFetchApp || typeof UrlFetchApp.fetch !== 'function') {
    return '';
  }
  var token = '';
  try {
    token = ScriptApp.getOAuthToken();
  } catch (tokErr) {
    if (isAppsScriptAuthError_(tokErr)) throw tokErr;
    Logger.log('ScriptApp.getOAuthToken() error: ' + tokErr);
    return '';
  }
  if (!token) return '';

  try {
    var resp = UrlFetchApp.fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      method: 'get',
      muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + token }
    });
    if (resp && typeof resp.getResponseCode === 'function' && resp.getResponseCode() === 200) {
      var parsed = JSON.parse(resp.getContentText() || '{}');
      if (parsed && parsed.email && parsed.verified_email !== false) {
        return String(parsed.email).trim().toLowerCase();
      }
    }
  } catch (infoErr) {
    Logger.log('OAuth userinfo email lookup error: ' + infoErr);
  }
  return '';
}

function getActiveInvitationSenderEmail_() {
  try {
    if (typeof Session !== 'undefined' && Session && typeof Session.getActiveUser === 'function') {
      var user = Session.getActiveUser();
      var email = user && typeof user.getEmail === 'function' ? user.getEmail() : '';
      if (email && String(email).trim()) {
        return String(email).trim().toLowerCase();
      }
    }
  } catch (err) {
    if (isAppsScriptAuthError_(err)) {
      // Allow Google Sheets / Apps Script to trigger the OAuth consent prompt when new scopes (e.g. userinfo.email) lack consent
      throw err;
    }
    Logger.log('Session.getActiveUser() lookup error: ' + err);
  }

  // Consumer @gmail.com Sheets fallback: uses ONLY caller's own OAuth token (never Session.getEffectiveUser())
  return resolveUserInfoEmailFromOAuthToken_();
}

function getInvitationBridgeConfig_() {
  var props = PropertiesService.getScriptProperties();
  var appEnv = props ? String(props.getProperty('APP_ENV') || '').trim().toLowerCase() : '';
  var rawBaseUrl = props ? String(props.getProperty('APP_BASE_URL') || '').trim() : '';
  var bridgeSecret = props ? String(props.getProperty('SHEET_INVITATION_BRIDGE_SECRET') || '').trim() : '';

  if (!rawBaseUrl || !/^https?:\/\//i.test(rawBaseUrl)) {
    return { valid: false, error: 'Script Property APP_BASE_URL is missing or invalid.' };
  }
  var cleanBaseUrl = rawBaseUrl.replace(/\/+$/, '');
  if (!bridgeSecret || bridgeSecret.length < 32) {
    return {
      valid: false,
      error: 'Script Property SHEET_INVITATION_BRIDGE_SECRET is missing or shorter than 32 characters.'
    };
  }

  var hostMatch = cleanBaseUrl.match(/^https?:\/\/([^/:?#]+)/i);
  var host = hostMatch ? hostMatch[1].toLowerCase() : '';
  if (appEnv === 'staging') {
    var looksStaging = false;
    for (var i = 0; i < STAGING_URL_HOSTS.length; i++) {
      if (host.indexOf(STAGING_URL_HOSTS[i]) !== -1) {
        looksStaging = true;
        break;
      }
    }
    if (!looksStaging) {
      return {
        valid: false,
        error: 'Safety check blocked calling a non-staging APP_BASE_URL while APP_ENV is staging.'
      };
    }
  }

  return {
    valid: true,
    appEnv: appEnv || 'production',
    appBaseUrl: cleanBaseUrl,
    bridgeSecret: bridgeSecret
  };
}

function callSheetBridgeApi_(bridgeConfig, path, payload) {
  var endpointUrl = bridgeConfig.appBaseUrl + path;
  var action = payload && typeof payload.action === 'string' ? payload.action.trim().toLowerCase() : '';
  var isIdempotentRead =
    action === 'list' ||
    action === 'delivery_log' ||
    action === 'preview' ||
    action === 'list_recipients' ||
    action === 'preview_welcome' ||
    action === 'preview_invitation';
  var maxAttempts = 2;
  var lastErr = null;
  var res = null;
  var statusCode = 0;
  var bodyText = '';
  var data = {};

  for (var attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      res = UrlFetchApp.fetch(endpointUrl, {
        method: 'post',
        contentType: 'application/json',
        muteHttpExceptions: true,
        headers: {
          'X-Invitation-Bridge-Secret': bridgeConfig.bridgeSecret
        },
        payload: JSON.stringify(payload || {})
      });
      statusCode = res.getResponseCode();
      bodyText = res.getContentText() || '';
      data = {};
      try {
        data = bodyText ? JSON.parse(bodyText) : {};
      } catch (parseErr) {
        if (statusCode >= 400 && bodyText) {
          data = { error: sanitizeBridgeErrorDetail_(bodyText) };
        }
      }

      if (isIdempotentRead && attempt < maxAttempts && (statusCode === 502 || statusCode === 503 || statusCode === 504)) {
        if (typeof Utilities !== 'undefined' && Utilities && typeof Utilities.sleep === 'function') {
          Utilities.sleep(350);
        }
        continue;
      }

      return {
        ok: statusCode >= 200 && statusCode < 300 && data.status === 'success',
        statusCode: statusCode,
        data: data
      };
    } catch (fetchErr) {
      if (isAppsScriptAuthError_(fetchErr)) {
        throw fetchErr;
      }
      lastErr = fetchErr;
      Logger.log('callSheetBridgeApi_ attempt ' + attempt + ' error (' + path + '): ' + sanitizeBridgeErrorDetail_(fetchErr));
      if (attempt < maxAttempts && typeof Utilities !== 'undefined' && Utilities && typeof Utilities.sleep === 'function') {
        Utilities.sleep(350);
      }
    }
  }

  throw new Error(sanitizeBridgeErrorDetail_(lastErr) || 'Network error contacting portal server.');
}

function getOrCreateInvitationLogSheet_(ss) {
  var logSheet = ss.getSheetByName(INVITATION_LOG_TAB_NAME);
  if (!logSheet) {
    logSheet = ss.insertSheet(INVITATION_LOG_TAB_NAME);
    logSheet.getRange(1, 1, 1, INVITATION_LOG_HEADERS.length).setValues([INVITATION_LOG_HEADERS]);
    if (typeof logSheet.setFrozenRows === 'function') {
      logSheet.setFrozenRows(1);
    }
  } else if (logSheet.getLastRow() === 0) {
    logSheet.getRange(1, 1, 1, INVITATION_LOG_HEADERS.length).setValues([INVITATION_LOG_HEADERS]);
    if (typeof logSheet.setFrozenRows === 'function') {
      logSheet.setFrozenRows(1);
    }
  }
  return logSheet;
}

function applyInvitationLogProtection_(logSheet) {
  try {
    if (!logSheet || typeof logSheet.getRange !== 'function') return;
    var headerRange = logSheet.getRange(1, 1, 1, INVITATION_LOG_HEADERS.length);
    if (typeof headerRange.protect === 'function') {
      var protection = headerRange.protect();
      if (protection && typeof protection.setDescription === 'function') {
        protection.setDescription('Staff Access Invitation / Delivery Log Header (UI guard only; authorization enforced on server)');
      }
      if (protection && typeof protection.setWarningOnly === 'function') {
        protection.setWarningOnly(true);
      }
    }
  } catch (err) {
    Logger.log('applyInvitationLogProtection_ skipped: ' + err);
  }
}

function appendInvitationLogRow_(ss, entry) {
  var lock = (typeof LockService !== 'undefined' && LockService)
    ? LockService.getScriptLock()
    : null;
  var hasLock = false;
  try {
    if (!ss) return;
    if (lock) {
      hasLock = lock.tryLock(5000);
    }
    var logSheet = getOrCreateInvitationLogSheet_(ss);
    // Zero plaintext invite codes, gate codes, OTPs, or secrets ever written to the log tab
    logSheet.appendRow([
      formatTimestampIst_(new Date()),
      sanitizeSheetCellText_(entry.senderEmail || 'UNIDENTIFIED'),
      sanitizeSheetCellText_(entry.recipientName || ''),
      sanitizeSheetCellText_(entry.recipientEmail || ''),
      sanitizeSheetCellText_(entry.state || ''),
      sanitizeSheetCellText_(entry.status || ''),
      sanitizeSheetCellText_(entry.detail || '')
    ]);
  } catch (err) {
    Logger.log('Failed to write Invitation Log row: ' + err);
  } finally {
    if (lock && hasLock) {
      try { lock.releaseLock(); } catch (rErr) {}
    }
  }
}

function showSheetToast_(ss, message) {
  try {
    if (ss && typeof ss.toast === 'function') {
      ss.toast(String(message || ''), 'Staff Access', 8);
    }
  } catch (err) {
    Logger.log('Spreadsheet toast failed: ' + err);
  }
}

function withBridgeContext_(_requireLock, fn) {
  var ss = null;
  try {
    ss = SpreadsheetApp.getActiveSpreadsheet();
  } catch (e) {}

  // Never hold global ScriptLock across outbound HTTPS bridge calls: Cloud Run may invoke
  // this script's doPost email gateway concurrently, so locking here causes a 30s deadlock.
  // Local Sheet log appends lock briefly inside appendInvitationLogRow_().
  var senderEmail = getActiveInvitationSenderEmail_();
  var bridgeConfig = getInvitationBridgeConfig_();
  return fn({ ss: ss, senderEmail: senderEmail, bridgeConfig: bridgeConfig });
}

/* ============================================================================
 * MENU ENTRYPOINTS (Preserved + Expanded 5-Item Staff Access Menu)
 * ==========================================================================*/

function menuOpenAdminAccessDialog_(initialMode, dialogTitle) {
  var ui = SpreadsheetApp.getUi();
  var template = HtmlService.createTemplateFromFile('AdminAccessDialog');
  var activeSender = getActiveInvitationSenderEmail_();
  var bridgeConfig = getInvitationBridgeConfig_();

  var contacts = [];
  var loadError = '';
  if (!activeSender) {
    loadError = 'Unable to verify your signed-in Google account email (Session.getActiveUser() returned empty).';
  } else if (!bridgeConfig.valid) {
    loadError = bridgeConfig.error;
  } else {
    try {
      var res = callSheetBridgeApi_(bridgeConfig, '/api/admin/leader-access/sheet-bridge', {
        actorEmail: activeSender,
        action: 'list'
      });
      if (res.ok) {
        contacts = Array.isArray(res.data.administrators) ? res.data.administrators : [];
      } else {
        loadError = (res.data && res.data.error)
          ? String(res.data.error)
          : ('Unable to load Administration contacts (HTTP ' + res.statusCode + ').');
      }
    } catch (err) {
      if (isAppsScriptAuthError_(err)) throw err;
      var listDetail = sanitizeBridgeErrorDetail_(err);
      Logger.log('menuOpenAdminAccessDialog_ list error: ' + listDetail);
      loadError = 'Unable to contact portal server to list allowlisted administrators.' + (listDetail ? (' (' + listDetail + ')') : '');
    }
  }

  template.adminContactsJson = JSON.stringify(contacts);
  template.activeSenderHint = activeSender || '';
  template.initialLoadErrorJson = JSON.stringify(loadError || '');
  template.initialMode = initialMode || 'send';

  var html = template.evaluate()
    .setWidth(560)
    .setHeight(640);
  ui.showModalDialog(html, dialogTitle || 'Send Administration Access Code');
}

function fetchAdminAccessContacts() {
  try {
    var activeSender = getActiveInvitationSenderEmail_();
    var bridgeConfig = getInvitationBridgeConfig_();
    if (!activeSender) {
      return {
        ok: false,
        status: 'DENIED_UNIDENTIFIED_SENDER',
        message: 'Unable to verify your signed-in Google account email. Re-authorize script permissions if prompted.',
        administrators: []
      };
    }
    if (!bridgeConfig.valid) {
      return { ok: false, status: 'CONFIG_ERROR', message: bridgeConfig.error, administrators: [] };
    }
    var res = callSheetBridgeApi_(bridgeConfig, '/api/admin/leader-access/sheet-bridge', {
      actorEmail: activeSender,
      action: 'list'
    });
    if (!res.ok) {
      return {
        ok: false,
        status: (res.data && res.data.code) || ('HTTP_' + res.statusCode),
        message: (res.data && res.data.error) || ('Unable to load Administration contacts (HTTP ' + res.statusCode + ').'),
        administrators: []
      };
    }
    return {
      ok: true,
      activeSender: activeSender,
      administrators: Array.isArray(res.data.administrators) ? res.data.administrators : []
    };
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    Logger.log('fetchAdminAccessContacts failure: ' + detail);
    return {
      ok: false,
      status: 'INTERNAL_ERROR',
      message: 'Unable to load Administration contacts.' + (detail ? (' (' + detail + ')') : ''),
      administrators: []
    };
  }
}

function menuOpenAdminAccessPreview() {
  menuOpenAdminAccessDialog_('preview', 'Administration: Preview Launch Welcome Email');
}

function menuOpenAdminAccessModal() {
  menuOpenAdminAccessDialog_('send', 'Send Administration Access Code');
}

function menuOpenStateDialog_(initialMode, dialogTitle) {
  var ui = SpreadsheetApp.getUi();
  try {
    var activeSs = SpreadsheetApp.getActiveSpreadsheet();
    if (activeSs) {
      buildHiddenStateCodesDirectory_(activeSs);
    }
  } catch (dirErr) {
    Logger.log('Skipped _State_Codes refresh on dialog open: ' + dirErr);
  }
  var template = HtmlService.createTemplateFromFile('StateInvitationDialog');
  template.stateCatalogJson = JSON.stringify(getStateCodeInvitationCatalog_().map(function(s) {
    return {
      canonicalName: s.canonicalName,
      stateGateCode: s.stateGateCode,
      lgdNumericCode: s.lgdNumericCode,
      isoCode: s.isoCode
    };
  }));
  template.activeSenderHint = getActiveInvitationSenderEmail_() || '';
  template.initialMode = initialMode || 'invite';

  var html = template.evaluate()
    .setWidth(580)
    .setHeight(660);
  ui.showModalDialog(html, dialogTitle || 'State Code Invitation');
}

function menuOpenStateWelcomePreview() {
  menuOpenStateDialog_('welcome_preview', 'State Team: Preview State Welcome Email');
}

function menuOpenStateCodeInvitation() {
  menuOpenStateDialog_('invite', 'State Code Invitation');
}

function menuViewInvitationDeliveryLog() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var logSheet = getOrCreateInvitationLogSheet_(ss);
  applyInvitationLogProtection_(logSheet);

  var syncedNote = '';
  try {
    var senderEmail = getActiveInvitationSenderEmail_();
    var bridgeConfig = getInvitationBridgeConfig_();
    if (senderEmail && bridgeConfig.valid) {
      var res = callSheetBridgeApi_(bridgeConfig, '/api/admin/state-team-invitations/sheet-bridge', {
        actorEmail: senderEmail,
        action: 'delivery_log'
      });
      if (res.ok && Array.isArray(res.data.records)) {
        syncedNote = ' (' + res.data.records.length + ' server delivery record(s) verified)';
      }
    }
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    Logger.log('Server delivery log check failed: ' + err);
  }

  if (typeof ss.setActiveSheet === 'function') {
    ss.setActiveSheet(logSheet);
  }
  var rowCount = Math.max(0, (typeof logSheet.getLastRow === 'function' ? logSheet.getLastRow() - 1 : 0));
  showSheetToast_(ss, 'Showing Invitation Log (' + rowCount + ' Sheet row(s))' + syncedNote + '. Note: hidden/protected tabs are UX only.');
  return {
    ok: true,
    sheetName: INVITATION_LOG_TAB_NAME,
    rowCount: rowCount
  };
}

/* ============================================================================
 * GOOGLE.SCRIPT.RUN HANDLERS — ADMINISTRATION WELCOME EMAILS
 * ==========================================================================*/

function submitAdminAccessPreview(formData) {
  try {
    return withBridgeContext_(false, function(ctx) {
      if (!ctx.senderEmail) {
        return { ok: false, status: 'DENIED_UNIDENTIFIED_SENDER', message: 'Unable to verify your signed-in Google account email.' };
      }
      if (!ctx.bridgeConfig.valid) {
        return { ok: false, status: 'CONFIG_ERROR', message: ctx.bridgeConfig.error };
      }

      var targets = (formData && Array.isArray(formData.targets)) ? formData.targets : [];
      if (!targets.length && formData && formData.targetEmail) {
        targets = [{ email: formData.targetEmail, id: formData.targetId || '' }];
      }

      var res = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/leader-access/sheet-bridge', {
        actorEmail: ctx.senderEmail,
        action: 'preview',
        targets: targets
      });
      if (!res.ok) {
        return {
          ok: false,
          status: (res.data && res.data.code) || ('HTTP_' + res.statusCode),
          message: (res.data && res.data.error) || ('Preview failed (HTTP ' + res.statusCode + ').')
        };
      }
      return {
        ok: true,
        preview: res.data.preview
      };
    });
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    Logger.log('submitAdminAccessPreview failure: ' + detail);
    return {
      ok: false,
      status: 'INTERNAL_ERROR',
      message: 'Unable to render Administration email preview.' + (detail ? (' (' + detail + ')') : '')
    };
  }
}

function submitAdminAccessDispatch(formData) {
  try {
    return withBridgeContext_(true, function(ctx) {
      var isBatch = formData && Array.isArray(formData.targets);
      var targetEmail = formData && typeof formData.targetEmail === 'string'
        ? formData.targetEmail.trim().toLowerCase()
        : '';
      var targetId = formData && typeof formData.targetId === 'string'
        ? formData.targetId.trim()
        : '';

      if (!ctx.senderEmail) {
        var unauthMsg = 'Unable to verify your signed-in Google account email (Session.getActiveUser() returned empty).';
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: 'UNIDENTIFIED',
          recipientName: 'Administration',
          recipientEmail: targetEmail || (isBatch && formData.targets[0] ? formData.targets[0].email : ''),
          state: 'ADMINISTRATION',
          status: 'DENIED_UNIDENTIFIED_SENDER',
          detail: 'Empty Session.getActiveUser() email'
        });
        showSheetToast_(ctx.ss, unauthMsg);
        return { ok: false, status: 'DENIED_UNIDENTIFIED_SENDER', message: unauthMsg };
      }

      if (!ctx.bridgeConfig.valid) {
        showSheetToast_(ctx.ss, ctx.bridgeConfig.error);
        return { ok: false, status: 'CONFIG_ERROR', message: ctx.bridgeConfig.error };
      }

      if (isBatch) {
        if (!formData.targets.length) {
          return { ok: false, status: 'VALIDATION_ERROR', message: 'Select at least one authorised Administrator.' };
        }
        var batchRes = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/leader-access/sheet-bridge', {
          actorEmail: ctx.senderEmail,
          action: 'send',
          targets: formData.targets,
          confirmedPreview: Boolean(formData.confirmedPreview),
          allowDuplicateResend: Boolean(formData.allowDuplicateResend),
          retryDeliveryId: formData.retryDeliveryId || undefined
        });

        if (!batchRes.ok) {
          var batchErr = (batchRes.data && batchRes.data.error)
            ? String(batchRes.data.error)
            : ('Server rejected request (HTTP ' + batchRes.statusCode + ').');
          var batchFailStatus = (batchRes.data && batchRes.data.code)
            ? String(batchRes.data.code)
            : ('HTTP_' + batchRes.statusCode);
          appendInvitationLogRow_(ctx.ss, {
            senderEmail: ctx.senderEmail,
            recipientName: 'Administration Batch',
            recipientEmail: formData.targets.map(function(t) { return t.email; }).join(', '),
            state: 'ADMINISTRATION',
            status: batchFailStatus,
            detail: batchErr
          });
          showSheetToast_(ctx.ss, batchErr);
          return { ok: false, status: batchFailStatus, message: batchErr };
        }

        var outcomes = Array.isArray(batchRes.data.outcomes) ? batchRes.data.outcomes : [];
        for (var i = 0; i < outcomes.length; i++) {
          var item = outcomes[i];
          appendInvitationLogRow_(ctx.ss, {
            senderEmail: ctx.senderEmail,
            recipientName: item.recipientName || 'Administration',
            recipientEmail: item.recipientEmail || '',
            state: 'ADMINISTRATION',
            status: item.status === 'SENT' ? 'ADMIN_WELCOME_SENT' : String(item.status || 'UNKNOWN'),
            detail: item.error
              ? String(item.error)
              : ('Dispatched via server (attempt #' + (item.attemptNumber || 1) + ', code not stored)')
          });
        }
        var summaryMsg = 'Administration Welcome: ' + (batchRes.data.sentCount || 0) + ' sent, ' +
          (batchRes.data.skippedDuplicateCount || 0) + ' duplicate skipped, ' +
          (batchRes.data.failedCount || 0) + ' failed.';
        showSheetToast_(ctx.ss, summaryMsg);
        return {
          ok: true,
          status: 'BATCH_COMPLETE',
          message: summaryMsg,
          sentCount: batchRes.data.sentCount || 0,
          failedCount: batchRes.data.failedCount || 0,
          skippedDuplicateCount: batchRes.data.skippedDuplicateCount || 0,
          outcomes: outcomes
        };
      }

      if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        var emailErr = 'Please select an authorised Programme Administrator.';
        showSheetToast_(ctx.ss, emailErr);
        return { ok: false, status: 'VALIDATION_ERROR', message: emailErr };
      }

      var res = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/leader-access/sheet-bridge', {
        actorEmail: ctx.senderEmail,
        action: 'send',
        targetEmail: targetEmail,
        targetId: targetId
      });
      var data = res.data || {};

      if (!res.ok) {
        var errMsg = (data && data.error) ? String(data.error) : ('Server rejected request (HTTP ' + res.statusCode + ').');
        var failStatus = (data && data.code) ? String(data.code) : ('HTTP_' + res.statusCode);
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: data.recipientName || 'Administration',
          recipientEmail: targetEmail,
          state: 'ADMINISTRATION',
          status: failStatus,
          detail: errMsg
        });
        showSheetToast_(ctx.ss, errMsg);
        return { ok: false, status: failStatus, message: errMsg };
      }

      var successMsg = 'Administration access code dispatched to ' + (data.deliveredTo || targetEmail) + '.';
      appendInvitationLogRow_(ctx.ss, {
        senderEmail: ctx.senderEmail,
        recipientName: data.recipientName || 'Administration',
        recipientEmail: data.deliveredTo || targetEmail,
        state: 'ADMINISTRATION',
        status: 'ADMIN_CODE_SENT',
        detail: 'Dispatched via app email gateway (code not stored)'
      });
      showSheetToast_(ctx.ss, successMsg);

      return {
        ok: true,
        status: 'ADMIN_CODE_SENT',
        message: successMsg,
        deliveredTo: data.deliveredTo || targetEmail,
        recipientName: data.recipientName || ''
      };
    });
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    var unexpectedErr = 'Unexpected error while dispatching Administration access code.' + (detail ? (' (' + detail + ')') : '');
    Logger.log('submitAdminAccessDispatch failure: ' + detail);
    return { ok: false, status: 'INTERNAL_ERROR', message: unexpectedErr };
  }
}

function submitAddAdministrator(formData) {
  try {
    return withBridgeContext_(true, function(ctx) {
      var fullName = formData && typeof formData.fullName === 'string' ? formData.fullName.trim() : '';
      var email = formData && typeof formData.email === 'string' ? formData.email.trim().toLowerCase() : '';
      var title = formData && typeof formData.title === 'string' ? formData.title.trim() : '';
      var sendWelcomeEmail = !(formData && formData.sendWelcomeEmail === false);

      if (!ctx.senderEmail) {
        return { ok: false, status: 'DENIED_UNIDENTIFIED_SENDER', message: 'Unable to verify your signed-in Google account email.' };
      }
      if (!ctx.bridgeConfig.valid) {
        return { ok: false, status: 'CONFIG_ERROR', message: ctx.bridgeConfig.error };
      }
      if (fullName.length < 2) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please enter the Administrator full name (at least 2 characters).' };
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please enter a valid Administrator email address.' };
      }

      var res = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/leader-access/sheet-bridge', {
        actorEmail: ctx.senderEmail,
        action: 'add_admin',
        fullName: fullName,
        email: email,
        title: title || 'Programme Administrator',
        sendWelcomeEmail: sendWelcomeEmail
      });
      var data = res.data || {};
      if (!res.ok) {
        var failCode = (data && data.code) ? String(data.code) : ('HTTP_' + res.statusCode);
        var failErr = (data && data.error) ? String(data.error) : ('Failed to add administrator (HTTP ' + res.statusCode + ').');
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: fullName,
          recipientEmail: email,
          state: 'ADMINISTRATION',
          status: failCode,
          detail: failErr
        });
        showSheetToast_(ctx.ss, failErr);
        return { ok: false, status: failCode, message: failErr };
      }

      var mailStatus = data.emailOutcome && data.emailOutcome.status ? String(data.emailOutcome.status) : (sendWelcomeEmail ? 'UNKNOWN' : 'NOT_SENT');
      var okMsg = 'Added Administrator ' + fullName + ' (' + email + ').' +
        (sendWelcomeEmail ? (' Welcome email status: ' + mailStatus + '.') : '');
      appendInvitationLogRow_(ctx.ss, {
        senderEmail: ctx.senderEmail,
        recipientName: fullName,
        recipientEmail: email,
        state: 'ADMINISTRATION',
        status: 'ADMIN_PROVISIONED',
        detail: okMsg
      });
      showSheetToast_(ctx.ss, okMsg);
      return {
        ok: true,
        status: 'ADMIN_PROVISIONED',
        message: okMsg,
        administrator: data.administrator,
        administrators: Array.isArray(data.administrators) ? data.administrators : []
      };
    });
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    Logger.log('submitAddAdministrator failure: ' + detail);
    return {
      ok: false,
      status: 'INTERNAL_ERROR',
      message: 'Unexpected error while adding Administrator.' + (detail ? (' (' + detail + ')') : '')
    };
  }
}

function submitAddStateTeamMember(formData) {
  try {
    return withBridgeContext_(true, function(ctx) {
      var firstName = formData && typeof formData.firstName === 'string' ? formData.firstName.trim() : '';
      var lastName = formData && typeof formData.lastName === 'string' ? formData.lastName.trim() : '';
      var workEmail = formData && typeof formData.workEmail === 'string' ? formData.workEmail.trim().toLowerCase() : '';
      var assignedState = resolveCanonicalStateEntryGas_(formData && formData.assignedState);
      var organization = formData && typeof formData.organization === 'string' ? formData.organization.trim() : '';
      var dispatchMode = formData && formData.dispatchMode === 'issue_invitation' ? 'issue_invitation' : 'approve_and_welcome';

      if (!ctx.senderEmail) {
        return { ok: false, status: 'DENIED_UNIDENTIFIED_SENDER', message: 'Unable to verify your signed-in Google account email.' };
      }
      if (!ctx.bridgeConfig.valid) {
        return { ok: false, status: 'CONFIG_ERROR', message: ctx.bridgeConfig.error };
      }
      if (firstName.length < 2) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please enter First Name (at least 2 characters).' };
      }
      if (!workEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(workEmail)) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please enter a valid coordinator Email address.' };
      }
      if (!assignedState) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please select a State / Union Territory.' };
      }
      if (organization.length < 2) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please enter Organization / Partner / SR (at least 2 characters).' };
      }

      var res = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/state-team-invitations/sheet-bridge', {
        actorEmail: ctx.senderEmail,
        action: 'add_member',
        firstName: firstName,
        lastName: lastName,
        workEmail: workEmail,
        assignedState: assignedState.canonicalName,
        organization: organization,
        dispatchMode: dispatchMode
      });
      var data = res.data || {};
      if (!res.ok) {
        var failCode = (data && data.code) ? String(data.code) : ('HTTP_' + res.statusCode);
        var failErr = (data && data.error) ? String(data.error) : ('Failed to add State Team member (HTTP ' + res.statusCode + ').');
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: (firstName + ' ' + lastName).trim(),
          recipientEmail: workEmail,
          state: assignedState.canonicalName,
          status: failCode,
          detail: failErr
        });
        showSheetToast_(ctx.ss, failErr);
        return { ok: false, status: failCode, message: failErr };
      }

      var fullName = (firstName + ' ' + lastName).trim();
      var okMsg = (dispatchMode === 'approve_and_welcome'
        ? 'Approved ' + fullName + ' (' + organization + ') for ' + assignedState.canonicalName
        : 'Issued single-use invitation to ' + fullName + ' (' + organization + ') for ' + assignedState.canonicalName) +
        (data.emailDispatched ? ' & emailed Gate Code.' : ' (email delivery failed; check server logs).');
      appendInvitationLogRow_(ctx.ss, {
        senderEmail: ctx.senderEmail,
        recipientName: fullName,
        recipientEmail: workEmail,
        state: assignedState.canonicalName,
        status: dispatchMode === 'approve_and_welcome' ? 'STATE_MEMBER_APPROVED' : 'STATE_MEMBER_INVITED',
        detail: 'Org: ' + organization + ' | Email dispatched: ' + Boolean(data.emailDispatched)
      });
      showSheetToast_(ctx.ss, okMsg);
      return {
        ok: true,
        status: data.memberStatus || 'APPROVED',
        message: okMsg,
        stateName: assignedState.canonicalName,
        stateGateCode: assignedState.stateGateCode,
        emailDispatched: Boolean(data.emailDispatched)
      };
    });
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    Logger.log('submitAddStateTeamMember failure: ' + detail);
    return {
      ok: false,
      status: 'INTERNAL_ERROR',
      message: 'Unexpected error while adding State Team member.' + (detail ? (' (' + detail + ')') : '')
    };
  }
}

/* ============================================================================
 * GOOGLE.SCRIPT.RUN HANDLERS — STATE TEAM WELCOME & INVITATIONS
 * ==========================================================================*/

function fetchStateWelcomeRecipients(assignedState) {
  try {
    return withBridgeContext_(false, function(ctx) {
      if (!ctx.senderEmail) {
        return { ok: false, status: 'DENIED_UNIDENTIFIED_SENDER', message: 'Unable to verify your signed-in Google account email.' };
      }
      if (!ctx.bridgeConfig.valid) {
        return { ok: false, status: 'CONFIG_ERROR', message: ctx.bridgeConfig.error };
      }
      var resolved = resolveCanonicalStateEntryGas_(assignedState);
      if (!resolved) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please select a valid State or Union Territory.' };
      }
      var res = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/state-team-invitations/sheet-bridge', {
        actorEmail: ctx.senderEmail,
        action: 'list_recipients',
        assignedState: resolved.canonicalName
      });
      if (!res.ok) {
        return {
          ok: false,
          status: (res.data && res.data.code) || ('HTTP_' + res.statusCode),
          message: (res.data && res.data.error) || 'Failed to load state recipients.'
        };
      }
      return {
        ok: true,
        stateName: res.data.stateName,
        stateIsoCode: res.data.stateIsoCode,
        stateGateCode: res.data.stateGateCode,
        recipients: Array.isArray(res.data.recipients) ? res.data.recipients : []
      };
    });
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    Logger.log('fetchStateWelcomeRecipients failure: ' + detail);
    return {
      ok: false,
      status: 'INTERNAL_ERROR',
      message: 'Error loading State Team recipients.' + (detail ? (' (' + detail + ')') : '')
    };
  }
}

function submitStateWelcomePreview(formData) {
  try {
    return withBridgeContext_(false, function(ctx) {
      if (!ctx.senderEmail) {
        return { ok: false, status: 'DENIED_UNIDENTIFIED_SENDER', message: 'Unable to verify your signed-in Google account email.' };
      }
      if (!ctx.bridgeConfig.valid) {
        return { ok: false, status: 'CONFIG_ERROR', message: ctx.bridgeConfig.error };
      }
      var resolved = resolveCanonicalStateEntryGas_(formData && formData.assignedState);
      if (!resolved) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please select a valid State or Union Territory.' };
      }
      var targetEmails = (formData && Array.isArray(formData.targetEmails)) ? formData.targetEmails : [];
      var recipientNames = (formData && formData.recipientNames && typeof formData.recipientNames === 'object')
        ? formData.recipientNames
        : undefined;
      var res = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/state-team-invitations/sheet-bridge', {
        actorEmail: ctx.senderEmail,
        action: 'preview_welcome',
        assignedState: resolved.canonicalName,
        targetEmails: targetEmails,
        recipientNames: recipientNames
      });
      if (!res.ok) {
        return {
          ok: false,
          status: (res.data && res.data.code) || ('HTTP_' + res.statusCode),
          message: (res.data && res.data.error) || 'Preview failed.'
        };
      }
      return { ok: true, preview: res.data.preview };
    });
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    Logger.log('submitStateWelcomePreview failure: ' + detail);
    return {
      ok: false,
      status: 'INTERNAL_ERROR',
      message: 'Error rendering State welcome preview.' + (detail ? (' (' + detail + ')') : '')
    };
  }
}

function submitStateWelcomeDispatch(formData) {
  try {
    return withBridgeContext_(true, function(ctx) {
      var resolved = resolveCanonicalStateEntryGas_(formData && formData.assignedState);
      var targetEmails = (formData && Array.isArray(formData.targetEmails)) ? formData.targetEmails : [];

      if (!ctx.senderEmail) {
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: 'UNIDENTIFIED',
          recipientName: 'State Team Welcome',
          recipientEmail: targetEmails.join(', '),
          state: resolved ? resolved.canonicalName : '',
          status: 'DENIED_UNIDENTIFIED_SENDER',
          detail: 'Empty Session.getActiveUser() email'
        });
        return { ok: false, status: 'DENIED_UNIDENTIFIED_SENDER', message: 'Unable to verify your signed-in Google account email.' };
      }
      if (!ctx.bridgeConfig.valid) {
        showSheetToast_(ctx.ss, ctx.bridgeConfig.error);
        return { ok: false, status: 'CONFIG_ERROR', message: ctx.bridgeConfig.error };
      }
      if (!resolved) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please select a valid State or Union Territory.' };
      }

      var res = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/state-team-invitations/sheet-bridge', {
        actorEmail: ctx.senderEmail,
        action: 'send_welcome',
        assignedState: resolved.canonicalName,
        targetEmails: targetEmails,
        recipientNames: (formData && formData.recipientNames && typeof formData.recipientNames === 'object')
          ? formData.recipientNames
          : undefined,
        confirmedPreview: Boolean(formData && formData.confirmedPreview),
        allowDuplicateResend: Boolean(formData && formData.allowDuplicateResend),
        retryDeliveryId: formData && formData.retryDeliveryId ? String(formData.retryDeliveryId) : undefined
      });
      var data = res.data || {};
      if (!res.ok) {
        var errMsg = (data && data.error) ? String(data.error) : ('Server rejected State welcome request (HTTP ' + res.statusCode + ').');
        var failStatus = (data && data.code) ? String(data.code) : ('HTTP_' + res.statusCode);
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: 'State Team Welcome',
          recipientEmail: targetEmails.join(', '),
          state: resolved.canonicalName,
          status: failStatus,
          detail: errMsg
        });
        showSheetToast_(ctx.ss, errMsg);
        return { ok: false, status: failStatus, message: errMsg };
      }

      var outcomes = Array.isArray(data.outcomes) ? data.outcomes : [];
      for (var i = 0; i < outcomes.length; i++) {
        var item = outcomes[i];
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: item.recipientName || '',
          recipientEmail: item.recipientEmail || '',
          state: resolved.canonicalName,
          status: item.status === 'SENT' ? 'STATE_WELCOME_SENT' : String(item.status || 'UNKNOWN'),
          detail: item.error
            ? String(item.error)
            : ('Individualized welcome dispatched (attempt #' + (item.attemptNumber || 1) + ', zero OTP logged)')
        });
      }
      var summaryMsg = resolved.canonicalName + ' Welcome: ' + (data.sentCount || 0) + ' sent, ' +
        (data.skippedDuplicateCount || 0) + ' duplicate skipped, ' + (data.failedCount || 0) + ' failed.';
      showSheetToast_(ctx.ss, summaryMsg);
      return {
        ok: true,
        status: 'BATCH_COMPLETE',
        message: summaryMsg,
        stateName: resolved.canonicalName,
        sentCount: data.sentCount || 0,
        failedCount: data.failedCount || 0,
        skippedDuplicateCount: data.skippedDuplicateCount || 0,
        outcomes: outcomes
      };
    });
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    Logger.log('submitStateWelcomeDispatch failure: ' + detail);
    return {
      ok: false,
      status: 'INTERNAL_ERROR',
      message: 'Unexpected error while sending State Team welcome email.' + (detail ? (' (' + detail + ')') : '')
    };
  }
}

function submitStateInvitationPreview(formData) {
  try {
    return withBridgeContext_(false, function(ctx) {
      if (!ctx.senderEmail) {
        return { ok: false, status: 'DENIED_UNIDENTIFIED_SENDER', message: 'Unable to verify your signed-in Google account email.' };
      }
      if (!ctx.bridgeConfig.valid) {
        return { ok: false, status: 'CONFIG_ERROR', message: ctx.bridgeConfig.error };
      }
      var resolved = resolveCanonicalStateEntryGas_(formData && formData.assignedState);
      if (!resolved) {
        return { ok: false, status: 'VALIDATION_ERROR', message: 'Please select a valid State or Union Territory.' };
      }
      var res = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/state-team-invitations/sheet-bridge', {
        actorEmail: ctx.senderEmail,
        action: 'preview_invitation',
        recipientName: (formData && formData.recipientName) || '',
        recipientEmail: (formData && formData.recipientEmail) || '',
        assignedState: resolved.canonicalName
      });
      if (!res.ok) {
        return {
          ok: false,
          status: (res.data && res.data.code) || ('HTTP_' + res.statusCode),
          message: (res.data && res.data.error) || 'Preview failed.'
        };
      }
      return { ok: true, preview: res.data.preview };
    });
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    Logger.log('submitStateInvitationPreview failure: ' + detail);
    return {
      ok: false,
      status: 'INTERNAL_ERROR',
      message: 'Error generating invitation preview.' + (detail ? (' (' + detail + ')') : '')
    };
  }
}

function submitStateCodeInvitation(formData) {
  try {
    return withBridgeContext_(true, function(ctx) {
      var recipientName = formData && typeof formData.recipientName === 'string'
        ? formData.recipientName.replace(/[\r\n\t]+/g, ' ').trim()
        : '';
      var recipientEmail = formData && typeof formData.recipientEmail === 'string'
        ? formData.recipientEmail.trim().toLowerCase()
        : '';
      var rawState = formData && typeof formData.assignedState === 'string'
        ? formData.assignedState.trim()
        : '';
      var organization = formData && typeof formData.organization === 'string'
        ? formData.organization.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120)
        : '';
      var resolvedState = resolveCanonicalStateEntryGas_(rawState);

      if (!ctx.senderEmail) {
        var unauthMsg = 'Unable to verify your signed-in Google account email (Session.getActiveUser() returned empty). Only authorised administrators with one-time script authorisation in a verified domain/account can send invitations.';
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: 'UNIDENTIFIED',
          recipientName: recipientName,
          recipientEmail: recipientEmail,
          state: resolvedState ? resolvedState.canonicalName : rawState,
          status: 'DENIED_UNIDENTIFIED_SENDER',
          detail: 'Empty Session.getActiveUser() email'
        });
        showSheetToast_(ctx.ss, unauthMsg);
        return { ok: false, status: 'DENIED_UNIDENTIFIED_SENDER', message: unauthMsg };
      }

      if (!recipientName || recipientName.length < 2 || recipientName.length > 120) {
        var nameErr = 'Recipient name must be between 2 and 120 characters.';
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: recipientName,
          recipientEmail: recipientEmail,
          state: resolvedState ? resolvedState.canonicalName : rawState,
          status: 'VALIDATION_ERROR',
          detail: nameErr
        });
        showSheetToast_(ctx.ss, nameErr);
        return { ok: false, status: 'VALIDATION_ERROR', message: nameErr };
      }

      if (!recipientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
        var emailErr = 'Please enter a valid recipient work email address.';
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: recipientName,
          recipientEmail: recipientEmail,
          state: resolvedState ? resolvedState.canonicalName : rawState,
          status: 'VALIDATION_ERROR',
          detail: emailErr
        });
        showSheetToast_(ctx.ss, emailErr);
        return { ok: false, status: 'VALIDATION_ERROR', message: emailErr };
      }

      if (!resolvedState) {
        var stateErr = 'Please select a valid State or Union Territory from the list.';
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: recipientName,
          recipientEmail: recipientEmail,
          state: rawState,
          status: 'VALIDATION_ERROR',
          detail: stateErr
        });
        showSheetToast_(ctx.ss, stateErr);
        return { ok: false, status: 'VALIDATION_ERROR', message: stateErr };
      }

      if (!ctx.bridgeConfig.valid) {
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: recipientName,
          recipientEmail: recipientEmail,
          state: resolvedState.canonicalName,
          status: 'CONFIG_ERROR',
          detail: ctx.bridgeConfig.error
        });
        showSheetToast_(ctx.ss, ctx.bridgeConfig.error);
        return { ok: false, status: 'CONFIG_ERROR', message: ctx.bridgeConfig.error };
      }

      var payload = {
        actorEmail: ctx.senderEmail,
        action: 'issue_invitation',
        recipientName: recipientName,
        recipientEmail: recipientEmail,
        assignedState: resolvedState.canonicalName
      };
      if (organization) {
        payload.organization = organization;
      }
      var res = callSheetBridgeApi_(ctx.bridgeConfig, '/api/admin/state-team-invitations/sheet-bridge', payload);
      var data = res.data || {};

      if (!res.ok) {
        var errMsg = (data && data.error) ? String(data.error) : ('Server rejected request (HTTP ' + res.statusCode + ').');
        var failStatus = (data && data.code) ? String(data.code) : ('HTTP_' + res.statusCode);
        appendInvitationLogRow_(ctx.ss, {
          senderEmail: ctx.senderEmail,
          recipientName: recipientName,
          recipientEmail: recipientEmail,
          state: resolvedState.canonicalName,
          status: failStatus,
          detail: errMsg
        });
        showSheetToast_(ctx.ss, errMsg);
        return { ok: false, status: failStatus, message: errMsg };
      }

      var quotaPart = typeof data.remainingDailyQuota === 'number'
        ? (' Remaining MailApp daily quota: ' + data.remainingDailyQuota + '.')
        : '';
      var successMsg = 'Invitation emailed privately to ' + recipientEmail + ' for ' + resolvedState.canonicalName + '.' + quotaPart;

      appendInvitationLogRow_(ctx.ss, {
        senderEmail: ctx.senderEmail,
        recipientName: recipientName,
        recipientEmail: recipientEmail,
        state: resolvedState.canonicalName,
        status: 'INVITED',
        detail: 'Invitation ID: ' + ((data.invitation && data.invitation.id) || 'recorded') + quotaPart
      });
      showSheetToast_(ctx.ss, successMsg);

      return {
        ok: true,
        status: 'INVITED',
        message: successMsg,
        assignedState: resolvedState.canonicalName,
        stateGateCode: resolvedState.stateGateCode,
        lgdNumericCode: resolvedState.lgdNumericCode,
        remainingDailyQuota: typeof data.remainingDailyQuota === 'number' ? data.remainingDailyQuota : null,
        adminNotifiedCount: typeof data.adminNotifiedCount === 'number' ? data.adminNotifiedCount : null
      };
    });
  } catch (err) {
    if (isAppsScriptAuthError_(err)) throw err;
    var detail = sanitizeBridgeErrorDetail_(err);
    var unexpectedErr = 'Unexpected error while sending invitation. Please retry or check logs.' + (detail ? (' (' + detail + ')') : '');
    Logger.log('submitStateCodeInvitation failure: ' + detail);
    return { ok: false, status: 'INTERNAL_ERROR', message: unexpectedErr };
  }
}

/* ============================================================================
 * HIDDEN COMIC-THEMED STATE CODES DIRECTORY (_State_Codes)
 * ==========================================================================*/

var HIDDEN_STATE_CODES_TAB_NAME = '_State_Codes';

var STATE_ZONE_DIRECTORY_GROUPS = [
  {
    title: 'NORTH INDIA',
    headerBg: '#FF3B5C',
    headerText: '#FFFFFF',
    subHeaderBg: '#FFE4E6',
    rowBgEven: '#FFF1F2',
    rowBgOdd: '#FFFFFF',
    states: ['Jammu and Kashmir', 'Himachal Pradesh', 'Punjab', 'Uttarakhand', 'Haryana', 'Delhi']
  },
  {
    title: 'WEST & CENTRAL INDIA',
    headerBg: '#0891B2',
    headerText: '#FFFFFF',
    subHeaderBg: '#CFFAFE',
    rowBgEven: '#ECFEFF',
    rowBgOdd: '#FFFFFF',
    states: ['Rajasthan', 'Chhattisgarh', 'Madhya Pradesh', 'Gujarat', 'Maharashtra', 'Goa']
  },
  {
    title: 'SOUTH INDIA',
    headerBg: '#7C3AED',
    headerText: '#FFFFFF',
    subHeaderBg: '#EDE9FE',
    rowBgEven: '#F5F3FF',
    rowBgOdd: '#FFFFFF',
    states: ['Andhra Pradesh', 'Karnataka', 'Kerala', 'Tamil Nadu', 'Telangana']
  },
  {
    title: 'EAST INDIA',
    headerBg: '#EA580C',
    headerText: '#FFFFFF',
    subHeaderBg: '#FFEDD5',
    rowBgEven: '#FFF7ED',
    rowBgOdd: '#FFFFFF',
    states: ['Uttar Pradesh', 'Bihar', 'Sikkim', 'West Bengal', 'Jharkhand', 'Odisha']
  },
  {
    title: 'NORTH-EAST INDIA',
    headerBg: '#059669',
    headerText: '#FFFFFF',
    subHeaderBg: '#D1FAE5',
    rowBgEven: '#ECFDF5',
    rowBgOdd: '#FFFFFF',
    states: ['Arunachal Pradesh', 'Nagaland', 'Manipur', 'Mizoram', 'Tripura', 'Meghalaya', 'Assam']
  },
  {
    title: 'UNION TERRITORIES',
    headerBg: '#D97706',
    headerText: '#FFFFFF',
    subHeaderBg: '#FEF3C7',
    rowBgEven: '#FEFCE8',
    rowBgOdd: '#FFFFFF',
    states: [
      'Chandigarh',
      'Lakshadweep',
      'Puducherry',
      'Andaman and Nicobar Islands',
      'Ladakh',
      'Dadra and Nagar Haveli and Daman and Diu'
    ]
  }
];

function safeStyleRange_(range, fn) {
  if (!range) return;
  try {
    fn(range);
  } catch (ignored) {}
}

/**
 * Builds or refreshes the hidden `_State_Codes` directory tab in a crisp Comic-Book layout
 * with dedicated spacer columns between every single state column (`State / UT`, `PIN`, `ISO`)
 * and across regional zone cards. Never writes any Administration code or secret.
 */
function buildHiddenStateCodesDirectory_(ss) {
  if (!ss) return null;
  var existing = typeof ss.getSheetByName === 'function' ? ss.getSheetByName(HIDDEN_STATE_CODES_TAB_NAME) : null;
  var dirSheet = existing || (typeof ss.insertSheet === 'function' ? ss.insertSheet(HIDDEN_STATE_CODES_TAB_NAME) : null);
  if (!dirSheet) return null;

  var catalog = getStateCodeInvitationCatalog_();
  var byCanonical = {};
  for (var i = 0; i < catalog.length; i++) {
    byCanonical[catalog[i].canonicalName] = catalog[i];
  }

  var TOTAL_COLS = 19; // A: margin, B-F: Zone L, G: gap, H-L: Zone M, M: gap, N-R: Zone R, S: margin
  var maxTier1Len = Math.max(
    STATE_ZONE_DIRECTORY_GROUPS[0].states.length,
    STATE_ZONE_DIRECTORY_GROUPS[1].states.length,
    STATE_ZONE_DIRECTORY_GROUPS[2].states.length
  );
  var maxTier2Len = Math.max(
    STATE_ZONE_DIRECTORY_GROUPS[3].states.length,
    STATE_ZONE_DIRECTORY_GROUPS[4].states.length,
    STATE_ZONE_DIRECTORY_GROUPS[5].states.length
  );

  // Layout row offsets:
  // Row 1: top canvas padding
  // Row 2: Hero Title Banner
  // Row 3: Comic Subtitle Strip
  // Row 4: canvas spacer
  // Tier 1 Header = Row 5, Subheader = Row 6, States = Rows 7..(6+maxTier1Len)
  // Divider row = 7 + maxTier1Len
  // Tier 2 Header = 8 + maxTier1Len, Subheader = 9 + maxTier1Len, States = (10+maxTier1Len)..
  // Footer = last
  var tier1HeaderRow = 5;
  var tier1SubRow = 6;
  var tier1DataStart = 7;
  var midSpacerRow = tier1DataStart + maxTier1Len;
  var tier2HeaderRow = midSpacerRow + 1;
  var tier2SubRow = tier2HeaderRow + 1;
  var tier2DataStart = tier2SubRow + 1;
  var footerSpacerRow = tier2DataStart + maxTier2Len;
  var footerRow = footerSpacerRow + 1;
  var totalRows = footerRow + 1;

  if (typeof dirSheet.clear === 'function') {
    dirSheet.clear();
  }
  if (typeof dirSheet.setTabColor === 'function') {
    dirSheet.setTabColor('#FACC15');
  }
  if (typeof dirSheet.setHiddenGridlines === 'function') {
    dirSheet.setHiddenGridlines(true);
  }

  // Build value grid cleanly in one batch write for speed and sandbox compatibility
  var grid = [];
  for (var r = 0; r < totalRows; r++) {
    var rowArr = [];
    for (var c = 0; c < TOTAL_COLS; c++) {
      rowArr.push('');
    }
    grid.push(rowArr);
  }

  grid[1][1] = 'STATES & UNION TERRITORIES GATE CODE DIRECTORY  ★  COMIC REFERENCE BOARD';
  grid[2][1] = 'All 36 Zero-Free State Gate Codes (111–159, excluding 13x) Organized by Zone  ·  Tap on Numbered Heart (/app) OR enter on /staff/state/<iso> (No Admin Codes Stored Here)';

  var cardStartCols = [2, 8, 14]; // B, H, N (1-indexed); blank spacers between State/PIN/ISO are C,E / I,K / O,Q; wide zone gaps G, M

  function populateTierValues(groupSlice, hRow, sRow, dStart) {
    for (var gIdx = 0; gIdx < groupSlice.length; gIdx++) {
      var grp = groupSlice[gIdx];
      var baseColIdx = cardStartCols[gIdx] - 1; // 0-indexed State column
      var codeColIdx = baseColIdx + 2; // blank spacer at +1
      var isoColIdx = baseColIdx + 4;  // blank spacer at +3

      grid[hRow - 1][baseColIdx] = '★  ' + grp.title + ' (' + grp.states.length + ')';
      grid[sRow - 1][baseColIdx] = 'State / Union Territory';
      grid[sRow - 1][codeColIdx] = 'Gate PIN';
      grid[sRow - 1][isoColIdx] = 'ISO';

      for (var sIdx = 0; sIdx < grp.states.length; sIdx++) {
        var entry = byCanonical[grp.states[sIdx]];
        if (!entry) continue;
        var rowPos = dStart - 1 + sIdx;
        grid[rowPos][baseColIdx] = entry.canonicalName;
        grid[rowPos][codeColIdx] = entry.stateGateCode;
        grid[rowPos][isoColIdx] = entry.isoCode;
      }
    }
  }

  populateTierValues(STATE_ZONE_DIRECTORY_GROUPS.slice(0, 3), tier1HeaderRow, tier1SubRow, tier1DataStart);
  populateTierValues(STATE_ZONE_DIRECTORY_GROUPS.slice(3, 6), tier2HeaderRow, tier2SubRow, tier2DataStart);
  grid[footerRow - 1][1] = 'NOTE: All 36 State Gate Codes contain digits 1–9 only (zero-free; 13x reserved for Administration). Administration portal codes live exclusively in Google Cloud Secret Manager and never appear in this workbook.';

  if (typeof dirSheet.getRange === 'function') {
    var bodyRange = dirSheet.getRange(1, 1, totalRows, TOTAL_COLS);
    safeStyleRange_(bodyRange, function(rng) {
      if (typeof rng.setNumberFormat === 'function') rng.setNumberFormat('@');
      if (typeof rng.setValues === 'function') rng.setValues(grid);
      if (typeof rng.setBackground === 'function') rng.setBackground('#FFFBEB');
      if (typeof rng.setFontFamily === 'function') rng.setFontFamily('Comic Neue');
      if (typeof rng.setFontSize === 'function') rng.setFontSize(10);
      if (typeof rng.setFontColor === 'function') rng.setFontColor('#0F172A');
      if (typeof rng.setVerticalAlignment === 'function') rng.setVerticalAlignment('middle');
    });

    // Ensure explicit column widths with crisp blank spacer columns between every single state column
    if (typeof dirSheet.setColumnWidth === 'function') {
      var colWidths = {
        1: 24,  // Left outer canvas margin
        2: 242, // Tier L State Name
        3: 24,  // Spacer between State Name & Gate PIN
        4: 94,  // Tier L Gate PIN
        5: 20,  // Spacer between Gate PIN & ISO
        6: 64,  // Tier L ISO
        7: 40,  // Wide Comic Zone Gutter
        8: 242, // Tier M State Name
        9: 24,  // Spacer
        10: 94, // Tier M Gate PIN
        11: 20, // Spacer
        12: 64, // Tier M ISO
        13: 40, // Wide Comic Zone Gutter
        14: 242,// Tier R State Name
        15: 24, // Spacer
        16: 94, // Tier R Gate PIN
        17: 20, // Spacer
        18: 64, // Tier R ISO
        19: 24  // Right outer canvas margin
      };
      for (var colKey in colWidths) {
        if (Object.prototype.hasOwnProperty.call(colWidths, colKey)) {
          dirSheet.setColumnWidth(Number(colKey), colWidths[colKey]);
        }
      }
    }

    if (typeof dirSheet.setRowHeight === 'function') {
      dirSheet.setRowHeight(1, 16);
      dirSheet.setRowHeight(2, 42);
      dirSheet.setRowHeight(3, 28);
      dirSheet.setRowHeight(4, 18);
      dirSheet.setRowHeight(midSpacerRow, 24);
      dirSheet.setRowHeight(footerSpacerRow, 18);
      dirSheet.setRowHeight(footerRow, 32);
    }

    // Comic Hero Banner Styling (Cols B..R)
    safeStyleRange_(dirSheet.getRange(2, 2, 1, 17), function(rng) {
      if (typeof rng.merge === 'function') rng.merge();
      if (typeof rng.setBackground === 'function') rng.setBackground('#0B2568');
      if (typeof rng.setFontColor === 'function') rng.setFontColor('#FACC15');
      if (typeof rng.setFontSize === 'function') rng.setFontSize(16);
      if (typeof rng.setFontWeight === 'function') rng.setFontWeight('bold');
      if (typeof rng.setHorizontalAlignment === 'function') rng.setHorizontalAlignment('center');
      if (typeof rng.setBorder === 'function' && typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) {
        rng.setBorder(true, true, true, true, false, false, '#0F172A', SpreadsheetApp.BorderStyle.SOLID_THICK);
      }
    });

    safeStyleRange_(dirSheet.getRange(3, 2, 1, 17), function(rng) {
      if (typeof rng.merge === 'function') rng.merge();
      if (typeof rng.setBackground === 'function') rng.setBackground('#FEF08A');
      if (typeof rng.setFontColor === 'function') rng.setFontColor('#0F172A');
      if (typeof rng.setFontSize === 'function') rng.setFontSize(10);
      if (typeof rng.setFontWeight === 'function') rng.setFontWeight('bold');
      if (typeof rng.setHorizontalAlignment === 'function') rng.setHorizontalAlignment('center');
      if (typeof rng.setBorder === 'function' && typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) {
        rng.setBorder(false, true, true, true, false, false, '#0F172A', SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
      }
    });

    function styleZoneCards(groupSlice, hRow, sRow, dStart) {
      for (var gIdx = 0; gIdx < groupSlice.length; gIdx++) {
        var grp = groupSlice[gIdx];
        var startCol = cardStartCols[gIdx];
        var codeCol = startCol + 2;
        var isoCol = startCol + 4;

        if (typeof dirSheet.setRowHeight === 'function') {
          dirSheet.setRowHeight(hRow, 30);
          dirSheet.setRowHeight(sRow, 24);
        }

        // Zone Header across all 5 card columns (B..F, H..L, N..R)
        safeStyleRange_(dirSheet.getRange(hRow, startCol, 1, 5), function(rng) {
          if (typeof rng.merge === 'function') rng.merge();
          if (typeof rng.setBackground === 'function') rng.setBackground(grp.headerBg);
          if (typeof rng.setFontColor === 'function') rng.setFontColor(grp.headerText);
          if (typeof rng.setFontSize === 'function') rng.setFontSize(11);
          if (typeof rng.setFontWeight === 'function') rng.setFontWeight('bold');
          if (typeof rng.setHorizontalAlignment === 'function') rng.setHorizontalAlignment('center');
          if (typeof rng.setBorder === 'function' && typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) {
            rng.setBorder(true, true, true, true, false, false, '#0F172A', SpreadsheetApp.BorderStyle.SOLID_THICK);
          }
        });

        // Column headers for State, PIN, ISO (keeping spacer columns cleanly light)
        var colPairs = [
          { col: startCol, align: 'left' },
          { col: codeCol, align: 'center' },
          { col: isoCol, align: 'center' }
        ];
        for (var pIdx = 0; pIdx < colPairs.length; pIdx++) {
          var pair = colPairs[pIdx];
          safeStyleRange_(dirSheet.getRange(sRow, pair.col, 1, 1), function(rng) {
            if (typeof rng.setBackground === 'function') rng.setBackground(grp.subHeaderBg);
            if (typeof rng.setFontColor === 'function') rng.setFontColor('#0F172A');
            if (typeof rng.setFontSize === 'function') rng.setFontSize(9.5);
            if (typeof rng.setFontWeight === 'function') rng.setFontWeight('bold');
            if (typeof rng.setHorizontalAlignment === 'function') rng.setHorizontalAlignment(pair.align);
            if (typeof rng.setBorder === 'function' && typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) {
              rng.setBorder(true, true, true, true, false, false, '#0F172A', SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
            }
          });
        }

        // Individual State pill cards with crisp ink borders and blank spacer gaps between columns
        for (var sIdx = 0; sIdx < grp.states.length; sIdx++) {
          var rowNum = dStart + sIdx;
          if (typeof dirSheet.setRowHeight === 'function') {
            dirSheet.setRowHeight(rowNum, 26);
          }
          var rowTint = (sIdx % 2 === 0) ? grp.rowBgEven : grp.rowBgOdd;

          safeStyleRange_(dirSheet.getRange(rowNum, startCol, 1, 1), function(rng) {
            if (typeof rng.setBackground === 'function') rng.setBackground(rowTint);
            if (typeof rng.setFontWeight === 'function') rng.setFontWeight('bold');
            if (typeof rng.setHorizontalAlignment === 'function') rng.setHorizontalAlignment('left');
            if (typeof rng.setWrap === 'function') rng.setWrap(true);
            if (typeof rng.setBorder === 'function' && typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) {
              rng.setBorder(true, true, true, true, false, false, '#0F172A', SpreadsheetApp.BorderStyle.SOLID);
            }
          });

          safeStyleRange_(dirSheet.getRange(rowNum, codeCol, 1, 1), function(rng) {
            if (typeof rng.setBackground === 'function') rng.setBackground('#E0F2FE');
            if (typeof rng.setFontColor === 'function') rng.setFontColor('#0B3B52');
            if (typeof rng.setFontWeight === 'function') rng.setFontWeight('bold');
            if (typeof rng.setFontSize === 'function') rng.setFontSize(11);
            if (typeof rng.setHorizontalAlignment === 'function') rng.setHorizontalAlignment('center');
            if (typeof rng.setNumberFormat === 'function') rng.setNumberFormat('@');
            if (typeof rng.setBorder === 'function' && typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) {
              rng.setBorder(true, true, true, true, false, false, '#0F172A', SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
            }
          });

          safeStyleRange_(dirSheet.getRange(rowNum, isoCol, 1, 1), function(rng) {
            if (typeof rng.setBackground === 'function') rng.setBackground('#FEF3C7');
            if (typeof rng.setFontColor === 'function') rng.setFontColor('#92400E');
            if (typeof rng.setFontWeight === 'function') rng.setFontWeight('bold');
            if (typeof rng.setHorizontalAlignment === 'function') rng.setHorizontalAlignment('center');
            if (typeof rng.setBorder === 'function' && typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) {
              rng.setBorder(true, true, true, true, false, false, '#0F172A', SpreadsheetApp.BorderStyle.SOLID);
            }
          });
        }
      }
    }

    styleZoneCards(STATE_ZONE_DIRECTORY_GROUPS.slice(0, 3), tier1HeaderRow, tier1SubRow, tier1DataStart);
    styleZoneCards(STATE_ZONE_DIRECTORY_GROUPS.slice(3, 6), tier2HeaderRow, tier2SubRow, tier2DataStart);

    // Comic Footer Callout
    safeStyleRange_(dirSheet.getRange(footerRow, 2, 1, 17), function(rng) {
      if (typeof rng.merge === 'function') rng.merge();
      if (typeof rng.setBackground === 'function') rng.setBackground('#F1F5F9');
      if (typeof rng.setFontColor === 'function') rng.setFontColor('#334155');
      if (typeof rng.setFontSize === 'function') rng.setFontSize(9.5);
      if (typeof rng.setFontStyle === 'function') rng.setFontStyle('italic');
      if (typeof rng.setHorizontalAlignment === 'function') rng.setHorizontalAlignment('center');
      if (typeof rng.setBorder === 'function' && typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.BorderStyle) {
        rng.setBorder(true, true, true, true, false, false, '#0F172A', SpreadsheetApp.BorderStyle.DASHED);
      }
    });
  }

  if (typeof dirSheet.setFrozenRows === 'function') {
    dirSheet.setFrozenRows(3);
  }
  if (typeof dirSheet.protect === 'function') {
    try {
      var protection = dirSheet.protect();
      if (protection && typeof protection.setWarningOnly === 'function') {
        protection.setWarningOnly(true);
      }
      if (protection && typeof protection.setDescription === 'function') {
        protection.setDescription('Hidden State Gate Code Directory (Auto-managed Reference)');
      }
    } catch (protErr) {
      Logger.log('Skipped warning-only protection on _State_Codes: ' + protErr);
    }
  }
  if (typeof dirSheet.hideSheet === 'function') {
    dirSheet.hideSheet();
  }

  return dirSheet;
}
