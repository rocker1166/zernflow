/**
 * Kaafila calling sheet. Lives inside the Google Sheet (Extensions > Apps Script) and can reach only that sheet.
 *
 * Every 5 minutes it copies new people from Meta's lead form (Meta writes them to the "Meta form leads" tab by itself),
 * then sends the rows to ZernFlow and adds the new people ZernFlow sends back (collect). It also keeps
 * Status right while the team types (onEdit). It never changes Response, Call Date, Call Time, Probability or Next Step.
 *
 * Source of truth: integrations/call-sheet.gs in ZernFlow. KEY is ZernFlow's CALL_SHEET_KEY; it opens nothing else.
 * After changing this: paste it here and save. Run "setup" once in a new sheet, "format" to tidy the look again.
 *
 * @OnlyCurrentDoc
 */

var KEY = '__KEY__';
var ZERNFLOW = 'https://zernflow.updesk.in/api/call-sheet';
var TAB = 'Kashmir enquiries';
var TODO = 'To do today';
var DAYS = 'Day by day';
var FORMS = 'Meta form leads';
var FIRST_DAY = 'DATE(2026,12,10)';

var STATUSES = [
  ['No number yet', '#eceff1'],
  ['To call', '#ffe0b2'],
  ['Follow up', '#fff3c4'],
  ['No answer', '#f8d7da'],
  ['Interested', '#c8e6c9'],
  ['Booked', '#81c784'],
  ['Not interested', '#cfd8dc'],
  ['Not a lead', '#e0e0e0'],
];

/* ---------------------------------------------------------------- every 5 minutes */

function collect() {
  var lock = LockService.getScriptLock();
  // The last run is still busy: the next one is 5 minutes away.
  if (!lock.tryLock(1000)) return;
  try {
    // First, and on its own: a ZernFlow that is down must not hold back a form lead, nor the other way round.
    var formError = null;
    try { forms_(); } catch (e) { formError = e; }
    var work = ask_({ rows: read_() });
    var did = apply_(work.add, work.fill);
    SpreadsheetApp.flush();
    // Only after the rows are in: if this fails, the people are found on the sheet next time.
    if (work.mark.length) ask_({ done: work.mark });
    Logger.log('Added ' + did.added + ', filled ' + did.filled);
    if (formError) throw formError;
  } finally {
    lock.releaseLock();
  }
}

/* ---------------------------------------------------------------- people who filled Meta's lead form */

/** Copies new form leads to the main tab. A lead is copied once: a row the team deletes stays deleted. */
function forms_() {
  var f = SpreadsheetApp.getActive().getSheetByName(FORMS);
  if (!f || f.getLastRow() < 2) return;
  var props = PropertiesService.getScriptProperties();
  var seen = props.getProperties();
  var leads = formLeads_(f.getDataRange().getDisplayValues(), seen);
  if (!leads.length) return;
  var did = apply_(leads.map(function (l) { return l.row; }), []);
  SpreadsheetApp.flush();
  var done = {};
  leads.forEach(function (l) { done['lead:' + l.id] = '1'; });
  props.setProperties(done);
  Logger.log('Form leads: ' + leads.length + ' new, ' + did.added + ' added');
}

/** New leads in Meta's tab, as rows for the main tab. `seen` holds the ones copied before. Meta's own test leads are left out. */
function formLeads_(rows, seen) {
  var head = rows[0].map(function (h) { return h.trim().toLowerCase(); });
  ['id', 'created_time', 'full_name', 'phone_number'].forEach(function (n) {
    if (head.indexOf(n) < 0) throw new Error('the "' + n + '" column is missing in "' + FORMS + '"');
  });
  var out = [];
  rows.slice(1).forEach(function (r) {
    var at = function (n) { var i = head.indexOf(n); return i < 0 ? '' : String(r[i]).trim(); };
    var id = at('id');
    if (!id || seen['lead:' + id] || /test lead: dummy data/i.test(at('full_name') + at('phone_number'))) return;
    var when = new Date(at('created_time'));
    if (isNaN(when.getTime())) when = new Date();
    // "A2_Kirti-Kashmir-Chalein_FORM" means nothing to a caller.
    var ad = at('ad_name').replace(/^[A-Z]\d?[_ ]/, '').replace(/[_ ]FORM$/i, '').replace(/[-_]+/g, ' ').trim();
    out.push({
      id: id,
      row: {
        'Date messaged': new Date(when.getTime() + 5.5 * 3600000).toISOString().slice(0, 10),
        'Name': at('full_name') || 'No name (ad form)',
        'Instagram link': 'Ad form',
        'Question asked': 'Filled the form on our ad',
        'Number given': ten_(at('phone_number')) || at('phone_number').replace(/^p:/, ''),
        'Came from': 'Ad form' + (ad ? ': ' + ad : ''),
      },
    });
  });
  return out;
}

function ask_(body) {
  body.key = KEY;
  var res = UrlFetchApp.fetch(ZERNFLOW, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('ZernFlow: ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText());
}

/** Run by hand, once: adds the new columns and the two views, and starts the 5-minute timer. Safe to run again. */
function setup() {
  var lock = LockService.getScriptLock();
  lock.waitLock(300000);
  var did = upgrade_();
  SpreadsheetApp.flush();
  lock.releaseLock();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'collect') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('collect').timeBased().everyMinutes(5).create();
  Logger.log(JSON.stringify(did));
}

/* ---------------------------------------------------------------- the main tab */

function tab_() {
  var s = SpreadsheetApp.getActive().getSheetByName(TAB);
  if (!s) throw new Error('the "' + TAB + '" tab is missing');
  return s;
}

/** Column number by its name. 0 when it is not there. */
function find_(sheet, name) {
  var head = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  for (var i = 0; i < head.length; i++) if (head[i].trim().toLowerCase() === name.toLowerCase()) return i + 1;
  return 0;
}

function need_(sheet, name) {
  var c = find_(sheet, name);
  if (!c) throw new Error('the "' + name + '" column is missing');
  return c;
}

/** The last row with a person in it. */
function lastRow_(sheet) {
  var names = sheet.getRange(1, need_(sheet, 'Name'), sheet.getMaxRows(), 1).getDisplayValues();
  var links = sheet.getRange(1, need_(sheet, 'Instagram link'), sheet.getMaxRows(), 1).getDisplayValues();
  for (var i = names.length - 1; i > 0; i--) if (names[i][0].trim() || links[i][0].trim()) return i + 1;
  return 1;
}

function read_() {
  var s = tab_();
  return s.getRange(1, 1, lastRow_(s), s.getLastColumn()).getDisplayValues();
}

var user_ = function (link) {
  var m = String(link).match(/instagram\.com\/([^\/?\s]+)/i);
  return m ? m[1].toLowerCase() : '';
};
var ten_ = function (n) {
  var d = String(n).replace(/\.0$/, '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
};

/** Who is on the sheet now: row numbers by Instagram name and by number. */
function people_(s) {
  var last = lastRow_(s);
  var by = { user: {}, phone: {}, last: last };
  if (last < 2) return by;
  var links = s.getRange(2, need_(s, 'Instagram link'), last - 1, 1).getDisplayValues();
  var phones = s.getRange(2, need_(s, 'Number given'), last - 1, 1).getDisplayValues();
  for (var i = 0; i < links.length; i++) {
    var u = user_(links[i][0]);
    var p = ten_(phones[i][0]);
    if (u && !by.user[u]) by.user[u] = i + 2;
    if (p && !by.phone[p]) by.phone[p] = i + 2;
  }
  return by;
}

/** Writes one value. Names and messages come from strangers: the leading ' keeps "=..." as text, never a formula. */
function put_(s, row, col, name, value) {
  var cell = s.getRange(row, col);
  var v = String(value);
  if (name === 'Date messaged') {
    cell.setNumberFormat('d mmm yyyy').setValue(Utilities.parseDate(v, SpreadsheetApp.getActive().getSpreadsheetTimeZone(), 'yyyy-MM-dd'));
  } else if (/^https:\/\/[\w.-]+\/[\w./?=&%-]*$/.test(v)) cell.setValue(v);
  else cell.setValue("'" + v);
}

/**
 * add:  [{ "Name": "...", "Instagram link": "...", ... }]  one new row each, unless the person is already there
 * fill: [{ username, phone, values: { "Number given": "..." } }]  only into empty cells of that person's row
 */
function apply_(add, fill) {
  var s = tab_();
  var by = people_(s);
  var added = 0;
  var filled = 0;
  var statusCol = find_(s, 'Status');
  var cols = {};

  fill.forEach(function (f) {
    var row = by.user[String(f.username || '').toLowerCase()] || by.phone[ten_(f.phone || '')];
    if (!row) return;
    Object.keys(f.values).forEach(function (name) {
      if (!(name in cols)) cols[name] = find_(s, name);
      var col = cols[name];
      if (!col || !f.values[name]) return;
      if (s.getRange(row, col).getDisplayValue().trim()) return;
      put_(s, row, col, name, f.values[name]);
      filled++;
      if (name === 'Number given' && statusCol) toCall_(s.getRange(row, statusCol));
    });
  });

  add.forEach(function (person) {
    var u = user_(person['Instagram link'] || '');
    var p = ten_(person['Number given'] || '');
    if ((u && by.user[u]) || (p && by.phone[p])) return;
    var row = by.last + 1;
    if (row > s.getMaxRows()) s.insertRowsAfter(s.getMaxRows(), 100);
    Object.keys(person).forEach(function (name) {
      if (!(name in cols)) cols[name] = find_(s, name);
      if (cols[name] && person[name]) put_(s, row, cols[name], name, person[name]);
    });
    dress_(s, row);
    by.last = row;
    if (u) by.user[u] = row;
    if (p) by.phone[p] = row;
    added++;
  });
  return { added: added, filled: filled };
}

/** Serial number and a first status for a row that has none. */
function dress_(s, row) {
  var no = find_(s, 'S.No');
  if (no && !s.getRange(row, no).getFormula()) s.getRange(row, no).setFormula('=ROW()-1').setNumberFormat('0');
  var st = find_(s, 'Status');
  if (st && !s.getRange(row, st).getDisplayValue()) {
    s.getRange(row, st).setValue(ten_(s.getRange(row, need_(s, 'Number given')).getDisplayValue()) ? 'To call' : 'No number yet');
  }
}

function toCall_(cell) {
  var now = cell.getDisplayValue();
  if (!now || now === 'No number yet') cell.setValue('To call');
}

/* ---------------------------------------------------------------- while the team types */

/** Keeps Status in step with what the caller fills in anyway. A status they pick by hand is only moved forward. */
function onEdit(e) {
  if (!e || !e.range) return;
  var s = e.range.getSheet();
  if (s.getName() !== TAB || e.range.getNumRows() > 1 || e.range.getNumColumns() > 1 || e.range.getRow() < 2) return;
  var st = find_(s, 'Status');
  if (!st) return;
  var row = e.range.getRow();
  var name = s.getRange(1, e.range.getColumn()).getDisplayValue().trim();
  var typed = e.range.getDisplayValue().trim();
  var cell = s.getRange(row, st);
  if (!typed) return;
  if (name === 'Name' || name === 'Instagram link') dress_(s, row);
  else if (name === 'Number given' && ten_(typed)) toCall_(cell);
  else if (name === 'Call Date' && (cell.getDisplayValue() === 'To call' || !cell.getDisplayValue())) cell.setValue('Follow up');
  else if (name === 'Probability' && cell.getDisplayValue() !== 'Booked') {
    var n = parseFloat(typed);
    if (!isNaN(n)) cell.setValue(n > 0 ? 'Interested' : 'Not interested');
  }
}

/* ---------------------------------------------------------------- the look, safe to run again */

/** Run by hand: tidies fonts, widths, wrapping and colours on every tab. Stops with an error if any cell's content changed. */
function format() {
  var lock = LockService.getScriptLock();
  lock.waitLock(300000);
  try {
    var before = contents_();
    look_();
    SpreadsheetApp.flush();
    if (contents_() !== before) throw new Error('a cell changed while formatting: check the version history');
    Logger.log('Formatted. Every cell reads the same as before.');
  } finally {
    lock.releaseLock();
  }
}

/** Everything written on the two tabs that hold real data. */
function contents_() {
  return JSON.stringify([TAB, FORMS].map(function (name) {
    var s = SpreadsheetApp.getActive().getSheetByName(name);
    return s ? [s.getDataRange().getDisplayValues(), s.getDataRange().getFormulas()] : [];
  }));
}

/** Only looks. Colours and bold the team put on a cell stay. */
function look_() {
  var ss = SpreadsheetApp.getActive();
  var s = tab_();
  plain_(s, {
    'S.No': 45, 'Date messaged': 95, 'Name': 180, 'Instagram link': 190, 'Question asked': 230, 'Number given': 105, 'Status': 120,
    'Response': 360, 'Call Date': 120, 'Call Time': 100, 'Probability': 85, 'Next call': 95, 'Next Step': 230, 'Came from': 185, 'ZernFlow chat': 130,
  }, ['Instagram link', 'ZernFlow chat']);
  var center = find_(s, 'S.No');
  if (center) s.getRange(1, center, s.getMaxRows(), 1).setHorizontalAlignment('center');
  s.autoResizeRows(2, Math.max(1, lastRow_(s) - 1));

  var f = ss.getSheetByName(FORMS);
  if (f && f.getLastColumn()) {
    // Ids stay, cut short: the script and Meta both need them, a person doesn't.
    plain_(f, { 'created_time': 175, 'ad_name': 210, 'adset_name': 180, 'campaign_name': 200, 'form_name': 190, 'full_name': 170, 'phone_number': 130 },
      ['id', 'ad_id', 'adset_id', 'campaign_id', 'form_id']);
  }

  // Light stripes on the two views, only where there is a line to read.
  [[TODO, 8, 'D'], [DAYS, 4, '']].forEach(function (x) {
    var v = ss.getSheetByName(x[0]);
    if (!v) return;
    var n = v.getMaxRows() - x[1] + 1;
    var rules = !x[2] ? [] : STATUSES.map(function (st) {
      return SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(st[0]).setBackground(st[1])
        .setRanges([v.getRange(x[2] + x[1] + ':' + x[2] + v.getMaxRows())]).build();
    });
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND($A' + x[1] + '<>"",ISODD(ROW()))')
      .setBackground('#f3f6fa').setRanges([v.getRange(x[1], 1, n, v.getMaxColumns())]).build());
    v.setConditionalFormatRules(rules);
    v.getRange(x[1] - 1, 1, 1, v.getMaxColumns()).setVerticalAlignment('middle');
  });
}

/** One font, everything at the top left, notes wrapped, links cut short, a clear header that stays in view. */
function plain_(s, widths, short) {
  var cols = s.getLastColumn();
  s.getRange(1, 1, s.getMaxRows(), cols).setFontFamily('Calibri').setFontSize(10).setVerticalAlignment('top').setHorizontalAlignment('left').setWrap(true);
  short.forEach(function (name) {
    var c = find_(s, name);
    if (c) s.getRange(2, c, s.getMaxRows() - 1, 1).setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
  });
  var names = s.getRange(1, 1, 1, cols).getDisplayValues()[0];
  names.forEach(function (name, i) { s.setColumnWidth(i + 1, widths[name.trim()] || 110); });
  head_(s.getRange(1, 1, 1, cols).setFontLine('none').setVerticalAlignment('middle'));
  s.setRowHeight(1, 30);
  s.setFrozenRows(1);
}

/* ---------------------------------------------------------------- one-time upgrade, safe to run again */

function upgrade_() {
  var s = tab_();
  var made = [];
  function column(name, make) {
    if (find_(s, name)) return;
    var c = make();
    s.getRange(1, c - 1 || 2).copyTo(s.getRange(1, c), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    s.getRange(1, c).setValue(name);
    made.push(name);
  }
  function after(name) {
    return function () { var c = need_(s, name); s.insertColumnAfter(c); return c + 1; };
  }
  column('S.No', function () { s.insertColumnBefore(1); return 1; });
  column('Status', after('Number given'));
  column('Next call', after('Probability'));
  column('Came from', after('Next Step'));
  column('ZernFlow chat', after('Came from'));

  var last = lastRow_(s);
  var rows = s.getMaxRows();
  var at = function (name) { return need_(s, name); };
  var col = function (name) { return s.getRange(2, at(name), rows - 1, 1); };
  var tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();

  // Fresh columns start without the look or format of the column they were inserted beside.
  made.forEach(function (name) {
    col(name).clearFormat().setFontFamily('Calibri').setFontSize(9).setVerticalAlignment('top');
  });
  if (made.indexOf('S.No') >= 0) {
    s.getRange(2, 1, last - 1, 1).setFormula('=ROW()-1');
    col('S.No').setHorizontalAlignment('center').setFontColor('#78909c');
  }

  // Beside a date column Sheets shows the number as a date.
  col('S.No').setNumberFormat('0');

  // Dates typed as text ("16 Dec 2026", "18/12/26") become real dates, or the day view can't count them.
  var dates = s.getRange(2, at('Date messaged'), last - 1, 1).getValues();
  var fixed = 0;
  dates.forEach(function (r, i) {
    if (typeof r[0] !== 'string' || !r[0].trim()) return;
    var m = r[0].trim().match(/^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/) ;
    var d = m ? Utilities.parseDate(m[0], tz, 'd MMM yyyy') : null;
    if (!d && (m = r[0].trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/))) d = Utilities.parseDate(m[0], tz, 'd/M/yy');
    if (!d) return;
    s.getRange(i + 2, at('Date messaged')).setNumberFormat('d mmm yyyy').setValue(d);
    fixed++;
  });

  if (made.indexOf('Status') >= 0) {
    var phone = s.getRange(2, at('Number given'), last - 1, 1).getDisplayValues();
    var called = s.getRange(2, at('Call Date'), last - 1, 1).getDisplayValues();
    var odds = s.getRange(2, at('Probability'), last - 1, 1).getValues();
    var notes = s.getRange(2, at('Response'), last - 1, 1).getDisplayValues();
    s.getRange(2, at('Status'), last - 1, 1).setValues(phone.map(function (p, i) {
      if (odds[i][0] !== '') return [Number(odds[i][0]) > 0 ? 'Interested' : 'Not interested'];
      if (called[i][0]) {
        var tail = notes[i][0].trim().split(/\n+/).pop();
        return [/unresponsive|out of network|no answer|didn'?t (pick|receive)|rejected/i.test(tail) ? 'No answer' : 'Follow up'];
      }
      return [ten_(p[0]) ? 'To call' : 'No number yet'];
    }));
  }
  if (made.indexOf('Next call') >= 0) {
    var next = s.getRange(2, at('Next Step'), last - 1, 1).getDisplayValues();
    next.forEach(function (n, i) {
      var m = n[0].match(/Next call:\s*(\d{1,2})(?:st|nd|rd|th)?\s+([A-Z][a-z]{2})/i);
      if (m) s.getRange(i + 2, at('Next call')).setValue(Utilities.parseDate(m[1] + ' ' + m[2] + ' 2026', tz, 'd MMM yyyy'));
    });
  }

  col('Status').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(STATUSES.map(function (x) { return x[0]; }), true).setAllowInvalid(false)
    .setHelpText('Pick a status from the list.').build());
  col('Next call').setNumberFormat('d mmm yyyy').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireDate().setAllowInvalid(false).setHelpText('Type a date, like 24 Dec 2026.').build());

  if (made.length) {
    var st = col('Status');
    var nx = col('Next call');
    var S = letter_(at('Status'));
    var N = letter_(at('Next call'));
    var rules = s.getConditionalFormatRules().concat(STATUSES.map(function (x) {
      return SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(x[0]).setBackground(x[1]).setRanges([st]).build();
    }));
    rules.push(SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=AND($' + N + '2<>"",$' + N + '2<=TODAY(),OR($' + S + '2="Follow up",$' + S + '2="No answer",$' + S + '2="Interested"))')
      .setBackground('#ffcc80').setBold(true).setRanges([nx]).build());
    s.setConditionalFormatRules(rules);
    s.setColumnWidth(at('S.No'), 45);
    s.setColumnWidth(at('Status'), 115);
    s.setColumnWidth(at('Next call'), 95);
    s.setColumnWidth(at('Came from'), 150);
    s.setColumnWidth(at('ZernFlow chat'), 120);
    col('ZernFlow chat').setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
    s.setFrozenColumns(at('Name'));
  }

  // "Ad: A Friends Cancel" -> "Ad: Friends Cancel": the first rows came with Ads Manager's own prefix.
  var from = s.getRange(2, at('Came from'), last - 1, 1);
  from.setValues(from.getDisplayValues().map(function (r) { return [r[0].replace(/^Ad: [A-Z]\d? /, 'Ad: ')]; }));

  todo_(s);
  days_(s);
  look_();
  return { made: made, datesFixed: fixed, rows: last - 1 };
}

function letter_(c) {
  var out = '';
  for (; c > 0; c = Math.floor((c - 1) / 26)) out = String.fromCharCode(65 + ((c - 1) % 26)) + out;
  return out;
}

/** 'Kashmir enquiries'!$G$2:$G for a column. */
function ref_(s, name) {
  var l = letter_(need_(s, name));
  return "'" + TAB + "'!$" + l + '$2:$' + l;
}

function view_(name, rows, cols) {
  var ss = SpreadsheetApp.getActive();
  var v = ss.getSheetByName(name);
  if (v) v.clear();
  else v = ss.insertSheet(name, ss.getNumSheets());
  if (v.getMaxColumns() > cols) v.deleteColumns(cols + 1, v.getMaxColumns() - cols);
  if (v.getMaxRows() > rows) v.deleteRows(rows + 1, v.getMaxRows() - rows);
  v.getRange(1, 1, v.getMaxRows(), v.getMaxColumns()).setFontFamily('Calibri').setFontSize(10).setVerticalAlignment('top');
  v.setHiddenGridlines(true);
  if (!v.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) {
    v.protect().setDescription('Fills itself. Edit the "' + TAB + '" tab instead.').setWarningOnly(true);
  }
  return v;
}

function head_(range) {
  range.setBackground('#1f3a5f').setFontColor('#ffffff').setFontWeight('bold').setWrap(true);
}

/** Who to call now: numbers never called, and follow-ups that are due or have no date. */
function todo_(s) {
  var v = view_(TODO, 200, 9);
  var r = function (n) { return ref_(s, n); };
  v.getRange('A1').setValue('To do today').setFontSize(16).setFontWeight('bold');
  v.getRange('A2').setValue('Fills itself from the "' + TAB + '" tab. Make changes there.').setFontColor('#78909c');
  v.getRange('A4:G4').setValues([['New today', 'Numbers today', 'To call', 'Follow-ups due', 'Interested', 'Booked', 'All people']]);
  head_(v.getRange('A4:G4'));
  var due = '(' + r('Status') + '="Follow up")+(' + r('Status') + '="No answer")+(' + r('Status') + '="Interested")';
  v.getRange('A5:G5').setFormulas([[
    '=COUNTIFS(' + r('Date messaged') + ',TODAY(),' + r('Status') + ',"<>Not a lead")',
    '=COUNTIFS(' + r('Date messaged') + ',TODAY(),' + r('Number given') + ',"<>",' + r('Status') + ',"<>Not a lead")',
    '=COUNTIF(' + r('Status') + ',"To call")',
    '=SUMPRODUCT((' + due + ')*(' + r('Next call') + '<=TODAY()))',
    '=COUNTIF(' + r('Status') + ',"Interested")',
    '=COUNTIF(' + r('Status') + ',"Booked")',
    '=COUNTIFS(' + r('Name') + ',"<>",' + r('Status') + ',"<>Not a lead")',
  ]]).setFontSize(16).setFontWeight('bold').setHorizontalAlignment('left');
  v.getRange('A7:I7').setValues([['Why', 'Name', 'Number', 'Status', 'Probability', 'Next call', 'Next step', 'Called on', 'Came from']]);
  head_(v.getRange('A7:I7'));
  v.getRange('A8').setFormula(
    '=IFERROR(SORT(FILTER({ARRAYFORMULA(IF(' + r('Status') + '="To call","1. First call",IF(' + r('Next call') + '="","3. No next date","2. Follow-up due"))),' +
    ['Name', 'Number given', 'Status', 'Probability', 'Next call', 'Next Step', 'Call Date', 'Came from'].map(r).join(',') + '},' +
    '((' + r('Status') + '="To call")+(' + due + ')*(' + r('Next call') + '<=TODAY()))>0),1,TRUE,6,TRUE),"Nobody to call right now")'
  );
  v.getRange('E8:E200').setNumberFormat('0%');
  v.getRange('F8:F200').setNumberFormat('d mmm');
  v.getRange('A8:I200').setWrap(true).setHorizontalAlignment('left');
  [120, 170, 110, 105, 85, 85, 260, 130, 150].forEach(function (w, i) { v.setColumnWidth(i + 1, w); });
  v.setFrozenRows(7);
}

/** One line per day, newest first. */
function days_(s) {
  var v = view_(DAYS, 400, 9);
  var r = function (n) { return ref_(s, n); };
  v.getRange('A1').setValue('Day by day').setFontSize(16).setFontWeight('bold');
  v.getRange('A2').setValue('Calls made = people called on that day. The last four columns follow the people who first wrote on that day.').setFontColor('#78909c');
  v.getRange('A3:I3').setValues([['Day', 'New people', 'Left a number', 'Number %', 'Calls made', 'Called so far', 'Interested', 'Not interested', 'Booked']]);
  head_(v.getRange('A3:I3'));
  var each = function (f) { return '=MAP($A$4:$A$400,LAMBDA(d,IF(d="","",' + f + ')))'; };
  var wrote = r('Date messaged') + ',d,' + r('Status') + ',';
  v.getRange('A4').setFormula('=SEQUENCE(TODAY()-' + FIRST_DAY + '+1,1,TODAY(),-1)');
  v.getRange('B4').setFormula(each('COUNTIFS(' + wrote + '"<>Not a lead")'));
  v.getRange('C4').setFormula(each('COUNTIFS(' + wrote + '"<>Not a lead",' + r('Number given') + ',"<>")'));
  v.getRange('D4').setFormula('=ARRAYFORMULA(IF(($A$4:$A$400="")+($B$4:$B$400=0),"",$C$4:$C$400/$B$4:$B$400))');
  v.getRange('E4').setFormula(each(
    'SUMPRODUCT(--REGEXMATCH(TO_TEXT(' + r('Call Date') + '),"(?i)(^|[^0-9])0?"&DAY(d)&"(st|nd|rd|th)? *"&TEXT(d,"mmm")))'
  ));
  v.getRange('F4').setFormula(each('COUNTIFS(' + wrote + '"<>Not a lead",' + r('Call Date') + ',"<>")'));
  v.getRange('G4').setFormula(each('COUNTIFS(' + wrote + '"Interested")'));
  v.getRange('H4').setFormula(each('COUNTIFS(' + wrote + '"Not interested")'));
  v.getRange('I4').setFormula(each('COUNTIFS(' + wrote + '"Booked")'));
  v.getRange('A4:A400').setNumberFormat('ddd, d mmm');
  v.getRange('A3:I400').setHorizontalAlignment('left');
  v.getRange('D4:D400').setNumberFormat('0%');
  for (var i = 1; i <= 9; i++) v.setColumnWidth(i, 105);
  v.setFrozenRows(3);
}
