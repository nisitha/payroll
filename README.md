# Suneth Payroll

Run `node server.mjs` from this project with Node.js 24. Open [Suneth Payroll](http://127.0.0.1:4183/) in Chrome and keep the server running while working. Dependencies are built into Node and the browser.

## Run a month

1. Choose **Import attendance** and select the device CSV. The preview lists detected months in calendar order with punch coverage, exclusions and the status of each month. Import all detected months or select one. The bulk basic salary field starts at LKR 35,000. Edit it to set the basic for matched job IDs across their draft months and future defaults, or clear it to leave salaries as entered.
2. Open **Employee setup** and save each employee’s basic monthly salary, recurring allowances and any custom shift, break and workdays. Enter the portion of monthly allowances that qualifies for EPF, or enter zero if none qualifies.
3. Open **Pay rules** to set and confirm the month’s policy. You can also carry changes forward as defaults. Automatic IN/OUT detection is on for new drafts and untouched drafts using the previous defaults. You can turn it off or adjust the shift limits before approval.
4. Review import and identity exceptions. Open each employee from **Payroll run** to verify unusual days, apply an interval or record an exclusion reason. For a shift crossing months, review each calendar-month portion separately. If the employee appears in the selected month, **Add reviewed date** can supply a date without punches. Review which shifts and breaks belong to each portion.
5. Approve the month once all flagged records and employee reviews are resolved, salary setups are complete, and the policy is confirmed. **Payroll history** opens saved drafts and approved snapshots. Each employee’s payroll has CSV and **Print / Save PDF** options. Choose **Save as PDF** in Chrome’s print dialog. When importing the payroll CSV into a spreadsheet, set the employee job ID column to **Text** to preserve leading zeroes.

**Explore demo workspace** opens an independent workspace with synthetic employee records, rates and attendance. The local workspace starts empty.

## Attendance and formulas

The expected header is `sName,sJobNo,sCard,Date,Time,IN/OUT,ReadID,EventMainCode,EventSubCode,AttendanceStatus,SerialNo`. The importer accepts UTF-8, an optional BOM, quoted fields, CRLF and one exported leading apostrophe. Identity is the job ID. Explicit `IN` and `OUT` take precedence. With automatic detection enabled, the first and last usable punches inside the daytime shift window can supply blank or `NULL` directions. The default start tolerance allows a punch up to 90 minutes early or late. A compatible leading repeat within two minutes of the first punch is displayed and ignored. The repeat window can be set from 0 to 10 minutes. Shared cards and event codes carry no identity or direction information. Conflicting directions, ambiguous extra punches, outliers, missing endpoints and overnight shifts require review.

Worked minutes are the whole elapsed minutes minus the break. Under standard schedule treatment, regular time is the actual overlap with the shift, capped by the configured standard day. OT uses only time worked after scheduled end. The break comes out of the shift overlap first, then any post-shift time if needed. Early time can appear in worked minutes without earning regular pay or OT. Rest days and holidays can use standard schedule treatment, OT for all worked minutes, or double OT for all worked minutes. A holiday takes precedence if it is also a rest day. Overlapping intervals produce an exception. Overtime uses the configured salary basis divided by the payroll divisor days times standard minutes, then multiplied by the applicable minutes and multiplier. Each OT class and each contribution is rounded independently to the nearest cent.

Monthly basic salary and allowances are fixed. No-punch dates do not produce leave deductions. Gross is basic plus allowances and overtime. Net before tax subtracts employee EPF. Employer EPF and ETF are shown separately. EPF excludes overtime and can use basic plus the entered eligible allowance portion or basic alone. ETF keeps its own selectable base. The starting rates are 8% employee EPF, 12% employer EPF and 3% employer ETF. Confirm the applicable earning bases, rates and workplace rules before approving actual payroll. [CBSL EPF employer FAQ](https://epf.lk/?page_id=811) · [ETF Board guidance](https://etfb.lk/employers-faq/?doing_wp_cron=1654902162.3965060710906982421875)

A saved draft using the former gross EPF basis needs a new policy confirmation. If the new basis includes eligible allowances, enter the qualifying portion for employees whose allowances predate the EPF field. Approved snapshots retain their stored calculations and show a warning if they used the former gross EPF basis.

## Local storage

The server listens on `127.0.0.1:4183` and serves static app files. Chrome parses the CSV and stores the selected month, roster, pay rules, draft decisions and approvals in IndexedDB. Use the same browser profile and exact loopback address after a restart. Keep that profile’s site data. Clearing it removes the workspace. The app makes no external requests and uploads no data to the loopback server.

Re-importing preserves unchanged attendance and skips locked or conflicting months, with counts in the preview and result. To replace conflicting device attendance, select the single month and confirm replacement. Manual punches and saved attendance decisions are kept. Dates with changed evidence and the month’s pay rules require fresh confirmation. A bulk salary update changes only basic salary for matched IDs with punches in each draft. Approval locks the month and captures the result, applied employee setup and decision details. CSV and PDFs you save are local files containing payroll information.

## Business tools

- **Workspace settings** has versioned backup export, add-only restore preview and optional payslip branding. New approvals save the branding with the record.
- **Record punch** and the employee calendar support manual entries and corrections. Device import keeps prior attendance decisions and flags changed evidence for review. The calendar and employee payroll also support leave and month-specific adjustments.
- **Payroll history → Payroll reports** opens the register and overtime reports. **Bulk payslips** lets you select employees and export separate printable documents in a ZIP or print an owner batch.
- The same local server provides the optional shared test workspace and separate Pixel Craft dashboard. See **SHARED_TEST.md** for setup and access roles, and **BUSINESS_CHECKLIST.md** for verification and release gates.

## Tests

Run `node --test test/*.test.mjs`. Tests use synthetic attendance, statements and company accounts.
