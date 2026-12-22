/**
 * Found Again · guestbook and download logger
 *
 * Lives inside a Google Sheet (Extensions → Apps Script) and is published as a
 * web app. The website posts one small record for every sign-in, visit,
 * download and "read in browser" click, and each one becomes a row in the
 * "Log" tab. The "Summary" tab turns those rows into per-person counts.
 *
 * One-time setup is in README.md, Part A. In short:
 *   1. Paste this file over the default Code.gs and save.
 *   2. Run the function "setup" once (creates the Log and Summary tabs).
 *   3. Deploy → New deployment → Web app → Execute as: Me → Who has access: Anyone.
 *   4. Paste the Web app URL into the website's assets/config.js as logUrl.
 *
 * New-episode emails (added Dec 2026):
 *   - Visitors who leave an email land on the "Subscribers" tab (one row each).
 *   - When an episode is published, fill in the "Announcement" tab (subject,
 *     message, link), then run "sendTestToMe" to see the email in your own inbox,
 *     then run "sendAnnouncement" to email every active subscriber. Each person
 *     gets their own email (no one sees anyone else's address) with an
 *     unsubscribe link. Running it twice never emails anyone twice for the same
 *     subject; if Gmail's daily limit stops it partway, run it again tomorrow.
 */

/**
 * @OnlyCurrentDoc
 * Limits this script to the one spreadsheet it is attached to, so Google's permission
 * screen asks for access to this spreadsheet only and not to all of your Sheets.
 */

var SITE_KEY = 'found-again-2026';   // must match siteKey in the website's assets/config.js
var LOG_SHEET = 'Log';
var SUMMARY_SHEET = 'Summary';
var HEADERS = ['Timestamp', 'First name', 'Last name', 'Action', 'Episode', 'Visitor ID', 'Device'];
var SUBS_SHEET = 'Subscribers';
var SUBS_HEADERS = ['Email', 'First name', 'Last name', 'Status', 'Signed up', 'Last change', 'Last email sent', 'Last subject', 'Token'];
var ANN_SHEET = 'Announcement';
var SENDER_NAME = 'Found Again';
var SITE_URL = 'https://godiscalling.family/';
// This web app's own address (same as logUrl in config.js); unsubscribe links point here.
var WEB_APP_URL = 'https://script.google.com/macros/s/AKfycbz3wvBFabkzzSWaO3Rojn0JGujfjoAGwEnrCRLHpzXrV8qVHR4fMucvedh23wzT_2fs/exec';

/** The website sends its records here. */
function doPost(e) {
  try {
    var body = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var data = JSON.parse(body);
    if (SITE_KEY && data.key !== SITE_KEY) return json_({ ok: false, error: 'Wrong site key' });
    if (data.action === 'subscribe') addSubscriber_(data);
    record_(data);
    return json_({ ok: true });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

/** Opening the Web app URL in a browser shows this, which is a handy way to check the deployment. */
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.unsubscribe) return unsubscribePage_(p.unsubscribe);
  if (p.action) {                       // optional: log from a plain link, e.g. ...exec?action=download&first=A&last=B&episode=Ep%201
    if (SITE_KEY && p.key !== SITE_KEY) return json_({ ok: false, error: 'Wrong site key' });
    record_(p);
    return json_({ ok: true });
  }
  return json_({ ok: true, message: 'The Found Again logger is running. Rows go to the sheet tab "' + LOG_SHEET + '".' });
}

/** Adds one row to the Log tab. */
function record_(d) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    getLogSheet_().appendRow([
      new Date(),
      clean_(d.first),
      clean_(d.last),
      clean_(d.action),
      clean_(d.episode),
      clean_(d.visitorId),
      clean_(d.device)
    ]);
  } finally {
    lock.releaseLock();
  }
}

/** Run this once from the editor (Run ▶ with "setup" selected) to create the tabs. Safe to run again. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  formatLogSheet_(getLogSheet_());
  buildSummary_();
  getSubsSheet_();
  getAnnouncementSheet_();
  var blank = ss.getSheetByName('Sheet1');          // the empty tab a new spreadsheet starts with
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);
  Logger.log('Done. The "Log" and "Summary" tabs are ready.');
}

/** Run this from the editor to add a sample row and prove the sheet is wired up. */
function testLog() {
  record_({ first: 'Test', last: 'Row', action: 'test', episode: 'Ep 0 · Delete me', visitorId: 'test', device: 'Apps Script editor' });
  Logger.log('A test row was added to the "' + LOG_SHEET + '" tab. Delete it whenever you like.');
}

/* ---------- new-episode emails ---------- */

/** Adds or updates one row on the Subscribers tab. */
function addSubscriber_(d) {
  var email = String(d.email || '').replace(/\s+/g, '').toLowerCase().slice(0, 120);
  if (!/^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/.test(email)) return;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSubsSheet_();
    var row = findSubscriberRow_(sheet, 1, email);
    var now = new Date();
    if (row) {
      sheet.getRange(row, 2, 1, 5).setValues([[clean_(d.first), clean_(d.last), 'Active', sheet.getRange(row, 5).getValue() || now, now]]);
    } else {
      sheet.appendRow([email, clean_(d.first), clean_(d.last), 'Active', now, now, '', '', Utilities.getUuid()]);
    }
  } finally {
    lock.releaseLock();
  }
}

/** The page a subscriber sees after clicking "unsubscribe" in an email. */
function unsubscribePage_(token) {
  var sheet = getSubsSheet_();
  var row = findSubscriberRow_(sheet, 9, String(token));
  var msg;
  if (row) {
    sheet.getRange(row, 4, 1, 3).setValues([['Unsubscribed', sheet.getRange(row, 5).getValue(), new Date()]]);
    msg = 'You are unsubscribed. We won\'t email ' + escHtml_(sheet.getRange(row, 1).getValue()) + ' again.';
  } else {
    msg = 'We couldn\'t find that address on the list, so there is nothing more to do.';
  }
  var html = '<div style="font-family:Georgia,serif;max-width:520px;margin:60px auto;padding:0 20px;color:#3b2f25;line-height:1.5">' +
    '<h1 style="font-weight:normal">Found Again</h1><p>' + msg + '</p>' +
    '<p>The books are still there whenever you want them: <a href="' + SITE_URL + '">' + SITE_URL.replace(/^https:\/\/|\/$/g, '') + '</a></p></div>';
  return HtmlService.createHtmlOutput(html).setTitle('Found Again · Unsubscribed');
}

/** Run this first: emails the announcement to you alone, so you can read it as subscribers will. */
function sendTestToMe() {
  var a = readAnnouncement_();
  var me = Session.getEffectiveUser().getEmail();
  sendOne_(me, 'Test', a, 'test-token');
  Logger.log('Sent a test copy to ' + me + '. If it looks right, run sendAnnouncement.');
}

/** Emails the announcement to every active subscriber who hasn't had this subject yet. */
function sendAnnouncement() {
  var a = readAnnouncement_();
  var sheet = getSubsSheet_();
  var last = sheet.getLastRow();
  if (last < 2) { Logger.log('No subscribers yet.'); return; }
  var rows = sheet.getRange(2, 1, last - 1, SUBS_HEADERS.length).getValues();
  var sent = 0, skipped = 0, left = 0;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (r[3] !== 'Active' || !r[0]) continue;
    if (r[7] === a.subject) { skipped++; continue; }
    if (MailApp.getRemainingDailyQuota() < 1) { left++; continue; }
    var token = r[8] || Utilities.getUuid();
    sendOne_(r[0], r[1], a, token);
    sheet.getRange(i + 2, 7, 1, 3).setValues([[new Date(), a.subject, token]]);
    sent++;
  }
  Logger.log('Sent ' + sent + '. Already had it: ' + skipped + '.' +
    (left ? ' Gmail\'s daily limit was reached; ' + left + ' still to go. Run sendAnnouncement again tomorrow.' : ''));
}

function sendOne_(to, first, a, token) {
  var unsub = WEB_APP_URL + '?unsubscribe=' + encodeURIComponent(token);
  var greeting = first ? 'Dear ' + first + ',' : 'Hello,';
  var paras = a.message.split(/\n\s*\n/).map(function (p) { return p.trim(); }).filter(String);
  var text = greeting + '\n\n' + paras.join('\n\n') + '\n\n' + a.link + '\n\n' +
    '— Found Again\n\nYou asked to hear when a new episode comes out. To stop these emails: ' + unsub;
  var html = '<div style="font-family:Georgia,serif;font-size:16px;line-height:1.55;color:#3b2f25;max-width:560px">' +
    '<p>' + escHtml_(greeting) + '</p>' +
    paras.map(function (p) { return '<p>' + escHtml_(p).replace(/\n/g, '<br>') + '</p>'; }).join('') +
    '<p><a href="' + escHtml_(a.link) + '" style="display:inline-block;background:#9a4b27;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px">' + escHtml_(a.button) + '</a></p>' +
    '<p>— Found Again</p>' +
    '<p style="font-size:13px;color:#8a7a6a;border-top:1px solid #e4d8c4;padding-top:10px">You asked to hear when a new episode comes out. ' +
    '<a href="' + unsub + '" style="color:#8a7a6a">Unsubscribe</a></p></div>';
  MailApp.sendEmail({ to: to, subject: a.subject, body: text, htmlBody: html, name: SENDER_NAME });
}

function readAnnouncement_() {
  var sheet = getAnnouncementSheet_();
  var v = sheet.getRange('B1:B4').getValues();
  var a = { subject: String(v[0][0]).trim(), message: String(v[1][0]).trim(), link: String(v[2][0]).trim() || SITE_URL, button: String(v[3][0]).trim() || 'Read it now' };
  if (!a.subject || !a.message) throw new Error('Fill in the Subject and Message on the "' + ANN_SHEET + '" tab first.');
  return a;
}

function getSubsSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SUBS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(SUBS_SHEET);
    sheet.appendRow(SUBS_HEADERS);
    sheet.getRange(1, 1, 1, SUBS_HEADERS.length).setFontWeight('bold').setBackground('#efe4cf');
    sheet.setFrozenRows(1);
    sheet.getRange('E:G').setNumberFormat('yyyy-mm-dd hh:mm');
    [240, 120, 120, 110, 140, 140, 140, 260, 90].forEach(function (w, i) { sheet.setColumnWidth(i + 1, w); });
  }
  return sheet;
}

function getAnnouncementSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(ANN_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(ANN_SHEET);
    sheet.getRange('A1:A4').setValues([['Subject'], ['Message'], ['Link'], ['Button text']]).setFontWeight('bold');
    sheet.getRange('B3:B4').setValues([[SITE_URL], ['Read it now']]);
    sheet.getRange('A6').setValue('Fill in B1–B4. Leave a blank line between paragraphs of the message. Then run sendTestToMe, and after that sendAnnouncement.');
    sheet.setColumnWidth(1, 110);
    sheet.setColumnWidth(2, 560);
    sheet.getRange('B2').setWrap(true);
    sheet.setRowHeight(2, 200);
  }
  return sheet;
}

function findSubscriberRow_(sheet, col, value) {
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var vals = sheet.getRange(2, col, last - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) if (String(vals[i][0]).toLowerCase() === String(value).toLowerCase()) return i + 2;
  return 0;
}

function escHtml_(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* ---------- helpers ---------- */

function getLogSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(LOG_SHEET);
  if (!sheet) sheet = ss.insertSheet(LOG_SHEET, 0);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    formatLogSheet_(sheet);
  }
  return sheet;
}

function formatLogSheet_(sheet) {
  sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#efe4cf');
  sheet.setFrozenRows(1);
  sheet.getRange('A:A').setNumberFormat('yyyy-mm-dd hh:mm:ss');
  var widths = [160, 130, 130, 100, 240, 130, 160];
  widths.forEach(function (w, i) { sheet.setColumnWidth(i + 1, w); });
}

function buildSummary_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SUMMARY_SHEET) || ss.insertSheet(SUMMARY_SHEET, 1);
  sheet.clear();

  var log = "'" + LOG_SHEET + "'!A:G";
  var downloads = "(D = 'download' or D = 'open')";

  // Block 1 · everyone who has signed the guestbook
  sheet.getRange('A1').setValue('Everyone who has signed in');
  sheet.getRange('A2').setFormula(
    '=IFERROR(QUERY(' + log + ', "select B, C, min(A), max(A), count(A) where B is not null group by B, C order by max(A) desc ' +
    'label B \'First name\', C \'Last name\', min(A) \'First seen\', max(A) \'Last seen\', count(A) \'Events\'", 1), "No one yet")');

  // Block 2 · downloads per episode
  sheet.getRange('G1').setValue('Downloads by episode');
  sheet.getRange('G2').setFormula(
    '=IFERROR(QUERY(' + log + ', "select E, count(E) where ' + downloads + ' group by E order by E ' +
    'label E \'Episode\', count(E) \'Downloads\'", 1), "No downloads yet")');

  // Block 3 · who downloaded what, and how many times
  sheet.getRange('J1').setValue('Who downloaded what');
  sheet.getRange('J2').setFormula(
    '=IFERROR(QUERY(' + log + ', "select B, C, E, count(E), max(A) where ' + downloads + ' group by B, C, E order by B, C, E ' +
    'label B \'First name\', C \'Last name\', E \'Episode\', count(E) \'Times\', max(A) \'Last time\'", 1), "No downloads yet")');

  sheet.getRange('A1:N1').setFontWeight('bold').setFontSize(12);
  sheet.getRange('A2:N2').setFontWeight('bold').setBackground('#efe4cf');
  sheet.getRange('C3:D1000').setNumberFormat('yyyy-mm-dd hh:mm');
  sheet.getRange('N3:N1000').setNumberFormat('yyyy-mm-dd hh:mm');
  var widths = { 1: 120, 2: 120, 3: 150, 4: 150, 5: 70, 6: 30, 7: 240, 8: 100, 9: 30, 10: 120, 11: 120, 12: 240, 13: 70, 14: 150 };
  Object.keys(widths).forEach(function (col) { sheet.setColumnWidth(Number(col), widths[col]); });
  sheet.setFrozenRows(2);
}

function clean_(v) {
  return v == null ? '' : String(v).slice(0, 200);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
