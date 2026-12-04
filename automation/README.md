# Daily report automation

Every day the office PC creates a dated folder in Google Drive with one sub-folder per branch, waits for the master
Excel in each, generates the enabled reports and sends them on WhatsApp through the Meta WhatsApp
Business Cloud API.

Admins choose branches, reports, send time, numbers and the message template on the app's **Automation** page.

```
Synergy Daily Reports/
  2026-11-28/
    Adayar/        <- upload Adayar's master Excel here
      Reports/     <- generated files
    Anna Nagar/
    T Nagar/
    Mogappair/
    Vepery/
```

## One-time setup

### 1. Publish the Firestore rules
From the project folder: `npx firebase-tools deploy --only firestore:rules`
This publishes the whole `firestore.rules` file, so review it first.

### 2. Create the WhatsApp message template
Meta Business Suite > WhatsApp Manager > Message templates > Create.

| Field | Value |
|---|---|
| Category | Utility |
| Name | `daily_report` |
| Language | English (`en`) |
| Header | Document (upload any sample file when asked) |
| Body | `Hello, the {{1}} report dated {{2}} is attached. Please review it.` |
| Sample values | `{{1}}` = Synergy Score Board, `{{2}}` = 28/11/2026 |

Wait for **Approved**. If you use another name or language, enter the same on the Automation page.
Only send to people who have agreed to receive these messages. Meta charges for template messages.

### 3. Prepare the office PC
1. Install Node.js (LTS) and **Google Drive for desktop**; sign in to the account that holds the report folder.
2. Copy the project to the PC and run `npm install` in it.
3. Create the root folder in Drive (for example `Synergy Daily Reports`). Right-click it > Offline access > Available offline.
4. Firebase console > Project settings > Service accounts > **Generate new private key**.
   Save it as `automation/service-account.json`.
5. Copy `automation/config.example.json` to `automation/config.json`; set the Drive folder path, the WhatsApp
   Phone number ID (not the phone number) and the permanent access token.

`config.json` and `service-account.json` are secrets: the key gives full access to the app's database.
Keep them only on this PC. Both are excluded from Git.

### 4. Test, then schedule
1. On the Automation page, enable a report with **only your own number** (no branch numbers yet) and save.
2. `npm run automation -- --dry-run` creates today's folders. Put a master Excel in one branch folder, wait two
   minutes and run it again. It generates into `<today>/<branch>/Reports` and sends nothing. Check the file.
3. `npm run automation -- --now` sends it for real.
4. Add the other numbers, then run `powershell -ExecutionPolicy Bypass -File automation\install-task.ps1`.

A report already sent today is not sent again to the same number; numbers added later receive it from the next day
(or run `npm run automation -- --retry --now`, which sends only to numbers that have not received it).

## Sending several reports
- On the Automation page click **Add Reports**, tick several, and add them. Untick branches a report does not apply to,
  then **Save Settings**. A report can be switched off (kept) or removed.
- Every report template can be added: Pivot, Multi-table, Visual Mapping, Score Board, Fitness Scoreboard,
  Doctor Schedule, Daily Doctor Engagement, Doctor Engagement and Daily Patient Master.
- Doctor Engagement, Daily Doctor Engagement and Daily Patient Master cover all dates in the uploaded file.
- Doctor Schedule sends one file with a sheet per doctor, for the latest month in the file. Leave the doctor list
  blank for every doctor in the branch file.
- A report that comes out with no rows is not sent; the Automation page shows the error. Score Board and Fitness
  Scoreboard are the exception, so check their branch folder gets the right file.
- Daily Doctor Engagement with a separate leave file: fill in both the master and the **leave file name** filters.
  The report then waits until both files are in the branch folder.
- Reports built from the **same Excel**: upload that one file to the branch folder. No file name filter is needed.
- Reports built from **different Excel files**: upload all of them to the branch folder and give each report a
  **file name filter**, e.g. `appointments` and `fitness`. Name the daily files so they contain that text.
- Each report goes as a separate WhatsApp message: reports x branches x numbers.
- **Branch numbers** receive that branch's reports. **Report numbers** receive that report for all its branches.
  A number listed in both receives it once.

## One Score Board for all branches
- On the Automation page, open the Score Board report, tick **Combine the selected branches into one report**,
  enter **Numbers for the combined report** and click **Save Settings**.
- Each branch still uploads its own Excel into its folder. The branches appear one below the other, each with its own
  Total line, and the all-branch Cur/Actual/Target at the bottom. The file is saved in `<today>/Reports/`.
- Branch order follows the branch target list in the Score Board template.
- The report waits until **every** selected branch has uploaded. If a branch is closed that day, untick it.
- Branch WhatsApp numbers do not receive the combined report, because it shows every branch's figures.

## Daily use
- Upload each branch's master Excel into `<today>/<branch>/`. The folders appear after the first run of the day.
- Check the file goes into the right branch folder: the job sends whatever it finds there to that branch's numbers.
- If the file arrives after the send time, the report goes out on a later run (within about 15 minutes) until midnight.
- Each number receives each branch's report once a day. Replacing the file after sending does not resend.

## Things to know
- The PC must be on, online, with this Windows user signed in (locked is fine).
- "Sent" means WhatsApp accepted the message. Delivery and read receipts need a public webhook, which this setup
  does not have.
- A failed number is tried 3 times. After fixing the cause: `npm run automation -- --retry --now`.
- After updating the app's code, update the copy on this PC too, so both generate reports the same way.
- Logs: `automation/logs/`. Latest status: Automation page.
