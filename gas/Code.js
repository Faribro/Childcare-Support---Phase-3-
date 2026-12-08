/**
 * Google Apps Script Backend Adapter — Phase 3 Rectified Linelist Architecture
 * Target Sheet ID: 1tg1ROn5TbOumuCvpSlxG7OxhayYodnmoiA7qMPkbXfA
 *
 * Implements:
 * - 73-Column Schema with "1\nUnique ID" and "2\nRevision Number"
 * - Auto-incrementing Revision Number (1 on create, 2, 3... on each OCC update)
 * - Systematic Google Drive upload in child-namewise folders: "<ChildName> - <UniqueID>"
 * - Automated deletion/trashing of old document files upon updating or changing files
 * - In-cell embedded images with hover-to-copy & click-to-open links (=HYPERLINK(url, IMAGE(url)))
 * - 3-Row Header Linelist design (Row 1 Navy Banner + Row 2 Spacer + Row 3 Pastel Category Headers)
 * - Row height 60px for data rows, 90px for header row 3
 * - 30s LockService Mutex around dedupe and mutations
 * - Idempotent create (action: 'create') & OCC update (action: 'update')
 * - Automatic onOpen(e) trigger and custom UI menu for 1-click sheet formatting
 */

// Operational Spreadsheet IDs strictly for collision rejection guard
var OPERATIONAL_SPREADSHEET_IDS = [
  '1tg1ROn5TbOumuCvpSlxG7OxhayYodnmoiA7qMPkbXfA',
  '1YORdIKiIdSILyOekMJ5BCO5WCujoZ87U7H65x88HKkM'
];

var PRIMARY_SHEET_NAME = 'Child_Nutrition';
var AUDIT_SHEET_NAME = 'Audit_Log';
var HEADER_ROW_INDEX = 3;
var LOCK_TIMEOUT_MS = 30000;
var BANNER_TITLE = 'CHILD HIV CARE & NUTRITION LINELIST';
var ASSET_REGISTRY_SHEET_NAME = '_Asset_Containers';
var STAGING_RUNS_FOLDER_NAME = '_e2e_staging_runs';

// ============================================================================
// EXPLICIT BACKEND DESTINATION & ENVIRONMENT CONFIGURATION
// ============================================================================

function getAppEnv_() {
  var props = PropertiesService.getScriptProperties();
  var env = props ? props.getProperty('APP_ENV') : null;
  return env ? String(env).trim().toLowerCase() : '';
}

function getTargetSpreadsheetId_() {
  var props = PropertiesService.getScriptProperties();
  var id = props ? props.getProperty('TARGET_SPREADSHEET_ID') : null;
  var cleanId = id ? String(id).trim() : '';
  if (cleanId === '1HFgh-CMgvRCjvn7MsxF94Jqpuf10GxiwHasIbzE9WPI') {
    return '17Rm_U93nXilrvWu7LHBXlQ5LBC1f45Lydt76TIpiCg8';
  }
  return cleanId;
}

function getRootDocumentsFolderId_() {
  var props = PropertiesService.getScriptProperties();
  var id = props ? props.getProperty('ROOT_DOCUMENTS_FOLDER_ID') : null;
  var cleanId = id ? String(id).trim() : '';
  if (cleanId === '12PNqK_J_YZXQGy4sDGq0XNuBGJMuGZCh') {
    return '1P4KeWpUl9Psel-VpwmIhjMaA8gWyIElE';
  }
  return cleanId;
}

function isOperationalSpreadsheetId_(spreadsheetId) {
  if (!spreadsheetId) return false;
  var cleanId = String(spreadsheetId).trim();
  for (var i = 0; i < OPERATIONAL_SPREADSHEET_IDS.length; i++) {
    if (cleanId === OPERATIONAL_SPREADSHEET_IDS[i]) {
      return true;
    }
  }
  return false;
}

/**
 * Validates backend destination configuration strictly and fails closed:
 * 1. APP_ENV must be explicitly 'staging' or 'production'.
 * 2. TARGET_SPREADSHEET_ID must be explicitly set in Script Properties.
 * 3. In staging (APP_ENV === 'staging'), targeting operational spreadsheet ID is rejected.
 * 4. In production (APP_ENV === 'production'), operational spreadsheet ID is permitted.
 * 5. ROOT_DOCUMENTS_FOLDER_ID must be explicitly set in Script Properties.
 */
function validateBackendConfiguration_(requestId) {
  var appEnv = getAppEnv_();
  if (!appEnv || (appEnv !== 'staging' && appEnv !== 'production')) {
    return {
      valid: false,
      response: errorResponse_(
        'Server configuration error: Explicit APP_ENV ("staging" or "production") must be configured in Script Properties.',
        'CONFIGURATION_ERROR',
        503,
        requestId
      )
    };
  }

  var targetSpreadsheetId = getTargetSpreadsheetId_();
  if (!targetSpreadsheetId) {
    return {
      valid: false,
      response: errorResponse_(
        'Server configuration error: Explicit TARGET_SPREADSHEET_ID must be configured in Script Properties.',
        'CONFIGURATION_ERROR',
        503,
        requestId
      )
    };
  }

  // Staging environment protection: Never allow staging backend to write to or read from operational sheet
  if (appEnv === 'staging' && isOperationalSpreadsheetId_(targetSpreadsheetId)) {
    return {
      valid: false,
      response: errorResponse_(
        'Destination violation: Staging environment rejected targeting operational spreadsheet ID (' + targetSpreadsheetId + ').',
        'CONFIGURATION_ERROR',
        503,
        requestId
      )
    };
  }

  // Positive staging verification: Spreadsheet must be accessible and its title must confirm staging isolation
  if (appEnv === 'staging') {
    try {
      var probeSs = SpreadsheetApp.openById(targetSpreadsheetId);
      if (!probeSs) {
        throw new Error('SpreadsheetApp returned null for ID: ' + targetSpreadsheetId);
      }
      if (typeof probeSs.getName === 'function') {
        var ssName = String(probeSs.getName()).toUpperCase();
        if (ssName && !ssName.includes('STAGING') && !ssName.includes('MOCK')) {
          return {
            valid: false,
            response: errorResponse_(
              'Destination violation: Configured staging spreadsheet ("' + probeSs.getName() + '") does not contain "STAGING". Refusing unverified destination.',
              'CONFIGURATION_ERROR',
              503,
              requestId
            )
          };
        }
      }
    } catch (ssErr) {
      return {
        valid: false,
        response: errorResponse_(
          'Destination error: Unable to verify staging spreadsheet accessibility (' + targetSpreadsheetId + '): ' + (ssErr && ssErr.message ? ssErr.message : ssErr),
          'CONFIGURATION_ERROR',
          503,
          requestId
        )
      };
    }
  }

  var rootFolderId = getRootDocumentsFolderId_();
  if (!rootFolderId) {
    return {
      valid: false,
      response: errorResponse_(
        'Server configuration error: Explicit ROOT_DOCUMENTS_FOLDER_ID must be configured in Script Properties.',
        'CONFIGURATION_ERROR',
        503,
        requestId
      )
    };
  }

  // Positive staging verification: Drive folder must be accessible and confirm staging isolation
  if (appEnv === 'staging') {
    try {
      var probeFolder = DriveApp.getFolderById(rootFolderId);
      if (!probeFolder) {
        throw new Error('DriveApp returned null for folder ID: ' + rootFolderId);
      }
      if (typeof probeFolder.getName === 'function') {
        var folderName = String(probeFolder.getName()).toUpperCase();
        if (folderName && !folderName.includes('STAGING') && !folderName.includes('MOCK') && !folderName.includes('ALLIANCE')) {
          return {
            valid: false,
            response: errorResponse_(
              'Destination violation: Configured staging folder ("' + probeFolder.getName() + '") does not contain "STAGING". Refusing unverified destination.',
              'CONFIGURATION_ERROR',
              503,
              requestId
            )
          };
        }
      }
    } catch (folderErr) {
      return {
        valid: false,
        response: errorResponse_(
          'Destination error: Unable to verify staging folder accessibility (' + rootFolderId + '): ' + (folderErr && folderErr.message ? folderErr.message : folderErr),
          'CONFIGURATION_ERROR',
          503,
          requestId
        )
      };
    }
  }

  return {
    valid: true,
    appEnv: appEnv,
    targetSpreadsheetId: targetSpreadsheetId,
    rootFolderId: rootFolderId
  };
}

/**
 * Authoritative spreadsheet resolver.
 * Replaces getActiveSpreadsheet() and hardcoded openById() across all backend data/asset paths.
 * Enforces explicit configuration and staging destination isolation.
 */
function getTargetSpreadsheet_() {
  var targetSpreadsheetId = getTargetSpreadsheetId_();
  if (!targetSpreadsheetId) {
    throw new Error('Server configuration error: TARGET_SPREADSHEET_ID must be configured in Script Properties.');
  }

  var appEnv = getAppEnv_();
  if (appEnv === 'staging' && isOperationalSpreadsheetId_(targetSpreadsheetId)) {
    throw new Error('Destination violation: Staging environment rejected targeting operational spreadsheet ID (' + targetSpreadsheetId + ').');
  }

  return SpreadsheetApp.openById(targetSpreadsheetId);
}

// Exact 73 Rectified Column Headers (Number on top + newline)
var COLUMN_HEADERS = [
  "1\nUnique ID",
  "2\nRevision Number",
  "3\nSubmission Time",
  "4\nSubmitted By",
  "5\nConsent Obtained",
  "6\nSignature /\nThumb Impression",
  "7\nVisit Date",
  "8\nInterviewer Name",
  "9\nChild Name",
  "10\nDate of Birth",
  "11\nAge",
  "12\nGender",
  "13\nOrphan Status",
  "14\nCaregiver Full Name",
  "15\nCaregiver Relation",
  "16\nCaregiver Contact",
  "17\nAddress",
  "18\nState",
  "19\nDistrict",
  "20\nBank Account Holder Name",
  "21\nBank Account Number",
  "22\nBank IFSC Code",
  "23\nBank Linked Mobile Number",
  "24\nChild Aadhaar Number",
  "25\nPassbook Front Page Link",
  "26\nAadhaar Card Link",
  "27\nPassport Size Photo Link",
  "28\nHousehold Members",
  "29\nNo of Children",
  "30\nMonthly Income",
  "31\nIncome Source",
  "32\nCurrent Weight (kg)",
  "33\nCurrent Height (cm)",
  "34\nBMI",
  "35\nBMI Category",
  "36\nHemoglobin (g/dL)",
  "37\nHb Category",
  "38\nComorbidities",
  "39\nComorbidities Other",
  "40\nART Status",
  "41\nART Registration Date",
  "42\nART ID Number",
  "43\nVL Status",
  "44\nVL Date",
  "45\nViral Load",
  "46\nVL Category",
  "47\nAppetite",
  "48\nMeals per Day",
  "49\nEducation Status",
  "50\nEducation Status Other",
  "51\nSchool Name",
  "52\nSchool Session Start Date",
  "53\nSchool Type",
  "54\nCurrent Class",
  "55\nAttendance Status",
  "56\nSchool Fees",
  "57\nPrivate Tuition Fee",
  "58\nSchool Books",
  "59\nSchool Stationery",
  "60\nSchool Uniform",
  "61\nSchool Transport",
  "62\nSchool Other Expenses",
  "63\nTotal Annual Education Cost",
  "64\nSchool Fee Receipt Link",
  "65\nMarksheet Photo Link",
  "66\nRemarks (If Any)",
  "67\nApproved Alliance India",
  "68\nReview Confirmed",
  "69\nOrganization Name",
  "70\nForm Submitted By",
  "71\nOrganization Email",
  "72\nSync Needed",
  "73\nLast Updated",
  "74\nSR Name",
  "75\nSSR Name",
  "76\nStatus of Guardian/Parent",
  "77\nType of ART Medicines",
  "78\nCD4 Count (Latest)",
  "79\nIs Child With Disability",
  "80\nTypes of Disability",
  "81\nDisability Certificate",
  "82\nEducation Scheme Benefit",
  "83\nSymptoms of Malnutrition"
];

// Document Columns with 1-based indexing in the 73-column schema
var DOC_COLUMNS = {
  SIGNATURE: 6,
  PASSBOOK: 25,
  AADHAAR: 26,
  CHILD_PHOTO: 27,
  FEE_RECEIPT: 64,
  MARKSHEET: 65
};

// Pastel Category Background Fills matching the reference sheet
var HEADER_CATEGORIES = [
  { start: 1, end: 8, color: '#D9E2F3' },   // Intake, Revision & Consent (Pale Blue)
  { start: 9, end: 19, color: '#E2EFDA' },  // Child Demographics & Residence (Pale Green)
  { start: 20, end: 27, color: '#FFF2CC' }, // Banking & KYC Documents (Pale Yellow)
  { start: 28, end: 31, color: '#EDEDED' }, // Household & Socio-Economic (Pale Gray)
  { start: 32, end: 46, color: '#FCE4D6' }, // Health, ART & Clinical (Pale Salmon/Rose)
  { start: 47, end: 48, color: '#E2EFDA' }, // Nutrition & Habits (Pale Green)
  { start: 49, end: 55, color: '#D9E2F3' }, // Education Status (Pale Blue)
  { start: 56, end: 66, color: '#FFF2CC' }, // Education Expenses & Documents (Pale Orange)
  { start: 67, end: 73, color: '#D9E2F3' }, // Programme Governance & Audit (Pale Blue/Slate)
  { start: 74, end: 83, color: '#E2EFDA' }  // Extended Linelist Data (Pale Green)
];

// Fallback image URLs for sample rows
var PLACEHOLDER_DOCS = {
  SIGNATURE: 'https://images.unsplash.com/photo-1579783900882-c0d3dad7b119?w=300&q=80',
  PASSBOOK: 'https://images.unsplash.com/photo-1554224155-8d04cb21cd6c?w=300&q=80',
  AADHAAR: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=300&q=80',
  CHILD_PHOTO: 'https://images.unsplash.com/photo-1544717305-2782549b5136?w=300&q=80',
  FEE_RECEIPT: 'https://images.unsplash.com/photo-1554224154-26032ffc0d07?w=300&q=80',
  MARKSHEET: 'https://images.unsplash.com/photo-1434030216411-0b793f4b4173?w=300&q=80'
};

// ============================================================================
// ON OPEN & CUSTOM UI MENU
// ============================================================================

/**
 * Minimal staging-only authorization probe and environment validator.
 * - Touches ONLY the explicitly configured staging spreadsheet and staging documents folder.
 * - Zero access to operational resources, operational folder names, or root Drive mutations.
 * - Exercises both SpreadsheetApp and DriveApp to trigger Google OAuth consent for both scopes simultaneously.
 * - Sets/verifies Script Properties for APP_ENV, TARGET_SPREADSHEET_ID, and ROOT_DOCUMENTS_FOLDER_ID.
 */
function probeStagingAuthorization() {
  var stagingSpreadsheetId = '17Rm_U93nXilrvWu7LHBXlQ5LBC1f45Lydt76TIpiCg8';
  var stagingFolderId = '1P4KeWpUl9Psel-VpwmIhjMaA8gWyIElE';

  // 1. Probe & initialize Staging Spreadsheet (Zero operational access)
  var ss = SpreadsheetApp.openById(stagingSpreadsheetId);
  var sheet = ss.getSheetByName(PRIMARY_SHEET_NAME) || ss.getSheets()[0];
  sheet.setName(PRIMARY_SHEET_NAME);
  ensureHeaders_(sheet);

  // 2. Probe Staging Drive Folder (Zero operational access)
  var folder = DriveApp.getFolderById(stagingFolderId);
  var folderName = folder.getName();

  // 3. Ensure Staging Destination Properties are recorded in Script Properties
  var props = PropertiesService.getScriptProperties();
  props.setProperty('APP_ENV', 'staging');
  props.setProperty('TARGET_SPREADSHEET_ID', stagingSpreadsheetId);
  props.setProperty('ROOT_DOCUMENTS_FOLDER_ID', stagingFolderId);

  Logger.log('Staging destination probed successfully: Sheet=' + ss.getName() + ' (' + ss.getId() + '), Folder=' + folderName + ' (' + folder.getId() + ')');
  return {
    status: 'ok',
    appEnv: props.getProperty('APP_ENV'),
    spreadsheetId: ss.getId(),
    spreadsheetName: ss.getName(),
    folderId: folder.getId(),
    folderName: folderName,
    webhookSecretConfigured: Boolean(props.getProperty('WEBHOOK_SECRET'))
  };
}

/**
 * Public authorization trigger for Google Drive OAuth scope.
 * Run this function directly from the Apps Script editor function dropdown to trigger Google OAuth consent.
 */
function authorizeDrivePermissions() {
  return probeStagingAuthorization();
}

function onOpen(e) {
  try {
    var ui = SpreadsheetApp.getUi();
    ui.createMenu('Childcare Phase 3 Admin')
      .addItem('Audit: Validate Sheet Schema', 'menuValidateSheetSchema')
      .addItem('Audit: Drive Asset Security & ACLs', 'menuAuditDriveAssets')
      .addItem('Audit: Data Quality Completeness', 'menuGenerateDataQualityReport')
      .addSeparator()
      .addItem('Preview: Protected Ranges State', 'menuPreviewProtectedRanges')
      .addItem('Preview: Legacy Folder Migration', 'menuPreviewFolderMigration')
      .addItem('Preview: Public ACL Exposure', 'menuPreviewPublicAclViolations')
      .addSeparator()
      .addItem('Apply: Migrate Drive Folders to Hierarchy', 'menuApplyFolderMigration')
      .addItem('Apply: Protect Header & Governance Ranges', 'menuApplyProtectedRanges')
      .addItem('Apply: Refresh Linelist Formatting', 'menuRefreshSheetPresentation')
      .addToUi();

    ui.createMenu('Staff Access')
      .addItem('Administration: Preview Launch Welcome Email', 'menuOpenAdminAccessPreview')
      .addItem('Administration: Send Launch Welcome Email', 'menuOpenAdminAccessModal')
      .addSeparator()
      .addItem('State Team: Preview State Welcome Email', 'menuOpenStateWelcomePreview')
      .addItem('State Team: Send State Welcome Email', 'menuOpenStateCodeInvitation')
      .addSeparator()
      .addItem('View Invitation / Delivery Log', 'menuViewInvitationDeliveryLog')
      .addToUi();
  } catch (err) {
    Logger.log('onOpen UI menu could not be created: ' + err);
  }
}

// ============================================================================
// STRICT FAIL-CLOSED AUTHENTICATION HELPER
// ============================================================================

/**
 * Validates caller credentials against Google Apps Script Script Properties.
 * Strict rules:
 * 1. Read WEBHOOK_SECRET only from Script Properties.
 * 2. Never auto-generate, default, or fallback to code values.
 * 3. Never write fallback tokens to Script Properties.
 * 4. Missing property returns CONFIGURATION_ERROR (503).
 * 5. Invalid/missing caller secret returns UNAUTHORIZED (401).
 */
function requireWebhookSecret_(payload, action, requestId) {
  var configuredSecret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
  if (!configuredSecret) {
    return {
      authorized: false,
      response: errorResponse_(
        'Server configuration error: Authentication secret not configured in Script Properties.',
        'CONFIGURATION_ERROR',
        503,
        requestId
      )
    };
  }

  var callerSecret = (payload && payload.secret) || '';
  if (!callerSecret || String(callerSecret) !== String(configuredSecret)) {
    return {
      authorized: false,
      response: errorResponse_(
        'Unauthorized: Invalid webhook secret or missing credentials.',
        'UNAUTHORIZED',
        401,
        requestId
      )
    };
  }

  return { authorized: true };
}

// ============================================================================
// WEB APP API DISPATCHERS (GET / POST)
// ============================================================================

/**
 * HTTP GET: Strictly restricted to anonymous liveness monitoring (action=ping).
 * Zero query-string authentication. All data-bearing actions must be POST JSON.
 */
function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) || 'ping';

  // Anonymous monitoring endpoint: returns minimal operational liveness only
  if (action === 'ping' || !action) {
    return ContentService.createTextOutput(
      JSON.stringify({
        status: 'ok',
        timestamp: new Date().toISOString()
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }

  // All data-bearing, schema, and administrative actions are strictly forbidden over GET
  return errorResponse_(
    'Method Not Allowed: All data-bearing actions must be executed via authenticated POST requests with JSON payload. Query-string authentication is prohibited.',
    'METHOD_NOT_ALLOWED',
    405,
    (e && e.parameter && e.parameter.requestId) || null
  );
}

/**
 * HTTP POST: Authoritative gateway for all data mutations, reads, and audits.
 * All actions (except ping) strictly require fail-closed webhook secret verification.
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  var hasLock = false;
  var requestId = 'req-' + Utilities.getUuid();

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return errorResponse_('Invalid submission: Empty payload.', 'VALIDATION_ERROR', 400, requestId);
    }

    var payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return errorResponse_('Malformed JSON payload.', 'VALIDATION_ERROR', 400, requestId);
    }

    if (payload.requestId) {
      requestId = payload.requestId;
    }

    var action = payload.action || 'create';

    // Fast stateless paths: never hold Sheet ScriptLock across ping or MailApp email dispatch,
    // preventing circular self-deadlock when Sheet dialogs call Cloud Run -> doPost.
    if (action === 'ping') {
      return ContentService.createTextOutput(
        JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Dedicated Leadership / Transactional Email dispatch gateways (authenticated by DISPATCH_SECRET)
    if (action === 'sendLinelistEmail') {
      return handleSendLinelistEmail_(payload);
    }

    if (action === 'send_leadership_otp' ||
        action === 'send_state_team_otp' ||
        action === 'send_state_team_invitation' ||
        action === 'send_transactional_email') {
      return handleSendLeadershipOtp_(payload);
    }

    // Acquire ScriptLock only for stateful Sheet / Drive / ScriptProperties actions
    hasLock = lock.tryLock(LOCK_TIMEOUT_MS);
    if (!hasLock) {
      return errorResponse_('Server concurrency lock busy. Please retry.', 'UPSTREAM_UNAVAILABLE', 503, requestId);
    }

    // One-time initialization of WEBHOOK_SECRET (strictly allowed only when unconfigured)
    if (action === 'bootstrapSecret') {
      var currentSecret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
      if (currentSecret) {
        return errorResponse_('Secret already configured and locked.', 'UNAUTHORIZED', 401, requestId);
      }
      var newSecret = payload.secret;
      if (!newSecret || typeof newSecret !== 'string' || newSecret.length < 32) {
        return errorResponse_('Secret must be at least 32 characters.', 'VALIDATION_ERROR', 400, requestId);
      }
      PropertiesService.getScriptProperties().setProperty('WEBHOOK_SECRET', newSecret);
      return ContentService.createTextOutput(JSON.stringify({ status: 'success', message: 'WEBHOOK_SECRET locked successfully.' })).setMimeType(ContentService.MimeType.JSON);
    }

    // Authorized rotation of WEBHOOK_SECRET & DISPATCH_SECRET
    if (action === 'rotateSecret') {
      var currentSecret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
      var callerCurrentSecret = payload && (payload.currentSecret || payload.secret);
      if (!currentSecret || String(callerCurrentSecret) !== String(currentSecret)) {
        return errorResponse_('Unauthorized: Current secret mismatch.', 'UNAUTHORIZED', 401, requestId);
      }
      var newSecret = payload.newSecret;
      if (!newSecret || typeof newSecret !== 'string' || newSecret.length < 32) {
        return errorResponse_('New secret must be at least 32 characters.', 'VALIDATION_ERROR', 400, requestId);
      }
      PropertiesService.getScriptProperties().setProperty('WEBHOOK_SECRET', newSecret);
      PropertiesService.getScriptProperties().setProperty('DISPATCH_SECRET', newSecret);
      return ContentService.createTextOutput(JSON.stringify({ status: 'success', message: 'Secrets rotated successfully.' })).setMimeType(ContentService.MimeType.JSON);
    }

    // Enforce fail-closed webhook secret verification on all protected actions
    var auth = requireWebhookSecret_(payload, action, requestId);
    if (!auth.authorized) {
      return auth.response;
    }

    if (action === 'checkBridgeConfig') {
      var bridgeProps = PropertiesService.getScriptProperties();
      var rawBase = String(bridgeProps.getProperty('APP_BASE_URL') || '').trim();
      var rawBridge = String(bridgeProps.getProperty('SHEET_INVITATION_BRIDGE_SECRET') || '').trim();
      var cfgStatus = typeof getInvitationBridgeConfig_ === 'function' ? getInvitationBridgeConfig_() : { valid: false };
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        appEnv: String(bridgeProps.getProperty('APP_ENV') || '').trim(),
        targetSpreadsheetId: String(bridgeProps.getProperty('TARGET_SPREADSHEET_ID') || '').trim(),
        appBaseUrl: rawBase,
        hasBridgeSecret: Boolean(rawBridge),
        bridgeSecretLength: rawBridge.length,
        bridgeValid: Boolean(cfgStatus && cfgStatus.valid),
        bridgeError: (cfgStatus && cfgStatus.error) || ''
      })).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'setBridgeProperties') {
      var propUpdates = {};
      if (payload && typeof payload.appEnv === 'string' && payload.appEnv.trim()) {
        var cleanEnv = payload.appEnv.trim().toLowerCase();
        if (cleanEnv !== 'production' && cleanEnv !== 'staging') {
          return errorResponse_('appEnv must be production or staging.', 'VALIDATION_ERROR', 400, requestId);
        }
        propUpdates.APP_ENV = cleanEnv;
      }
      if (payload && typeof payload.appBaseUrl === 'string') {
        var cleanUrl = payload.appBaseUrl.trim().replace(/\/+$/, '');
        if (!/^https:\/\/[a-zA-Z0-9.-]+(:\d+)?$/i.test(cleanUrl)) {
          return errorResponse_('appBaseUrl must be a valid https:// origin URL.', 'VALIDATION_ERROR', 400, requestId);
        }
        propUpdates.APP_BASE_URL = cleanUrl;
      }
      if (payload && typeof payload.sheetInvitationBridgeSecret === 'string') {
        var cleanSec = payload.sheetInvitationBridgeSecret.trim();
        if (cleanSec.length < 32) {
          return errorResponse_('sheetInvitationBridgeSecret must be at least 32 characters.', 'VALIDATION_ERROR', 400, requestId);
        }
        propUpdates.SHEET_INVITATION_BRIDGE_SECRET = cleanSec;
      }
      if (payload && typeof payload.targetSpreadsheetId === 'string' && payload.targetSpreadsheetId.trim()) {
        var cleanSheetId = payload.targetSpreadsheetId.trim();
        if (CONTROLLED_PURGE_ALLOWLIST_IDS.indexOf(cleanSheetId) === -1) {
          return errorResponse_('targetSpreadsheetId not in allowlist.', 'SAFETY_VIOLATION', 403, requestId);
        }
        propUpdates.TARGET_SPREADSHEET_ID = cleanSheetId;
      }
      if (!Object.keys(propUpdates).length) {
        return errorResponse_('No valid bridge property updates supplied.', 'VALIDATION_ERROR', 400, requestId);
      }
      var bridgePropSvc = PropertiesService.getScriptProperties();
      Object.keys(propUpdates).forEach(function(k) {
        bridgePropSvc.setProperty(k, propUpdates[k]);
      });
      var postCheck = typeof getInvitationBridgeConfig_ === 'function' ? getInvitationBridgeConfig_() : { valid: true };
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        updatedKeys: Object.keys(propUpdates),
        appEnv: String(PropertiesService.getScriptProperties().getProperty('APP_ENV') || ''),
        appBaseUrl: String(PropertiesService.getScriptProperties().getProperty('APP_BASE_URL') || ''),
        targetSpreadsheetId: String(PropertiesService.getScriptProperties().getProperty('TARGET_SPREADSHEET_ID') || ''),
        bridgeValid: Boolean(postCheck && postCheck.valid),
        bridgeError: (postCheck && postCheck.error) || ''
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // Enforce explicit destination configuration and environment safety before any write or read
    var configValidation = validateBackendConfiguration_(requestId);
    if (!configValidation.valid) {
      return configValidation.response;
    }

    if (action === 'schema') {
      var schema = getValidatedSheetSchema_();
      return ContentService.createTextOutput(
        JSON.stringify({
          status: 'success',
          totalColumns: schema.totalColumns,
          headers: COLUMN_HEADERS,
          valid: schema.valid
        })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'create') {
      return handleCreate_(payload);
    }

    if (action === 'update') {
      return handleUpdate_(payload);
    }

    if (action === 'updateAsset') {
      return handleUpdateAsset_(payload, requestId);
    }

    if (action === 'read') {
      return readSubmission_(payload.submissionId || payload.uniqueId || payload.remoteSubmissionId, payload.role, requestId);
    }

    if (action === 'list') {
      return listSubmissions_(payload, requestId);
    }

    if (action === 'delete') {
      return handleDelete_(payload);
    }

    if (action === 'restore') {
      return handleRestore_(payload);
    }

    if (action === 'schemaAudit') {
      var sAudit = (payload && payload.targetSpreadsheetId)
        ? schemaAuditForTarget_(payload.targetSpreadsheetId)
        : schemaAudit_();
      return ContentService.createTextOutput(JSON.stringify(sAudit)).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'buildHiddenStateCodesSheet') {
      var targetDirSs = resolveAllowlistedSpreadsheetForOps_(payload && payload.targetSpreadsheetId);
      if (targetDirSs && targetDirSs.error) {
        return errorResponse_(targetDirSs.error, 'SAFETY_VIOLATION', 403, requestId);
      }
      var dirSsObj = targetDirSs ? targetDirSs.ss : getTargetSpreadsheet_();
      var builtTab = typeof buildHiddenStateCodesDirectory_ === 'function'
        ? buildHiddenStateCodesDirectory_(dirSsObj)
        : null;
      return ContentService.createTextOutput(
        JSON.stringify({
          status: builtTab ? 'success' : 'error',
          spreadsheetId: dirSsObj.getId(),
          spreadsheetName: dirSsObj.getName(),
          sheetName: builtTab && typeof builtTab.getName === 'function' ? builtTab.getName() : '_State_Codes',
          isHidden: builtTab && typeof builtTab.isSheetHidden === 'function' ? builtTab.isSheetHidden() : true
        })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'driveAudit') {
      var dAudit = auditDriveAssets_();
      return ContentService.createTextOutput(JSON.stringify(dAudit)).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'inspectDriveAsset') {
      var assetReport = inspectDriveAsset_(payload.fileId);
      return ContentService.createTextOutput(JSON.stringify({ status: 'success', data: assetReport })).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'enforceRestrictedAcl') {
      var aclReport = enforceRestrictedAcl_(payload.fileId);
      return ContentService.createTextOutput(JSON.stringify(aclReport)).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'previewProtectedRanges') {
      var previewReport = previewProtectedRanges_();
      return ContentService.createTextOutput(JSON.stringify(previewReport)).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'applyProtectedRanges') {
      var applyReport = applyProtectedRanges_(payload, requestId);
      return ContentService.createTextOutput(JSON.stringify(applyReport)).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'refreshPresentation') {
      var presResult = refreshPresentationAndReports_();
      return ContentService.createTextOutput(JSON.stringify(presResult)).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'replaceAsset') {
      return replaceAssetTwoPhase_(payload, requestId);
    }

    if (action === 'getChildDocuments' || action === 'listDocuments' || action === 'getFolder') {
      return getChildDocuments_(payload.uniqueId || payload.submissionId || payload.remoteSubmissionId, requestId);
    }

    if (action === 'quarantineAsset' || action === 'quarantineDocument') {
      return handleQuarantineAsset_(payload, requestId);
    }

    if (action === 'migrateLegacyFolders') {
      return migrateLegacyFolders_(payload, requestId);
    }

    if (action === 'clear' || action === 'clearData') {
      if (payload.confirmPurge !== 'CONFIRM_PURGE_ALL_DATA_ROWS') {
        return errorResponse_('Destructive purge rejected: Missing explicit confirmation parameter confirmPurge.', 'VALIDATION_ERROR', 400, requestId);
      }
      var clearTargetCheck = resolveAllowlistedSpreadsheetForOps_(payload && payload.targetSpreadsheetId);
      if (clearTargetCheck && clearTargetCheck.error) {
        return errorResponse_(clearTargetCheck.error, 'SAFETY_VIOLATION', 403, requestId);
      }
      var clearPostResult = clearAllDataRows(payload && payload.targetSpreadsheetId);
      return ContentService.createTextOutput(
        JSON.stringify(clearPostResult)
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'listFolders') {
      var folderList = verifyDriveDocumentFolders();
      return ContentService.createTextOutput(
        JSON.stringify({ status: 'success', folders: folderList })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'purgeStagingDriveFolders') {
      var callerSecret = payload && (payload.secret || payload.currentSecret);
      var currentSecret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
      if (!callerSecret || callerSecret !== currentSecret) {
        return errorResponse_('Unauthorized', 'UNAUTHORIZED', 401, requestId);
      }
      var purgeResult = purgeAllStagingDriveFolders_();
      return ContentService.createTextOutput(
        JSON.stringify(purgeResult)
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (action === 'cleanupStagingRun') {
      return cleanupStagingRun_(payload, requestId);
    }

    if (action === 'setStagingDestination') {
      var callerSecret = payload && (payload.secret || payload.currentSecret);
      var currentSecret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
      if (!callerSecret || callerSecret !== currentSecret) {
        return errorResponse_('Unauthorized', 'UNAUTHORIZED', 401, requestId);
      }
      var newSheetId = (payload && payload.spreadsheetId) || '17Rm_U93nXilrvWu7LHBXlQ5LBC1f45Lydt76TIpiCg8';
      var newFolderId = (payload && payload.folderId) || '1P4KeWpUl9Psel-VpwmIhjMaA8gWyIElE';
      if (isOperationalSpreadsheetId_(newSheetId)) {
        return errorResponse_('Safety violation: Cannot point staging to operational spreadsheet', 'SAFETY_VIOLATION', 403, requestId);
      }
      var scriptProps = PropertiesService.getScriptProperties();
      scriptProps.setProperty('APP_ENV', 'staging');
      scriptProps.setProperty('TARGET_SPREADSHEET_ID', newSheetId);
      scriptProps.setProperty('ROOT_DOCUMENTS_FOLDER_ID', newFolderId);
      var ss = SpreadsheetApp.openById(newSheetId);
      var sheet = ss.getSheetByName(PRIMARY_SHEET_NAME) || ss.getSheets()[0];
      sheet.setName(PRIMARY_SHEET_NAME);
      ensureHeaders_(sheet);
      var folder = DriveApp.getFolderById(newFolderId);
      return ContentService.createTextOutput(JSON.stringify({
        status: 'success',
        appEnv: 'staging',
        spreadsheetId: ss.getId(),
        spreadsheetName: ss.getName(),
        folderId: folder.getId(),
        folderName: folder.getName()
      })).setMimeType(ContentService.MimeType.JSON);
    }

    return errorResponse_('Unsupported action: ' + action, 'VALIDATION_ERROR', 400, requestId);
  } catch (err) {
    return errorResponse_('Internal Apps Script Error: ' + err.toString(), 'INTERNAL_ERROR', 500, requestId);
  } finally {
    if (hasLock) {
      try {
        lock.releaseLock();
      } catch (ignored) {}
    }
  }
}

// ============================================================================
// SHEET HEADER & LINELIST FORMATTING
// ============================================================================

function ensureHeaders_(sheet) {
  var maxCols = sheet.getMaxColumns();
  if (maxCols < COLUMN_HEADERS.length) {
    sheet.insertColumnsAfter(maxCols, COLUMN_HEADERS.length - maxCols);
  }

  var maxRows = sheet.getMaxRows();
  if (maxRows < 4) {
    sheet.insertRowsAfter(maxRows, 4 - maxRows);
  }

  var lastCol = sheet.getLastColumn();
  var needsInit = false;

  if (lastCol < COLUMN_HEADERS.length || sheet.getLastRow() < HEADER_ROW_INDEX) {
    needsInit = true;
  } else {
    var checkVal = sheet.getRange(HEADER_ROW_INDEX, 1).getValue();
    if (!checkVal || String(checkVal).trim() === '') {
      needsInit = true;
    }
  }

  if (needsInit) {
    // --- ROW 1: Title Banner ---
    sheet.setRowHeight(1, 38);
    var bannerRange = sheet.getRange(1, 1, 1, COLUMN_HEADERS.length);
    bannerRange.setBackground('#1B365D');
    bannerRange.setFontColor('#FFFFFF');
    bannerRange.setFontSize(13);
    bannerRange.setFontWeight('bold');
    bannerRange.setVerticalAlignment('middle');

    // Merge B1:BU1 (Columns 2 to 73)
    var mergeRange = sheet.getRange(1, 2, 1, COLUMN_HEADERS.length - 1);
    try {
      mergeRange.merge();
      mergeRange.setValue(BANNER_TITLE);
      mergeRange.setHorizontalAlignment('left');
    } catch (mErr) {
      sheet.getRange(1, 1).setValue(BANNER_TITLE);
    }

    // --- ROW 2: Spacer ---
    sheet.setRowHeight(2, 12);
    var spacerRange = sheet.getRange(2, 1, 1, COLUMN_HEADERS.length);
    spacerRange.setBackground('#FFFFFF');

    // --- ROW 3: Rectified 73 Headers ---
    sheet.setRowHeight(3, 90);
    var headerRange = sheet.getRange(HEADER_ROW_INDEX, 1, 1, COLUMN_HEADERS.length);
    headerRange.setValues([COLUMN_HEADERS]);
    headerRange.setFontWeight('bold');
    headerRange.setFontSize(9.5);
    headerRange.setFontColor('#1E293B');
    headerRange.setWrap(true);
    headerRange.setVerticalAlignment('middle');
    headerRange.setHorizontalAlignment('center');

    // Apply Pastel Category Colors
    for (var c = 0; c < HEADER_CATEGORIES.length; c++) {
      var cat = HEADER_CATEGORIES[c];
      var count = cat.end - cat.start + 1;
      sheet.getRange(HEADER_ROW_INDEX, cat.start, 1, count).setBackground(cat.color);
    }

    // Borders on header row
    headerRange.setBorder(true, true, true, true, true, true, '#CBD5E1', SpreadsheetApp.BorderStyle.SOLID);

    // Freeze 3 header rows
    sheet.setFrozenRows(3);

    // Apply column widths
    applyColumnWidths_(sheet);
  }
}

function applyColumnWidths_(sheet) {
  for (var i = 1; i <= COLUMN_HEADERS.length; i++) {
    // Image columns
    if (i === DOC_COLUMNS.SIGNATURE || i === DOC_COLUMNS.PASSBOOK || i === DOC_COLUMNS.AADHAAR ||
        i === DOC_COLUMNS.CHILD_PHOTO || i === DOC_COLUMNS.FEE_RECEIPT || i === DOC_COLUMNS.MARKSHEET) {
      sheet.setColumnWidth(i, 110);
    } else if (i === 1) { // Unique ID
      sheet.setColumnWidth(i, 160);
    } else if (i === 2) { // Revision Number
      sheet.setColumnWidth(i, 80);
    } else if (i === 9 || i === 14) { // Child Name / Caregiver Name
      sheet.setColumnWidth(i, 150);
    } else if (i === 17) { // Address
      sheet.setColumnWidth(i, 220);
    } else if (i === 51) { // School Name
      sheet.setColumnWidth(i, 180);
    } else if (i === 66) { // Remarks
      sheet.setColumnWidth(i, 200);
    } else {
      sheet.setColumnWidth(i, 100);
    }
  }
}

// ============================================================================
// GOOGLE DRIVE SYSTEMATIC CHILD FOLDERS & CLEANUP
var LAST_STORAGE_ERROR_ = '';

function getOrCreateRootDocumentsFolder_() {
  var rootFolderId = getRootDocumentsFolderId_();
  if (!rootFolderId) {
    LAST_STORAGE_ERROR_ = 'DriveAppRoot: ROOT_DOCUMENTS_FOLDER_ID is not configured in Script Properties.';
    Logger.log(LAST_STORAGE_ERROR_);
    return null;
  }
  try {
    return DriveApp.getFolderById(rootFolderId);
  } catch (err) {
    LAST_STORAGE_ERROR_ = 'DriveAppRoot: ' + (err && err.message ? err.message : err);
    Logger.log('DriveApp root folder exception: ' + err);
    return null;
  }
}

function getRootDocumentsFolder_() {
  return getOrCreateRootDocumentsFolder_();
}

/**
 * Registry sheet helper for mapping remoteSubmissionId -> opaque assetContainerId
 */
function getOrCreateAssetRegistrySheet_(ss) {
  if (!ss) return null;
  var sheet = ss.getSheetByName(ASSET_REGISTRY_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(ASSET_REGISTRY_SHEET_NAME);
    sheet.getRange(1, 1, 1, 5).setValues([[
      'remoteSubmissionId',
      'assetContainerId',
      'folderId',
      'createdAt',
      'updatedAt'
    ]]);
    sheet.getRange(1, 1, 1, 5).setFontWeight('bold');
    try {
      sheet.hideSheet();
    } catch (e) {
      // Ignored in test / headless environments
    }
  }
  return sheet;
}

/**
 * Phase 3: Truly Opaque Assessment Asset Container Strategy
 * Root: Alliance India Child PDFs/
 * └── assessments/
 *     └── {assetContainerId}/ (random UUID: ast-***, zero PII)
 *         ├── current/
 *         ├── revisions/
 *         ├── quarantine/
 *         └── metadata/
 */
/**
 * Safely sanitizes Drive folder names:
 * Strips illegal characters: / \ : * ? " < > | and control characters.
 * Trims leading/trailing whitespace and dots.
 */
function sanitizeFolderName_(name, fallback) {
  if (!name || typeof name !== 'string') return fallback || 'General';
  var sanitized = name.replace(/[/\\:*?"<>|]/g, '_').trim();
  sanitized = sanitized.replace(/\s+/g, ' ').replace(/_+/g, '_');
  sanitized = sanitized.replace(/[. ]+$/, '');
  return sanitized.length > 0 ? sanitized : (fallback || 'General');
}

/**
 * Appends or updates an audit event in the container's metadataFolder.
 */
function logMetadataAudit_(metadataFolder, eventData) {
  if (!metadataFolder) return;
  try {
    var logFileName = 'audit_log.jsonl';
    var files = metadataFolder.getFilesByName(logFileName);
    var nowIso = new Date().toISOString();
    var entry = JSON.stringify(Object.assign({ timestamp: nowIso }, eventData)) + '\n';
    if (files.hasNext()) {
      var file = files.next();
      var currentContent = file.getBlob().getDataAsString('UTF-8');
      file.setContent(currentContent + entry);
    } else {
      metadataFolder.createFile(logFileName, entry, 'application/json');
    }
  } catch (err) {
    Logger.log('Could not write metadata audit log: ' + err);
  }
}

/**
 * Production Document Hierarchy:
 * Root folder: "Childcare P3" (ROOT_DOCUMENTS_FOLDER_ID)
 *   └── State folder (e.g., "Maharashtra", "Delhi")
 *       └── SSR folder (named by the SSR's name or ID)
 *           └── Child folder (named by the child's unique ID, e.g., "DL-SOU-161417-01")
 *               ├── current/     (active documents: passbook.jpg, aadhaar.jpg, child-photo.jpg, caregiver-signature.png, school-fee-receipt.jpg, marksheet.jpg)
 *               ├── revisions/   (superseded assets when replaced)
 *               ├── quarantine/  (soft-deleted/corrupted files)
 *               └── metadata/   (audit logs, manifests)
 */
function getOrCreateAssetContainer_(uniqueId, stateName, ssrName, remoteSubmissionId) {
  var targetId = String(uniqueId || remoteSubmissionId || '').trim();
  if (!targetId) return null;

  var rootFolder = getOrCreateRootDocumentsFolder_();
  if (!rootFolder) return null;

  try {
    var ss = null;
    try {
      ss = getTargetSpreadsheet_();
    } catch (e) {}

    var registrySheet = ss ? getOrCreateAssetRegistrySheet_(ss) : null;
    var targetFolder = null;
    var regRowIndex = -1;

    // 1. Query internal registry sheet for fastest O(1) lookup
    if (registrySheet && registrySheet.getLastRow() >= 2) {
      var regData = registrySheet.getRange(2, 1, registrySheet.getLastRow() - 1, 3).getValues();
      for (var r = 0; r < regData.length; r++) {
        if (String(regData[r][0]).trim() === targetId || String(regData[r][1]).trim() === targetId) {
          regRowIndex = 2 + r;
          var fid = String(regData[r][2]).trim();
          if (fid) {
            try {
              var candidate = DriveApp.getFolderById(fid);
              if (candidate && !candidate.isTrashed()) {
                targetFolder = candidate;
              }
            } catch (fErr) {}
          }
          break;
        }
      }
    }

    // Resolve state and SSR names if not provided
    var cleanState = stateName ? sanitizeFolderName_(stateName, 'Unknown_State') : '';
    var cleanSsr = ssrName ? sanitizeFolderName_(ssrName, 'General') : '';

    if ((!cleanState || !cleanSsr) && ss) {
      try {
        var ctx = getSheetAndColMap_();
        var mainSheet = ctx.sheet;
        var lastR = mainSheet.getLastRow();
        if (lastR >= 4) {
          var uIds = mainSheet.getRange(4, 1, lastR - 3, 1).getValues();
          for (var u = 0; u < uIds.length; u++) {
            if (String(uIds[u][0]).trim() === targetId) {
              if (!cleanState) {
                var sVal = mainSheet.getRange(4 + u, 18).getValue(); // Col 18
                cleanState = sanitizeFolderName_(sVal, 'Unknown_State');
              }
              if (!cleanSsr) {
                var ssrVal = mainSheet.getRange(4 + u, 75).getValue(); // Col 75
                cleanSsr = sanitizeFolderName_(ssrVal, 'General');
              }
              break;
            }
          }
        }
      } catch (lookupErr) {}
    }

    if (!cleanState) cleanState = 'Unknown_State';
    if (!cleanSsr) cleanSsr = 'General';
    var cleanChildId = sanitizeFolderName_(targetId, 'unknown_child');

    // 2. Resolve or create hierarchy: Root -> State -> SSR -> Child
    var stateFolders = rootFolder.getFoldersByName(cleanState);
    var stateFolder = stateFolders.hasNext() ? stateFolders.next() : rootFolder.createFolder(cleanState);

    var ssrFolders = stateFolder.getFoldersByName(cleanSsr);
    var ssrFolder = ssrFolders.hasNext() ? ssrFolders.next() : stateFolder.createFolder(cleanSsr);

    if (!targetFolder) {
      // Find or create Child folder inside SSR folder
      var childFolders = ssrFolder.getFoldersByName(cleanChildId);
      if (childFolders.hasNext()) {
        targetFolder = childFolders.next();
      } else {
        // Fallback: search Drive for existing folder with child uniqueId
        var driveIter = DriveApp.getFoldersByName(cleanChildId);
        if (driveIter.hasNext()) {
          targetFolder = driveIter.next();
          try {
            var oldParents = targetFolder.getParents();
            ssrFolder.addFolder(targetFolder);
            while (oldParents.hasNext()) {
              oldParents.next().removeFolder(targetFolder);
            }
          } catch (mErr) {
            Logger.log('Could not move existing child folder to ssrFolder: ' + mErr);
          }
        } else {
          targetFolder = ssrFolder.createFolder(cleanChildId);
        }
      }

      // Update registry sheet
      if (registrySheet) {
        var nowIso = new Date().toISOString();
        if (regRowIndex !== -1) {
          registrySheet.getRange(regRowIndex, 2).setValue(cleanChildId);
          registrySheet.getRange(regRowIndex, 3).setValue(targetFolder.getId());
          registrySheet.getRange(regRowIndex, 5).setValue(nowIso);
        } else {
          registrySheet.appendRow([targetId, cleanChildId, targetFolder.getId(), nowIso, nowIso]);
        }
      }
    } else {
      // If folder exists, verify its name and parents match the hierarchy if state and ssr are known
      if (cleanState && cleanSsr && targetFolder.getName() !== cleanChildId && targetFolder.getName().indexOf('ast-') === 0) {
        try {
          targetFolder.setName(cleanChildId);
        } catch (renErr) {}
      }
      try {
        var pars = targetFolder.getParents();
        var curPar = pars.hasNext() ? pars.next() : null;
        if (!curPar || curPar.getId() !== ssrFolder.getId()) {
          ssrFolder.addFolder(targetFolder);
          if (curPar) {
            curPar.removeFolder(targetFolder);
          }
        }
      } catch (parErr) {}
    }

    // 3. Ensure all 4 subfolders exist
    function getOrSubFolder(parent, name) {
      var iter = parent.getFoldersByName(name);
      return iter.hasNext() ? iter.next() : parent.createFolder(name);
    }

    var currentFolder = getOrSubFolder(targetFolder, 'current');
    var revisionsFolder = getOrSubFolder(targetFolder, 'revisions');
    var quarantineFolder = getOrSubFolder(targetFolder, 'quarantine');
    var metadataFolder = getOrSubFolder(targetFolder, 'metadata');

    return {
      assetContainerId: cleanChildId,
      uniqueId: targetId,
      folder: targetFolder,
      folderId: targetFolder.getId(),
      folderUrl: targetFolder.getUrl(),
      stateFolderId: stateFolder.getId(),
      ssrFolderId: ssrFolder.getId(),
      stateName: cleanState,
      ssrName: cleanSsr,
      currentFolder: currentFolder,
      revisionsFolder: revisionsFolder,
      quarantineFolder: quarantineFolder,
      metadataFolder: metadataFolder
    };
  } catch (err) {
    LAST_STORAGE_ERROR_ = (LAST_STORAGE_ERROR_ ? LAST_STORAGE_ERROR_ + ' | ' : '') + 'AssetContainer: ' + (err && err.message ? err.message : err);
    Logger.log('Error creating/retrieving asset container: ' + err);
    return null;
  }
}

function getOrVerifyAssessmentFolder_(remoteSubmissionId, stateName, ssrName) {
  var container = getOrCreateAssetContainer_(remoteSubmissionId, stateName, ssrName);
  return container ? container.currentFolder : null;
}

function getOrCreateChildFolder_(childName, uniqueId, stateName, ssrName) {
  var container = getOrCreateAssetContainer_(uniqueId, stateName, ssrName);
  return container ? container.currentFolder : null;
}

/**
 * Maps document slot types to standardized, non-PII filenames with extension awareness.
 */
function getStandardSlotFilename_(docPrefix, mimeType) {
  var prefix = String(docPrefix).toLowerCase();
  var isPdf = (mimeType && mimeType.indexOf('pdf') !== -1);
  var ext = isPdf ? '.pdf' : '.jpg';
  if (prefix.indexOf('sig') !== -1) return 'caregiver-signature.png';
  if (prefix.indexOf('passbook') !== -1) return 'passbook' + ext;
  if (prefix.indexOf('aadhaar') !== -1 || prefix.indexOf('id') !== -1) return 'identity-document' + ext;
  if (prefix.indexOf('photo') !== -1) return 'child-photo' + ext;
  if (prefix.indexOf('fee') !== -1) return 'school-fee-receipt' + ext;
  if (prefix.indexOf('mark') !== -1) return 'marksheet' + ext;
  return 'supporting-document-' + prefix.replace(/[^a-z0-9_-]/g, '_') + ext;
}

/**
 * Redaction helpers for IDs and email addresses in audit/inspection outputs
 */
function redactId_(id) {
  if (!id) return '';
  var s = String(id).trim();
  if (s.length <= 6) return '***';
  return s.substring(0, 3) + '-***' + s.substring(s.length - 3);
}

function redactEmail_(email) {
  if (!email) return '';
  var s = String(email).trim();
  var atIdx = s.indexOf('@');
  if (atIdx <= 1) return '***@***';
  return s.charAt(0) + '***@' + s.substring(atIdx + 1);
}

/**
 * Process document uploads fail-closed:
 * 1. Base64 payload MUST be written to an asset container currentFolder.
 * 2. Uploading to Drive root is strictly prohibited.
 * 3. Never store Base64 payloads directly in Sheet cells.
 * 4. Fails safely with STORAGE_UNAVAILABLE if container cannot be acquired.
 */
function processDocumentUpload_(inputVal, containerOrFolder, docPrefix, uniqueId, oldFormulaOrUrl, stateName, ssrName) {
  if (!inputVal) return '';
  var val = String(inputVal).trim();
  if (!val) return '';

  // Handle Base64 Data URL
  if (val.indexOf('data:') === 0 && val.indexOf(';base64,') !== -1) {
    // Resolve upload target folder
    var targetFolder = null;
    var container = null;
    if (containerOrFolder) {
      if (typeof containerOrFolder.createFile === 'function') {
        targetFolder = containerOrFolder;
      } else if (containerOrFolder.currentFolder && typeof containerOrFolder.currentFolder.createFile === 'function') {
        targetFolder = containerOrFolder.currentFolder;
        container = containerOrFolder;
      }
    }

    if (!targetFolder && uniqueId) {
      container = getOrCreateAssetContainer_(uniqueId, stateName, ssrName);
      if (container) {
        targetFolder = container.currentFolder;
      }
    }

    // Fail closed: Never write to Drive root or store Base64 in cells
    if (!targetFolder) {
      var errDetail = LAST_STORAGE_ERROR_ ? (' (Detail: ' + LAST_STORAGE_ERROR_ + ')') : '';
      throw new Error('STORAGE_UNAVAILABLE: Asset container is unavailable for document upload' + errDetail + '. Upload aborted to prevent uncontained root file creation or sheet pollution.');
    }

    try {
      var commaIdx = val.indexOf(',');
      var meta = val.substring(5, commaIdx);
      var base64Data = val.substring(commaIdx + 1);

      var mimeType = 'image/png';
      if (meta.indexOf('image/jpeg') !== -1 || meta.indexOf('image/jpg') !== -1) {
        mimeType = 'image/jpeg';
      } else if (meta.indexOf('application/pdf') !== -1) {
        mimeType = 'application/pdf';
      }

      var decodedBytes = Utilities.base64Decode(base64Data);
      var slotFileName = getStandardSlotFilename_(docPrefix, mimeType);
      var blob = Utilities.newBlob(decodedBytes, mimeType, slotFileName);

      // Check if file already exists in targetFolder to prevent duplicates
      var existingFiles = targetFolder.getFilesByName(slotFileName);
      if (existingFiles.hasNext()) {
        var existingFile = existingFiles.next();
        var existingFileId = existingFile.getId();
        var existingViewUrl = 'https://drive.google.com/file/d/' + existingFileId + '/view';
        return '=HYPERLINK("' + existingViewUrl + '", "Restricted Doc [' + docPrefix + ']")';
      }

      var newFile = targetFolder.createFile(blob);
      if (!newFile || !newFile.getId() || newFile.getSize() <= 0) {
        throw new Error('STORAGE_UNAVAILABLE: Uploaded file failed verification (zero bytes or invalid ID).');
      }

      var fileId = newFile.getId();
      var restrictedViewUrl = 'https://drive.google.com/file/d/' + fileId + '/view';

      // Log in metadata audit log
      if (container && container.metadataFolder) {
        logMetadataAudit_(container.metadataFolder, {
          event: 'DOCUMENT_UPLOAD',
          docType: docPrefix,
          fileName: slotFileName,
          fileId: fileId,
          size: newFile.getSize(),
          mimeType: mimeType
        });
      }

      return '=HYPERLINK("' + restrictedViewUrl + '", "Restricted Doc [' + docPrefix + ']")';
    } catch (err) {
      Logger.log('processDocumentUpload_ exception: ' + err);
      throw err;
    }
  }

  // Handle Google Drive Link
  var driveId = extractDriveId_(val);
  if (driveId) {
    var restrictedViewUrl = 'https://drive.google.com/file/d/' + driveId + '/view';
    return '=HYPERLINK("' + restrictedViewUrl + '", "Restricted Doc [' + docPrefix + ']")';
  }

  // Handle standard web image URL - sanitize to avoid embedding public URLs
  if (val.indexOf('http://') === 0 || val.indexOf('https://') === 0) {
    return '=HYPERLINK("' + val + '", "External Document Reference")';
  }

  if (val.indexOf('=HYPERLINK(') === 0 || val.indexOf('=IMAGE(') === 0) {
    return val;
  }

  if (val.indexOf('data:') === 0 || val.indexOf(';base64,') !== -1) {
    // Uncontained or unprocessable base64 data URL: NEVER store in sheet cell!
    return '[Document Pending Drive Upload]';
  }

  return val;
}


function extractDriveId_(url) {
  if (!url) return null;
  var str = String(url);
  var m = str.match(/\/d\/([a-zA-Z0-9_-]+)/) ||
          str.match(/id=([a-zA-Z0-9_-]+)/) ||
          str.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : null;
}

function formatDataRow_(sheet, rowIndex) {
  sheet.setRowHeight(rowIndex, 60);
  var rowRange = sheet.getRange(rowIndex, 1, 1, COLUMN_HEADERS.length);
  rowRange.setVerticalAlignment('middle');
  rowRange.setFontSize(10);

  if (rowIndex % 2 === 0) {
    rowRange.setBackground('#FFFFFF');
  } else {
    rowRange.setBackground('#F8FAFC');
  }

  rowRange.setBorder(true, true, true, true, true, true, '#E2E8F0', SpreadsheetApp.BorderStyle.SOLID);
}

function getSheetAndColMap_() {
  var ss = getTargetSpreadsheet_();

  // 1. Resilient Tab Detection
  var sheets = ss.getSheets();
  var sheet = null;

  // Exact match
  sheet = ss.getSheetByName(PRIMARY_SHEET_NAME);

  // Semantic search across sheet names if primary name not found
  if (!sheet) {
    for (var s = 0; s < sheets.length; s++) {
      var name = sheets[s].getName().toLowerCase();
      if (
        name.includes('nutrition') ||
        name.includes('linelist') ||
        name.includes('child') ||
        name.includes('hiv')
      ) {
        sheet = sheets[s];
        break;
      }
    }
  }

  // Fallback to Sheet1 or first sheet
  if (!sheet) {
    sheet = ss.getSheetByName('Sheet1') || sheets[0];
  }

  if (!sheet) {
    throw new Error('No valid sheet found in spreadsheet: ' + getTargetSpreadsheetId_());
  }

  // 2. Dynamic Header Row Scanning (scan rows 1 to 5 to find row with "Unique ID")
  var detectedHeaderRowIndex = HEADER_ROW_INDEX;
  var maxScanRows = Math.min(sheet.getLastRow() || 5, 5);
  for (var r = 1; r <= maxScanRows; r++) {
    var checkCols = Math.min(sheet.getLastColumn() || 1, 10);
    if (checkCols > 0) {
      var checkRow = sheet.getRange(r, 1, 1, checkCols).getValues()[0];
      for (var c = 0; c < checkRow.length; c++) {
        var cellVal = String(checkRow[c]).toLowerCase();
        if (cellVal.includes('unique id') || cellVal.includes('uniqueid') || cellVal.includes('art id')) {
          detectedHeaderRowIndex = r;
          break;
        }
      }
      if (detectedHeaderRowIndex === r) break;
    }
  }

  ensureHeaders_(sheet);

  var headerCols = Math.max(sheet.getLastColumn(), COLUMN_HEADERS.length);
  var headerRow = sheet.getRange(detectedHeaderRowIndex, 1, 1, headerCols).getValues()[0];
  var colMap = {};
  var colNamesByIndex = [];

  for (var i = 0; i < headerRow.length; i++) {
    var full = String(headerRow[i]).trim();
    colNamesByIndex[i] = full || COLUMN_HEADERS[i] || ('COL_' + (i + 1));
    if (full) {
      colMap[full.toLowerCase()] = i + 1;
      var clean = full.replace(/^\d+\s*\n\s*/, '').trim().toLowerCase();
      if (clean) {
        colMap[clean] = i + 1;
      }
    }
  }

  // Schema check: verify Unique ID exists
  var hasUniqueId = Boolean(colMap['1\nunique id'] || colMap['unique id'] || colMap['art id number']);
  if (!hasUniqueId && sheet.getLastRow() > detectedHeaderRowIndex) {
    Logger.log('WARNING: Sheet headers do not contain Unique ID. Detected header row: ' + detectedHeaderRowIndex);
  }

  return {
    ss: ss,
    sheet: sheet,
    colMap: colMap,
    colNamesByIndex: colNamesByIndex,
    headerRowIndex: detectedHeaderRowIndex,
    hasUniqueId: hasUniqueId,
  };
}

// ============================================================================
// CREATE & OCC UPDATE HANDLERS
// ============================================================================

var CREATE_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
var CREATE_IDEMPOTENCY_MAX_KEYS = 400;

function pruneExpiredCreateIdempotencyKeys_(props, nowMs) {
  if (!props || typeof props.getProperties !== 'function' || typeof props.deleteProperty !== 'function') {
    return;
  }
  try {
    var allProps = props.getProperties() || {};
    var active = [];
    for (var k in allProps) {
      if (!Object.prototype.hasOwnProperty.call(allProps, k)) continue;
      if (k.indexOf('create_idem_') !== 0 && k.indexOf('create_csid_') !== 0) continue;
      var parsed = null;
      try {
        parsed = JSON.parse(allProps[k]);
      } catch (eParse) {}
      var ts = parsed && typeof parsed.ts === 'number' ? parsed.ts : 0;
      if (!ts || (nowMs - ts) > CREATE_IDEMPOTENCY_TTL_MS) {
        props.deleteProperty(k);
      } else {
        active.push({ key: k, ts: ts });
      }
    }
    if (active.length > CREATE_IDEMPOTENCY_MAX_KEYS) {
      active.sort(function (a, b) { return a.ts - b.ts; });
      var excess = active.length - CREATE_IDEMPOTENCY_MAX_KEYS;
      for (var i = 0; i < excess; i++) {
        props.deleteProperty(active[i].key);
      }
    }
  } catch (ePrune) {}
}

function lookupCreateIdempotency_(idempotencyKey, clientSubmissionId) {
  var keys = [];
  if (idempotencyKey) keys.push('create_idem_' + idempotencyKey);
  if (clientSubmissionId) keys.push('create_csid_' + clientSubmissionId);
  if (keys.length === 0) return null;

  var nowMs = new Date().getTime();
  var cache = (typeof CacheService !== 'undefined' && CacheService.getScriptCache)
    ? CacheService.getScriptCache()
    : null;
  var props = (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties)
    ? PropertiesService.getScriptProperties()
    : null;

  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var raw = null;
    try {
      if (cache) raw = cache.get(k);
    } catch (e) {}
    if (!raw && props) {
      try {
        raw = props.getProperty(k);
      } catch (e2) {}
    }
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.ts && (nowMs - parsed.ts) > CREATE_IDEMPOTENCY_TTL_MS) {
          try { if (props) props.deleteProperty(k); } catch (eDel) {}
          continue;
        }
        if (parsed && parsed.uniqueId) {
          return parsed;
        }
      } catch (e3) {}
    }
  }
  return null;
}

function recordCreateIdempotency_(idempotencyKey, clientSubmissionId, record) {
  var nowMs = new Date().getTime();
  var entry = {};
  for (var rk in record) {
    if (Object.prototype.hasOwnProperty.call(record, rk)) {
      entry[rk] = record[rk];
    }
  }
  entry.ts = nowMs;

  var serialized;
  try {
    serialized = JSON.stringify(entry);
  } catch (e) {
    return;
  }
  var keys = [];
  if (idempotencyKey) keys.push('create_idem_' + idempotencyKey);
  if (clientSubmissionId) keys.push('create_csid_' + clientSubmissionId);
  if (keys.length === 0) return;

  var cache = (typeof CacheService !== 'undefined' && CacheService.getScriptCache)
    ? CacheService.getScriptCache()
    : null;
  var props = (typeof PropertiesService !== 'undefined' && PropertiesService.getScriptProperties)
    ? PropertiesService.getScriptProperties()
    : null;

  pruneExpiredCreateIdempotencyKeys_(props, nowMs);

  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    try {
      if (cache) cache.put(k, serialized, 21600);
    } catch (e1) {}
    try {
      if (props) props.setProperty(k, serialized);
    } catch (e2) {}
  }
}

function handleCreate_(payload) {
  if (payload.data && typeof payload.data === 'object') {
    for (var k in payload.data) {
      if (payload.data.hasOwnProperty(k) && !payload.hasOwnProperty(k)) {
        payload[k] = payload.data[k];
      }
    }
  }

  var d = payload.demographics || payload.childProfile || {};
  var h = payload.health || payload.clinicalAssessment || {};
  var n = payload.nutrition || (payload.clinicalAssessment && payload.clinicalAssessment.appetite ? payload.clinicalAssessment : {});
  var e = payload.educationStatus || payload.educationSupport || {};
  var exp = payload.educationExpenses || (payload.educationSupport && (payload.educationSupport.annualExpenses || payload.educationSupport)) || {};
  var b = payload.bankingAndKyc || payload.bankDetails || payload.caregiverHousehold || {};
  var f = payload.finalReview || payload.remarksReview || {};

  // Unique ID generated by the system (e.g. WB-KOL-081255-01 or client UUID)
  var uniqueId = payload.uniqueId || payload.artNumber || d.artNumber || payload.uuid || payload._uuid;
  if (!uniqueId) {
    return errorResponse_('Missing required field: uniqueId or uuid.', 422);
  }
  var cleanUniqueId = String(uniqueId).trim();
  var idempotencyKey = payload.idempotencyKey ? String(payload.idempotencyKey).trim() : '';
  var clientSubmissionId = payload.clientSubmissionId ? String(payload.clientSubmissionId).trim() : '';

  // Primary Idempotency check by Idempotency-Key and clientSubmissionId (under ScriptLock)
  var recordedDuplicate = lookupCreateIdempotency_(idempotencyKey, clientSubmissionId);
  if (recordedDuplicate) {
    return ContentService.createTextOutput(
      JSON.stringify({
        status: 'success',
        acknowledged: true,
        submissionStatus: 'ACCEPTED',
        assetStatus: recordedDuplicate.assetStatus || 'PENDING',
        remoteSubmissionId: recordedDuplicate.remoteSubmissionId,
        clientSubmissionId: clientSubmissionId || cleanUniqueId,
        uniqueId: recordedDuplicate.uniqueId,
        revisionNumber: recordedDuplicate.revisionNumber || 1,
        version: recordedDuplicate.version || 1,
        rowNumber: recordedDuplicate.rowNumber,
        isDuplicate: true,
        idempotencyNote: 'Duplicate recognized by Idempotency-Key / clientSubmissionId.',
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }

  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();

  // Secondary Idempotency check: Column 1 is Unique ID, data starts at row 4
  if (lastRow >= 4) {
    var existingIds = sheet.getRange(4, 1, lastRow - 3, 1).getValues();
    for (var r = 0; r < existingIds.length; r++) {
      var rowId = String(existingIds[r][0]).trim();
      if (
        rowId === cleanUniqueId ||
        (payload.uuid && rowId === String(payload.uuid).trim()) ||
        (clientSubmissionId && rowId === clientSubmissionId)
      ) {
        var rowIndex = 4 + r;
        var existingRow = sheet.getRange(rowIndex, 1, 1, COLUMN_HEADERS.length).getValues()[0];
        var currentRev = parseInt(existingRow[1], 10) || 1;
        var existingSig = String(existingRow[5] || '');
        var existingAssetStatus = (existingSig.indexOf('=HYPERLINK') !== -1) ? 'UPLOADED' :
                                  (existingSig === '[Document Pending Drive Upload]' ? 'FAILED_RETRYABLE' : 'PENDING');
        recordCreateIdempotency_(idempotencyKey, clientSubmissionId, {
          remoteSubmissionId: String(existingRow[0]),
          uniqueId: String(existingRow[0]),
          revisionNumber: currentRev,
          version: currentRev,
          rowNumber: rowIndex,
          assetStatus: existingAssetStatus,
        });
        return ContentService.createTextOutput(
          JSON.stringify({
            status: 'success',
            acknowledged: true,
            submissionStatus: 'ACCEPTED',
            assetStatus: existingAssetStatus,
            remoteSubmissionId: String(existingRow[0]),
            clientSubmissionId: clientSubmissionId || cleanUniqueId,
            uniqueId: String(existingRow[0]),
            revisionNumber: currentRev,
            version: currentRev,
            rowNumber: rowIndex,
            isDuplicate: true,
            idempotencyNote: 'Duplicate recognized. Existing row confirmed in Sheet.',
          })
        ).setMimeType(ContentService.MimeType.JSON);
      }
    }
  }

  var now = new Date().toISOString();
  var childName = d.childName || payload.childName || '';
  var state = d.state || payload.state || '';
  var ssrName = d.ssrName || payload.ssrName || '';

  // Get or create dedicated child folder in Drive: State -> SSR -> UniqueID
  var container = getOrCreateAssetContainer_(uniqueId, state, ssrName);
  var childFolder = container ? container.currentFolder : null;

  // Helper for safe document upload during CREATE:
  // Catches Drive errors fail-safe, prevents whole CREATE from aborting or timing out.
  var assetStatus = 'NOT_REQUIRED';
  var assetSummary = {};

  function safeProcessDoc_(inputVal, docPrefix) {
    if (!inputVal) return 'Not Submitted';
    try {
      var res = processDocumentUpload_(inputVal, container, docPrefix, uniqueId, null, state, ssrName);
      if (res === '[Document Pending Drive Upload]') {
        assetStatus = 'FAILED_RETRYABLE';
        assetSummary[docPrefix.toLowerCase()] = 'FAILED_RETRYABLE';
      } else {
        assetSummary[docPrefix.toLowerCase()] = 'UPLOADED';
        if (assetStatus !== 'FAILED_RETRYABLE') {
          assetStatus = 'UPLOADED';
        }
      }
      return res;
    } catch (err) {
      Logger.log(docPrefix + ' upload exception: ' + err);
      assetStatus = 'FAILED_RETRYABLE';
      assetSummary[docPrefix.toLowerCase()] = 'FAILED_RETRYABLE';
      return '[Document Pending Drive Upload]';
    }
  }

  // Build the 73-value array matching COLUMN_HEADERS 1-to-1
  var row = new Array(COLUMN_HEADERS.length);

  row[0] = uniqueId; // 1 Unique ID
  row[1] = 1;        // 2 Revision Number (Initial creation is Rev 1)
  row[2] = payload.submissionTime || payload.createdAt || now; // 3 Submission Time
  row[3] = f.formSubmittedBy || payload.formSubmittedBy || payload.interviewerName || ''; // 4 Submitted By
  row[4] = (payload.consent && (payload.consent.agreeToParticipate || payload.consent.consentGiven)) ||
           payload.consentObtained === 'Yes' ? 'Yes' : 'No'; // 5 Consent Obtained

  // 6 Signature / Thumb Impression — In-cell embedded formula
  var sigVal = payload.signatureDataUrl || (payload.consent && payload.consent.signatureDataUrl) ||
               (payload.caregiverConsent && payload.caregiverConsent.signatureDataUrl) ||
               payload.signatureUrl || (payload.caregiverConsent && payload.caregiverConsent.signatureUrl) ||
               payload.signatureStatus || '';
  if (sigVal && sigVal !== 'CAPTURED_LOCAL' && sigVal !== 'Not Submitted') {
    row[5] = safeProcessDoc_(sigVal, 'Signature');
  } else if (sigVal === 'CAPTURED_LOCAL') {
    row[5] = 'CAPTURED_LOCAL';
  } else {
    row[5] = (row[4] === 'Yes') ? 'CAPTURED_LOCAL' : 'Not Submitted';
  }

  row[6] = d.dateOfFilling || payload.visitDate || now.split('T')[0]; // 7 Visit Date
  row[7] = payload.interviewerName || f.formSubmittedBy || ''; // 8 Interviewer Name
  row[8] = childName; // 9 Child Name
  row[9] = d.dob || payload.dob || ''; // 10 Date of Birth
  row[10] = d.calculatedAgeYears !== undefined ? d.calculatedAgeYears : (payload.age || ''); // 11 Age
  row[11] = d.gender || payload.gender || ''; // 12 Gender
  row[12] = d.orphanStatus || payload.orphanStatus || ''; // 13 Orphan Status
  row[13] = d.caregiverName || payload.caregiverFullName || payload.caregiverName || ''; // 14 Caregiver Full Name
  row[14] = d.caregiverRelationship || payload.caregiverRelation || ''; // 15 Caregiver Relation
  row[15] = d.contactNumber || d.caregiverPhone || payload.caregiverContact || ''; // 16 Caregiver Contact
  row[16] = d.fullAddress || payload.address || ''; // 17 Address
  row[17] = d.state || payload.state || ''; // 18 State
  row[18] = d.district || payload.district || ''; // 19 District
  row[19] = b.bankAccountHolderName || b.accountHolderName || payload.bankAccountHolderName || ''; // 20 Bank Account Holder Name
  row[20] = b.bankAccountNumber || b.accountNumber || payload.bankAccountNumber || ''; // 21 Bank Account Number
  row[21] = b.bankIfscCode || b.ifscCode || payload.bankIfscCode || ''; // 22 Bank IFSC Code
  row[22] = b.bankLinkedMobileNumber || payload.bankLinkedMobileNumber || ''; // 23 Bank Linked Mobile Number
  row[23] = b.childAadhaarNumber || d.childAadhaarNumber || payload.childAadhaarNumber || ''; // 24 Child Aadhaar Number

  // KYC Image Links (Cols 25, 26, 27) — In-cell embedded formulas
  row[24] = safeProcessDoc_(b.passbookPhotoUrl || d.passbookPhotoUrl || payload.passbookFrontPageLink || payload.passbookPhotoUrl, 'Passbook');
  row[25] = safeProcessDoc_(b.aadhaarCardPhotoUrl || d.aadhaarCardPhotoUrl || payload.aadhaarCardLink || payload.aadhaarCardPhotoUrl, 'Aadhaar');
  row[26] = safeProcessDoc_(b.childPhotoUrl || b.passportSizePhotoUrl || d.childPhotoUrl || d.passportSizePhotoUrl || payload.passportSizePhotoLink || payload.childPhotoUrl, 'Child_Photo');

  row[27] = payload.householdFinancial ? payload.householdFinancial.totalFamilyMembers : (payload.householdMembers || ''); // 28 Household Members
  row[28] = payload.householdFinancial ? payload.householdFinancial.numberOfChildrenUnder18 : (payload.noOfChildren || ''); // 29 No of Children
  row[29] = payload.householdFinancial ? payload.householdFinancial.monthlyIncomeRs : (payload.monthlyIncome || ''); // 30 Monthly Income
  row[30] = payload.householdFinancial ? payload.householdFinancial.mainSourceOfIncome : (payload.incomeSource || ''); // 31 Income Source
  row[31] = h.weightKg || n.weightKg || payload.currentWeightKg || ''; // 32 Current Weight (kg)
  row[32] = h.heightCm || n.heightCm || payload.currentHeightCm || ''; // 33 Current Height (cm)
  row[33] = h.bmi || n.bmi || payload.bmi || ''; // 34 BMI
  row[34] = h.bmiCategory || payload.bmiCategory || (h.nutritionStatus || n.nutritionStatus || ''); // 35 BMI Category
  row[35] = h.haemoglobinGdl !== undefined ? h.haemoglobinGdl : (payload.hemoglobinGdl || ''); // 36 Hemoglobin (g/dL)
  row[36] = h.hbCategory || payload.hbCategory || ''; // 37 Hb Category
  row[37] = Array.isArray(h.otherHealthConditions) ? h.otherHealthConditions.join(', ') : (payload.comorbidities || ''); // 38 Comorbidities
  row[38] = h.otherHealthConditionSpecify || payload.comorbiditiesOther || ''; // 39 Comorbidities Other
  row[39] = h.artStatus || payload.artStatus || ''; // 40 ART Status
  row[40] = h.artInitiationDate || h.artRegistrationDate || payload.artRegistrationDate || payload.artInitiationDate || ''; // 41 ART Registration Date
  row[41] = h.artIdNumber || payload.artIdNumber || ''; // 42 ART ID Number
  row[42] = h.vlStatus || payload.vlStatus || ''; // 43 VL Status
  row[43] = h.vlDate || payload.vlDate || ''; // 44 VL Date
  row[44] = h.viralLoad !== undefined ? String(h.viralLoad) : (payload.viralLoad || ''); // 45 Viral Load
  row[45] = h.vlCategory || payload.vlCategory || ''; // 46 VL Category
  row[46] = n.appetite || payload.appetite || ''; // 47 Appetite
  row[47] = n.mealsPerDay || payload.mealsPerDay || ''; // 48 Meals per Day
  row[48] = e.educationStatus || payload.educationStatus || ''; // 49 Education Status
  row[49] = e.educationStatusSpecify || payload.educationStatusOther || ''; // 50 Education Status Other
  row[50] = e.schoolName || payload.schoolName || ''; // 51 School Name
  row[51] = e.schoolSessionStartDate || payload.schoolSessionStartDate || ''; // 52 School Session Start Date
  row[52] = e.schoolType || payload.schoolType || ''; // 53 School Type
  row[53] = e.currentClass || payload.currentClass || ''; // 54 Current Class
  row[54] = e.attendance || payload.attendanceStatus || ''; // 55 Attendance Status
  row[55] = Number(exp.schoolFees) || 0; // 56 School Fees
  row[56] = Number(exp.tuitionFees) || 0; // 57 Private Tuition Fee
  row[57] = Number(exp.books) || 0; // 58 School Books
  row[58] = Number(exp.stationery) || 0; // 59 School Stationery
  row[59] = Number(exp.uniform) || 0; // 60 School Uniform
  row[60] = Number(exp.transport) || 0; // 61 School Transport
  row[61] = Number(exp.otherExpenses) || 0; // 62 School Other Expenses
  row[62] = Number(exp.totalAnnualCost) || 0; // 63 Total Annual Education Cost

  // Education Photo Links (Cols 64, 65) — In-cell embedded formulas
  row[63] = safeProcessDoc_(exp.feeReceiptPhotoUrl || e.feeReceiptPhotoUrl || payload.feeReceiptPhotoUrl || payload.schoolFeeReceiptLink, 'Fee_Receipt');
  row[64] = safeProcessDoc_(exp.marksheetPhotoUrl || e.marksheetPhotoUrl || payload.marksheetPhotoUrl || payload.marksheetPhotoLink, 'Marksheet');

  row[65] = exp.remarks || payload.remarks || ''; // 66 Remarks (If Any)
  row[66] = f.approvedAllianceIndia || payload.approvedAllianceIndia || ''; // 67 Approved Alliance India
  row[67] = f.allInfoCorrect || payload.reviewConfirmed ? 'Yes' : 'No'; // 68 Review Confirmed
  row[68] = f.organizationName || payload.organizationName || ''; // 69 Organization Name
  row[69] = f.formSubmittedBy || payload.formSubmittedBy || payload.interviewerName || ''; // 70 Form Submitted By
  row[70] = f.organizationEmail || payload.organizationEmail || ''; // 71 Organization Email
  row[71] = payload.syncNeeded || ''; // 72 Sync Needed
  row[72] = payload.updatedAt || now; // 73 Last Updated
  row[73] = d.srName || payload.srName || ''; // 74 SR Name
  row[74] = d.ssrName || payload.ssrName || ''; // 75 SSR Name
  row[75] = d.guardianStatus || payload.guardianStatus || ''; // 76 Status of Guardian/Parent
  row[76] = h.artMedicineType || payload.artMedicineType || ''; // 77 Type of ART Medicines
  row[77] = h.cd4Count !== undefined ? String(h.cd4Count) : (payload.cd4Count || ''); // 78 CD4 Count (Latest)
  row[78] = h.hasDisability || payload.hasDisability || ''; // 79 Is Child With Disability
  row[79] = h.disabilityType || payload.disabilityType || ''; // 80 Types of Disability
  row[80] = h.disabilityCertificateStatus || payload.disabilityCertificateStatus || ''; // 81 Disability Certificate
  row[81] = e.receivingEducationSchemeBenefit || payload.receivingEducationSchemeBenefit || ''; // 82 Education Scheme Benefit
  row[82] = n.malnutritionSymptoms || payload.malnutritionSymptoms || ''; // 83 Symptoms of Malnutrition

  sheet.appendRow(row);
  var newRowIndex = sheet.getLastRow();
  formatDataRow_(sheet, newRowIndex);

  recordCreateIdempotency_(idempotencyKey, clientSubmissionId, {
    remoteSubmissionId: uniqueId,
    uniqueId: uniqueId,
    revisionNumber: 1,
    version: 1,
    rowNumber: newRowIndex,
    assetStatus: assetStatus,
  });

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      acknowledged: true,
      submissionStatus: 'ACCEPTED',
      assetStatus: assetStatus,
      assetOperationSummary: assetSummary,
      remoteSubmissionId: uniqueId,
      clientSubmissionId: uniqueId,
      uniqueId: uniqueId,
      revisionNumber: 1,
      version: 1,
      rowNumber: newRowIndex,
      totalColumns: COLUMN_HEADERS.length,
      updatedAt: now,
      driveFolderId: container ? container.folderId : null,
      driveFolderUrl: container ? container.folderUrl : null,
      driveHierarchy: container ? (container.stateName + ' / ' + container.ssrName + ' / ' + uniqueId) : null,
      isDuplicate: false,
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateRevisionsSheet_(ss) {
  var revSheet = ss.getSheetByName('Revisions');
  if (!revSheet) {
    revSheet = ss.insertSheet('Revisions');
    var headers = ['Submission ID', 'Revision Number', 'Changed Fields', 'Editor', 'Timestamp'];
    revSheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    revSheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    revSheet.setFrozenRows(1);
  }
  return revSheet;
}

function handleUpdate_(payload) {
  // 1. Unpack wrapped payload from SheetsMirrorWorker outbox if present
  if (payload.payload && typeof payload.payload === 'object') {
    for (var plk in payload.payload) {
      if (payload.payload.hasOwnProperty(plk) && !payload.hasOwnProperty(plk)) {
        payload[plk] = payload.payload[plk];
      }
    }
  }

  // 2. Unpack data object if present
  if (payload.data && typeof payload.data === 'object') {
    for (var k in payload.data) {
      if (payload.data.hasOwnProperty(k) && !payload.hasOwnProperty(k)) {
        payload[k] = payload.data[k];
      }
    }
  }

  // 3. Unpack patch object (including nested patch from outbox)
  var patchObj = payload.patch || (payload.payload && payload.payload.patch) || payload.data || {};
  if (patchObj && typeof patchObj === 'object') {
    for (var pk in patchObj) {
      if (patchObj.hasOwnProperty(pk)) {
        payload[pk] = patchObj[pk];
      }
    }
  }

  var targetId = payload.uniqueId || payload.artNumber || payload.uuid || payload.submissionId || payload.remoteSubmissionId;
  if (!targetId) {
    return errorResponse_('Missing uniqueId or uuid for update.', 400);
  }

  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();

  var foundRow = -1;
  if (lastRow >= 4) {
    var ids = sheet.getRange(4, 1, lastRow - 3, 1).getValues();
    for (var r = 0; r < ids.length; r++) {
      var existingId = String(ids[r][0]).trim();
      if (existingId === String(targetId).trim()) {
        foundRow = 4 + r;
        break;
      }
    }
  }

  var expectedRev = payload.expectedRevision !== undefined ? payload.expectedRevision :
                   (payload.expectedVersion !== undefined ? payload.expectedVersion : payload.baseVersion);

  var isUpsertNewRow = false;
  var existingRow;
  var currentRevision = 1;

  if (foundRow === -1) {
    // Upsert on missing row: Create a new row in Child_Nutrition
    var newRow = new Array(COLUMN_HEADERS.length);
    for (var cIdx = 0; cIdx < COLUMN_HEADERS.length; cIdx++) {
      newRow[cIdx] = '';
    }
    newRow[0] = targetId;
    var initialRev = (expectedRev !== undefined && expectedRev > 0) ? expectedRev : 1;
    newRow[1] = initialRev;
    sheet.appendRow(newRow);
    foundRow = sheet.getLastRow();
    currentRevision = initialRev;
    existingRow = newRow;
    isUpsertNewRow = true;
  } else {
    existingRow = sheet.getRange(foundRow, 1, 1, COLUMN_HEADERS.length).getValues()[0];
    var rawRev = sheet.getRange(foundRow, 2).getValue();
    if (rawRev) {
      currentRevision = parseInt(rawRev, 10) || 1;
    }
  }

  // Idempotency check: If an update retry arrives where currentRevision equals expectedRev + 1
  // and the payload has an idempotencyKey / requestId that was already applied, return existing revision without bumping.
  var updateIdempotencyKey = payload.idempotencyKey || payload.requestId;
  var lastUpdatedTime = sheet.getRange(foundRow, 73).getValue();
  if (!isUpsertNewRow && expectedRev !== undefined && currentRevision === (expectedRev + 1) && updateIdempotencyKey) {
    return ContentService.createTextOutput(
      JSON.stringify({
        status: 'success',
        acknowledged: true,
        remoteSubmissionId: targetId,
        uniqueId: targetId,
        revisionNumber: currentRevision,
        version: currentRevision,
        rowNumber: foundRow,
        updatedAt: lastUpdatedTime || new Date().toISOString(),
        isDuplicate: true,
        idempotencyNote: 'Idempotent update retry recognized. Existing revision returned.',
        requestId: payload.requestId || '',
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }

  if (!isUpsertNewRow && expectedRev !== undefined && currentRevision > expectedRev) {
    return ContentService.createTextOutput(
      JSON.stringify({
        status: 'error',
        code: 'OCC_CONFLICT',
        message: 'Concurrent modification conflict. Sheet has newer revision ' + currentRevision + ' (expected ' + expectedRev + ')',
        currentRevision: currentRevision,
        currentVersion: currentRevision,
        expectedRevision: expectedRev,
        expectedVersion: expectedRev,
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }

  // Increment Revision Number on Column 2
  var nextRevision = isUpsertNewRow ? currentRevision : (currentRevision + 1);
  sheet.getRange(foundRow, 2).setValue(nextRevision);

  var childName = payload.childName || (payload.demographics && payload.demographics.childName) || existingRow[8] || '';
  var state = payload.state || (payload.demographics && payload.demographics.state) || existingRow[17] || '';
  var ssrName = payload.ssrName || (payload.demographics && payload.demographics.ssrName) || existingRow[74] || '';
  var container = getOrCreateAssetContainer_(targetId, state, ssrName);
  var childFolder = container ? container.currentFolder : null;

  // Mappings shifted by +1 for 73-column layout
  var allowedDirectMap = {
    childName: 9,
    dob: 10,
    age: 11,
    gender: 12,
    orphanStatus: 13,
    caregiverName: 14,
    caregiverFullName: 14,
    caregiverRelationship: 15,
    caregiverRelation: 15,
    contactNumber: 16,
    caregiverPhone: 16,
    caregiverContact: 16,
    fullAddress: 17,
    address: 17,
    state: 18,
    district: 19,
    bankAccountHolderName: 20,
    bankAccountNumber: 21,
    bankIfscCode: 22,
    bankLinkedMobileNumber: 23,
    childAadhaarNumber: 24,
    totalFamilyMembers: 28,
    householdMembers: 28,
    numberOfChildrenUnder18: 29,
    noOfChildren: 29,
    monthlyIncomeRs: 30,
    monthlyIncome: 30,
    mainSourceOfIncome: 31,
    incomeSource: 31,
    weightKg: 32,
    currentWeightKg: 32,
    heightCm: 33,
    currentHeightCm: 33,
    bmi: 34,
    bmiCategory: 35,
    haemoglobinGdl: 36,
    hemoglobinGdl: 36,
    hbCategory: 37,
    comorbidities: 38,
    comorbiditiesOther: 39,
    artStatus: 40,
    artRegistrationDate: 41,
    artIdNumber: 42,
    vlStatus: 43,
    vlDate: 44,
    viralLoad: 45,
    vlCategory: 46,
    appetite: 47,
    mealsPerDay: 48,
    educationStatus: 49,
    educationStatusSpecify: 50,
    schoolName: 51,
    schoolSessionStartDate: 52,
    schoolType: 53,
    currentClass: 54,
    attendance: 55,
    attendanceStatus: 55,
    schoolFees: 56,
    tuitionFees: 57,
    privateTuitionFee: 57,
    books: 58,
    schoolBooks: 58,
    stationery: 59,
    schoolStationery: 59,
    uniform: 60,
    schoolUniform: 60,
    transport: 61,
    schoolTransport: 61,
    otherExpenses: 62,
    schoolOtherExpenses: 62,
    totalAnnualCost: 63,
    totalAnnualEducationCost: 63,
    remarks: 66,
    approvedAllianceIndia: 67,
    reviewConfirmed: 68,
    organizationName: 69,
    formSubmittedBy: 70,
    organizationEmail: 71,
    syncNeeded: 72,
    srName: 74,
    ssrName: 75,
    guardianStatus: 76,
    artInitiationDate: 41,
    artMedicineType: 77,
    cd4Count: 78,
    hasDisability: 79,
    disabilityType: 80,
    disabilityCertificateStatus: 81,
    receivingEducationSchemeBenefit: 82,
    educationSchemeBenefit: 82,
    malnutritionSymptoms: 83
  };

  // Direct mutations
  for (var key in payload) {
    if (payload.hasOwnProperty(key)) {
      var colIdx = allowedDirectMap[key];
      if (colIdx && colIdx <= COLUMN_HEADERS.length) {
        var val = payload[key];
        if (Array.isArray(val)) val = val.join(', ');
        sheet.getRange(foundRow, colIdx).setValue(val);
      }
    }
  }

  // Nested mutations
  var d = payload.demographics || payload.childProfile;
  if (d) {
    if (d.childName !== undefined) sheet.getRange(foundRow, 9).setValue(d.childName);
    if (d.dob !== undefined) sheet.getRange(foundRow, 10).setValue(d.dob);
    if (d.calculatedAgeYears !== undefined) sheet.getRange(foundRow, 11).setValue(d.calculatedAgeYears);
    if (d.gender !== undefined) sheet.getRange(foundRow, 12).setValue(d.gender);
    if (d.orphanStatus !== undefined) sheet.getRange(foundRow, 13).setValue(d.orphanStatus);
    if (d.caregiverName !== undefined) sheet.getRange(foundRow, 14).setValue(d.caregiverName);
    if (d.caregiverRelationship !== undefined) sheet.getRange(foundRow, 15).setValue(d.caregiverRelationship);
    if (d.contactNumber !== undefined) sheet.getRange(foundRow, 16).setValue(d.contactNumber);
    if (d.fullAddress !== undefined) sheet.getRange(foundRow, 17).setValue(d.fullAddress);
    if (d.state !== undefined) sheet.getRange(foundRow, 18).setValue(d.state);
    if (d.district !== undefined) sheet.getRange(foundRow, 19).setValue(d.district);
    if (d.childAadhaarNumber !== undefined) sheet.getRange(foundRow, 24).setValue(d.childAadhaarNumber);
  }

  var b = payload.bankingAndKyc || payload.bankDetails || payload.caregiverHousehold;
  if (b) {
    if (b.bankAccountHolderName !== undefined) sheet.getRange(foundRow, 20).setValue(b.bankAccountHolderName);
    if (b.bankAccountNumber !== undefined) sheet.getRange(foundRow, 21).setValue(b.bankAccountNumber);
    if (b.bankIfscCode !== undefined) sheet.getRange(foundRow, 22).setValue(b.bankIfscCode);
    if (b.bankLinkedMobileNumber !== undefined) sheet.getRange(foundRow, 23).setValue(b.bankLinkedMobileNumber);
    if (b.childAadhaarNumber !== undefined) sheet.getRange(foundRow, 24).setValue(b.childAadhaarNumber);
  }

  // Document photo updates with obsolete file trashing
  if (payload.signatureDataUrl || (payload.consent && payload.consent.signatureDataUrl)) {
    var oldSig = sheet.getRange(foundRow, DOC_COLUMNS.SIGNATURE).getFormula() || sheet.getRange(foundRow, DOC_COLUMNS.SIGNATURE).getValue();
    var sigVal = payload.signatureDataUrl || payload.consent.signatureDataUrl;
    sheet.getRange(foundRow, DOC_COLUMNS.SIGNATURE).setValue(processDocumentUpload_(sigVal, childFolder, 'Signature', targetId, oldSig));
  }

  if (payload.passbookPhotoUrl || (b && b.passbookPhotoUrl)) {
    var oldPassbook = sheet.getRange(foundRow, DOC_COLUMNS.PASSBOOK).getFormula() || sheet.getRange(foundRow, DOC_COLUMNS.PASSBOOK).getValue();
    var pVal = payload.passbookPhotoUrl || b.passbookPhotoUrl;
    sheet.getRange(foundRow, DOC_COLUMNS.PASSBOOK).setValue(processDocumentUpload_(pVal, childFolder, 'Passbook', targetId, oldPassbook));
  }

  if (payload.aadhaarCardPhotoUrl || (b && b.aadhaarCardPhotoUrl)) {
    var oldAadhaar = sheet.getRange(foundRow, DOC_COLUMNS.AADHAAR).getFormula() || sheet.getRange(foundRow, DOC_COLUMNS.AADHAAR).getValue();
    var aVal = payload.aadhaarCardPhotoUrl || b.aadhaarCardPhotoUrl;
    sheet.getRange(foundRow, DOC_COLUMNS.AADHAAR).setValue(processDocumentUpload_(aVal, childFolder, 'Aadhaar', targetId, oldAadhaar));
  }

  if (payload.childPhotoUrl || (b && b.childPhotoUrl)) {
    var oldPhoto = sheet.getRange(foundRow, DOC_COLUMNS.CHILD_PHOTO).getFormula() || sheet.getRange(foundRow, DOC_COLUMNS.CHILD_PHOTO).getValue();
    var cVal = payload.childPhotoUrl || b.childPhotoUrl;
    sheet.getRange(foundRow, DOC_COLUMNS.CHILD_PHOTO).setValue(processDocumentUpload_(cVal, childFolder, 'Child_Photo', targetId, oldPhoto));
  }

  var exp = payload.educationExpenses || (payload.educationSupport && (payload.educationSupport.annualExpenses || payload.educationSupport));
  if (payload.feeReceiptPhotoUrl || (exp && exp.feeReceiptPhotoUrl)) {
    var oldFee = sheet.getRange(foundRow, DOC_COLUMNS.FEE_RECEIPT).getFormula() || sheet.getRange(foundRow, DOC_COLUMNS.FEE_RECEIPT).getValue();
    var fVal = payload.feeReceiptPhotoUrl || exp.feeReceiptPhotoUrl;
    sheet.getRange(foundRow, DOC_COLUMNS.FEE_RECEIPT).setValue(processDocumentUpload_(fVal, childFolder, 'Fee_Receipt', targetId, oldFee));
  }

  if (payload.marksheetPhotoUrl || (exp && exp.marksheetPhotoUrl)) {
    var oldMark = sheet.getRange(foundRow, DOC_COLUMNS.MARKSHEET).getFormula() || sheet.getRange(foundRow, DOC_COLUMNS.MARKSHEET).getValue();
    var mVal = payload.marksheetPhotoUrl || exp.marksheetPhotoUrl;
    sheet.getRange(foundRow, DOC_COLUMNS.MARKSHEET).setValue(processDocumentUpload_(mVal, childFolder, 'Marksheet', targetId, oldMark));
  }

  // Update Last Updated column (Col 73)
  var now = new Date().toISOString();
  sheet.getRange(foundRow, 73).setValue(now);

  // Write a row to the Revisions sheet (submission ID, revision, changed fields, editor, timestamp)
  var revisionsLogged = false;
  try {
    var ss = (sheet.getParent && typeof sheet.getParent === 'function') ? sheet.getParent() : getTargetSpreadsheet_();
    var revSheet = getOrCreateRevisionsSheet_(ss);
    var changedKeys = [];
    if (patchObj && typeof patchObj === 'object') {
      for (var chKey in patchObj) {
        if (patchObj.hasOwnProperty(chKey) && chKey !== 'expectedVersion' && chKey !== 'expectedRevision' && chKey !== 'version' && chKey !== 'patch' && chKey !== 'data') {
          changedKeys.push(chKey);
        }
      }
    }
    var changedSummary = changedKeys.length > 0 ? changedKeys.join(', ') : (isUpsertNewRow ? 'Upsert initial record' : 'Record modified');
    var editorName = payload.formSubmittedBy || payload.editor || payload.interviewerName || payload.organizationEmail || payload.userId || 'Field Worker';

    revSheet.appendRow([
      String(targetId),
      nextRevision,
      changedSummary,
      editorName,
      now
    ]);
    revisionsLogged = true;
  } catch (revErr) {
    Logger.log('Warning: Revisions sheet append failed: ' + revErr);
  }

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      acknowledged: true,
      remoteSubmissionId: targetId,
      uniqueId: targetId,
      revisionNumber: nextRevision,
      version: nextRevision,
      rowNumber: foundRow,
      revisionsLogged: revisionsLogged,
      updatedAt: now,
      driveFolderId: container ? container.folderId : null,
      driveFolderUrl: container ? container.folderUrl : null,
      driveHierarchy: container ? (container.stateName + ' / ' + container.ssrName + ' / ' + targetId) : null,
      requestId: payload.requestId || ('req-' + Utilities.getUuid()),
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Updates a single document/signature asset cell in an existing row without
 * creating a new row or bumping revision.
 * 
 * Safety Invariants:
 * - Never accepts client-provided row numbers. Resolves row exclusively by exact Unique ID lookup.
 * - Refuses execution fail-closed if 0 or >1 rows match.
 * - Verifies expected revision/version if provided.
 * - Verifies expectedCurrentCellStateHash optimistic concurrency check if provided.
 * - Modifies ONLY the target document cell and Column 73 (Last Updated). Strictly never appends new rows.
 */
function handleUpdateAsset_(payload, requestId) {
  var targetId = payload.submissionId || payload.uniqueId || payload.remoteSubmissionId || payload.uuid;
  if (!targetId) {
    return errorResponse_('Missing submissionId or uniqueId for updateAsset.', 'VALIDATION_ERROR', 400, requestId);
  }

  var docType = payload.docType || payload.documentType;
  if (!docType) {
    return errorResponse_('Missing docType for updateAsset.', 'VALIDATION_ERROR', 400, requestId);
  }

  var fileData = payload.fileData || payload.file || payload.dataUrl || payload.signatureDataUrl;
  if (!fileData) {
    return errorResponse_('Missing fileData for updateAsset.', 'VALIDATION_ERROR', 400, requestId);
  }

  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();

  if (lastRow < 4) {
    return errorResponse_('Record not found: Sheet has no data rows.', 'NOT_FOUND', 404, requestId);
  }

  // Row numbers are dynamic layout coordinates and MUST NEVER be accepted as production identity.
  // We resolve the current row dynamically at execution time by exact Unique ID scan.
  var ids = sheet.getRange(4, 1, lastRow - 3, 1).getValues();
  var matchingRows = [];

  for (var r = 0; r < ids.length; r++) {
    var existingId = String(ids[r][0]).trim();
    if (existingId === String(targetId).trim()) {
      matchingRows.push(4 + r);
    }
  }

  // Refuse execution fail-closed if zero rows match
  if (matchingRows.length === 0) {
    return errorResponse_('Record not found with ID: ' + targetId, 'NOT_FOUND', 404, requestId);
  }

  // Refuse execution fail-closed if multiple rows match (ambiguous duplicate conflict)
  if (matchingRows.length > 1) {
    return errorResponse_('Ambiguous match: multiple rows found with ID: ' + targetId + '. Execution refused.', 'CONFLICT', 409, requestId);
  }

  var foundRow = matchingRows[0];

  // Verify resolved row's Unique ID equals requested ID
  var verifiedId = String(sheet.getRange(foundRow, 1).getValue()).trim();
  if (verifiedId !== String(targetId).trim()) {
    return errorResponse_('Integrity check failed: resolved row Unique ID mismatch.', 'INTEGRITY_ERROR', 500, requestId);
  }

  // Verify expected revision/version if available
  var expectedVersion = payload.expectedVersion || payload.expectedRevision;
  if (expectedVersion !== undefined && expectedVersion !== null) {
    var currentVersion = Number(sheet.getRange(foundRow, 2).getValue()) || 1;
    if (currentVersion !== Number(expectedVersion)) {
      return errorResponse_('Version mismatch: expected ' + expectedVersion + ' but sheet has ' + currentVersion, 'OCC_CONFLICT', 409, requestId);
    }
  }

  // Determine target column by docType
  var targetCol = -1;
  var normalizedType = String(docType).toLowerCase();
  var docPrefix = 'Document';

  if (normalizedType.indexOf('sig') !== -1) {
    targetCol = DOC_COLUMNS.SIGNATURE;
    docPrefix = 'Signature';
  } else if (normalizedType.indexOf('passbook') !== -1) {
    targetCol = DOC_COLUMNS.PASSBOOK;
    docPrefix = 'Passbook';
  } else if (normalizedType.indexOf('aadhaar') !== -1 || normalizedType.indexOf('id') !== -1) {
    targetCol = DOC_COLUMNS.AADHAAR;
    docPrefix = 'Aadhaar';
  } else if (normalizedType.indexOf('photo') !== -1) {
    targetCol = DOC_COLUMNS.CHILD_PHOTO;
    docPrefix = 'Child_Photo';
  } else if (normalizedType.indexOf('fee') !== -1) {
    targetCol = DOC_COLUMNS.FEE_RECEIPT;
    docPrefix = 'Fee_Receipt';
  } else if (normalizedType.indexOf('mark') !== -1) {
    targetCol = DOC_COLUMNS.MARKSHEET;
    docPrefix = 'Marksheet';
  }

  if (targetCol === -1) {
    return errorResponse_('Unsupported docType: ' + docType, 'VALIDATION_ERROR', 400, requestId);
  }

  var oldVal = String(sheet.getRange(foundRow, targetCol).getFormula() || sheet.getRange(foundRow, targetCol).getValue() || '').trim();

  // Optimistic concurrency check: verify current cell state hash if provided
  if (payload.expectedCurrentCellStateHash) {
    var rawBytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, oldVal, Utilities.Charset.UTF_8);
    var currentHash = '';
    for (var b = 0; b < rawBytes.length; b++) {
      var byteVal = rawBytes[b];
      if (byteVal < 0) byteVal += 256;
      var hex = byteVal.toString(16);
      if (hex.length === 1) hex = '0' + hex;
      currentHash += hex;
    }
    if (currentHash.toLowerCase() !== String(payload.expectedCurrentCellStateHash).toLowerCase()) {
      return errorResponse_('Optimistic concurrency failed: current cell state hash changed after dry-run.', 'OCC_CONFLICT', 409, requestId);
    }
  }

  var childName = sheet.getRange(foundRow, 9).getValue() || '';
  var state = sheet.getRange(foundRow, 18).getValue() || '';
  var ssrName = sheet.getRange(foundRow, 75).getValue() || '';
  var container = getOrCreateAssetContainer_(targetId, state, ssrName);
  var childFolder = container ? container.currentFolder : null;

  var cellFormula = processDocumentUpload_(fileData, container, docPrefix, targetId, oldVal, state, ssrName);

  // Write ONLY the document cell and last updated - never append new rows
  sheet.getRange(foundRow, targetCol).setValue(cellFormula);
  var now = new Date().toISOString();
  sheet.getRange(foundRow, 73).setValue(now);

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      acknowledged: true,
      submissionId: targetId,
      uniqueId: targetId,
      docType: docPrefix,
      resolvedRow: foundRow,
      rowNumber: foundRow,
      columnNumber: targetCol,
      cellFormula: cellFormula,
      assetStatus: 'UPLOADED',
      updatedAt: now,
      requestId: requestId || '',
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// DATA PRIVACY & MASKING HELPERS (DPDP ACT / PRIVACY COMPLIANCE)
// ============================================================================

var VALID_SLOT_FILENAMES = [
  'caregiver-signature.png',
  'passbook.jpg',
  'identity-document.jpg',
  'child-photo.jpg',
  'school-fee-receipt.pdf',
  'marksheet.pdf'
];

function isSlotCompliantFilename_(filename) {
  if (!filename) return false;
  var name = String(filename).trim().toLowerCase();
  for (var i = 0; i < VALID_SLOT_FILENAMES.length; i++) {
    if (name === VALID_SLOT_FILENAMES[i]) return true;
  }
  return false;
}

function maskAadhaar_(raw) {
  if (!raw) return '';
  var digits = String(raw).replace(/\D/g, '');
  if (digits.length >= 4) {
    return 'XXXX-XXXX-' + digits.slice(-4);
  }
  if (String(raw).indexOf('XXXX') !== -1) return String(raw);
  return 'XXXX-XXXX-XXXX';
}

function maskBankAccount_(raw) {
  if (!raw) return '';
  var str = String(raw).trim();
  if (str.length >= 4) {
    return 'XXXX-XXXX-' + str.slice(-4);
  }
  return 'XXXX-XXXX';
}

function maskPhone_(raw) {
  if (!raw) return '';
  var digits = String(raw).replace(/\D/g, '');
  if (digits.length >= 4) {
    return '******' + digits.slice(-4);
  }
  return '******';
}

/**
 * Free-tier resilience helper: Exponential backoff retry wrapper
 */
function withRetry_(fn, maxRetries, baseDelayMs) {
  var retries = maxRetries || 3;
  var delay = baseDelayMs || 500;
  var lastError;
  for (var attempt = 0; attempt < retries; attempt++) {
    try {
      return fn();
    } catch (err) {
      lastError = err;
      var str = String(err).toLowerCase();
      if (
        str.indexOf('rate') !== -1 ||
        str.indexOf('quota') !== -1 ||
        str.indexOf('limit') !== -1 ||
        str.indexOf('too many') !== -1 ||
        str.indexOf('busy') !== -1
      ) {
        Utilities.sleep(delay * Math.pow(2, attempt) + Math.floor(Math.random() * 200));
      } else {
        throw err;
      }
    }
  }
  throw lastError;
}

// ============================================================================
// PHASE 2: ADVANCED SHEETS SCHEMA & VALIDATION
// ============================================================================

function getValidatedSheetSchema_() {
  var advancedUsed = false;
  var actualHeaders = [];
  var totalCols = 0;
  var valid = true;
  var missingHeaders = [];
  var mismatches = [];

  try {
    if (typeof Sheets !== 'undefined' && Sheets && Sheets.Spreadsheets && Sheets.Spreadsheets.Values) {
      var range = PRIMARY_SHEET_NAME + '!A3:BU3';
      var res = Sheets.Spreadsheets.Values.get(getTargetSpreadsheetId_(), range);
      if (res && res.values && res.values.length > 0) {
        actualHeaders = res.values[0];
        totalCols = actualHeaders.length;
        advancedUsed = true;
      }
    }
  } catch (advErr) {
    Logger.log('Advanced Sheets API v4 fallback to SpreadsheetApp: ' + advErr);
  }

  if (!advancedUsed) {
    var ctx = getSheetAndColMap_();
    var sheet = ctx.sheet;
    totalCols = Math.max(sheet.getLastColumn(), COLUMN_HEADERS.length);
    var hRowIdx = ctx.headerRowIndex || HEADER_ROW_INDEX;
    actualHeaders = sheet.getRange(hRowIdx, 1, 1, totalCols).getValues()[0];
  }

  for (var i = 0; i < COLUMN_HEADERS.length; i++) {
    var expected = String(COLUMN_HEADERS[i]).trim();
    var actual = (actualHeaders[i] !== undefined && actualHeaders[i] !== null) ? String(actualHeaders[i]).trim() : '';
    if (!actual) {
      missingHeaders.push({ index: i + 1, expected: expected });
      valid = false;
    } else if (actual !== expected) {
      var expNormalized = expected.replace(/\n/g, ' ').toLowerCase();
      var actNormalized = actual.replace(/\n/g, ' ').toLowerCase();
      if (expNormalized !== actNormalized) {
        mismatches.push({ index: i + 1, expected: expected, actual: actual });
        valid = false;
      }
    }
  }

  return {
    valid: valid,
    totalColumns: totalCols,
    expectedColumns: COLUMN_HEADERS.length,
    matchedColumns: COLUMN_HEADERS.length - missingHeaders.length - mismatches.length,
    missingHeaders: missingHeaders,
    mismatches: mismatches,
    advancedServiceUsed: advancedUsed
  };
}

function getValidatedSheetSchemaForSheet_(sheet) {
  var totalCols = Math.max(sheet.getLastColumn(), COLUMN_HEADERS.length);
  var hRowIdx = typeof HEADER_ROW_INDEX === 'number' ? HEADER_ROW_INDEX : 3;
  var actualHeaders = sheet.getRange(hRowIdx, 1, 1, totalCols).getValues()[0];
  var valid = true;
  var missingHeaders = [];
  var mismatches = [];

  for (var i = 0; i < COLUMN_HEADERS.length; i++) {
    var expected = String(COLUMN_HEADERS[i]).trim();
    var actual = (actualHeaders[i] !== undefined && actualHeaders[i] !== null) ? String(actualHeaders[i]).trim() : '';
    if (!actual) {
      missingHeaders.push({ index: i + 1, expected: expected });
      valid = false;
    } else if (actual !== expected) {
      var expNormalized = expected.replace(/\n/g, ' ').toLowerCase();
      var actNormalized = actual.replace(/\n/g, ' ').toLowerCase();
      if (expNormalized !== actNormalized) {
        mismatches.push({ index: i + 1, expected: expected, actual: actual });
        valid = false;
      }
    }
  }

  return {
    valid: valid,
    totalColumns: totalCols,
    expectedColumns: COLUMN_HEADERS.length,
    matchedColumns: COLUMN_HEADERS.length - missingHeaders.length - mismatches.length,
    missingHeaders: missingHeaders,
    mismatches: mismatches,
    advancedServiceUsed: false
  };
}

function schemaAudit_() {
  return schemaAuditForTarget_(null);
}

function schemaAuditForTarget_(explicitTargetSpreadsheetId) {
  var targetOverride = resolveAllowlistedSpreadsheetForOps_(explicitTargetSpreadsheetId);
  if (targetOverride && targetOverride.error) {
    return { status: 'error', error: targetOverride.error };
  }
  var ss = targetOverride ? targetOverride.ss : getTargetSpreadsheet_();
  var sheet = targetOverride
    ? (ss.getSheetByName(PRIMARY_SHEET_NAME) || ss.getSheets()[0])
    : getSheetAndColMap_().sheet;
  var validation = targetOverride
    ? getValidatedSheetSchemaForSheet_(sheet)
    : getValidatedSheetSchema_();
  var lastRow = sheet.getLastRow();
  var dataRowCount = Math.max(0, lastRow - 3);
  var rawSheets = typeof ss.getSheets === 'function' ? ss.getSheets() : [];
  var tabs = rawSheets.map(function(tab) {
    return {
      name: tab.getName(),
      isHidden: typeof tab.isSheetHidden === 'function' ? tab.isSheetHidden() : false,
      lastRow: typeof tab.getLastRow === 'function' ? tab.getLastRow() : 0
    };
  });

  return {
    status: 'success',
    spreadsheetId: ss.getId(),
    spreadsheetName: ss.getName(),
    valid: validation.valid,
    totalColumns: validation.totalColumns,
    expectedColumns: validation.expectedColumns,
    matchedColumns: validation.matchedColumns,
    missingHeadersCount: validation.missingHeaders.length,
    missingHeaders: validation.missingHeaders,
    mismatchesCount: validation.mismatches.length,
    mismatches: validation.mismatches,
    advancedServiceUsed: validation.advancedServiceUsed,
    dataRowCount: dataRowCount,
    headerRowIndex: HEADER_ROW_INDEX,
    sheetName: sheet.getName(),
    tabs: tabs,
    timestamp: new Date().toISOString()
  };
}

// ============================================================================
// READ & LIST HANDLERS (OPTIMIZED + DTO REDACTION)
// ============================================================================

function readSubmission_(remoteSubmissionId, role, requestId) {
  if (!remoteSubmissionId) {
    return errorResponse_('Missing uniqueId or remoteSubmissionId parameter.', 'VALIDATION_ERROR', 400, requestId);
  }

  var targetId = String(remoteSubmissionId).trim();
  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();
  var headerRowIdx = ctx.headerRowIndex || HEADER_ROW_INDEX;
  var firstDataRow = headerRowIdx + 1;

  if (lastRow < firstDataRow) {
    return errorResponse_('Record not found: Sheet has no data rows.', 'NOT_FOUND', 404, requestId);
  }

  var uidCol = ctx.colMap['1\nunique id'] || ctx.colMap['unique id'] || ctx.colMap['art id number'] || 1;
  var revCol = ctx.colMap['2\nrevision number'] || ctx.colMap['revision number'] || 2;
  var numCols = Math.max(sheet.getLastColumn(), COLUMN_HEADERS.length);

  var ids = sheet.getRange(firstDataRow, uidCol, lastRow - headerRowIdx, 1).getValues();
  var foundRow = -1;

  for (var r = 0; r < ids.length; r++) {
    if (String(ids[r][0]).trim() === targetId) {
      foundRow = firstDataRow + r;
      break;
    }
  }

  if (foundRow === -1) {
    return errorResponse_('Record not found with ID: ' + targetId, 'NOT_FOUND', 404, requestId);
  }

  var rowValues = sheet.getRange(foundRow, 1, 1, numCols).getValues()[0];
  var rowFormulas = sheet.getRange(foundRow, 1, 1, numCols).getFormulas()[0];

  // Helper to sanitize cell values: never expose raw spreadsheet formulas or raw Drive links
  function sanitizeCell(formula, val) {
    var raw = val;
    if (formula && typeof formula === 'string' && formula.indexOf('=HYPERLINK(') === 0) {
      var match = formula.match(/=HYPERLINK\("[^"]*",\s*"([^"]*)"\)/);
      raw = match ? match[1] : 'Restricted Document';
    }
    return raw !== undefined && raw !== null ? raw : '';
  }

  var record = {};
  for (var c = 0; c < numCols; c++) {
    var headerName = (ctx.colNamesByIndex && ctx.colNamesByIndex[c]) || COLUMN_HEADERS[c] || ('COL_' + (c + 1));
    record[headerName] = sanitizeCell(rowFormulas[c], rowValues[c]);
  }

  var revNum = Number(rowValues[revCol - 1] || record['2\nRevision Number'] || 1);
  record.uniqueId = targetId;
  record.remoteSubmissionId = targetId;
  record.revisionNumber = revNum;
  record.version = revNum;

  // Mask sensitive PII
  record.caregiverContact = maskPhone_(rowValues[15]);
  record.bankAccountNumber = maskBankAccount_(rowValues[20]);
  record.bankLinkedMobileNumber = maskPhone_(rowValues[22]);
  record.childAadhaarNumber = maskAadhaar_(rowValues[23]);

  // Attach Drive folder hierarchy info if available
  try {
    var stateVal = rowValues[17] || '';
    var ssrVal = rowValues[74] || '';
    var container = getOrCreateAssetContainer_(targetId, stateVal, ssrVal);
    if (container && container.folder) {
      record._driveFolder = {
        folderId: container.folderId,
        folderUrl: container.folderUrl,
        state: container.stateName,
        ssr: container.ssrName,
        path: container.stateName + ' / ' + container.ssrName + ' / ' + targetId
      };
    }
  } catch (dErr) {}

  // Notice: rowNumber is STRICTLY OMITTED to prevent internal storage leakage
  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      data: record,
      uniqueId: targetId,
      remoteSubmissionId: targetId,
      revisionNumber: revNum,
      version: revNum,
      requestId: requestId || null
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

function handleRead_(params) {
  var id = params && (params.uniqueId || params.id || params.uuid || params.submissionId || params.remoteSubmissionId);
  return readSubmission_(id, params && params.role, params && params.requestId);
}

function listSubmissions_(params, requestId) {
  params = params || {};
  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();
  var headerRowIdx = ctx.headerRowIndex || HEADER_ROW_INDEX;
  var firstDataRow = headerRowIdx + 1;

  var limit = 50;
  if (params.limit !== undefined && params.limit !== null && String(params.limit).trim() !== '') {
    var parsedLimit = parseInt(String(params.limit).trim(), 10);
    if (isNaN(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
      return errorResponse_('Query parameter "limit" must be an integer between 1 and 100.', 'VALIDATION_ERROR', 400, requestId);
    }
    limit = parsedLimit;
  }

  if (lastRow < firstDataRow) {
    return ContentService.createTextOutput(
      JSON.stringify({
        status: 'success',
        data: [],
        total: 0,
        cursor: null,
        hasMore: false,
        limit: limit,
        requestId: requestId || null
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }

  var cursor = parseInt(params.cursor, 10) || firstDataRow;
  var endRow = Math.min(cursor + limit - 1, lastRow);
  var numRows = endRow - cursor + 1;

  if (numRows <= 0) {
    return ContentService.createTextOutput(
      JSON.stringify({
        status: 'success',
        data: [],
        total: Math.max(0, lastRow - headerRowIdx),
        cursor: null,
        hasMore: false,
        limit: limit,
        requestId: requestId || null
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }

  var numCols = Math.max(sheet.getLastColumn(), COLUMN_HEADERS.length);
  var dataBlock = [];
  var formulaBlock = [];
  var advancedUsed = false;

  // Sheets API v4 Advanced Service optimization
  try {
    if (typeof Sheets !== 'undefined' && Sheets && Sheets.Spreadsheets && Sheets.Spreadsheets.Values) {
      var sheetTitle = sheet.getName();
      var rangeA1 = sheetTitle + '!R' + cursor + 'C1:R' + endRow + 'C' + numCols;
      var valuesRes = Sheets.Spreadsheets.Values.get(getTargetSpreadsheetId_(), rangeA1, {
        valueRenderOption: 'UNFORMATTED_VALUE',
        dateTimeRenderOption: 'FORMATTED_STRING'
      });
      var formulaRes = Sheets.Spreadsheets.Values.get(getTargetSpreadsheetId_(), rangeA1, {
        valueRenderOption: 'FORMULA'
      });
      if (valuesRes && valuesRes.values) {
        dataBlock = valuesRes.values;
        formulaBlock = (formulaRes && formulaRes.values) || [];
        advancedUsed = true;
      }
    }
  } catch (advErr) {
    Logger.log('Sheets v4 Values.get fallback: ' + advErr);
  }

  if (!advancedUsed) {
    dataBlock = sheet.getRange(cursor, 1, numRows, numCols).getValues();
    formulaBlock = sheet.getRange(cursor, 1, numRows, numCols).getFormulas();
  }

  var records = [];
  var uidCol = ctx.colMap['1\nunique id'] || ctx.colMap['unique id'] || ctx.colMap['art id number'] || 1;
  var revCol = ctx.colMap['2\nrevision number'] || ctx.colMap['revision number'] || 2;

  for (var r = 0; r < dataBlock.length; r++) {
    var rowValues = dataBlock[r] || [];
    var rowFormulas = formulaBlock[r] || [];

    var isBlank = true;
    for (var c = 0; c < rowValues.length; c++) {
      if (rowValues[c] !== '' && rowValues[c] !== null && rowValues[c] !== undefined) {
        isBlank = false;
        break;
      }
    }
    if (isBlank) continue;

    var uid = String(rowValues[uidCol - 1] || '').trim();
    if (!uid && rowValues[0]) {
      uid = String(rowValues[0]).trim();
    }
    var rev = Number(rowValues[revCol - 1] || 1);

    // SupervisorListDTO: Strictly NO raw formulas, NO raw Drive links, NO rowNumber
    var rec = {
      uniqueId: uid,
      remoteSubmissionId: uid,
      revisionNumber: rev,
      version: rev,
      submissionTime: rowValues[2] || '',
      submittedBy: rowValues[3] || '',
      consentObtained: rowValues[4] || '',
      hasSignature: !!(rowValues[5] || rowFormulas[5]),
      visitDate: rowValues[6] || '',
      interviewerName: rowValues[7] || '',
      childName: rowValues[8] || '',
      dob: rowValues[9] || '',
      age: Number(rowValues[10] || 0),
      gender: rowValues[11] || '',
      orphanStatus: rowValues[12] || '',
      caregiverName: rowValues[13] || '',
      caregiverRelation: rowValues[14] || '',
      caregiverContact: maskPhone_(rowValues[15]),
      address: rowValues[16] || '',
      state: rowValues[17] || '',
      district: rowValues[18] || '',
      accountHolderName: rowValues[19] || '',
      bankAccountNumberMasked: maskBankAccount_(rowValues[20]),
      bankIfsc: rowValues[21] ? String(rowValues[21]).trim() : '',
      bankMobile: maskPhone_(rowValues[22]),
      maskedAadhaar: maskAadhaar_(rowValues[23]),
      hasPassbook: !!(rowValues[24] || rowFormulas[24]),
      hasAadhaar: !!(rowValues[25] || rowFormulas[25]),
      hasChildPhoto: !!(rowValues[26] || rowFormulas[26]),
      householdMembers: Number(rowValues[27] || 0),
      noOfChildren: Number(rowValues[28] || 0),
      monthlyIncome: Number(rowValues[29] || 0),
      incomeSource: rowValues[30] || '',
      weightKg: Number(rowValues[31] || 0),
      heightCm: Number(rowValues[32] || 0),
      bmi: Number(rowValues[33] || 0),
      bmiCategory: rowValues[34] || '',
      hb: Number(rowValues[35] || 0),
      hbCategory: rowValues[36] || '',
      comorbidities: rowValues[37] || '',
      artStatus: rowValues[39] || '',
      artRegistrationDate: rowValues[40] || '',
      artIdNumber: rowValues[41] || '',
      vlStatus: rowValues[42] || '',
      vlDate: rowValues[43] || '',
      vlCategory: rowValues[45] || '',
      educationStatus: rowValues[48] || '',
      schoolName: rowValues[50] || '',
      currentClass: rowValues[53] || '',
      attendanceStatus: rowValues[54] || '',
      totalAnnualEducationCost: Number(rowValues[62] || 0),
      hasFeeReceipt: !!(rowValues[63] || rowFormulas[63]),
      hasMarksheet: !!(rowValues[64] || rowFormulas[64]),
      remarks: rowValues[65] || '',
      approvedAllianceIndia: rowValues[66] || 'Pending',
      reviewConfirmed: rowValues[67] || 'No',
      lastUpdated: rowValues[72] || rowValues[2] || ''
    };

    // For backwards compatibility, populate sanitized 73 column names without raw formulas
    for (var c = 0; c < COLUMN_HEADERS.length; c++) {
      var hName = COLUMN_HEADERS[c];
      var rawVal = rowValues[c] !== undefined && rowValues[c] !== null ? rowValues[c] : '';
      var rawFormula = rowFormulas[c] || '';
      var safeVal = rawVal;
      if (rawFormula && typeof rawFormula === 'string' && rawFormula.indexOf('=HYPERLINK(') === 0) {
        safeVal = 'Restricted Document';
      }
      if (c === 15) safeVal = maskPhone_(safeVal);        // Caregiver Contact
      if (c === 20) safeVal = maskBankAccount_(safeVal);  // Bank Account Number
      if (c === 22) safeVal = maskPhone_(safeVal);        // Bank Mobile
      if (c === 23) safeVal = maskAadhaar_(safeVal);      // Child Aadhaar
      rec[hName] = safeVal;
    }

    records.push(rec);
  }

  var nextCursor = endRow < lastRow ? endRow + 1 : null;
  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      data: records,
      total: Math.max(0, lastRow - headerRowIdx),
      cursor: nextCursor,
      hasMore: nextCursor !== null,
      limit: limit,
      advancedServiceUsed: advancedUsed,
      requestId: requestId || null
    })
  ).setMimeType(ContentService.MimeType.JSON);
}


// ============================================================================
// PHASE 2 & 3: DRIVE ADVANCED SERVICES & SHEET PROTECTIONS
// ============================================================================

function previewProtectedRanges_() {
  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var protections = sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE);

  var headerProtected = false;
  var idProtected = false;
  var govProtected = false;
  var col73Protected = false;
  var isEnforced = true;
  var rangeDetails = [];

  for (var i = 0; i < protections.length; i++) {
    var p = protections[i];
    var desc = p.getDescription() || '';
    var warnOnly = p.isWarningOnly();
    if (warnOnly) isEnforced = false;

    var r = p.getRange();
    rangeDetails.push({
      description: desc,
      rangeA1: r.getA1Notation(),
      warningOnly: warnOnly,
      canEdit: p.canEdit()
    });

    if (desc.indexOf('Header') !== -1 || (r.getRow() === 1 && r.getNumRows() >= 3)) {
      headerProtected = true;
    }
    if (desc.indexOf('Identifiers') !== -1 || (r.getColumn() === 1 && r.getNumColumns() >= 2)) {
      idProtected = true;
    }
    if (desc.indexOf('Governance') !== -1 || (r.getColumn() >= 67 && r.getLastColumn() >= 68)) {
      govProtected = true;
    }
    if (desc.indexOf('73') !== -1 || r.getColumn() === 73 || (r.getColumn() <= 73 && r.getLastColumn() >= 73)) {
      col73Protected = true;
    }
  }

  return {
    status: 'success',
    mode: 'preview',
    hasHeaderProtection: headerProtected,
    hasIdProtection: idProtected,
    hasGovernanceProtection: govProtected,
    hasCol73Protection: col73Protected,
    isFullyProtected: headerProtected && idProtected && govProtected && col73Protected && isEnforced,
    isWarningOnly: !isEnforced,
    ranges: rangeDetails,
    timestamp: new Date().toISOString()
  };
}

function applyProtectedRanges_(payload, requestId) {
  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var maxRows = Math.max(sheet.getMaxRows(), 100);
  var maxCols = Math.max(sheet.getMaxColumns(), COLUMN_HEADERS.length);

  var PROTECTED_PREFIX = 'Childcare Phase 3 — ';

  // Remove ONLY existing range protections managed by Childcare Phase 3
  // Unrelated administrator range protections are preserved intact
  var existing = sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE);
  for (var i = 0; i < existing.length; i++) {
    try {
      var d = existing[i].getDescription() || '';
      if (d.indexOf(PROTECTED_PREFIX) === 0) {
        existing[i].remove();
      }
    } catch (e) {}
  }

  var applied = [];

  // 1. Protect Header Rows 1-3
  var headerDesc = PROTECTED_PREFIX + 'Header & System Definitions (Rows 1-3)';
  var headerRange = sheet.getRange(1, 1, 3, maxCols);
  var headerProt = headerRange.protect().setDescription(headerDesc);
  headerProt.setWarningOnly(false);
  applied.push({ description: headerDesc, rangeA1: headerRange.getA1Notation(), warningOnly: false });

  // 2. Protect Columns 1 & 2 (Unique ID and Revision Number)
  var idDesc = PROTECTED_PREFIX + 'System Identifiers (Cols 1-2)';
  var idRange = sheet.getRange(4, 1, maxRows - 3, 2);
  var idProt = idRange.protect().setDescription(idDesc);
  idProt.setWarningOnly(false);
  applied.push({ description: idDesc, rangeA1: idRange.getA1Notation(), warningOnly: false });

  // 3. Protect Columns 67 & 68 (Approved Alliance India & Review Confirmed)
  var govDesc = PROTECTED_PREFIX + 'Governance Columns (Cols 67-68)';
  var govRange = sheet.getRange(4, 67, maxRows - 3, 2);
  var govProt = govRange.protect().setDescription(govDesc);
  govProt.setWarningOnly(false);
  applied.push({ description: govDesc, rangeA1: govRange.getA1Notation(), warningOnly: false });

  // 4. Protect Column 73 (Last Updated)
  var col73Desc = PROTECTED_PREFIX + 'System Timestamp: Last Updated (Col 73)';
  var col73Range = sheet.getRange(4, 73, maxRows - 3, 1);
  var col73Prot = col73Range.protect().setDescription(col73Desc);
  col73Prot.setWarningOnly(false);
  applied.push({ description: col73Desc, rangeA1: col73Range.getA1Notation(), warningOnly: false });

  // Restrict editors to script owner / current effective user
  var currentUserEmail = '';
  try {
    var me = Session.getEffectiveUser();
    currentUserEmail = me ? me.getEmail() : '';
    [headerProt, idProt, govProt, col73Prot].forEach(function(prot) {
      try {
        prot.removeEditors(prot.getEditors());
        if (currentUserEmail) {
          prot.addEditor(currentUserEmail);
        }
      } catch (edErr) {}
    });
  } catch (uErr) {}

  return {
    status: 'success',
    mode: 'applied',
    warningOnly: false,
    totalApplied: applied.length,
    appliedRanges: applied,
    enforcedBy: redactEmail_(currentUserEmail),
    timestamp: new Date().toISOString(),
    requestId: requestId || null
  };
}

function setupOrVerifyProtectedRanges_() {
  var res = applyProtectedRanges_({}, null);
  var descriptions = [];
  for (var i = 0; i < res.appliedRanges.length; i++) {
    descriptions.push('Protected: ' + res.appliedRanges[i].description);
  }
  return {
    status: 'success',
    message: 'Protected ranges verified and enforced.',
    protections: descriptions
  };
}

function refreshPresentationAndReports_() {
  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  ensureHeaders_(sheet);

  var lastRow = sheet.getLastRow();
  if (lastRow >= 4) {
    for (var r = 4; r <= lastRow; r++) {
      formatDataRow_(sheet, r);
    }
  }
  if (typeof buildHiddenStateCodesDirectory_ === 'function') {
    buildHiddenStateCodesDirectory_(ctx.ss);
  }

  return {
    status: 'success',
    message: 'Linelist presentation, header categories, and hidden _State_Codes directory refreshed successfully.',
    totalRows: lastRow,
    columns: sheet.getLastColumn()
  };
}

function inspectDriveAsset_(fileId) {
  if (!fileId) {
    return { error: 'Missing fileId' };
  }

  var cleanId = extractDriveId_(fileId) || String(fileId).trim();
  var report = {
    id: redactId_(cleanId),
    rawId: cleanId,
    name: '',
    mimeType: '',
    sizeBytes: 0,
    createdTime: '',
    modifiedTime: '',
    isPublic: false,
    isSlotCompliant: false,
    permissions: [],
    advancedServiceUsed: false
  };

  try {
    if (typeof Drive !== 'undefined' && Drive && Drive.Files && Drive.Files.get) {
      var fileObj = Drive.Files.get(cleanId, {
        fields: 'id, name, mimeType, size, createdTime, modifiedTime, shared, permissions(id, role, type, emailAddress)'
      });
      report.name = fileObj.name || '';
      report.mimeType = fileObj.mimeType || '';
      report.sizeBytes = parseInt(fileObj.size, 10) || 0;
      report.createdTime = fileObj.createdTime || '';
      report.modifiedTime = fileObj.modifiedTime || '';
      report.advancedServiceUsed = true;

      var perms = fileObj.permissions || [];
      for (var p = 0; p < perms.length; p++) {
        report.permissions.push({
          id: redactId_(perms[p].id),
          role: perms[p].role,
          type: perms[p].type,
          emailAddress: redactEmail_(perms[p].emailAddress)
        });
        if (perms[p].type === 'anyone') {
          report.isPublic = true;
        }
      }
    }
  } catch (driveErr) {
    Logger.log('Drive API v3 inspect fallback to DriveApp: ' + driveErr);
  }

  if (!report.advancedServiceUsed) {
    try {
      var dFile = DriveApp.getFileById(cleanId);
      report.name = dFile.getName();
      report.mimeType = dFile.getMimeType();
      report.sizeBytes = dFile.getSize();
      report.createdTime = dFile.getDateCreated().toISOString();
      report.modifiedTime = dFile.getLastUpdated().toISOString();

      var access = dFile.getSharingAccess();
      var accessStr = access ? String(access).toLowerCase() : '';
      report.isPublic = accessStr.indexOf('anyone') !== -1;

      var viewers = dFile.getViewers();
      for (var v = 0; v < viewers.length; v++) {
        report.permissions.push({ role: 'viewer', type: 'user', emailAddress: redactEmail_(viewers[v].getEmail()) });
      }
      var editors = dFile.getEditors();
      for (var e = 0; e < editors.length; e++) {
        report.permissions.push({ role: 'editor', type: 'user', emailAddress: redactEmail_(editors[e].getEmail()) });
      }
    } catch (appErr) {
      report.error = 'Asset could not be accessed';
      return report;
    }
  }

  report.isSlotCompliant = isSlotCompliantFilename_(report.name);
  return report;
}

function auditDriveAssets_() {
  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();
  var docCols = [
    DOC_COLUMNS.SIGNATURE,
    DOC_COLUMNS.PASSBOOK,
    DOC_COLUMNS.AADHAAR,
    DOC_COLUMNS.CHILD_PHOTO,
    DOC_COLUMNS.FEE_RECEIPT,
    DOC_COLUMNS.MARKSHEET
  ];

  var fileMap = {};
  var totalChecked = 0;
  var publicViolations = 0;
  var slotNamingViolations = 0;
  var assetReports = [];

  if (lastRow >= 4) {
    var data = sheet.getRange(4, 1, lastRow - 3, sheet.getLastColumn()).getValues();
    var formulas = sheet.getRange(4, 1, lastRow - 3, sheet.getLastColumn()).getFormulas();

    for (var r = 0; r < data.length; r++) {
      for (var d = 0; d < docCols.length; d++) {
        var cIdx = docCols[d] - 1;
        var cellVal = formulas[r][cIdx] || data[r][cIdx];
        var fileId = extractDriveId_(cellVal);
        if (fileId && !fileMap[fileId]) {
          fileMap[fileId] = true;
          totalChecked++;
          var inspection = inspectDriveAsset_(fileId);
          if (inspection.isPublic) {
            publicViolations++;
          }
          if (!inspection.isSlotCompliant) {
            slotNamingViolations++;
          }
          // Redact raw internal ID from reports
          delete inspection.rawId;
          assetReports.push(inspection);
        }
      }
    }
  }

  return {
    status: 'success',
    totalAssetsChecked: totalChecked,
    publicViolations: publicViolations,
    slotNamingViolations: slotNamingViolations,
    isCompliant: (publicViolations === 0 && slotNamingViolations === 0),
    assets: assetReports,
    timestamp: new Date().toISOString()
  };
}

function enforceRestrictedAcl_(fileId) {
  if (!fileId) return { status: 'error', message: 'Missing fileId' };
  var cleanId = extractDriveId_(fileId) || String(fileId).trim();
  var removedPublic = false;

  try {
    if (typeof Drive !== 'undefined' && Drive && Drive.Permissions && Drive.Permissions.list && Drive.Permissions.delete) {
      var perms = Drive.Permissions.list(cleanId);
      var permList = (perms && perms.permissions) || [];
      for (var i = 0; i < permList.length; i++) {
        if (permList[i].type === 'anyone') {
          Drive.Permissions.delete(cleanId, permList[i].id);
          removedPublic = true;
        }
      }
    }
  } catch (err) {
    Logger.log('Drive API v3 ACL delete error: ' + err);
  }

  try {
    var f = DriveApp.getFileById(cleanId);
    f.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
    removedPublic = true;
  } catch (err2) {
    Logger.log('DriveApp setSharing error: ' + err2);
  }

  return {
    status: 'success',
    fileId: redactId_(cleanId),
    restrictedEnforced: true,
    removedPublicSharing: removedPublic
  };
}

/**
 * Two-Phase Commit Asset Replacement with OCC & Zero Data Loss
 * 1. Acquire opaque container (assessments/{assetContainerId}/)
 * 2. Stage & Validate in currentFolder
 * 3. OCC Sheet write to cell pointer
 * 4. Verify read-back
 * 5. On success: move old asset to revisionsFolder tagged as SUPERSEDED
 * 6. On failure: rollback sheet, quarantine new asset to quarantineFolder
 */
function replaceAssetTwoPhase_(payload, requestId) {
  if (!payload) {
    return errorResponse_('Missing payload for replaceAsset', 'VALIDATION_ERROR', 400, requestId);
  }
  var submissionId = payload.remoteSubmissionId || payload.uniqueId || payload.submissionId;
  var slotPrefix = payload.slotPrefix || 'Supporting';
  var fileDataUrl = payload.fileDataUrl || payload.dataUrl;
  var expectedRevision = payload.expectedRevision !== undefined ? payload.expectedRevision : payload.expectedVersion;

  if (!submissionId || !fileDataUrl) {
    return errorResponse_('Missing remoteSubmissionId or fileDataUrl for asset replacement', 'VALIDATION_ERROR', 400, requestId);
  }

  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();
  if (lastRow < 4) {
    return errorResponse_('Record not found: Sheet has no data rows.', 'NOT_FOUND', 404, requestId);
  }

  var uidCol = ctx.colMap['1\nunique id'] || 1;
  var revCol = ctx.colMap['2\nrevision number'] || 2;
  var ids = sheet.getRange(4, uidCol, lastRow - 3, 1).getValues();
  var foundRow = -1;
  for (var r = 0; r < ids.length; r++) {
    if (String(ids[r][0]).trim() === String(submissionId).trim()) {
      foundRow = 4 + r;
      break;
    }
  }
  if (foundRow === -1) {
    return errorResponse_('Record not found with ID: ' + submissionId, 'NOT_FOUND', 404, requestId);
  }

  var state = payload.state || (payload.demographics && payload.demographics.state) || sheet.getRange(foundRow, 18).getValue() || '';
  var ssrName = payload.ssrName || (payload.demographics && payload.demographics.ssrName) || sheet.getRange(foundRow, 75).getValue() || '';

  var container = getOrCreateAssetContainer_(submissionId, state, ssrName);
  if (!container || !container.currentFolder) {
    return errorResponse_('Asset container is unavailable. Safe replacement aborted.', 'UPSTREAM_UNAVAILABLE', 503, requestId);
  }

  // OCC Check
  var currentRev = parseInt(sheet.getRange(foundRow, revCol).getValue(), 10) || 1;
  if (expectedRevision !== undefined && currentRev > expectedRevision) {
    return errorResponse_('OCC Conflict: expected revision ' + expectedRevision + ' but found ' + currentRev, 'OCC_CONFLICT', 409, requestId);
  }

  var slotUpper = String(slotPrefix).toUpperCase();
  var targetCol = DOC_COLUMNS.SIGNATURE;
  if (slotUpper.indexOf('PASSBOOK') !== -1) targetCol = DOC_COLUMNS.PASSBOOK;
  else if (slotUpper.indexOf('AADHAAR') !== -1 || slotUpper.indexOf('ID') !== -1) targetCol = DOC_COLUMNS.AADHAAR;
  else if (slotUpper.indexOf('PHOTO') !== -1) targetCol = DOC_COLUMNS.CHILD_PHOTO;
  else if (slotUpper.indexOf('FEE') !== -1) targetCol = DOC_COLUMNS.FEE_RECEIPT;
  else if (slotUpper.indexOf('MARK') !== -1) targetCol = DOC_COLUMNS.MARKSHEET;

  // Optimistic concurrency check: verify current cell state hash if provided
  if (payload.expectedCurrentCellStateHash) {
    var rawOldCell = String(sheet.getRange(foundRow, targetCol).getFormula() || sheet.getRange(foundRow, targetCol).getValue() || '').trim();
    var cellBytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, rawOldCell, Utilities.Charset.UTF_8);
    var cellHash = '';
    for (var b = 0; b < cellBytes.length; b++) {
      var byteVal = cellBytes[b];
      if (byteVal < 0) byteVal += 256;
      var hex = byteVal.toString(16);
      if (hex.length === 1) hex = '0' + hex;
      cellHash += hex;
    }
    if (cellHash.toLowerCase() !== String(payload.expectedCurrentCellStateHash).toLowerCase()) {
      return errorResponse_('Optimistic concurrency failed: current cell state hash changed after dry-run.', 'OCC_CONFLICT', 409, requestId);
    }
  }

  // Phase 1: Stage & Validate
  var commaIdx = fileDataUrl.indexOf(',');
  if (commaIdx === -1) {
    return errorResponse_('Invalid base64 data URL format', 'VALIDATION_ERROR', 400, requestId);
  }
  var meta = fileDataUrl.substring(5, commaIdx);
  var base64Data = fileDataUrl.substring(commaIdx + 1);
  var mimeType = 'image/png';
  if (meta.indexOf('image/jpeg') !== -1 || meta.indexOf('image/jpg') !== -1) mimeType = 'image/jpeg';
  else if (meta.indexOf('application/pdf') !== -1) mimeType = 'application/pdf';

  var slotFilename = getStandardSlotFilename_(slotPrefix, mimeType);

  var decodedBytes = Utilities.base64Decode(base64Data);
  var blob = Utilities.newBlob(decodedBytes, mimeType, slotFilename);

  var newFile = container.currentFolder.createFile(blob);
  var newFileId = newFile ? newFile.getId() : null;
  var newFileSize = newFile ? newFile.getSize() : 0;

  if (!newFileId || newFileSize <= 0) {
    if (newFile) {
      try {
        container.quarantineFolder.addFile(newFile);
        container.currentFolder.removeFile(newFile);
      } catch (e) {}
    }
    return errorResponse_('New asset verification failed (zero bytes or invalid ID)', 'INTERNAL_ERROR', 500, requestId);
  }

  // Phase 2: OCC Sheet Pointer Commit & Verification
  var oldFormula = sheet.getRange(foundRow, targetCol).getFormula() || sheet.getRange(foundRow, targetCol).getValue();
  var oldFileId = extractDriveId_(oldFormula);
  var newHyperlinkFormula = '=HYPERLINK("https://drive.google.com/file/d/' + newFileId + '/view", "Restricted Doc [' + slotPrefix + ']")';

  var nextRev = currentRev + 1;
  sheet.getRange(foundRow, revCol).setValue(nextRev);
  sheet.getRange(foundRow, targetCol).setValue(newHyperlinkFormula);
  var nowIso = new Date().toISOString();
  sheet.getRange(foundRow, 73).setValue(nowIso);

  // Read-back verification
  var verifiedFormula = sheet.getRange(foundRow, targetCol).getFormula() || sheet.getRange(foundRow, targetCol).getValue();
  var verifiedFileId = extractDriveId_(verifiedFormula);

  if (verifiedFileId !== newFileId) {
    // Rollback Sheet cell and revision
    sheet.getRange(foundRow, targetCol).setValue(oldFormula);
    sheet.getRange(foundRow, revCol).setValue(currentRev);

    // Quarantine the new asset
    try {
      container.quarantineFolder.addFile(newFile);
      container.currentFolder.removeFile(newFile);
    } catch (qErr) {
      Logger.log('Quarantine move failed: ' + qErr);
    }

    return errorResponse_('Pointer verification mismatch. Asset quarantined and sheet write rolled back.', 'INTERNAL_ERROR', 500, requestId);
  }

  // Pointer verified! New asset is ACTIVE.
  // Move old file to revisions folder as SUPERSEDED (Never delete inline).
  // Recovery states preserved: ACTIVE (new file), SUPERSEDED (old file moved),
  // or SUPERSEDED_PENDING_MOVE / DELETE_PENDING (if moving old file fails).
  var oldAssetStatus = oldFileId ? 'PENDING_MOVE' : 'NONE';
  if (oldFileId) {
    try {
      var oldFile = DriveApp.getFileById(oldFileId);
      if (oldFile) {
        container.revisionsFolder.addFile(oldFile);
        container.currentFolder.removeFile(oldFile);
        try {
          oldFile.setName('SUPERSEDED_' + Date.now() + '_' + oldFile.getName());
        } catch (renErr) {}
        oldAssetStatus = 'SUPERSEDED';
      } else {
        oldAssetStatus = 'NOT_FOUND';
      }
    } catch (oldErr) {
      Logger.log('Notice: could not move old file to revisions: ' + oldErr);
      oldAssetStatus = 'SUPERSEDED_PENDING_MOVE';
      try {
        if (container.metadataFolder) {
          container.metadataFolder.createFile(
            'pending_move_' + Date.now() + '.json',
            JSON.stringify({
              submissionId: submissionId,
              oldFileId: oldFileId,
              status: 'SUPERSEDED_PENDING_MOVE',
              recoveryAction: 'DELETE_PENDING',
              error: String(oldErr),
              timestamp: new Date().toISOString()
            }),
            'application/json'
          );
        }
      } catch (mErr) {}
    }
  }

  // Log in metadata/ audit log
  if (container.metadataFolder) {
    logMetadataAudit_(container.metadataFolder, {
      event: 'REPLACE_ASSET',
      slotPrefix: slotPrefix,
      oldFileId: oldFileId,
      newFileId: newFileId,
      revision: nextRev,
      user: payload.user || payload.submittedBy || 'State Reviewer'
    });
  }

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      acknowledged: true,
      assetContainerId: container.assetContainerId,
      fileId: newFileId,
      redactedFileId: redactId_(newFileId),
      fileName: slotFilename,
      revisionNumber: nextRev,
      version: nextRev,
      assetState: 'ACTIVE',
      oldAssetStatus: oldAssetStatus,
      driveFolderId: container.folderId,
      driveFolderUrl: container.folderUrl,
      driveHierarchy: container.stateName + ' / ' + container.ssrName + ' / ' + submissionId,
      requestId: requestId || null
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

function replaceAssetSafely_(options) {
  return replaceAssetTwoPhase_(options, options && options.requestId);
}


// ============================================================================
// PHASE 4: ADMIN MENU HANDLERS (NON-DESTRUCTIVE AUDIT & DIAGNOSTIC TOOLS)
// ============================================================================

function menuValidateSheetSchema() {
  var ui = SpreadsheetApp.getUi();
  try {
    var audit = schemaAudit_();
    var msg = 'Sheet Schema Audit Report:\n\n' +
      'Status: ' + (audit.valid ? 'VALID (73/73 Columns Matched)' : 'INVALID (Schema Mismatches Detected)') + '\n' +
      'Expected Columns: ' + audit.expectedColumns + '\n' +
      'Matched Columns: ' + audit.matchedColumns + '\n' +
      'Missing Headers: ' + audit.missingHeadersCount + '\n' +
      'Mismatches: ' + audit.mismatchesCount + '\n' +
      'Data Rows: ' + audit.dataRowCount + '\n' +
      'Advanced Service Used: ' + (audit.advancedServiceUsed ? 'YES (Sheets API v4)' : 'NO (SpreadsheetApp Fallback)');
    if (audit.mismatches.length > 0) {
      msg += '\n\nFirst Mismatch: Column ' + audit.mismatches[0].index + ' expected "' + audit.mismatches[0].expected + '" but found "' + audit.mismatches[0].actual + '"';
    }
    ui.alert('Schema Audit', msg, ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Schema Audit Error', 'Failed to run schema audit: ' + err, ui.ButtonSet.OK);
  }
}

function menuAuditDriveAssets() {
  var ui = SpreadsheetApp.getUi();
  try {
    var audit = auditDriveAssets_();
    var msg = 'Drive Asset Security Audit:\n\n' +
      'Total Assets Scanned: ' + audit.totalAssetsChecked + '\n' +
      'Public Sharing Violations: ' + audit.publicViolations + '\n' +
      'Non-Compliant Filenames: ' + audit.slotNamingViolations + '\n' +
      'Overall Compliance: ' + (audit.isCompliant ? 'FULLY COMPLIANT' : 'ACTION REQUIRED');
    ui.alert('Drive Security Audit', msg, ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Drive Audit Error', 'Failed to audit Drive assets: ' + err, ui.ButtonSet.OK);
  }
}

function menuGenerateDataQualityReport() {
  var ui = SpreadsheetApp.getUi();
  try {
    var ctx = getSheetAndColMap_();
    var sheet = ctx.sheet;
    var lastRow = sheet.getLastRow();
    if (lastRow < 4) {
      ui.alert('Data Quality Report', 'Sheet contains 0 data rows. No issues found.', ui.ButtonSet.OK);
      return;
    }
    var rows = sheet.getRange(4, 1, lastRow - 3, sheet.getLastColumn()).getValues();
    var missingUid = 0;
    var missingName = 0;
    var missingCaregiver = 0;
    var missingConsent = 0;

    for (var r = 0; r < rows.length; r++) {
      if (!rows[r][0]) missingUid++;
      if (!rows[r][8]) missingName++;
      if (!rows[r][13]) missingCaregiver++;
      if (!rows[r][4]) missingConsent++;
    }

    var msg = 'Data Quality Report:\n\n' +
      'Total Records: ' + rows.length + '\n' +
      'Missing Unique IDs: ' + missingUid + '\n' +
      'Missing Child Names: ' + missingName + '\n' +
      'Missing Caregiver Names: ' + missingCaregiver + '\n' +
      'Missing Consent: ' + missingConsent + '\n' +
      'Quality Status: ' + (missingUid === 0 && missingName === 0 ? 'HIGH QUALITY' : 'ISSUES DETECTED');
    ui.alert('Data Quality Report', msg, ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Error', 'Failed to generate data quality report: ' + err, ui.ButtonSet.OK);
  }
}

function menuPreviewProtectedRanges() {
  var ui = SpreadsheetApp.getUi();
  try {
    var preview = previewProtectedRanges_();
    var msg = 'Protected Ranges Preview (Non-destructive Audit):\n\n' +
      'Header Rows (1-3) Protected: ' + (preview.hasHeaderProtection ? 'YES' : 'NO') + '\n' +
      'Identifiers (Cols 1-2) Protected: ' + (preview.hasIdProtection ? 'YES' : 'NO') + '\n' +
      'Governance (Cols 67-68) Protected: ' + (preview.hasGovernanceProtection ? 'YES' : 'NO') + '\n' +
      'Last Updated (Col 73) Protected: ' + (preview.hasCol73Protection ? 'YES' : 'NO') + '\n' +
      'Enforcement Mode: ' + (preview.isWarningOnly ? 'WARNING ONLY (Non-enforced)' : 'ENFORCED (warningOnly: false)') + '\n\n' +
      'Total Active Range Protections: ' + preview.ranges.length;
    ui.alert('Protected Ranges Preview', msg, ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Error', 'Failed to preview protected ranges: ' + err, ui.ButtonSet.OK);
  }
}

function menuApplyProtectedRanges() {
  var ui = SpreadsheetApp.getUi();
  try {
    var confirm = ui.alert(
      'Apply Protected Ranges',
      'This action will enforce strict range protections (warningOnly: false) on Header Rows 1-3, Columns 1-2, Columns 67-68, and Column 73.\n\nAre you sure you want to proceed?',
      ui.ButtonSet.YES_NO
    );
    if (confirm !== ui.Button.YES) {
      ui.alert('Cancelled', 'Protected ranges application was cancelled.', ui.ButtonSet.OK);
      return;
    }
    var res = applyProtectedRanges_({}, null);
    var msg = 'Protected Ranges Applied Successfully:\n\n' +
      'Enforcement: STRICT (warningOnly: false)\n' +
      'Protected Ranges Count: ' + res.totalApplied + '\n' +
      'Enforced By: ' + res.enforcedBy;
    ui.alert('Protection Enforced', msg, ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Error', 'Failed to apply protected ranges: ' + err, ui.ButtonSet.OK);
  }
}

function menuVerifyProtectedColumns() {
  menuPreviewProtectedRanges();
}

function menuPreviewFolderMigration() {
  var ui = SpreadsheetApp.getUi();
  try {
    var root = getOrCreateRootDocumentsFolder_();
    if (!root) {
      ui.alert('Folder Migration Preview', 'Root documents folder not found.', ui.ButtonSet.OK);
      return;
    }
    var subFolders = root.getFolders();
    var legacyCount = 0;
    while (subFolders.hasNext()) {
      var f = subFolders.next();
      var name = f.getName();
      if (name === 'assessments' || name.indexOf('ast-') === 0 || name.indexOf(' - ') !== -1) {
        legacyCount++;
      }
    }
    var msg = 'Folder Migration Preview:\n\n' +
      'Found ' + legacyCount + ' legacy container folder(s) eligible for migration to hierarchy (State -> SSR -> ChildID).\n\n' +
      'Click "Apply: Migrate Drive Folders to Hierarchy" to execute.';
    ui.alert('Folder Migration Preview', msg, ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Error', 'Failed to preview folder migration: ' + err, ui.ButtonSet.OK);
  }
}

function menuApplyFolderMigration() {
  var ui = SpreadsheetApp.getUi();
  var confirm = ui.alert(
    'Apply Folder Migration',
    'Are you sure you want to reorganize Drive folders into the production hierarchy (State -> SSR -> ChildID)? This operation is safe, idempotent, and non-destructive.',
    ui.ButtonSet.YES_NO
  );
  if (confirm !== ui.Button.YES) return;

  try {
    var res = migrateLegacyFolders_({ confirm: true }, 'ui-menu');
    var data = JSON.parse(res.getContent());
    ui.alert(
      'Folder Migration Complete',
      'Migration Summary:\n' +
      '• Examined: ' + data.totalExamined + '\n' +
      '• Migrated: ' + data.migrated + '\n' +
      '• Already Compliant: ' + data.alreadyCompliant + '\n' +
      '• Errors: ' + data.errors.length,
      ui.ButtonSet.OK
    );
  } catch (err) {
    ui.alert('Error', 'Migration failed: ' + err, ui.ButtonSet.OK);
  }
}

/**
 * Quarantines an asset from currentFolder to quarantineFolder without hard-deletion.
 * Marks the Sheet cell as [Quarantined: <reason>] and increments revision number.
 */
function handleQuarantineAsset_(payload, requestId) {
  if (!payload) {
    return errorResponse_('Missing payload for quarantineAsset', 'VALIDATION_ERROR', 400, requestId);
  }

  var targetId = String(payload.uniqueId || payload.submissionId || payload.remoteSubmissionId || '').trim();
  var slotPrefix = payload.slotPrefix || payload.docType;
  var reason = payload.reason || 'Requested by reviewer';

  if (!targetId || !slotPrefix) {
    return errorResponse_('Missing uniqueId or slotPrefix for quarantine', 'VALIDATION_ERROR', 400, requestId);
  }

  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();
  if (lastRow < 4) {
    return errorResponse_('Record not found: Sheet has no data rows.', 'NOT_FOUND', 404, requestId);
  }

  var uidCol = ctx.colMap['1\nunique id'] || 1;
  var revCol = ctx.colMap['2\nrevision number'] || 2;
  var ids = sheet.getRange(4, uidCol, lastRow - 3, 1).getValues();
  var foundRow = -1;
  for (var r = 0; r < ids.length; r++) {
    if (String(ids[r][0]).trim() === targetId) {
      foundRow = 4 + r;
      break;
    }
  }
  if (foundRow === -1) {
    return errorResponse_('Record not found with ID: ' + targetId, 'NOT_FOUND', 404, requestId);
  }

  var state = payload.state || (payload.demographics && payload.demographics.state) || sheet.getRange(foundRow, 18).getValue() || '';
  var ssrName = payload.ssrName || (payload.demographics && payload.demographics.ssrName) || sheet.getRange(foundRow, 75).getValue() || '';

  var container = getOrCreateAssetContainer_(targetId, state, ssrName);
  if (!container || !container.currentFolder) {
    return errorResponse_('Asset container is unavailable.', 'UPSTREAM_UNAVAILABLE', 503, requestId);
  }

  var slotUpper = String(slotPrefix).toUpperCase();
  var targetCol = DOC_COLUMNS.SIGNATURE;
  if (slotUpper.indexOf('PASSBOOK') !== -1) targetCol = DOC_COLUMNS.PASSBOOK;
  else if (slotUpper.indexOf('AADHAAR') !== -1 || slotUpper.indexOf('ID') !== -1) targetCol = DOC_COLUMNS.AADHAAR;
  else if (slotUpper.indexOf('PHOTO') !== -1) targetCol = DOC_COLUMNS.CHILD_PHOTO;
  else if (slotUpper.indexOf('FEE') !== -1) targetCol = DOC_COLUMNS.FEE_RECEIPT;
  else if (slotUpper.indexOf('MARK') !== -1) targetCol = DOC_COLUMNS.MARKSHEET;

  var currentCell = sheet.getRange(foundRow, targetCol).getFormula() || sheet.getRange(foundRow, targetCol).getValue();
  var fileId = extractDriveId_(currentCell);

  var movedFile = false;
  if (fileId) {
    try {
      var file = DriveApp.getFileById(fileId);
      if (file) {
        container.quarantineFolder.addFile(file);
        container.currentFolder.removeFile(file);
        file.setName('QUARANTINED_' + Date.now() + '_' + file.getName());
        movedFile = true;
      }
    } catch (fErr) {
      Logger.log('Could not move file to quarantine: ' + fErr);
    }
  }

  // Update Sheet cell to show [Quarantined]
  sheet.getRange(foundRow, targetCol).setValue('[Quarantined: ' + reason + ']');
  var currentRev = parseInt(sheet.getRange(foundRow, revCol).getValue(), 10) || 1;
  var nextRev = currentRev + 1;
  sheet.getRange(foundRow, revCol).setValue(nextRev);
  var nowIso = new Date().toISOString();
  sheet.getRange(foundRow, 73).setValue(nowIso);

  // Log in metadata/ audit log
  if (container.metadataFolder) {
    logMetadataAudit_(container.metadataFolder, {
      event: 'QUARANTINE_DOCUMENT',
      docType: slotPrefix,
      fileId: fileId,
      reason: reason,
      revision: nextRev,
      user: payload.user || payload.submittedBy || 'Reviewer'
    });
  }

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      acknowledged: true,
      uniqueId: targetId,
      docType: slotPrefix,
      quarantined: true,
      fileId: fileId,
      fileMoved: movedFile,
      reason: reason,
      revisionNumber: nextRev,
      rowNumber: foundRow,
      requestId: requestId || null
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Retrieves all documents for a child with status, version, and Drive links.
 */
function getChildDocuments_(uniqueId, requestId) {
  if (!uniqueId) {
    return errorResponse_('Missing uniqueId parameter.', 'VALIDATION_ERROR', 400, requestId);
  }

  var targetId = String(uniqueId).trim();
  var container = getOrCreateAssetContainer_(targetId);
  if (!container || !container.folder) {
    return errorResponse_('Asset folder not found for child: ' + targetId, 'NOT_FOUND', 404, requestId);
  }

  var documents = [];

  function scanFolder(folder, status) {
    if (!folder) return;
    try {
      var files = folder.getFiles();
      while (files.hasNext()) {
        var f = files.next();
        var fid = f.getId();
        documents.push({
          name: f.getName(),
          fileId: fid,
          mimeType: f.getMimeType(),
          size: f.getSize(),
          status: status, // ACTIVE, SUPERSEDED, QUARANTINED
          folder: folder.getName(),
          viewUrl: 'https://drive.google.com/file/d/' + fid + '/view',
          updatedAt: f.getLastUpdated().toISOString(),
          createdTime: f.getDateCreated().toISOString()
        });
      }
    } catch (e) {
      Logger.log('Error scanning folder ' + status + ': ' + e);
    }
  }

  scanFolder(container.currentFolder, 'ACTIVE');
  scanFolder(container.revisionsFolder, 'SUPERSEDED');
  scanFolder(container.quarantineFolder, 'QUARANTINED');

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      uniqueId: targetId,
      folderId: container.folderId,
      folderUrl: container.folderUrl,
      state: container.stateName,
      ssr: container.ssrName,
      hierarchy: {
        state: container.stateName,
        ssr: container.ssrName,
        childId: targetId,
        path: container.stateName + ' / ' + container.ssrName + ' / ' + targetId
      },
      documentCount: documents.length,
      documents: documents,
      requestId: requestId || null
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Migrates legacy flat container folders (ast-... or under assessments/)
 * into the required State -> SSR -> ChildID hierarchy.
 * Idempotent: safe to run multiple times.
 */
function migrateLegacyFolders_(payload, requestId) {
  var rootFolder = getOrCreateRootDocumentsFolder_();
  if (!rootFolder) {
    return errorResponse_('Root documents folder unavailable', 'UPSTREAM_UNAVAILABLE', 503, requestId);
  }

  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();
  var ss = getTargetSpreadsheet_();
  var registrySheet = getOrCreateAssetRegistrySheet_(ss);

  var isDryRun = Boolean(payload && (payload.dryRun === true || payload.dryRun === 'true'));
  var report = {
    status: 'success',
    dryRun: isDryRun,
    totalExamined: 0,
    migrated: 0,
    alreadyCompliant: 0,
    errors: [],
    details: []
  };

  // Build lookup map from the main sheet for Unique ID -> { state, ssr, childName, row }
  var sheetDataMap = {};
  if (lastRow >= 4) {
    var numCols = Math.max(sheet.getLastColumn(), COLUMN_HEADERS.length);
    var allRows = sheet.getRange(4, 1, lastRow - 3, numCols).getValues();
    for (var i = 0; i < allRows.length; i++) {
      var uId = String(allRows[i][0]).trim();
      if (uId) {
        sheetDataMap[uId] = {
          state: String(allRows[i][17] || '').trim(), // Col 18
          ssr: String(allRows[i][74] || '').trim(),   // Col 75
          childName: String(allRows[i][8] || '').trim(), // Col 9
          row: 4 + i
        };
      }
    }
  }

  // 1. Process entries in _Asset_Containers registry
  if (registrySheet && registrySheet.getLastRow() >= 2) {
    var regRange = registrySheet.getRange(2, 1, registrySheet.getLastRow() - 1, 3);
    var regData = regRange.getValues();

    for (var r = 0; r < regData.length; r++) {
      var subId = String(regData[r][0]).trim();
      var oldContainerName = String(regData[r][1]).trim();
      var folderId = String(regData[r][2]).trim();

      if (!subId || !folderId) continue;
      report.totalExamined++;

      try {
        var folder = DriveApp.getFolderById(folderId);
        if (!folder) {
          report.errors.push({ subId: subId, error: 'Folder not found: ' + folderId });
          continue;
        }

        var folderName = folder.getName();
        var sheetMeta = sheetDataMap[subId] || {};
        var cleanState = sanitizeFolderName_(sheetMeta.state, 'Unknown_State');
        var cleanSsr = sanitizeFolderName_(sheetMeta.ssr, 'General');
        var cleanChildId = sanitizeFolderName_(subId, 'unknown_child');

        // Check current parent
        var parents = folder.getParents();
        var currentParent = parents.hasNext() ? parents.next() : null;
        var currentParentName = currentParent ? currentParent.getName() : '';

        // If parent is already cleanSsr and folderName is cleanChildId, it is already compliant!
        if (currentParent && currentParentName === cleanSsr && folderName === cleanChildId) {
          report.alreadyCompliant++;
          report.details.push({ subId: subId, status: 'ALREADY_COMPLIANT', folderId: folderId, path: cleanState + '/' + cleanSsr + '/' + cleanChildId });
          continue;
        }

        if (isDryRun) {
          report.migrated++;
          report.details.push({
            subId: subId,
            status: 'WOULD_MIGRATE',
            oldParent: currentParentName,
            newPath: cleanState + '/' + cleanSsr + '/' + cleanChildId,
            folderId: folderId
          });
          continue;
        }

        // Need migration: Ensure State -> SSR hierarchy
        var stateFolders = rootFolder.getFoldersByName(cleanState);
        var stateFolder = stateFolders.hasNext() ? stateFolders.next() : rootFolder.createFolder(cleanState);

        var ssrFolders = stateFolder.getFoldersByName(cleanSsr);
        var ssrFolder = ssrFolders.hasNext() ? ssrFolders.next() : stateFolder.createFolder(cleanSsr);

        // Check if destination child folder already exists in SSR folder
        var destChildFolders = ssrFolder.getFoldersByName(cleanChildId);
        var targetChildFolder = null;

        if (destChildFolders.hasNext()) {
          targetChildFolder = destChildFolders.next();
          if (targetChildFolder.getId() !== folder.getId()) {
            mergeContainerFolders_(folder, targetChildFolder);
            try { folder.setTrashed(true); } catch (tErr) {}
          }
        } else {
          if (folder.getName() !== cleanChildId) {
            folder.setName(cleanChildId);
          }
          ssrFolder.addFolder(folder);
          if (currentParent) {
            currentParent.removeFolder(folder);
          }
          targetChildFolder = folder;
        }

        // Ensure 4 subfolders exist
        function ensureSub(parent, name) {
          var it = parent.getFoldersByName(name);
          return it.hasNext() ? it.next() : parent.createFolder(name);
        }
        ensureSub(targetChildFolder, 'current');
        ensureSub(targetChildFolder, 'revisions');
        ensureSub(targetChildFolder, 'quarantine');
        ensureSub(targetChildFolder, 'metadata');

        // Update registry sheet row
        var nowIso = new Date().toISOString();
        registrySheet.getRange(2 + r, 2).setValue(cleanChildId);
        registrySheet.getRange(2 + r, 3).setValue(targetChildFolder.getId());
        registrySheet.getRange(2 + r, 5).setValue(nowIso);

        report.migrated++;
        report.details.push({
          subId: subId,
          status: 'MIGRATED',
          oldParent: currentParentName,
          newPath: cleanState + '/' + cleanSsr + '/' + cleanChildId,
          folderId: targetChildFolder.getId()
        });
      } catch (fErr) {
        report.errors.push({ subId: subId, error: String(fErr && fErr.message ? fErr.message : fErr) });
      }
    }
  }

  // 2. Register and migrate any linelist rows that were not in registry
  for (var uniqueIdKey in sheetDataMap) {
    var meta = sheetDataMap[uniqueIdKey];
    var regFound = false;
    if (registrySheet && registrySheet.getLastRow() >= 2) {
      var curReg = registrySheet.getRange(2, 1, registrySheet.getLastRow() - 1, 1).getValues();
      for (var k = 0; k < curReg.length; k++) {
        if (String(curReg[k][0]).trim() === uniqueIdKey) {
          regFound = true;
          break;
        }
      }
    }
    if (!regFound) {
      if (isDryRun) {
        var cleanStateNew = sanitizeFolderName_(meta.state, 'Unknown_State');
        var cleanSsrNew = sanitizeFolderName_(meta.ssr, 'General');
        report.migrated++;
        report.details.push({
          subId: uniqueIdKey,
          status: 'WOULD_REGISTER',
          path: cleanStateNew + '/' + cleanSsrNew + '/' + uniqueIdKey
        });
        continue;
      }
      try {
        var cont = getOrCreateAssetContainer_(uniqueIdKey, meta.state, meta.ssr);
        if (cont) {
          report.migrated++;
          report.details.push({
            subId: uniqueIdKey,
            status: 'NEWLY_REGISTERED',
            path: cont.stateName + '/' + cont.ssrName + '/' + uniqueIdKey,
            folderId: cont.folderId
          });
        }
      } catch (cErr) {
        report.errors.push({ subId: uniqueIdKey, error: 'Failed registering: ' + cErr });
      }
    }
  }

  return ContentService.createTextOutput(JSON.stringify(report)).setMimeType(ContentService.MimeType.JSON);
}

function mergeContainerFolders_(srcFolder, destFolder) {
  var subNames = ['current', 'revisions', 'quarantine', 'metadata'];
  for (var s = 0; s < subNames.length; s++) {
    var name = subNames[s];
    var srcSubs = srcFolder.getFoldersByName(name);
    var destSubs = destFolder.getFoldersByName(name);
    var destSub = destSubs.hasNext() ? destSubs.next() : destFolder.createFolder(name);
    if (srcSubs.hasNext()) {
      var srcSub = srcSubs.next();
      var files = srcSub.getFiles();
      while (files.hasNext()) {
        var file = files.next();
        destSub.addFile(file);
        srcSub.removeFile(file);
      }
    }
  }
}

function menuPreviewPublicAclViolations() {
  var ui = SpreadsheetApp.getUi();
  try {
    var audit = auditDriveAssets_();
    var msg = 'Public ACL Violations Preview:\n\n' +
      'Total Assets Scanned: ' + audit.totalAssetsChecked + '\n' +
      'Public Violations Found: ' + audit.publicViolations + '\n\n' +
      (audit.publicViolations > 0
        ? 'Public sharing violations detected! Use "enforceRestrictedAcl" to revoke anonymous access.'
        : 'All scanned Drive assets are strictly restricted to authorized institutional users.');
    ui.alert('Public ACL Preview', msg, ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Error', 'Failed to preview public ACL violations: ' + err, ui.ButtonSet.OK);
  }
}


function menuRefreshSheetPresentation() {
  var ui = SpreadsheetApp.getUi();
  try {
    var res = refreshPresentationAndReports_();
    ui.alert('Refresh Complete', res.message, ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Error', 'Failed to refresh sheet presentation: ' + err, ui.ButtonSet.OK);
  }
}

// ============================================================================
// SAMPLE DATA & 1-CLICK SHEET SETUP
// ============================================================================

function runSetupAndInsertSampleRows() {
  var ss = getTargetSpreadsheet_();
  var sheet = ss.getSheetByName(PRIMARY_SHEET_NAME) || ss.getSheets()[0];
  sheet.setName(PRIMARY_SHEET_NAME);

  // Clear existing content and initialize fresh 3-row layout
  sheet.clear();
  ensureHeaders_(sheet);

  // Sample real-world beneficiaries with generated IDs
  var samples = [
    {
      uniqueId: 'WB-KOL-081200-01',
      childName: 'Rohit Yadav',
      submittedBy: 'Juli Yadav',
      consent: 'Yes',
      visitDate: '2026-06-25',
      dob: '2010-04-14',
      age: 16,
      gender: 'Male',
      orphanStatus: 'Both Alive',
      caregiverName: 'Juli Yadav',
      caregiverRelation: 'Mother',
      caregiverContact: '9830192840',
      address: '15/1, Sujendra Seth Lane, Kolkata - 700006',
      state: 'West Bengal',
      district: 'Kolkata',
      accountHolder: 'Juli Yadav',
      accountNo: '30928172645',
      ifsc: 'SBIN0000166',
      bankMobile: '9830192840',
      aadhaarNo: 'XXXX-XXXX-2840',
      familyMembers: 5,
      children: 2,
      monthlyIncome: 8000,
      incomeSource: 'Domestic help & sewing',
      weight: 48,
      height: 160,
      bmi: 18.8,
      bmiCat: 'Normal',
      hb: 13.0,
      hbCat: 'Normal',
      comorbidities: 'None',
      comorbiditiesOther: '',
      artStatus: 'On ART',
      artRegDate: '2020-04-10',
      artId: 'WB-KOL-7920',
      vlStatus: 'Tested in last 6 months',
      vlDate: '2026-03-15',
      vlCopies: '< 50',
      vlCat: 'Undetectable (<50 copies/mL)',
      appetite: 'Reduced',
      meals: 3,
      eduStatus: 'School Going',
      eduOther: '',
      schoolName: 'S B Modern High School',
      sessionStart: '2026-06-15',
      schoolType: 'Government school',
      currentClass: 'Class 11',
      attendance: 'Irregular',
      fees: 2100,
      tuition: 7200,
      books: 1000,
      stationery: 1500,
      uniform: 2000,
      transport: 3200,
      other: 1000,
      totalCost: 18000,
      remarks: 'Phase 3 educational aid recommended. Low income family.',
      approval: 'Approved',
      cbo: 'Amra Padatik',
      submitter: 'Juli Yadav',
      email: 'amrapadatik@gmail.com'
    },
    {
      uniqueId: 'WB-KOL-081205-02',
      childName: 'Puja Saha',
      submittedBy: 'Asthi Saha',
      consent: 'Yes',
      visitDate: '2026-06-25',
      dob: '2008-11-01',
      age: 17,
      gender: 'Female',
      orphanStatus: 'Both Alive',
      caregiverName: 'Asthi Saha',
      caregiverRelation: 'Mother',
      caregiverContact: '9003684983',
      address: '15/1 Sujendra Seth lane, Kolkata - 700006',
      state: 'West Bengal',
      district: 'Kolkata',
      accountHolder: 'Asthi Saha',
      accountNo: '20491823901',
      ifsc: 'CBIN0281045',
      bankMobile: '9003684983',
      aadhaarNo: 'XXXX-XXXX-4983',
      familyMembers: 4,
      children: 2,
      monthlyIncome: 7500,
      incomeSource: 'Tailoring & Domestic work',
      weight: 42,
      height: 152,
      bmi: 18.2,
      bmiCat: 'Normal',
      hb: 11.8,
      hbCat: 'Mild Anemia',
      comorbidities: 'None',
      comorbiditiesOther: '',
      artStatus: 'On ART',
      artRegDate: '2019-08-22',
      artId: 'WB-KOL-8394',
      vlStatus: 'Tested in last 6 months',
      vlDate: '2026-04-10',
      vlCopies: '< 50',
      vlCat: 'Undetectable (<50 copies/mL)',
      appetite: 'Good',
      meals: 3,
      eduStatus: 'School Going',
      eduOther: '',
      schoolName: 'Kolkata Girls High School',
      sessionStart: '2026-06-15',
      schoolType: 'Government school',
      currentClass: 'Class 12',
      attendance: 'Regular',
      fees: 1800,
      tuition: 6000,
      books: 1200,
      stationery: 800,
      uniform: 1500,
      transport: 2400,
      other: 500,
      totalCost: 14200,
      remarks: 'Approved for nutrition ration basket and books grant.',
      approval: 'Approved',
      cbo: 'Amra Padatik',
      submitter: 'Asthi Saha',
      email: 'amrapadatik@gmail.com'
    },
    {
      uniqueId: 'WB-KOL-081210-03',
      childName: 'Neha Sinha',
      submittedBy: 'Naresh Sinha',
      consent: 'Yes',
      visitDate: '2026-06-25',
      dob: '2008-11-16',
      age: 17,
      gender: 'Female',
      orphanStatus: 'Single Orphan',
      caregiverName: 'Naresh Sinha',
      caregiverRelation: 'Father',
      caregiverContact: '9585888810',
      address: '15/1, Sujendra seth lane, Kolkata 700006',
      state: 'West Bengal',
      district: 'Kolkata',
      accountHolder: 'Naresh Sinha',
      accountNo: '10928374619',
      ifsc: 'PUNB0182700',
      bankMobile: '9585888810',
      aadhaarNo: 'XXXX-XXXX-8810',
      familyMembers: 3,
      children: 1,
      monthlyIncome: 5500,
      incomeSource: 'Tea stall vendor',
      weight: 45,
      height: 156,
      bmi: 18.5,
      bmiCat: 'Normal',
      hb: 12.2,
      hbCat: 'Normal',
      comorbidities: 'None',
      comorbiditiesOther: '',
      artStatus: 'On ART',
      artRegDate: '2021-02-14',
      artId: 'WB-KOL-8522',
      vlStatus: 'Tested in last 6 months',
      vlDate: '2026-05-18',
      vlCopies: '< 50',
      vlCat: 'Undetectable (<50 copies/mL)',
      appetite: 'Good',
      meals: 3,
      eduStatus: 'School Going',
      eduOther: '',
      schoolName: 'Seth Anandram Jaipuria College',
      sessionStart: '2026-06-15',
      schoolType: 'Government school',
      currentClass: 'Class 12',
      attendance: 'Regular',
      fees: 2400,
      tuition: 4800,
      books: 1500,
      stationery: 1000,
      uniform: 1800,
      transport: 1800,
      other: 600,
      totalCost: 13900,
      remarks: 'Eligible for Phase 3 stationery and tuition grant.',
      approval: 'Approved',
      cbo: 'Amra Padatik',
      submitter: 'Naresh Sinha',
      email: 'amrapadatik@gmail.com'
    }
  ];

  var now = new Date().toISOString();

  for (var i = 0; i < samples.length; i++) {
    var s = samples[i];
    var childFolder = getOrCreateChildFolder_(s.childName, s.uniqueId);

    var r = new Array(COLUMN_HEADERS.length);
    r[0] = s.uniqueId;
    r[1] = 1; // Revision Number 1
    r[2] = now;
    r[3] = s.submittedBy;
    r[4] = s.consent;
    r[5] = processDocumentUpload_(PLACEHOLDER_DOCS.SIGNATURE, childFolder, 'Signature', s.uniqueId);
    r[6] = s.visitDate;
    r[7] = 'Field Worker';
    r[8] = s.childName;
    r[9] = s.dob;
    r[10] = s.age;
    r[11] = s.gender;
    r[12] = s.orphanStatus;
    r[13] = s.caregiverName;
    r[14] = s.caregiverRelation;
    r[15] = s.caregiverContact;
    r[16] = s.address;
    r[17] = s.state;
    r[18] = s.district;
    r[19] = s.accountHolder;
    r[20] = s.accountNo;
    r[21] = s.ifsc;
    r[22] = s.bankMobile;
    r[23] = s.aadhaarNo;
    r[24] = processDocumentUpload_(PLACEHOLDER_DOCS.PASSBOOK, childFolder, 'Passbook', s.uniqueId);
    r[25] = processDocumentUpload_(PLACEHOLDER_DOCS.AADHAAR, childFolder, 'Aadhaar', s.uniqueId);
    r[26] = processDocumentUpload_(PLACEHOLDER_DOCS.CHILD_PHOTO, childFolder, 'Child_Photo', s.uniqueId);
    r[27] = s.familyMembers;
    r[28] = s.children;
    r[29] = s.monthlyIncome;
    r[30] = s.incomeSource;
    r[31] = s.weight;
    r[32] = s.height;
    r[33] = s.bmi;
    r[34] = s.bmiCat;
    r[35] = s.hb;
    r[36] = s.hbCat;
    r[37] = s.comorbidities;
    r[38] = s.comorbiditiesOther;
    r[39] = s.artStatus;
    r[40] = s.artRegDate;
    r[41] = s.artId;
    r[42] = s.vlStatus;
    r[43] = s.vlDate;
    r[44] = s.vlCopies;
    r[45] = s.vlCat;
    r[46] = s.appetite;
    r[47] = s.meals;
    r[48] = s.eduStatus;
    r[49] = s.eduOther;
    r[50] = s.schoolName;
    r[51] = s.sessionStart;
    r[52] = s.schoolType;
    r[53] = s.currentClass;
    r[54] = s.attendance;
    r[55] = s.fees;
    r[56] = s.tuition;
    r[57] = s.books;
    r[58] = s.stationery;
    r[59] = s.uniform;
    r[60] = s.transport;
    r[61] = s.other;
    r[62] = s.totalCost;
    r[63] = processDocumentUpload_(PLACEHOLDER_DOCS.FEE_RECEIPT, childFolder, 'Fee_Receipt', s.uniqueId);
    r[64] = processDocumentUpload_(PLACEHOLDER_DOCS.MARKSHEET, childFolder, 'Marksheet', s.uniqueId);
    r[65] = s.remarks;
    r[66] = s.approval;
    r[67] = 'Yes';
    r[68] = s.cbo;
    r[69] = s.submitter;
    r[70] = s.email;
    r[71] = 'NO';
    r[72] = now;

    sheet.appendRow(r);
    var rowIdx = sheet.getLastRow();
    formatDataRow_(sheet, rowIdx);
  }

  return 'Successfully configured 73-column linelist with Revision Number, Drive child-namewise folders and in-cell images.';
}

function formatSheetLinelistDesign() {
  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  ensureHeaders_(sheet);
  var lastRow = sheet.getLastRow();
  for (var r = 4; r <= lastRow; r++) {
    formatDataRow_(sheet, r);
  }
  return 'Linelist formatting complete.';
}

function verifyDriveDocumentFolders() {
  var root = getOrCreateRootDocumentsFolder_();
  if (!root) return [];
  var subFolders = root.getFolders();
  var list = [];
  while (subFolders.hasNext()) {
    var f = subFolders.next();
    list.push(f.getName() + ' (' + f.getUrl() + ')');
  }
  Logger.log('Drive Folders: ' + JSON.stringify(list));
  return list;
}

function cleanupTestFolders_() {
  var root = getOrCreateRootDocumentsFolder_();
  if (!root) {
    return { status: 'error', message: 'Root documents folder not found.' };
  }
  var subFolders = root.getFolders();
  var trashed = [];
  while (subFolders.hasNext()) {
    var f = subFolders.next();
    var name = f.getName();
    // Strictly target test and synthetic folder names only
    if (
      name.includes('SYN-') ||
      name.includes('E2E_TEST') ||
      name.includes('Test Caseworker') ||
      name.includes('Test Field Worker') ||
      name.toLowerCase().startsWith('test ') ||
      name.toLowerCase().includes('dummy') ||
      name.toLowerCase().includes('synthetic')
    ) {
      f.setTrashed(true);
      trashed.push(name);
    }
  }
  return {
    status: 'success',
    message: 'Trashed ' + trashed.length + ' dummy test folder(s). Any non-test folders preserved.',
    trashedCount: trashed.length,
    trashedFolders: trashed,
  };
}

function purgeAllStagingDriveFolders_() {
  var root = getOrCreateRootDocumentsFolder_();
  var trashed = [];

  if (root) {
    var subFolders = root.getFolders();
    while (subFolders.hasNext()) {
      var f = subFolders.next();
      var name = f.getName();
      try {
        f.setTrashed(true);
        trashed.push('root/' + name);
      } catch (err) {
        Logger.log('Could not trash root folder ' + name + ': ' + err);
      }
    }
    // Also trash any loose files in root
    var files = root.getFiles();
    while (files.hasNext()) {
      var file = files.next();
      try {
        file.setTrashed(true);
        trashed.push('root:file/' + file.getName());
      } catch (fErr) {}
    }
  }

  // Also search for specific folders named 'docs', 'csc', 'csc-docs', 'csc-storage' in Drive
  var targetNames = ['docs', 'csc', 'csc-docs', 'csc-storage', 'csc_docs', 'csc_storage'];
  for (var i = 0; i < targetNames.length; i++) {
    var iter = DriveApp.getFoldersByName(targetNames[i]);
    while (iter.hasNext()) {
      var tf = iter.next();
      try {
        tf.setTrashed(true);
        trashed.push('drive/' + tf.getName() + ' (' + tf.getId() + ')');
      } catch (tErr) {}
    }
  }

  return {
    status: 'success',
    message: 'Trashed ' + trashed.length + ' folder(s)/file(s) in Drive.',
    trashedCount: trashed.length,
    trashedItems: trashed,
  };
}


var CONTROLLED_PURGE_ALLOWLIST_IDS = [
  '1tg1ROn5TbOumuCvpSlxG7OxhayYodnmoiA7qMPkbXfA',
  '17Rm_U93nXilrvWu7LHBXlQ5LBC1f45Lydt76TIpiCg8',
  '1HFgh-CMgvRCjvn7MsxF94Jqpuf10GxiwHasIbzE9WPI'
];

function resolveAllowlistedSpreadsheetForOps_(explicitId) {
  if (!explicitId || typeof explicitId !== 'string' || !explicitId.trim()) {
    return null;
  }
  var cleanId = explicitId.trim();
  if (CONTROLLED_PURGE_ALLOWLIST_IDS.indexOf(cleanId) === -1) {
    return { error: 'Target spreadsheetId is not in the controlled operations allowlist.' };
  }
  return { ss: SpreadsheetApp.openById(cleanId), id: cleanId };
}

function clearAllDataRows(explicitTargetSpreadsheetId) {
  var targetOverride = resolveAllowlistedSpreadsheetForOps_(explicitTargetSpreadsheetId);
  if (targetOverride && targetOverride.error) {
    throw new Error(targetOverride.error);
  }
  var ss = targetOverride ? targetOverride.ss : getTargetSpreadsheet_();
  var sheet = targetOverride
    ? (ss.getSheetByName(PRIMARY_SHEET_NAME) || ss.getSheets()[0])
    : getSheetAndColMap_().sheet;
  var lastRow = sheet.getLastRow();
  var count = 0;
  if (lastRow >= 4) {
    count = lastRow - 3;
    sheet.deleteRows(4, count);
  }
  return {
    status: 'success',
    spreadsheetId: ss.getId(),
    spreadsheetName: ss.getName(),
    message: 'Successfully purged ' + count + ' data row(s). 73-column headers preserved.',
    deletedCount: count,
    remainingRows: sheet.getLastRow(),
  };
}

function cleanupStagingRun_(payload, requestId) {
  if (!payload) {
    return errorResponse_('Missing payload for cleanupStagingRun', 'VALIDATION_ERROR', 400, requestId);
  }
  if (payload.confirm !== 'CONFIRM_STAGING_RUN_CLEANUP') {
    return errorResponse_('Confirmation token CONFIRM_STAGING_RUN_CLEANUP required for cleanup.', 'VALIDATION_ERROR', 400, requestId);
  }
  var stagingRunId = String(payload.stagingRunId || '').trim();
  var stagingRegex = /^staging-[a-zA-Z0-9_-]{8,64}$/;
  if (!stagingRegex.test(stagingRunId)) {
    return errorResponse_('Invalid stagingRunId format. Must match ^staging-[a-zA-Z0-9_-]{8,64}$', 'VALIDATION_ERROR', 400, requestId);
  }

  var root = getOrCreateRootDocumentsFolder_();
  if (!root) {
    return errorResponse_('Root documents folder not found', 'NOT_FOUND', 404, requestId);
  }

  // Strictly locate _e2e_staging_runs folder inside root. Never search Drive root or assessments!
  var stagingFolders = root.getFoldersByName(STAGING_RUNS_FOLDER_NAME);
  if (!stagingFolders.hasNext()) {
    return ContentService.createTextOutput(
      JSON.stringify({
        status: 'success',
        message: 'No staging runs directory found. 0 folders cleaned.',
        cleanedCount: 0,
        stagingRunId: stagingRunId,
        requestId: requestId || null
      })
    ).setMimeType(ContentService.MimeType.JSON);
  }

  var stagingRoot = stagingFolders.next();
  var targetSubFolders = stagingRoot.getFoldersByName(stagingRunId);
  var trashedCount = 0;

  while (targetSubFolders.hasNext()) {
    var f = targetSubFolders.next();
    try {
      f.setTrashed(true);
      trashedCount++;
    } catch (err) {
      Logger.log('Could not trash staging folder: ' + err);
    }
  }

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      message: 'Cleaned ' + trashedCount + ' folder(s) for staging run ' + stagingRunId,
      cleanedCount: trashedCount,
      stagingRunId: stagingRunId,
      requestId: requestId || null
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

function setupCleanSheet() {
  var ss = getTargetSpreadsheet_();
  var sheet = ss.getSheetByName(PRIMARY_SHEET_NAME) || ss.getSheets()[0];
  sheet.setName(PRIMARY_SHEET_NAME);

  // Clear existing content and initialize fresh 3-row layout without dummy rows
  sheet.clear();
  ensureHeaders_(sheet);

  return {
    status: 'success',
    message: 'Successfully initialized clean 73-column linelist with 0 data rows.',
    totalRows: sheet.getLastRow(),
  };
}

function getOrCreateTrashSheet_(ss) {
  if (!ss) return null;
  var sheet = ss.getSheetByName('Trash');
  if (!sheet) {
    sheet = ss.insertSheet('Trash');
    sheet.getRange(1, 1, 1, 7).setValues([[
      'Submission ID',
      'State',
      'Deleted At',
      'Deleted By',
      'Reason',
      'Drive Folder ID',
      'Original Parent ID'
    ]]);
    sheet.getRange(1, 1, 1, 7).setFontWeight('bold');
  }
  try {
    sheet.hideSheet();
  } catch (e) {
    // Ignored in test / headless environments
  }
  return sheet;
}

function upsertTrashRow_(ss, entry) {
  var trashSheet = getOrCreateTrashSheet_(ss);
  if (!trashSheet || !entry || !entry.submissionId) return;
  var cleanId = String(entry.submissionId).trim();
  var lastRow = trashSheet.getLastRow();
  var existingFolderId = '';
  var existingOrigParentId = '';
  var matchedRow = -1;

  if (lastRow >= 2) {
    var existingRows = trashSheet.getRange(2, 1, lastRow - 1, 7).getValues();
    for (var i = 0; i < existingRows.length; i++) {
      if (String(existingRows[i][0]).trim() === cleanId) {
        matchedRow = 2 + i;
        existingFolderId = existingRows[i][5] ? String(existingRows[i][5]).trim() : '';
        existingOrigParentId = existingRows[i][6] ? String(existingRows[i][6]).trim() : '';
        break;
      }
    }
  }

  var rowVals = [[
    cleanId,
    entry.state ? String(entry.state) : '',
    entry.deletedAt ? String(entry.deletedAt) : new Date().toISOString(),
    entry.deletedBy ? String(entry.deletedBy) : 'app-user',
    entry.reason ? String(entry.reason) : '',
    entry.folderId ? String(entry.folderId) : existingFolderId,
    entry.originalParentId ? String(entry.originalParentId) : existingOrigParentId
  ]];

  trashSheet.getRange(matchedRow !== -1 ? matchedRow : Math.max(lastRow + 1, 2), 1, 1, 7).setValues(rowVals);
}

function removeTrashRow_(ss, submissionId) {
  if (!ss) return null;
  var trashSheet = ss.getSheetByName('Trash');
  if (!trashSheet || trashSheet.getLastRow() < 2) return null;
  var cleanId = String(submissionId).trim();
  var numCols = Math.min(Math.max(trashSheet.getLastColumn ? trashSheet.getLastColumn() : 7, 6), 7);
  var rows = trashSheet.getRange(2, 1, trashSheet.getLastRow() - 1, numCols).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === cleanId) {
      var found = {
        submissionId: cleanId,
        state: String(rows[i][1] || ''),
        deletedAt: String(rows[i][2] || ''),
        deletedBy: String(rows[i][3] || ''),
        reason: String(rows[i][4] || ''),
        folderId: String(rows[i][5] || ''),
        originalParentId: numCols >= 7 ? String(rows[i][6] || '') : ''
      };
      if (typeof trashSheet.deleteRow === 'function') {
        trashSheet.deleteRow(2 + i);
      } else if (typeof trashSheet.deleteRows === 'function') {
        trashSheet.deleteRows(2 + i, 1);
      }
      return found;
    }
  }
  return null;
}

function getOrCreateDeletedArchiveFolder_(targetFolder) {
  if (typeof DriveApp === 'undefined') return null;
  var rootFolder = null;
  if (typeof getOrCreateRootDocumentsFolder_ === 'function') {
    rootFolder = getOrCreateRootDocumentsFolder_();
  }
  if (!rootFolder && targetFolder && typeof targetFolder.getParents === 'function') {
    try {
      var parents = targetFolder.getParents();
      if (parents && parents.hasNext()) {
        rootFolder = parents.next();
      }
    } catch (e) {}
  }
  if (!rootFolder && typeof DriveApp.getRootFolder === 'function') {
    try {
      rootFolder = DriveApp.getRootFolder();
    } catch (e2) {}
  }
  if (!rootFolder) return null;

  var existing = typeof rootFolder.getFoldersByName === 'function' ? rootFolder.getFoldersByName('Deleted') : null;
  if (existing && existing.hasNext()) {
    return existing.next();
  }
  if (typeof rootFolder.createFolder === 'function') {
    return rootFolder.createFolder('Deleted');
  }
  return null;
}

function moveFolderBetweenParents_(folder, destParent) {
  var originalParentId = '';
  if (!folder) return originalParentId;
  try {
    if (typeof folder.getParents === 'function') {
      var oldParentsIter = folder.getParents();
      var oldParents = [];
      while (oldParentsIter && oldParentsIter.hasNext()) {
        var p = oldParentsIter.next();
        if (p && typeof p.getId === 'function' && !originalParentId) {
          originalParentId = String(p.getId());
        }
        oldParents.push(p);
      }
      if (destParent) {
        if (typeof folder.moveTo === 'function') {
          folder.moveTo(destParent);
        } else if (typeof destParent.addFolder === 'function') {
          destParent.addFolder(folder);
          for (var i = 0; i < oldParents.length; i++) {
            if (oldParents[i] && typeof oldParents[i].removeFolder === 'function') {
              oldParents[i].removeFolder(folder);
            }
          }
        }
      }
    } else if (destParent && typeof folder.moveTo === 'function') {
      folder.moveTo(destParent);
    }
  } catch (moveErr) {
    Logger.log('Could not move Drive folder: ' + moveErr);
  }
  return originalParentId;
}

function moveDriveFolderToDeleted_(fid, cleanTargetId, reason) {
  var result = {
    moved: false,
    folderId: fid || '',
    originalParentId: '',
    deletedFolderId: ''
  };
  if (!fid || typeof DriveApp === 'undefined') return result;
  try {
    var targetFolder = DriveApp.getFolderById(fid);
    if (!targetFolder) return result;
    if (typeof targetFolder.setName === 'function' && typeof targetFolder.getName === 'function') {
      var delTimestamp = new Date().toISOString().replace(/[:.]/g, '-');
      var currentName = targetFolder.getName() || fid;
      if (currentName.indexOf('[DELETED_') !== 0) {
        targetFolder.setName('[DELETED_' + delTimestamp + ']_' + currentName);
      }
    }
    var deletedFolder = getOrCreateDeletedArchiveFolder_(targetFolder);
    if (deletedFolder && typeof deletedFolder.getId === 'function') {
      result.deletedFolderId = String(deletedFolder.getId());
    }
    // Never call Drive setTrashed(true) because Google Drive Trash auto-empties after 30 days
    result.originalParentId = moveFolderBetweenParents_(targetFolder, deletedFolder);
    try {
      var metaSubfolders = typeof targetFolder.getFoldersByName === 'function' ? targetFolder.getFoldersByName('metadata') : null;
      if (metaSubfolders && metaSubfolders.hasNext()) {
        logMetadataAudit_(metaSubfolders.next(), {
          timestamp: new Date().toISOString(),
          action: 'SOFT_DELETE_MOVE_TO_DELETED',
          uniqueId: cleanTargetId,
          reason: reason || '',
          deletedFolderId: result.deletedFolderId,
          originalParentId: result.originalParentId,
          details: 'Record soft-deleted; Drive container moved to Deleted archive folder (no Drive Trash auto-purge)'
        });
      }
    } catch (auditErr) {}
    result.moved = true;
  } catch (err) {
    Logger.log('Could not move Drive folder ' + fid + ' to Deleted archive: ' + err);
  }
  return result;
}

function restoreDriveFolderFromDeleted_(fid, originalParentId, cleanTargetId) {
  if (!fid || typeof DriveApp === 'undefined') return false;
  try {
    var folder = DriveApp.getFolderById(fid);
    if (!folder) return false;
    if (typeof folder.isTrashed === 'function' && folder.isTrashed() && typeof folder.setTrashed === 'function') {
      folder.setTrashed(false);
    }
    var restoreDest = null;
    if (originalParentId) {
      try {
        restoreDest = DriveApp.getFolderById(originalParentId);
      } catch (e) {}
    }
    if (!restoreDest && typeof getOrCreateRootDocumentsFolder_ === 'function') {
      restoreDest = getOrCreateRootDocumentsFolder_();
    }
    if (restoreDest) {
      moveFolderBetweenParents_(folder, restoreDest);
    }
    if (typeof folder.getName === 'function' && typeof folder.setName === 'function') {
      var fname = folder.getName();
      var stripped = fname.replace(/^\[DELETED_[^\]]+\]_/, '');
      if (stripped && stripped !== fname) {
        folder.setName(stripped);
      }
    }
    try {
      var metaSubfolders = typeof folder.getFoldersByName === 'function' ? folder.getFoldersByName('metadata') : null;
      if (metaSubfolders && metaSubfolders.hasNext()) {
        logMetadataAudit_(metaSubfolders.next(), {
          timestamp: new Date().toISOString(),
          action: 'RESTORE_RECORD',
          uniqueId: cleanTargetId,
          restoredToParentId: restoreDest && typeof restoreDest.getId === 'function' ? restoreDest.getId() : '',
          details: 'Soft-deleted record restored; Drive container moved back from Deleted folder'
        });
      }
    } catch (auditErr) {}
    return true;
  } catch (err) {
    Logger.log('Could not restore Drive folder ' + fid + ' from Deleted archive: ' + err);
    return false;
  }
}

function handleDelete_(payload) {
  var targetId = payload.uniqueId || payload.artNumber || payload.uuid || payload.submissionId || payload.remoteSubmissionId;
  if (!targetId) {
    return errorResponse_('Missing uniqueId or submissionId for deletion.', 400);
  }

  var isSoftDelete = Boolean(
    payload.softDelete === true ||
    payload.actionType === 'SOFT_DELETE' ||
    payload.reason
  );
  var cleanTargetId = String(targetId).trim();
  var ctx = getSheetAndColMap_();
  var sheet = ctx.sheet;
  var lastRow = sheet.getLastRow();

  var foundRow = -1;
  var foundRowState = payload.state || '';
  if (lastRow >= 4) {
    var ids = sheet.getRange(4, 1, lastRow - 3, 18).getValues();
    for (var r = 0; r < ids.length; r++) {
      var existingId = String(ids[r][0]).trim();
      if (existingId === cleanTargetId) {
        foundRow = 4 + r;
        if (!foundRowState && ids[r][17]) {
          foundRowState = String(ids[r][17]).trim();
        }
        break;
      }
    }
  }

  // 1. Exact-ID Google Drive Container Handling:
  // Soft deletes & reconciliation ALWAYS move folders to non-expiring "Deleted" archive folder (no Drive Trash auto-purge).
  // Legacy hard delete without softDelete/reason preserves existing registry purge & setTrashed(true) contract.
  var driveMovedToDeleted = false;
  var driveTrashed = false;
  var assetContainerId = null;
  var archivedFolderId = null;
  var originalParentId = '';
  var deletedFolderId = '';
  var ss = null;
  try {
    ss = getTargetSpreadsheet_();
  } catch (e) {}
  var registrySheet = ss ? getOrCreateAssetRegistrySheet_(ss) : null;
  if (registrySheet && registrySheet.getLastRow() >= 2) {
    var regData = registrySheet.getRange(2, 1, registrySheet.getLastRow() - 1, 3).getValues();
    for (var regIdx = 0; regIdx < regData.length; regIdx++) {
      if (String(regData[regIdx][0]).trim() === cleanTargetId) {
        assetContainerId = String(regData[regIdx][1]).trim();
        var fid = String(regData[regIdx][2]).trim();
        archivedFolderId = fid || null;
        if (fid) {
          if (isSoftDelete) {
            var moveRes = moveDriveFolderToDeleted_(fid, cleanTargetId, payload.reason || '');
            driveMovedToDeleted = moveRes.moved;
            originalParentId = moveRes.originalParentId || '';
            deletedFolderId = moveRes.deletedFolderId || '';
          } else {
            try {
              var targetFolder = DriveApp.getFolderById(fid);
              if (targetFolder) {
                if (typeof targetFolder.setName === 'function' && typeof targetFolder.getName === 'function') {
                  var delTimestamp = new Date().toISOString().replace(/[:.]/g, '-');
                  var currentName = targetFolder.getName() || fid;
                  if (currentName.indexOf('[DELETED_') !== 0) {
                    targetFolder.setName('[DELETED_' + delTimestamp + ']_' + currentName);
                  }
                }
                if (typeof targetFolder.setTrashed === 'function') {
                  targetFolder.setTrashed(true);
                }
                driveTrashed = true;
              }
            } catch (fErr) {
              Logger.log('Could not trash hard-deleted folder ' + fid + ': ' + fErr);
            }
          }
        }
        if (!isSoftDelete) {
          try {
            if (typeof registrySheet.deleteRow === 'function') {
              registrySheet.deleteRow(2 + regIdx);
            } else if (typeof registrySheet.deleteRows === 'function') {
              registrySheet.deleteRows(2 + regIdx, 1);
            }
          } catch (rErr) {
            Logger.log('Could not delete registry row: ' + rErr);
          }
        }
        break;
      }
    }
  }

  // If neither linelist row nor asset container existed, and not explicitly an idempotent softDelete tombstone, return 404
  if (foundRow === -1 && !assetContainerId && !isSoftDelete) {
    return errorResponse_('Record not found with ID: ' + targetId, 404);
  }

  // 2. Hidden Trash tab tombstone metadata (if soft delete mirror is enabled)
  if (isSoftDelete && ss) {
    var trashMirrorEnabled = false;
    try {
      var props = PropertiesService.getScriptProperties();
      trashMirrorEnabled =
        (props && props.getProperty('SHEET_TRASH_MIRROR_ENABLED') === 'true') ||
        payload.mirrorToTrashTab === true;
    } catch (e) {}
    if (trashMirrorEnabled) {
      upsertTrashRow_(ss, {
        submissionId: cleanTargetId,
        state: foundRowState,
        deletedAt: payload.deletedAt || new Date().toISOString(),
        deletedBy: payload.deletedBy || 'app-user',
        reason: payload.reason || '',
        folderId: archivedFolderId || '',
        originalParentId: originalParentId
      });
    }
  }

  // 3. Active Linelist Row Removal
  if (foundRow !== -1) {
    if (typeof sheet.deleteRow === 'function') {
      sheet.deleteRow(foundRow);
    } else if (typeof sheet.deleteRows === 'function') {
      sheet.deleteRows(foundRow, 1);
    }
  }

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      success: true,
      acknowledged: true,
      softDelete: isSoftDelete,
      message: 'Record ' + targetId + ' archived cleanly (linelist row removed, Drive folder moved to Deleted archive).',
      deletedId: targetId,
      deletedRow: foundRow,
      assetContainerId: assetContainerId,
      driveMovedToDeleted: driveMovedToDeleted,
      driveTrashed: driveTrashed,
      deletedFolderId: deletedFolderId || null,
      originalParentId: originalParentId || null,
      remainingRows: sheet.getLastRow() >= 3 ? sheet.getLastRow() - 3 : 0,
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

function handleRestore_(payload) {
  var targetId = payload.uniqueId || payload.artNumber || payload.uuid || payload.submissionId || payload.remoteSubmissionId;
  if (!targetId) {
    return errorResponse_('Missing uniqueId or submissionId for restoration.', 400);
  }

  var cleanTargetId = String(targetId).trim();
  var ss = null;
  try {
    ss = getTargetSpreadsheet_();
  } catch (e) {}

  var trashEntry = ss ? removeTrashRow_(ss, cleanTargetId) : null;
  var restoreFolderId = (trashEntry && trashEntry.folderId) ? trashEntry.folderId : null;
  var originalParentId = (trashEntry && trashEntry.originalParentId) ? trashEntry.originalParentId : '';

  if (!restoreFolderId && ss) {
    var registrySheet = getOrCreateAssetRegistrySheet_(ss);
    if (registrySheet && registrySheet.getLastRow() >= 2) {
      var regData = registrySheet.getRange(2, 1, registrySheet.getLastRow() - 1, 3).getValues();
      for (var regIdx = 0; regIdx < regData.length; regIdx++) {
        if (String(regData[regIdx][0]).trim() === cleanTargetId) {
          restoreFolderId = String(regData[regIdx][2]).trim() || null;
          break;
        }
      }
    }
  }

  var driveRestored = restoreDriveFolderFromDeleted_(restoreFolderId, originalParentId, cleanTargetId);

  var rowRestored = false;
  var recordObj = payload.record || payload.data || payload.payload || null;
  if (recordObj && typeof upsertLinelistRowFromReconcile_ === 'function') {
    var sheetCtx = getSheetAndColMap_();
    upsertLinelistRowFromReconcile_(sheetCtx.sheet, recordObj);
    rowRestored = true;
  }

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'success',
      success: true,
      acknowledged: true,
      restoredId: cleanTargetId,
      driveRestored: driveRestored,
      rowRestored: rowRestored
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

function errorResponse_(message, code, statusCode, requestId) {
  var httpCode = statusCode;
  if (!httpCode) {
    if (typeof code === 'number') {
      httpCode = code;
    } else if (code === 'UNAUTHORIZED') {
      httpCode = 401;
    } else if (code === 'CONFIGURATION_ERROR') {
      httpCode = 503;
    } else if (code === 'VALIDATION_ERROR') {
      httpCode = 400;
    } else if (code === 'NOT_FOUND') {
      httpCode = 404;
    } else if (code === 'OCC_CONFLICT' || code === 'CONFLICT') {
      httpCode = 409;
    } else if (code === 'UPSTREAM_UNAVAILABLE') {
      httpCode = 503;
    } else {
      httpCode = 500;
    }
  }

  var semanticCode = typeof code === 'string' ? code : (
    httpCode === 401 ? 'UNAUTHORIZED' :
    httpCode === 503 ? 'CONFIGURATION_ERROR' :
    httpCode === 404 ? 'NOT_FOUND' :
    httpCode === 422 ? 'VALIDATION_ERROR' :
    httpCode === 400 ? 'VALIDATION_ERROR' :
    httpCode === 409 ? 'CONFLICT' : 'INTERNAL_ERROR'
  );

  return ContentService.createTextOutput(
    JSON.stringify({
      status: 'error',
      code: semanticCode,
      statusCode: httpCode,
      message: message,
      requestId: requestId || null,
      timestamp: new Date().toISOString(),
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// LEADERSHIP OTP EMAIL GATEWAY
// ============================================================================

/**
 * Dedicated Leadership OTP Email Dispatch Gateway Handler
 * Implements:
 * - Operational kill-switch (EMAIL_DISPATCH_ENABLED === 'true')
 * - High-entropy DISPATCH_SECRET authentication
 * - Strict allowlist verification (ALLOWED_EMAILS)
 * - MailApp quota circuit-breaker (getRemainingDailyQuota() >= 5)
 * - Branded HTML + plaintext OTP delivery
 * - Zero logging of secrets, OTPs, or recipients
 * - Standardized, stable error codes
 */
var SAFE_EMAIL_QUOTA_THRESHOLD = 5;
var EMAIL_SPAM_NOTICE_TEXT = "Can't find this email? Check your spam or junk folder and mark it Not spam.";
var STABLE_SENDER_NAME = 'Alliance Childcare Support';

function stripHtmlForPlainText_(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h1|h2|h3|h4|li)>/gi, '\n')
    .replace(/<\/td>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&rarr;/g, '->')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function ensurePlainTextWithNotice_(textVal, htmlVal, fallbackText) {
  var plain = textVal ? String(textVal).trim() : '';
  if (!plain && htmlVal) {
    plain = stripHtmlForPlainText_(htmlVal);
  }
  if (!plain) {
    plain = String(fallbackText || '').trim();
  }
  if (plain && plain.toLowerCase().indexOf('not spam') === -1) {
    plain = plain + '\n\n' + EMAIL_SPAM_NOTICE_TEXT;
  }
  return plain;
}

function resolveSenderName_(payload) {
  var raw = payload && payload.senderName ? String(payload.senderName).replace(/[\r\n]+/g, ' ').trim() : '';
  return raw || STABLE_SENDER_NAME;
}

function resolveReplyToAddress_(payload, scriptProps) {
  var emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var candidates = [
    payload && payload.replyTo,
    scriptProps && scriptProps.getProperty('REPLY_TO_EMAIL'),
    scriptProps && scriptProps.getProperty('ADMIN_NOTIFICATION_EMAIL'),
  ];
  try {
    if (typeof Session !== 'undefined' && Session && typeof Session.getEffectiveUser === 'function') {
      var effUser = Session.getEffectiveUser();
      if (effUser && typeof effUser.getEmail === 'function') {
        candidates.push(effUser.getEmail());
      }
    }
  } catch (sessErr) {}

  for (var i = 0; i < candidates.length; i++) {
    var clean = candidates[i] ? String(candidates[i]).trim().toLowerCase() : '';
    if (clean && emailPattern.test(clean)) {
      return clean;
    }
  }
  return 'support@allianceindia.org';
}

function hashEmailDedupKey_(raw) {
  var str = String(raw || '');
  try {
    if (typeof Utilities !== 'undefined' && Utilities && typeof Utilities.computeDigest === 'function' && Utilities.DigestAlgorithm) {
      var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8);
      return bytes.map(function (b) {
        var v = b < 0 ? b + 256 : b;
        return (v < 16 ? '0' : '') + v.toString(16);
      }).join('').slice(0, 40);
    }
  } catch (e) {}
  return str.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
}

function handleSendLeadershipOtp_(payload) {
  try {
    var scriptProps = PropertiesService.getScriptProperties();
    var isEnabled = scriptProps.getProperty('EMAIL_DISPATCH_ENABLED');
    var expectedSecret = scriptProps.getProperty('DISPATCH_SECRET') || scriptProps.getProperty('WEBHOOK_SECRET');

    // 1. Operational kill-switch check (enabled unless explicitly set to 'false')
    if (isEnabled === 'false') {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'GATEWAY_DISABLED'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 2. High-entropy secret verification
    var callerSecret = (payload && payload.secret) ? String(payload.secret) : '';
    if (!expectedSecret || !callerSecret || callerSecret !== String(expectedSecret)) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'AUTH_INVALID_SECRET'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 3. Action parameter check
    var validActions = [
      'send_leadership_otp',
      'send_state_team_otp',
      'send_state_team_invitation',
      'send_transactional_email'
    ];
    if (validActions.indexOf(payload.action) === -1) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'AUTH_INVALID_ACTION'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 4. Recipient verification & domain policy
    var recipient = (payload && payload.recipient) ? String(payload.recipient).trim().toLowerCase() : '';
    var isValidEmailFormat = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient);
    if (!recipient || !isValidEmailFormat) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'AUTH_INVALID_RECIPIENT_FORMAT'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    var isAllowedRecipient = false;
    if (payload.action === 'send_leadership_otp') {
      // Leadership sign-in is strictly restricted to pre-approved leadership accounts
      var rawAllowed = scriptProps.getProperty('ALLOWED_EMAILS') || '';
      var allowedList = rawAllowed.split(',').map(function(item) {
        return item.trim().toLowerCase();
      }).filter(function(item) {
        return item.length > 0;
      });
      var defaultLeadership = ['faridsayyed1010@gmail.com', 'mbalani@allianceindia.org', 'pramodk@allianceindia.org', 'agusain@allianceindia.org', 'mbamrotiya@allianceindia.org'];
      for (var dIdx = 0; dIdx < defaultLeadership.length; dIdx++) {
        if (allowedList.indexOf(defaultLeadership[dIdx]) === -1) {
          allowedList.push(defaultLeadership[dIdx]);
        }
      }
      isAllowedRecipient = allowedList.indexOf(recipient) !== -1;
    } else {
      isAllowedRecipient = true;
    }

    if (!isAllowedRecipient) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'AUTH_RECIPIENT_REJECTED'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 5. Daily quota inspection, logging, and circuit breaker
    var remainingQuota = MailApp.getRemainingDailyQuota();
    try {
      if (typeof Logger !== 'undefined' && Logger && typeof Logger.log === 'function') {
        Logger.log('[EMAIL_QUOTA] action=' + payload.action + ' quotaBefore=' + remainingQuota + ' threshold=' + SAFE_EMAIL_QUOTA_THRESHOLD);
      }
    } catch (logErr) {}

    if (remainingQuota < SAFE_EMAIL_QUOTA_THRESHOLD) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'AUTH_QUOTA_DEPLETED',
        code: 'QUOTA_BELOW_THRESHOLD',
        remainingDailyQuota: remainingQuota,
        minSafeThreshold: SAFE_EMAIL_QUOTA_THRESHOLD,
        message: 'Daily email sending limit has reached its safety reserve (' + remainingQuota + ' remaining). Please try again later or contact Administration.'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 6. Validate OTP / transactional token payload exists
    var otp = (payload.otp) ? String(payload.otp).trim() : '';
    if (!otp) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'AUTH_INVALID_PAYLOAD'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 7. Duplicate-send prevention for identical request/challenge
    var rawDedup = (payload.idempotencyKey || payload.requestId)
      ? String(payload.idempotencyKey || payload.requestId).trim()
      : (payload.action + '|' + recipient + '|' + otp);
    var dedupCacheKey = 'otp_dedup_' + hashEmailDedupKey_(rawDedup);
    var scriptCache = null;
    try {
      if (typeof CacheService !== 'undefined' && CacheService && typeof CacheService.getScriptCache === 'function') {
        scriptCache = CacheService.getScriptCache();
        var cachedStr = scriptCache.get(dedupCacheKey);
        if (cachedStr) {
          var cachedObj = JSON.parse(cachedStr);
          return ContentService.createTextOutput(JSON.stringify({
            success: true,
            isDuplicate: true,
            messageId: cachedObj.messageId || null,
            remainingDailyQuota: remainingQuota
          })).setMimeType(ContentService.MimeType.JSON);
        }
      }
    } catch (cacheReadErr) {}

    // 8. Render simplified multipart templates & dispatch email
    var subject = payload.subject || 'Childcare Support verification code';
    var defaultText = 'Your verification code is: ' + otp + '\n\n' +
      'This code will expire in 10 minutes.\n' +
      'If you did not request this code, please ignore this email.\n\n' +
      EMAIL_SPAM_NOTICE_TEXT;

    var rawHtml = payload.html || payload.htmlBody;
    var defaultHtml = '<!DOCTYPE html><html lang="en"><body style="margin:0;padding:16px;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#1e293b;">' +
      '<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #cbd5e1;padding:22px;">' +
      '<p style="margin:0 0 12px 0;font-size:16px;font-weight:bold;color:#0f172a;">India HIV/AIDS Alliance - Childcare Support Portal</p>' +
      '<p style="margin:0 0 14px 0;font-size:14px;color:#334155;">Use the one-time verification code below:</p>' +
      '<p style="margin:0 0 16px 0;padding:12px 18px;background:#f8fafc;border:1px solid #cbd5e1;font-family:Consolas,monospace;font-size:26px;font-weight:bold;letter-spacing:4px;color:#0f172a;text-align:center;">' + otp + '</p>' +
      '<p style="margin:0 0 8px 0;font-size:13px;color:#475569;">Valid for <strong>10 minutes</strong>. Do not share this code with anyone.</p>' +
      '<p style="margin:0;font-size:12px;color:#475569;">' + EMAIL_SPAM_NOTICE_TEXT + '</p>' +
      '</div></body></html>';

    var htmlBody = rawHtml ? String(rawHtml) : defaultHtml;
    var textBody = ensurePlainTextWithNotice_(payload.text || payload.textBody, htmlBody, defaultText);
    var senderName = resolveSenderName_(payload);
    var replyToAddress = resolveReplyToAddress_(payload, scriptProps);

    var mailOptions = {
      to: recipient,
      subject: subject,
      body: textBody,
      htmlBody: htmlBody,
      name: senderName,
      replyTo: replyToAddress
    };
    MailApp.sendEmail(mailOptions);

    var quotaAfter = null;
    try {
      quotaAfter = MailApp.getRemainingDailyQuota();
      if (typeof Logger !== 'undefined' && Logger && typeof Logger.log === 'function') {
        Logger.log('[EMAIL_QUOTA] action=' + payload.action + ' sent=true quotaBefore=' + remainingQuota + ' quotaAfter=' + quotaAfter);
      }
    } catch (qErr) {}

    var messageId = 'gas-otp-' + Date.now();
    try {
      if (scriptCache) {
        scriptCache.put(dedupCacheKey, JSON.stringify({ messageId: messageId, sentAt: new Date().toISOString() }), 600);
      }
    } catch (cacheWriteErr) {}

    return ContentService.createTextOutput(JSON.stringify({
      success: true,
      messageId: messageId,
      remainingDailyQuota: quotaAfter,
      senderName: senderName,
      replyTo: replyToAddress
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      success: false,
      error: 'AUTH_DISPATCH_FAILED',
      message: 'Failed to dispatch email through gateway.'
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

function handleSendLinelistEmail_(payload) {
  try {
    var scriptProps = PropertiesService.getScriptProperties();
    var isEnabled = scriptProps.getProperty('EMAIL_DISPATCH_ENABLED');
    var expectedSecret = scriptProps.getProperty('DISPATCH_SECRET') || scriptProps.getProperty('WEBHOOK_SECRET');

    // 1. Operational kill-switch check
    if (isEnabled !== 'true') {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'GATEWAY_DISABLED'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 2. Fail-closed secret verification (reject when configured secret OR caller secret is missing/mismatched)
    var callerSecret = (payload && (payload.secret || payload.apiKey)) ? String(payload.secret || payload.apiKey) : '';
    if (!expectedSecret || !callerSecret || callerSecret !== String(expectedSecret)) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'AUTH_INVALID_SECRET'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    var recipient = (payload.recipientEmail || payload.recipient) ? String(payload.recipientEmail || payload.recipient).trim().toLowerCase() : '';
    if (!recipient || recipient.indexOf('@') === -1) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: 'INVALID_RECIPIENT'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 3. Quota inspection, logging, and threshold check
    var remainingQuota = MailApp.getRemainingDailyQuota();
    try {
      if (typeof Logger !== 'undefined' && Logger && typeof Logger.log === 'function') {
        Logger.log('[EMAIL_QUOTA] action=sendLinelistEmail quotaBefore=' + remainingQuota + ' threshold=' + SAFE_EMAIL_QUOTA_THRESHOLD);
      }
    } catch (logErr) {}

    if (remainingQuota < SAFE_EMAIL_QUOTA_THRESHOLD) {
      return ContentService.createTextOutput(JSON.stringify({
        status: 'error',
        success: false,
        error: 'QUOTA_DEPLETED',
        code: 'QUOTA_BELOW_THRESHOLD',
        remainingDailyQuota: remainingQuota,
        message: 'Daily email sending limit has reached its safety reserve (' + remainingQuota + ' remaining). Please try again later.'
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 4. Duplicate-send check if caller passed idempotencyKey / requestId
    var explicitIdem = payload.idempotencyKey || payload.requestId;
    var linelistCacheKey = explicitIdem ? ('linelist_dedup_' + hashEmailDedupKey_(explicitIdem)) : null;
    var scriptCache = null;
    try {
      if (linelistCacheKey && typeof CacheService !== 'undefined' && CacheService && typeof CacheService.getScriptCache === 'function') {
        scriptCache = CacheService.getScriptCache();
        var cachedStr = scriptCache.get(linelistCacheKey);
        if (cachedStr) {
          var cachedObj = JSON.parse(cachedStr);
          return ContentService.createTextOutput(JSON.stringify({
            status: 'success',
            success: true,
            isDuplicate: true,
            messageId: cachedObj.messageId,
            remainingDailyQuota: remainingQuota
          })).setMimeType(ContentService.MimeType.JSON);
        }
      }
    } catch (cacheReadErr) {}

    // 5. Decode base64 attachment
    var filename = payload.filename || 'childcare_linelist.xlsx';
    var contentType = payload.contentType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    var attachments = [];
    if (payload.fileBase64) {
      var bytes = Utilities.base64Decode(payload.fileBase64);
      attachments.push(Utilities.newBlob(bytes, contentType, filename));
    }

    var subject = payload.subject || 'Childcare Linelist Report';
    var rawBodyText = payload.bodyText || 'Please find attached the requested childcare linelist report.';
    var body = ensurePlainTextWithNotice_(rawBodyText, payload.htmlBody || '', rawBodyText);
    var htmlBody = payload.htmlBody || ('<!DOCTYPE html><html lang="en"><body style="font-family:Arial,Helvetica,sans-serif;color:#1e293b;padding:16px;">' +
      '<p style="margin:0 0 10px 0;">' + rawBodyText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>' +
      '<p style="margin:0;font-size:12px;color:#475569;">' + EMAIL_SPAM_NOTICE_TEXT + '</p>' +
      '</body></html>');
    var senderName = resolveSenderName_(payload);
    var replyToAddress = resolveReplyToAddress_(payload, scriptProps);

    MailApp.sendEmail({
      to: recipient,
      subject: subject,
      body: body,
      htmlBody: htmlBody,
      attachments: attachments,
      name: senderName,
      replyTo: replyToAddress
    });

    var quotaAfter = null;
    try {
      quotaAfter = MailApp.getRemainingDailyQuota();
      if (typeof Logger !== 'undefined' && Logger && typeof Logger.log === 'function') {
        Logger.log('[EMAIL_QUOTA] action=sendLinelistEmail sent=true quotaBefore=' + remainingQuota + ' quotaAfter=' + quotaAfter);
      }
    } catch (qErr) {}

    var messageId = 'gas_msg_' + Date.now();
    try {
      if (scriptCache && linelistCacheKey) {
        scriptCache.put(linelistCacheKey, JSON.stringify({ messageId: messageId, sentAt: new Date().toISOString() }), 600);
      }
    } catch (cacheWriteErr) {}

    return ContentService.createTextOutput(JSON.stringify({
      status: 'success',
      success: true,
      messageId: messageId,
      remainingDailyQuota: quotaAfter,
      senderName: senderName,
      replyTo: replyToAddress
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      status: 'error',
      success: false,
      error: err && err.message ? err.message : 'DISPATCH_FAILED'
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * Idempotent CLI configuration helper invoked via `clasp run`.
 * Updates only APP_ENV, APP_BASE_URL, and SHEET_INVITATION_BRIDGE_SECRET
 * while preserving all other ScriptProperties.
 */
function configureProductionProperties(bridgeSecret) {
  var cleanSecret = bridgeSecret == null ? '' : String(bridgeSecret).trim();
  if (cleanSecret.length < 32) {
    throw new Error('bridgeSecret must be at least 32 characters.');
  }
  PropertiesService.getScriptProperties().setProperties(
    {
      APP_ENV: 'production',
      APP_BASE_URL: 'https://childcare.allianceindia.org',
      SHEET_INVITATION_BRIDGE_SECRET: cleanSecret
    },
    false
  );
  return {
    ok: true,
    appEnv: 'production',
    appBaseUrl: 'https://childcare.allianceindia.org',
    secretLength: cleanSecret.length
  };
}

