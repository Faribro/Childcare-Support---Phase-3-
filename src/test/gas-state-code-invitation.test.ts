import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { createRequire } from 'module';
import { STATE_CATALOG } from '@/lib/constants/stateCatalog';

const require = createRequire(import.meta.url);
// Load jsdom via typed require because @types/jsdom is not installed in devDependencies
const { JSDOM } = require('jsdom') as {
  JSDOM: new (html: string, opts?: Record<string, unknown>) => { window: Window & typeof globalThis };
};

describe('Google Apps Script Staff Access -> State Code Invitation Menu, Modal, & Security Controls', () => {
  const codeJsPath = path.join(process.cwd(), 'gas', 'Code.js');
  const inviteJsPath = path.join(process.cwd(), 'gas', 'StateCodeInvitation.js');
  const dialogHtmlPath = path.join(process.cwd(), 'gas', 'StateInvitationDialog.html');
  const adminDialogHtmlPath = path.join(process.cwd(), 'gas', 'AdminAccessDialog.html');

  const codeJs = fs.readFileSync(codeJsPath, 'utf8');
  const inviteJs = fs.readFileSync(inviteJsPath, 'utf8');
  const dialogHtmlRaw = fs.readFileSync(dialogHtmlPath, 'utf8');
  const adminDialogHtmlRaw = fs.readFileSync(adminDialogHtmlPath, 'utf8');

  let sandbox: any;
  let scriptProperties: Record<string, string>;
  let menusCreated: Array<{ title: string; items: Array<{ label: string; fn: string }> }>;
  let toastsShown: Array<{ message: string; title: string }>;
  let shownDialogs: Array<{ title: string; html: string }>;
  let sheetTabs: Record<string, any[][]>;
  let activeUserEmail: string;
  let effectiveUserEmail: string;
  let fetchCalls: Array<{ url: string; options: any }>;
  let nextFetchResponse: { statusCode: number; body: Record<string, any> };

  function makeSheetMock(tabName: string) {
    return {
      getName: () => tabName,
      getLastRow: () => (sheetTabs[tabName] ? sheetTabs[tabName].length : 0),
      setFrozenRows: () => {},
      getRange: (row: number, col: number, numRows: number, numCols: number) => ({
        setValues: (vals: any[][]) => {
          if (!sheetTabs[tabName]) sheetTabs[tabName] = [];
          for (let r = 0; r < numRows; r++) {
            const idx = row - 1 + r;
            if (!sheetTabs[tabName][idx]) sheetTabs[tabName][idx] = [];
            for (let c = 0; c < numCols; c++) {
              sheetTabs[tabName][idx][col - 1 + c] = vals[r][c];
            }
          }
        },
      }),
      appendRow: (rowVals: any[]) => {
        if (!sheetTabs[tabName]) sheetTabs[tabName] = [];
        sheetTabs[tabName].push(rowVals);
      },
    };
  }

  beforeEach(() => {
    scriptProperties = {
      APP_ENV: 'staging',
      APP_BASE_URL: 'https://csc-staging.example.run.app',
      SHEET_INVITATION_BRIDGE_SECRET: 'bridge-secret-value-min-32-chars!!',
      WEBHOOK_SECRET: 'other-webhook-secret-must-never-leak!!',
    };
    menusCreated = [];
    toastsShown = [];
    shownDialogs = [];
    sheetTabs = {};
    activeUserEmail = 'rajiv.menon@example.org';
    effectiveUserEmail = 'sheet.owner@example.org';
    fetchCalls = [];
    nextFetchResponse = {
      statusCode: 201,
      body: {
        status: 'success',
        invitation: {
          id: 'st_acc_123',
          invitedEmail: 'invitee@example.org',
          assignedState: 'Maharashtra',
        },
        emailDispatched: true,
        remainingDailyQuota: 1492,
        adminNotifiedCount: 4,
      },
    };

    const spreadsheetMock = {
      getSheetByName: (name: string) => (sheetTabs[name] ? makeSheetMock(name) : null),
      insertSheet: (name: string) => {
        sheetTabs[name] = [];
        return makeSheetMock(name);
      },
      toast: (message: string, title: string) => {
        toastsShown.push({ message, title });
      },
    };

    const menuBuilder = (title: string) => {
      const entry = { title, items: [] as Array<{ label: string; fn: string }> };
      const builder: any = {
        addItem: (label: string, fn: string) => {
          entry.items.push({ label, fn });
          return builder;
        },
        addSeparator: () => builder,
        addToUi: () => {
          menusCreated.push(entry);
        },
      };
      return builder;
    };

    sandbox = {
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: (k: string) => scriptProperties[k] || null,
          getProperties: () => ({ ...scriptProperties }),
          setProperty: (k: string, v: string) => {
            scriptProperties[k] = v;
          },
        }),
      },
      Session: {
        getActiveUser: () => ({ getEmail: () => activeUserEmail }),
        getEffectiveUser: () => ({ getEmail: () => effectiveUserEmail }),
      },
      LockService: {
        getScriptLock: () => ({
          tryLock: () => true,
          releaseLock: () => {},
        }),
      },
      Utilities: {
        formatDate: () => '2026-11-26 11:30:00',
        getUuid: () => 'uuid-test-123',
      },
      SpreadsheetApp: {
        getActiveSpreadsheet: () => spreadsheetMock,
        getUi: () => ({
          createMenu: menuBuilder,
          showModalDialog: (htmlOutput: any, title: string) => {
            shownDialogs.push({ title, html: htmlOutput.getContent() });
          },
        }),
      },
      HtmlService: {
        createTemplateFromFile: (file: string) => {
          expect(['StateInvitationDialog', 'AdminAccessDialog']).toContain(file);
          const tpl: any = {
            stateCatalogJson: '[]',
            adminContactsJson: '[]',
            initialLoadErrorJson: '""',
            activeSenderHint: '',
            evaluate: () => {
              const rendered =
                file === 'AdminAccessDialog'
                  ? adminDialogHtmlRaw
                      .replace('<?!= adminContactsJson ?>', tpl.adminContactsJson)
                      .replace('<?!= initialLoadErrorJson ?>', tpl.initialLoadErrorJson)
                      .replace("<?= activeSenderHint || 'Google Workspace Admin' ?>", tpl.activeSenderHint || 'Google Workspace Admin')
                      .replace('<?= typeof initialMode !== "undefined" ? initialMode : "" ?>', tpl.initialMode || '')
                  : dialogHtmlRaw
                      .replace('<?!= stateCatalogJson ?>', tpl.stateCatalogJson)
                      .replace("<?= activeSenderHint || 'Google Workspace Admin' ?>", tpl.activeSenderHint || 'Google Workspace Admin')
                      .replace('<?= typeof initialMode !== "undefined" ? initialMode : "" ?>', tpl.initialMode || '');
              const out: any = {
                _width: 0,
                _height: 0,
                setWidth: (w: number) => {
                  out._width = w;
                  return out;
                },
                setHeight: (h: number) => {
                  out._height = h;
                  return out;
                },
                getContent: () => rendered,
              };
              return out;
            },
          };
          return tpl;
        },
      },
      UrlFetchApp: {
        fetch: (url: string, options: any) => {
          fetchCalls.push({ url, options });
          return {
            getResponseCode: () => nextFetchResponse.statusCode,
            getContentText: () => JSON.stringify(nextFetchResponse.body),
          };
        },
      },
      Logger: { log: () => {} },
      console,
      Date,
      JSON,
      RegExp,
      Array,
      Object,
      String,
      Number,
      Boolean,
      Math,
    };

    vm.createContext(sandbox);
    vm.runInContext(codeJs, sandbox);
    vm.runInContext(inviteJs, sandbox);
  });

  it('keeps GAS state catalog in 1:1 parity with canonical TypeScript 36-State/UT LGD catalog', () => {
    const gasCatalog = Array.from(sandbox.getStateCodeInvitationCatalog_()) as Array<{
      canonicalName: string;
      lgdCode: string;
      lgdNumericCode: string;
      stateGateCode: string;
      isoCode: string;
    }>;

    expect(gasCatalog).toHaveLength(36);
    expect(gasCatalog.map((s) => s.canonicalName)).toEqual(STATE_CATALOG.map((s) => s.canonicalName));
    expect(gasCatalog.map((s) => s.lgdNumericCode)).toEqual(STATE_CATALOG.map((s) => s.lgdNumericCode));
    expect(gasCatalog.map((s) => s.stateGateCode)).toEqual(STATE_CATALOG.map((s) => s.stateGateCode));
    expect(gasCatalog.every((s) => !s.stateGateCode.includes('0') && /^1[1-9]{2}$/.test(s.stateGateCode))).toBe(true);
    expect(gasCatalog.map((s) => s.isoCode)).toEqual(STATE_CATALOG.map((s) => s.isoCode));
  });

  it('adds upgraded 5-item onOpen Staff Access menu while preserving all Childcare Phase 3 Admin audit/governance items', () => {
    sandbox.onOpen({});
    const adminMenu = menusCreated.find((m) => m.title === 'Childcare Phase 3 Admin');
    expect(adminMenu).toBeDefined();
    expect(adminMenu?.items).toHaveLength(9);

    const staffMenu = menusCreated.find((m) => m.title === 'Staff Access');
    expect(staffMenu).toBeDefined();
    expect(staffMenu?.items).toEqual([
      { label: 'Administration: Preview Launch Welcome Email', fn: 'menuOpenAdminAccessPreview' },
      { label: 'Administration: Send Launch Welcome Email', fn: 'menuOpenAdminAccessModal' },
      { label: 'State Team: Preview State Welcome Email', fn: 'menuOpenStateWelcomePreview' },
      { label: 'State Team: Send State Welcome Email', fn: 'menuOpenStateCodeInvitation' },
      { label: 'View Invitation / Delivery Log', fn: 'menuViewInvitationDeliveryLog' },
    ]);
  });

  it('renders modal UI cleanly in correct field order, updates informational LGD numeric panel, and exposes zero secrets/codes', () => {
    sandbox.menuOpenStateCodeInvitation();
    expect(shownDialogs).toHaveLength(1);
    expect(shownDialogs[0].title).toBe('State Code Invitation');

    const renderedHtml = shownDialogs[0].html;
    expect(renderedHtml).not.toContain(scriptProperties.SHEET_INVITATION_BRIDGE_SECRET);
    expect(renderedHtml).not.toContain(scriptProperties.WEBHOOK_SECRET);
    expect(renderedHtml).not.toMatch(/ALN-/);

    const dom = new JSDOM(renderedHtml, { runScripts: 'dangerously' });
    const doc = dom.window.document;

    const nameEl = doc.getElementById('recipientName') as HTMLInputElement;
    const emailEl = doc.getElementById('recipientEmail') as HTMLInputElement;
    const stateEl = doc.getElementById('stateSelect') as HTMLSelectElement;
    const numericEl = doc.getElementById('numericCodeValue')!;
    const statusEl = doc.getElementById('statusBox')!;
    const sendBtn = doc.getElementById('sendBtn') as HTMLButtonElement;

    expect(nameEl).not.toBeNull();
    expect(emailEl).not.toBeNull();
    expect(stateEl).not.toBeNull();
    expect(sendBtn).not.toBeNull();

    // Verify visual DOM ordering: Name -> Email -> State Dropdown -> Numeric Panel -> Status -> Send
    expect(nameEl.compareDocumentPosition(emailEl) & 4).toBeTruthy();
    expect(emailEl.compareDocumentPosition(stateEl) & 4).toBeTruthy();
    expect(stateEl.compareDocumentPosition(numericEl) & 4).toBeTruthy();
    expect(numericEl.compareDocumentPosition(sendBtn) & 4).toBeTruthy();

    // Dropdown has blank option + all 36 States/UTs
    expect(stateEl.options).toHaveLength(37);

    // Selecting Maharashtra shows zero-free PIN 147; selecting Ladakh shows 158; selecting Lakshadweep shows 152
    expect(numericEl.textContent?.trim()).toBe('---');
    stateEl.value = 'Maharashtra';
    stateEl.dispatchEvent(new dom.window.Event('change'));
    expect(numericEl.textContent?.trim()).toBe('147');

    stateEl.value = 'Ladakh';
    stateEl.dispatchEvent(new dom.window.Event('change'));
    expect(numericEl.textContent?.trim()).toBe('158');

    stateEl.value = 'Lakshadweep';
    stateEl.dispatchEvent(new dom.window.Event('change'));
    expect(numericEl.textContent?.trim()).toBe('152');

    // Mock google.script.run in modal DOM & verify client validation + submit + success status update
    const serverCalls: any[] = [];
    (dom.window as any).google = {
      script: {
        run: {
          withSuccessHandler(cb: (res: any) => void) {
            return {
              withFailureHandler() {
                return {
                  submitStateCodeInvitation(payload: any) {
                    serverCalls.push(payload);
                    const gasResult = sandbox.submitStateCodeInvitation(payload);
                    cb(gasResult);
                  },
                };
              },
            };
          },
        },
      },
    };

    // Validation error when submitting empty form
    dom.window.document.getElementById('invitationForm')!.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    expect(statusEl.className).toContain('error');
    expect(serverCalls).toHaveLength(0);

    // Valid submit passes clean payload, shows success message & quota, and never reveals invite code
    const orgEl = dom.window.document.getElementById('inviteOrganization') as any;
    expect(orgEl).not.toBeNull();
    nameEl.value = 'Priya Nair';
    emailEl.value = 'priya.nair@example.org';
    stateEl.value = 'Maharashtra';
    orgEl.value = 'Partner SR Maharashtra';
    stateEl.dispatchEvent(new dom.window.Event('change'));
    dom.window.document.getElementById('invitationForm')!.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));

    expect(serverCalls).toHaveLength(1);
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe('https://csc-staging.example.run.app/api/admin/state-team-invitations/sheet-bridge');
    expect(fetchCalls[0].options.headers['X-Invitation-Bridge-Secret']).toBe(scriptProperties.SHEET_INVITATION_BRIDGE_SECRET);
    expect(fetchCalls[0].options.headers['X-Invitation-Bridge-Secret']).not.toBe(scriptProperties.WEBHOOK_SECRET);
    const postedBody = JSON.parse(fetchCalls[0].options.payload);
    expect(postedBody.actorEmail).toBe('rajiv.menon@example.org');
    expect(postedBody.recipientEmail).toBe('priya.nair@example.org');
    expect(postedBody.assignedState).toBe('Maharashtra');
    expect(postedBody.organization).toBe('Partner SR Maharashtra');
    expect(statusEl.className).toContain('success');
    expect(statusEl.textContent).toContain('Remaining MailApp daily quota: 1492');
    expect(statusEl.textContent).not.toMatch(/ALN-/);
    expect(toastsShown[0].message).toContain('priya.nair@example.org');
  });

  it('rejects empty active user without falling back to Session.getEffectiveUser() and logs non-secret failure', () => {
    activeUserEmail = '';
    effectiveUserEmail = 'sheet.owner@example.org';

    const result = sandbox.submitStateCodeInvitation({
      recipientName: 'Priya Nair',
      recipientEmail: 'priya.nair@example.org',
      assignedState: 'Maharashtra',
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe('DENIED_UNIDENTIFIED_SENDER');
    expect(fetchCalls).toHaveLength(0);
    expect(toastsShown).toHaveLength(1);
    expect(sheetTabs['Invitation Log']).toHaveLength(2);
    expect(sheetTabs['Invitation Log'][1][1]).toBe('UNIDENTIFIED');
    expect(sheetTabs['Invitation Log'][1][5]).toBe('DENIED_UNIDENTIFIED_SENDER');
  });

  it('handles unauthorized sender (403) and duplicate email (409) from server without writing codes or secrets', () => {
    nextFetchResponse = {
      statusCode: 403,
      body: {
        status: 'error',
        code: 'FORBIDDEN_SENDER',
        error: 'Only authorised programme administrators can send State Code Invitations.',
      },
    };

    const unauthRes = sandbox.submitStateCodeInvitation({
      recipientName: 'Priya Nair',
      recipientEmail: 'priya.nair@example.org',
      assignedState: 'Delhi',
    });
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.status).toBe('FORBIDDEN_SENDER');
    expect(toastsShown[0].message).toContain('Only authorised programme administrators');

    nextFetchResponse = {
      statusCode: 409,
      body: {
        status: 'error',
        code: 'DUPLICATE_OR_EXISTING_ACCOUNT',
        error: 'Unable to send invitation: an active account, existing registration, or pending invitation is already registered for this email.',
      },
    };

    const dupRes = sandbox.submitStateCodeInvitation({
      recipientName: '=HYPERLINK("http://evil")',
      recipientEmail: 'dup@example.org',
      assignedState: 'Tamil Nadu',
    });
    expect(dupRes.ok).toBe(false);
    expect(dupRes.status).toBe('DUPLICATE_OR_EXISTING_ACCOUNT');

    // Formula neutralization in Invitation Log + zero invite code or secret anywhere in sheet cells
    const logRows = sheetTabs['Invitation Log'];
    const dump = JSON.stringify(logRows);
    expect(dump).not.toContain(scriptProperties.SHEET_INVITATION_BRIDGE_SECRET);
    expect(dump).not.toMatch(/ALN-/);
    expect(logRows[2][2]).toBe("'=HYPERLINK(\"http://evil\")");
  });

  it('blocks staging script from calling production APP_BASE_URL', () => {
    scriptProperties.APP_ENV = 'staging';
    scriptProperties.APP_BASE_URL = 'https://childcare.allianceindia.org';

    const res = sandbox.submitStateCodeInvitation({
      recipientName: 'Test Admin',
      recipientEmail: 'test@example.org',
      assignedState: 'Goa',
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe('CONFIG_ERROR');
    expect(fetchCalls).toHaveLength(0);
  });

  it('populates AdminAccessDialog dropdown via sheet-bridge action=list without job titles and dispatches action=send cleanly', () => {
    let callIndex = 0;
    sandbox.UrlFetchApp.fetch = (url: string, options: any) => {
      fetchCalls.push({ url, options });
      callIndex++;
      if (callIndex === 1) {
        return {
          getResponseCode: () => 200,
          getContentText: () =>
            JSON.stringify({
              status: 'success',
              administrators: [
                { id: 'lead-rajiv-menon', name: 'Rajiv Menon', email: 'rajiv.menon@example.org' },
                { id: 'lead-ananya-roy', name: 'Dr. Ananya Roy', email: 'ananya.roy@example.org' },
              ],
            }),
        };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () =>
          JSON.stringify({
            status: 'success',
            recipientId: 'lead-ananya-roy',
            recipientName: 'Dr. Ananya Roy',
            deliveredTo: 'ananya.roy@example.org',
            emailDispatched: true,
          }),
      };
    };

    sandbox.menuOpenAdminAccessModal();
    expect(shownDialogs).toHaveLength(1);
    expect(shownDialogs[0].title).toBe('Send Administration Access Code');
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe('https://csc-staging.example.run.app/api/admin/leader-access/sheet-bridge');
    expect(JSON.parse(fetchCalls[0].options.payload)).toEqual({
      actorEmail: 'rajiv.menon@example.org',
      action: 'list',
    });

    const renderedHtml = shownDialogs[0].html;
    expect(renderedHtml).not.toContain(scriptProperties.SHEET_INVITATION_BRIDGE_SECRET);
    expect(renderedHtml).not.toContain(scriptProperties.WEBHOOK_SECRET);

    const dom = new JSDOM(renderedHtml, { runScripts: 'dangerously' });
    const doc = dom.window.document;
    const selectEl = doc.getElementById('adminSelect') as HTMLSelectElement;
    expect(selectEl.disabled).toBe(false);
    expect(selectEl.options).toHaveLength(2);
    expect(selectEl.options[0].textContent).toBe('Rajiv Menon (rajiv.menon@example.org)');
    expect(selectEl.options[1].textContent).toBe('Dr. Ananya Roy (ananya.roy@example.org)');

    const serverCalls: any[] = [];
    (dom.window as any).google = {
      script: {
        run: {
          withSuccessHandler(cb: (res: any) => void) {
            return {
              withFailureHandler() {
                return {
                  submitAdminAccessDispatch(payload: any) {
                    serverCalls.push(payload);
                    const gasResult = sandbox.submitAdminAccessDispatch(payload);
                    cb(gasResult);
                  },
                };
              },
            };
          },
        },
      },
    };

    selectEl.value = 'ananya.roy@example.org';
    doc.getElementById('adminAccessForm')!.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));

    expect(serverCalls).toHaveLength(1);
    expect(fetchCalls).toHaveLength(2);
    expect(JSON.parse(fetchCalls[1].options.payload)).toEqual({
      actorEmail: 'rajiv.menon@example.org',
      action: 'send',
      targetEmail: 'ananya.roy@example.org',
      targetId: 'lead-ananya-roy',
    });

    const statusEl = doc.getElementById('statusBox')!;
    expect(statusEl.className).toContain('ok');
    expect(statusEl.textContent).toContain('ananya.roy@example.org');
  });

  it('supports Administration & State welcome preview/batch dispatch handlers and View Invitation / Delivery Log menu', () => {
    sandbox.UrlFetchApp.fetch = (url: string, options: any) => {
      fetchCalls.push({ url, options });
      const body = JSON.parse(options.payload || '{}');
      if (body.action === 'list') {
        return {
          getResponseCode: () => 200,
          getContentText: () =>
            JSON.stringify({
              status: 'success',
              administrators: [{ id: 'lead-rajiv-menon', name: 'Rajiv Menon', email: 'rajiv.menon@example.org' }],
            }),
        };
      }
      if (body.action === 'preview' || body.action === 'preview_welcome') {
        return {
          getResponseCode: () => 200,
          getContentText: () =>
            JSON.stringify({
              status: 'success',
              preview: {
                roleLabel: body.assignedState ? `${body.assignedState} State Team` : 'Administration',
                subject: 'Launch Welcome Preview',
                html: '<p>Preview</p>',
                signInUrl: 'https://csc-staging.example.run.app/leadership/login',
                recipients: [{ email: 'rajiv.menon@example.org', hasRecentDuplicate: false }],
              },
            }),
        };
      }
      if (body.action === 'list_recipients') {
        return {
          getResponseCode: () => 200,
          getContentText: () =>
            JSON.stringify({
              status: 'success',
              stateName: 'Maharashtra',
              stateIsoCode: 'MH',
              stateGateCode: '147',
              recipients: [
                { id: 'r1', name: 'Priya', email: 'priya@example.org', sourceStatus: 'APPROVED', eligibleForWelcome: true },
              ],
            }),
        };
      }
      if (body.action === 'delivery_log') {
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ status: 'success', records: [{ id: 'w1' }] }),
        };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () =>
          JSON.stringify({
            status: 'success',
            sentCount: 1,
            failedCount: 0,
            skippedDuplicateCount: 0,
            outcomes: [
              { recipientEmail: 'priya@example.org', recipientName: 'Priya', status: 'SENT', attemptNumber: 1 },
            ],
          }),
      };
    };

    sandbox.menuOpenAdminAccessPreview();
    sandbox.menuOpenStateWelcomePreview();
    expect(shownDialogs).toHaveLength(2);
    expect(shownDialogs[0].title).toBe('Administration: Preview Launch Welcome Email');
    expect(shownDialogs[1].title).toBe('State Team: Preview State Welcome Email');

    const adminPreviewRes = sandbox.submitAdminAccessPreview({
      targets: [{ email: 'rajiv.menon@example.org', id: 'lead-rajiv-menon' }],
    });
    expect(adminPreviewRes.ok).toBe(true);

    const stateRecipRes = sandbox.fetchStateWelcomeRecipients('Maharashtra');
    expect(stateRecipRes.ok).toBe(true);
    expect(stateRecipRes.stateGateCode).toBe('147');

    const stateSendRes = sandbox.submitStateWelcomeDispatch({
      assignedState: 'Maharashtra',
      targetEmails: ['priya@example.org'],
      confirmedPreview: true,
    });
    expect(stateSendRes.ok).toBe(true);
    expect(stateSendRes.sentCount).toBe(1);

    const logRes = sandbox.menuViewInvitationDeliveryLog();
    expect(logRes.ok).toBe(true);
    expect(logRes.sheetName).toBe('Invitation Log');
    expect(logRes.rowCount).toBeGreaterThanOrEqual(1);
    const dump = JSON.stringify(sheetTabs['Invitation Log']);
    expect(dump).not.toContain(scriptProperties.SHEET_INVITATION_BRIDGE_SECRET);
  });

  it('includes email input bars on both AdminAccessDialog and StateInvitationDialog and builds hidden comic _State_Codes sheet with column spacers', () => {
    expect(adminDialogHtmlRaw).toContain('id="adminEmailInput"');
    expect(adminDialogHtmlRaw).toContain('id="addAdminEmailBtn"');
    expect(adminDialogHtmlRaw).toContain('id="adminCustomChips"');
    expect(dialogHtmlRaw).toContain('id="welcomeNameInput"');
    expect(dialogHtmlRaw).toContain('id="welcomeEmailInput"');
    expect(dialogHtmlRaw).toContain('id="addWelcomeEmailBtn"');
    expect(dialogHtmlRaw).toContain('id="welcomeCustomChips"');

    const tabs: Record<string, { hidden: boolean; fontFamilies: string[]; widths: Record<number, number>; grid: string[][] }> = {};
    const makeTrackedSheet = (name: string) => {
      const state = {
        hidden: false,
        fontFamilies: [] as string[],
        widths: {} as Record<number, number>,
        grid: [] as string[][],
      };
      tabs[name] = state;
      return {
        getName: () => name,
        hideSheet: () => { state.hidden = true; },
        isSheetHidden: () => state.hidden,
        setHiddenGridlines: () => {},
        setTabColor: () => {},
        setFrozenRows: () => {},
        clear: () => {},
        setColumnWidth: (col: number, w: number) => { state.widths[col] = w; },
        setRowHeight: () => {},
        protect: () => ({ setWarningOnly: () => {}, setDescription: () => {} }),
        getRange: () => ({
          setValues: (vals: string[][]) => { state.grid = vals; },
          setNumberFormat: () => {},
          setBackground: () => {},
          setFontFamily: (f: string) => { state.fontFamilies.push(f); },
          setFontSize: () => {},
          setFontColor: () => {},
          setFontWeight: () => {},
          setFontStyle: () => {},
          setHorizontalAlignment: () => {},
          setVerticalAlignment: () => {},
          setWrap: () => {},
          setBorder: () => {},
          merge: () => {},
        }),
      };
    };

    const customSpreadsheet = {
      getSheetByName: (name: string) => (tabs[name] ? { ...tabs[name], getName: () => name } : null),
      insertSheet: (name: string) => makeTrackedSheet(name),
    };

    sandbox.buildHiddenStateCodesDirectory_(customSpreadsheet);

    const dirTab = tabs._State_Codes;
    expect(dirTab).toBeDefined();
    expect(dirTab.hidden).toBe(true);
    expect(dirTab.fontFamilies).toContain('Comic Neue');

    // Spacer columns A(1), C(3), E(5), G(7), I(9), K(11), M(13), O(15), Q(17), S(19) must exist and stay empty across data rows
    for (const spacerCol of [1, 3, 5, 7, 9, 11, 13, 15, 17, 19]) {
      expect(dirTab.widths[spacerCol]).toBeGreaterThanOrEqual(20);
      for (let r = 4; r < dirTab.grid.length - 1; r++) {
        expect(dirTab.grid[r][spacerCol - 1]).toBe('');
      }
    }

    // All 6 geographic zone headers and all 36 canonical Gate PINs appear in plain text without duplicate gaps
    const flattened = dirTab.grid.flat().join(' | ');
    for (const zone of ['NORTH INDIA', 'WEST & CENTRAL INDIA', 'SOUTH INDIA', 'EAST INDIA', 'NORTH-EAST INDIA', 'UNION TERRITORIES']) {
      expect(flattened).toContain(zone);
    }
    expect(flattened).toContain('Maharashtra');
    expect(flattened).toContain('147');
    expect(flattened).toContain('Jammu and Kashmir');
    expect(flattened).toContain('111');
    expect(flattened).toContain('Ladakh');
    expect(flattened).toContain('158');
    expect(flattened).toContain('Dadra and Nagar Haveli and Daman and Diu');
    expect(flattened).toContain('159');

    // Zero-free _State_Codes banner B3 guides coordinators to Numbered Heart (/app) or /staff/state/<iso> with zero zeros
    expect(dirTab.grid[2][1]).toContain('Zero-Free State Gate Codes');
    expect(dirTab.grid[2][1]).toContain('Numbered Heart');
    expect(dirTab.grid[2][1]).toContain('/staff/state/<iso>');
    expect(dirTab.grid[2][1]).not.toContain('Staff Access');
    expect(flattened).not.toContain('027');
    expect(flattened).not.toContain('001');
  });

  it('propagates OAuth Required permissions errors for consent prompt, resolves consumer @gmail userinfo via ScriptApp token, and never disables Admin dropdown', () => {
    sandbox.Session.getActiveUser = () => {
      throw new Error(
        'Exception: You do not have permission to call Session.getActiveUser. Required permissions: https://www.googleapis.com/auth/userinfo.email'
      );
    };
    expect(() => sandbox.menuOpenAdminAccessModal()).toThrow(/Required permissions: https:\/\/www\.googleapis\.com\/auth\/userinfo\.email/);
    expect(() => sandbox.menuOpenStateCodeInvitation()).toThrow(/Required permissions: https:\/\/www\.googleapis\.com\/auth\/userinfo\.email/);

    // Once consented, if Session.getActiveUser().getEmail() returns '' (consumer @gmail container quirk), ScriptApp token userinfo resolves caller without using getEffectiveUser
    sandbox.Session.getActiveUser = () => ({ getEmail: () => '' });
    effectiveUserEmail = 'owner.spoof@example.org';
    sandbox.ScriptApp = { getOAuthToken: () => 'live-oauth-token' };
    sandbox.UrlFetchApp.fetch = (url: string, opts: any) => {
      fetchCalls.push({ url, options: opts });
      if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ email: 'caller.verified@gmail.com', verified_email: true }),
        };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ status: 'success', administrators: [] }),
      };
    };

    sandbox.menuOpenAdminAccessModal();
    expect(shownDialogs).toHaveLength(1);
    const dom = new JSDOM(shownDialogs[0].html, { runScripts: 'dangerously' });
    const selectEl = dom.window.document.getElementById('adminSelect') as HTMLSelectElement;
    expect(selectEl.disabled).toBe(false);
    expect(fetchCalls[0].url).toBe('https://www.googleapis.com/oauth2/v2/userinfo');
    expect(JSON.parse(fetchCalls[1].options.payload).actorEmail).toBe('caller.verified@gmail.com');
    expect(JSON.parse(fetchCalls[1].options.payload).actorEmail).not.toBe('owner.spoof@example.org');
  });

  it('supports WEBHOOK_SECRET-authenticated checkBridgeConfig and setBridgeProperties without leaking secrets', () => {
    sandbox.ContentService = {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text: string) => ({
        getContentText: () => text,
        setMimeType() {
          return this;
        },
      }),
    };
    scriptProperties.APP_ENV = 'production';
    scriptProperties.TARGET_SPREADSHEET_ID = '1tg1ROn5TbOumuCvpSlxG7OxhayYodnmoiA7qMPkbXfA';
    scriptProperties.ROOT_DOCUMENTS_FOLDER_ID = 'folder-test';
    delete scriptProperties.APP_BASE_URL;
    delete scriptProperties.SHEET_INVITATION_BRIDGE_SECRET;

    const invokeDoPost = (body: Record<string, any>) => {
      const res = sandbox.doPost({ postData: { contents: JSON.stringify(body) } });
      return JSON.parse(res.getContentText());
    };

    const unauth = invokeDoPost({ secret: 'wrong-secret', action: 'checkBridgeConfig' });
    expect(unauth.code).toBe('UNAUTHORIZED');

    const beforeCfg = invokeDoPost({ secret: scriptProperties.WEBHOOK_SECRET, action: 'checkBridgeConfig' });
    expect(beforeCfg.status).toBe('success');
    expect(beforeCfg.bridgeValid).toBe(false);

    const newBridgeSecret = 'updated-bridge-secret-32-chars-minimum-ok!';
    const updated = invokeDoPost({
      secret: scriptProperties.WEBHOOK_SECRET,
      action: 'setBridgeProperties',
      appBaseUrl: 'https://childcare.allianceindia.org/',
      sheetInvitationBridgeSecret: newBridgeSecret,
    });
    expect(updated.status).toBe('success');
    expect(updated.appBaseUrl).toBe('https://childcare.allianceindia.org');
    expect(updated.bridgeValid).toBe(true);
    expect(JSON.stringify(updated)).not.toContain(newBridgeSecret);
    expect(JSON.stringify(updated)).not.toContain(scriptProperties.WEBHOOK_SECRET);

    // Verify Admin & State Add-Member controls match exact app signup fields
    expect(adminDialogHtmlRaw).toContain('id="newAdminName"');
    expect(adminDialogHtmlRaw).toContain('id="newAdminEmail"');
    expect(adminDialogHtmlRaw).toContain('id="newAdminTitle"');
    expect(adminDialogHtmlRaw).toContain('id="createAdminBtn"');
    expect(dialogHtmlRaw).toContain('id="stWorkEmail"');
    expect(dialogHtmlRaw).toContain('id="stFirstName"');
    expect(dialogHtmlRaw).toContain('id="stLastName"');
    expect(dialogHtmlRaw).toContain('id="stMemberState"');
    expect(dialogHtmlRaw).toContain('id="stOrganization"');
    expect(dialogHtmlRaw).toContain('id="createStateMemberBtn"');
  });

  it('prevents circular ScriptLock deadlock during email sends and applies bounded retry + sanitized error surfacing', () => {
    sandbox.ContentService = {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text: string) => ({
        getContentText: () => text,
        setMimeType() {
          return this;
        },
      }),
    };
    const sentMailCalls: any[] = [];
    sandbox.MailApp = {
      getRemainingDailyQuota: () => 1400,
      sendEmail: (opts: any) => sentMailCalls.push(opts),
    };
    scriptProperties.EMAIL_DISPATCH_ENABLED = 'true';
    scriptProperties.DISPATCH_SECRET = 'mock-dispatch-secret-min-32-chars!!';

    let currentlyLocked = false;
    let tryLockCalls = 0;
    let releaseLockCalls = 0;
    let lockHeldDuringFetch = false;
    let nestedDoPostResult: any = null;

    sandbox.LockService = {
      getScriptLock: () => ({
        tryLock: () => {
          tryLockCalls++;
          // Simulate lock contention on stateful actions while proving stateless email dispatch
          // in doPost NEVER touches ScriptLock, and appendInvitationLogRow_ does lock locally.
          currentlyLocked = true;
          return true;
        },
        releaseLock: () => {
          releaseLockCalls++;
          currentlyLocked = false;
        },
      }),
    };

    sandbox.UrlFetchApp.fetch = (url: string, options: any) => {
      fetchCalls.push({ url, options });
      lockHeldDuringFetch = lockHeldDuringFetch || currentlyLocked;
      // Simulate Cloud Run immediately calling GAS doPost(send_transactional_email) while request is in-flight
      const rawRes = sandbox.doPost({
        postData: {
          contents: JSON.stringify({
            action: 'send_transactional_email',
            secret: scriptProperties.DISPATCH_SECRET,
            recipient: 'invitee@example.org',
            otp: 'ALN-MH-1234-5678',
            subject: 'State Team Access Invitation — Maharashtra',
            html: '<p>Welcome</p>',
            text: 'Welcome',
          }),
        },
      });
      nestedDoPostResult = JSON.parse(rawRes.getContentText());
      return {
        getResponseCode: () => 201,
        getContentText: () => JSON.stringify(nextFetchResponse.body),
      };
    };

    const sendRes = sandbox.submitStateCodeInvitation({
      recipientName: 'Priya Nair',
      recipientEmail: 'priya.nair@example.org',
      assignedState: 'Maharashtra',
    });

    expect(sendRes.ok).toBe(true);
    expect(lockHeldDuringFetch).toBe(false);
    expect(nestedDoPostResult).toMatchObject({ success: true });
    expect(sentMailCalls).toHaveLength(1);
    // Only appendInvitationLogRow_ acquires & releases ScriptLock once (doPost email path never touched lock)
    expect(tryLockCalls).toBe(1);
    expect(releaseLockCalls).toBe(1);

    // Bounded retry on transient UrlFetchApp error (idempotent read succeeds on retry)
    let listAttempts = 0;
    sandbox.Utilities.sleep = () => {};
    sandbox.UrlFetchApp.fetch = (url: string, options: any) => {
      fetchCalls.push({ url, options });
      listAttempts++;
      if (listAttempts === 1) {
        throw new Error('Address unavailable: transient network reset');
      }
      return {
        getResponseCode: () => 200,
        getContentText: () =>
          JSON.stringify({
            status: 'success',
            administrators: [{ id: 'lead-1', name: 'Farid Sayyed', email: 'faridsayyed1010@gmail.com' }],
          }),
      };
    };

    shownDialogs = [];
    sandbox.menuOpenAdminAccessDialog_('send', 'Retry Test');
    expect(listAttempts).toBe(2);
    expect(shownDialogs).toHaveLength(1);
    expect(shownDialogs[0].html).toContain('faridsayyed1010@gmail.com');

    // Sanitized exception surfacing when all attempts fail (strips secret/ALN tokens)
    sandbox.UrlFetchApp.fetch = () => {
      throw new Error('Upstream reset ?secret=super-secret-value&token=ALN-MH-9999-1111');
    };
    const previewErr = sandbox.submitAdminAccessPreview({
      targets: [{ email: 'faridsayyed1010@gmail.com', id: 'lead-1' }],
    });
    expect(previewErr.ok).toBe(false);
    expect(previewErr.message).toContain('Unable to render Administration email preview.');
    expect(previewErr.message).toContain('Upstream reset');
    expect(previewErr.message).not.toContain('super-secret-value');
    expect(previewErr.message).not.toContain('ALN-MH-9999-1111');
  });
});
