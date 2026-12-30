<p align="center"><img src="extension/icons/icon128.png" width="96" alt="SnipHawk"></p>

# SnipHawk

**Type less. Say more.** SnipHawk is a fast, private text expander for **Google Chrome, Microsoft Edge and Firefox**, from Bytehawk Studio. Type a short abbreviation like `brb`, press **Shift+Space**, and it turns into the full text: an email reply, your address, a signature, today's date.

Your snippets stay on your computer, or in your own browser sync. Nothing is sent to Bytehawk or anyone else.

## Features

| | |
|---|---|
| **Snippets** | Abbreviations that expand into any text, organized in folders. Expand with **Shift+Space** (or Ctrl+Space, Alt+Space, Ctrl+Shift+Space or Tab). Case-insensitive by default. |
| **Formatted text** | Snippets can have fonts, sizes, colors, bold/italic/underline, highlights, links, pictures, lists, alignment and lines, which is great for email signatures. Paste from Outlook, Word or Gmail to keep the look, or edit the HTML directly. In Gmail, Outlook on the web and other rich editors it goes in exactly as designed; plain text boxes get the words. Copy from the popup keeps the formatting too. |
| **ServiceNow & work tools** | Works right in the page like your own typing, so it needs no API, app or permission from your company: ServiceNow classic forms, Service Operations Workspace and other workspaces (web components / shadow DOM), work notes and comments, and the email and knowledge editors (TinyMCE frames). |
| **Form fields** | `[[%field(Caller)]]` fills in a value from the record on screen by the name you see (Caller, Number, Short description…); `[[%field(Caller\|first)]]` takes the first word (first name), also `last`, `upper`, `lower`, `title`. `[[%field(Caller/Requested for|first)]]` tries each field in turn, so one snippet works on incidents, RITMs and SCTASKs. It also works in ServiceNow's email window (⋯ → Email): while you're on a ticket SnipHawk keeps a copy of its fields for this browser session, and the email window uses the ones for its ticket (matched by the ticket's id or the number in the subject), or the name in the To box if it doesn't know the ticket. `[[%field(To|first)]]` always uses the To box: `dan.smith@company.com` or `Dan Smith <dan.smith@…>` gives `Dan` (`|name` gives `Dan Smith`). It reads the form nearest to where you're typing, so several open Workspace tabs don't mix. |
| **Next field** | `[[%tab]]` jumps to the next text box and keeps typing there, to fill several fields with one snippet. |
| **Snippet picker** | **Ctrl+Shift+Space** opens a searchable list of your snippets right at the cursor, for when you can't remember an abbreviation. |
| **Fill-in forms** | A snippet can ask questions before it goes in: text boxes, paragraphs, dropdowns (`[[%choice(Priority\|Low\|Medium\|High)]]`), checkboxes, and optional sections that only appear when a box is ticked or an answer matches (`[[%if(Priority=High)]]…[[%endif]]`). Live preview; Ctrl+Enter inserts. |
| **Smart suggestions** | Notices sentences you type again and again and offers to make them snippets (with a count on the toolbar icon), and reminds you of an abbreviation when you type out a snippet's text by hand. Counted in your browser only. |
| **Insights** | Time and keystrokes saved, a 30-day chart, most-used snippets, snippets you haven't used lately, and typos fixed. |
| **Snippet packs** | Share a folder as a pack file. Teammates add it in one click; sharing an updated pack updates their copies but keeps snippets they changed themselves. No server or account. |
| **Typing helpers** | Backspace right after an expansion brings your abbreviation back; matching snippets appear under the cursor as you type an abbreviation (Tab takes one); a typo fixer with 180+ common typos plus your own. |
| **My info** | Your name, title, phone and more, kept once in Settings and used anywhere with `[[%me(phone)]]`, so shared packs fill in each person's details. |
| **Site versions** | The same abbreviation can give different text on certain sites, like a formal signature in ServiceNow and a casual one in Gmail. |
| **Seasonal snippets** | Snippets that only work between two dates, optionally every year (holiday out-of-office notes). |
| **Mix it up** | `[[%pick]]A[[%or]]B[[%endpick]]` picks one wording at random so replies don't all read the same; `[[%greeting]]` says Good morning/afternoon/evening. |
| **Snippet history** | Each snippet keeps its earlier versions; bring one back from **History** in the editor. |
| **Placeholders** | Write `%name%` in a snippet. After it expands the placeholder is selected; type over it, then press **Tab** for the next one. |
| **Cursor position** | `[[%c]]` sets where the cursor lands after expanding. |
| **Clipboard** | `[[%p]]` puts in whatever you last copied. |
| **Dates and times** | Pick them in a **Date & time** picker: choose the day in plain words (now, tomorrow, in 3 days, 2 weeks ago, next Friday…) and the look from live examples ("Monday, November 30, 2026", "11/30/2026", "10:40 AM"…) or build your own. Click a date in a snippet to edit it. Written by hand it's `[[%d(dddd, MMMM Do, YYYY)]]` or `[[%d(MMM D\|next friday)]]`. Also `[[%date]]`, `[[%time]]`, `[[%day]]`, `[[%month]]`, `[[%year]]`. |
| **Embedded snippets** | `[[=brb]]` or `[[%s(brb)]]` puts one snippet inside another. |
| **Page info** | `[[%url]]`, `[[%title]]`, `[[%domain]]`, and URL parts with `[[%u(host)]]`, `[[%u(path)]]`, `[[%u(q)]]`, `[[%u(param:id)]]` and more. `[[%version]]` gives your browser version. |
| **Math anywhere** | Type `[[15% of 600]]` then `=`, or `[[ 15% of 600 =]]`, and it becomes `90`. Supports `+ - * / ^ ( ) %` and `of`. |
| **Auto-close pairs** | `( [ { " '` close themselves, selected text gets wrapped, Backspace removes an empty pair. Add your own pairs (like `<` `>`). Skipped in code editors and after letters, so `don't` still works. |
| **Tab key** | Optionally make Tab insert spaces in text boxes. |
| **Right-click menu** | Insert any snippet into a text box, save selected text as a new snippet, or turn SnipHawk off on a site. |
| **Address bar** | Type `sh`, a space, then text with abbreviations, and press Enter to expand and search. |
| **Toolbar popup** | Search snippets, insert or copy them, and switch SnipHawk on or off for the current site. |
| **Blocked sites** | Turn SnipHawk off on chosen sites (`example.com`, `*.example.com` or `example.com/some/page`). |
| **Storage** | On this computer, or synced with your Chrome, Edge or Firefox sign-in. Switch any time. |
| **Saving** | Changes save by themselves; the **Save** button (or Ctrl+S) saves right away and shows when it last saved. |
| **Starter snippets** | Help → starter packs for ServiceNow, IT onboarding, email and Teams/Outlook. The ServiceNow one adds a folder of ready-made replies (acknowledge, resolve, follow up, call and voicemail notes, password reset, closing in 3 days). |
| **Backup & restore** | Back up to a `.json` file, restore (add to yours or replace), print your snippets, and go back to any of your last 20 versions. Imports **ProKeys** backups too, formatting included. |
| **Themes** | System, Light and Dark, in Bytehawk's Hawkline sidebar design. |

### New in 1.4

| Feature | What it does |
|---|---|
| **Fill whole forms** | `%set(Field|value)`, `%click(Button)` and `%wait(1)` fill named fields and press buttons in one go. Right-click → *Save this form as a snippet* (or the popup button) turns a filled-in form into one. |
| **Dates, smarter** | Business days that skip weekends and your holidays (US holidays in one click), time zones (`@PT`), dates counted from a date you pick in a fill-in form, and sections that only show on certain days (`[[%if(friday)]]`). |
| **Handy macros** | Tracking links (UPS, USPS, FedEx, DHL), passwords and IDs, counters (`INC-0042`), unit conversions, older clipboard items (`%p2`), and ServiceNow ticket numbers turned into links. |
| **Text tools** | Alt+Shift+T or right-click: UPPER, lower, Title Case, trim, sort lines, and more on selected text. |
| **Typing helpers** | Optional expand-as-you-type for chosen snippets, per-snippet keyboard shortcuts, `:emoji:` and symbols like `->` → `→`, a character limit warning, Markdown to formatting, and a warning before you send with `[blanks]` left over. |
| **Quick pause** | Alt+Shift+P, or the popup button, pauses SnipHawk for an hour. |
| **Organize** | Folders inside folders, favorites, recents, tags, notes, colors, locked snippets, and private snippets hidden behind a PIN. Folders can come first on chosen sites. |
| **Picker command bar** | In the picker, `:` finds emoji, `#` finds older clipboard items, and `>` runs commands. |
| **Bring snippets in** | Import from Excel (.xlsx) or CSV, subscribe to a pack by link so it updates by itself, and new starter packs for IT onboarding, email and Teams/Outlook. |
| **Stay safe** | Automatic weekly backups to your Downloads folder, a duplicate checker, name ideas, and a warning for names that are common words. |
| **Practice** | Practice mode and a snippet of the day help you remember your abbreviations. |

*My info* starts empty: SnipHawk never fills in example names or companies.

### New in 1.5: more ServiceNow

| Feature | What it does |
|---|---|
| **Cheat sheet** | A new page listing every code, with examples. Search it, click a code to copy it, or print it / save it as a PDF. |
| **Last reply** | `[[%lastcomment]]` puts in the customer's latest reply from the ticket's activity (`|quote` quotes it; also `(any)` and `(work notes)`). |
| **Catalog item answers** | `[[%field(…)]]` reads RITM and SCTASK questions by their label, like Start date, Manager or Location. |
| **Dates from the ticket** | `[[%d(MMM D|from field Start date -3 business days)]]` counts from a date field on the page. |
| **Sections by ticket** | `[[%if(field:Priority=1)]]…[[%endif]]` (`~` for contains) and `[[%if(ticket=RITM)]]`. |
| **Portal and article links** | `[[%portallink]]` links to this ticket in the service portal; `[[%kb(KB0012345)]]` links to an article (`|portal` for the portal). |
| **Resolve in one go** | `[[%set(…)]]` accepts several names (`Resolution code/Close code`) and picks dropdown choices; the ServiceNow starter has a full resolve snippet and a work note + comment one. |
| **Email subject** | ⋯ → Email fills an empty subject from the ticket (`INC0012345 – Printer jam`). Change or turn it off in Settings → ServiceNow. |
| **Ticket summary** | Alt+Shift+K (or right-click, or the SnipHawk bar) copies `INC0012345 · Printer jam · Dan Smith` for Teams. |
| **Snippets by ticket type** | Tag snippets incident, ritm, sctask, change… and they show first in the picker and the SnipHawk bar on those tickets. |
| **SnipHawk bar** | A small button in the corner of tickets and email windows: snippets for that ticket type and favorites, one click each. |
| **Reminders** | `[[%remind(3 business days|Call Dan back)]]` gives you a notification later that opens the ticket. Upcoming reminders show in the toolbar popup. |
| **Call timer** | `[[%timerstart]]`, then `[[%timerstop]]` puts in how long the call was ("6 minutes"). |
| **ServiceNow onboarding pack** | New-hire snippets that read start date, manager, location and shipping from the RITM. |
| **Time saved in ServiceNow** | Insights shows time saved by ticket type. |

### New in 1.10.1: change the ticket's state

SnipHawk bar → Ticket tools → **Change state**. Incidents: Open, In Progress, Awaiting Customer, On Hold, Resolved, Cancelled. RITMs and SCTASKs: Pending, Open, Work in Progress, Closed Complete, Closed Incomplete, Closed Skipped. The current state is marked. If the form has no "Awaiting Customer" state, SnipHawk sets On Hold with an "Awaiting Caller/Customer" reason. Also in the picker as `>set state`. Save or update the ticket afterwards to keep it.

### New in 1.10: Claude

Works with Claude in your browser (claude.ai), on the page itself: no API key or account connection.

| Feature | What it does |
|---|---|
| **Save to SnipHawk** | A button under each of Claude's answers makes it a snippet, keeping bold, lists and code. |
| **Save part of an answer** | Highlight some of an answer and click *Save as snippet*. |
| **Save as a template** | SnipHawk spots what changes from ticket to ticket (the person's name, ticket numbers, dates, emails, phone numbers, your own name) and swaps the ones you tick for fill-ins like `[[%field(Caller/Requested for\|first)]]`. It's also in the editor under More → *Make it a template*, for any snippet. |
| **Ask Claude…** | In the picker (`>`), the right-click menu, or the ServiceNow bar's Ticket tools. Write your question, optionally with the ticket's details, and claude.ai opens with it typed in. You check it and press send. |

### Never press ServiceNow buttons (1.10.2)

Settings → ServiceNow → **Never press ServiceNow buttons**: SnipHawk only fills in fields on ServiceNow pages. The Save, Update, Resolve and Post commands are hidden, and `[[%click(…)]]` steps are skipped, so nothing changes on a ticket until you click a button yourself. SnipHawk never sends anything to ServiceNow in the background either way.

### New in 1.9: more with TaskHawk

Needs TaskHawk 1.7 (and TaskHawk for ServiceNow 1.7 for the follow-up and strike parts), linked in Settings → TaskHawk.

| Feature | What it does |
|---|---|
| **Follow up on quiet tickets** | When a ticket hasn't changed in ServiceNow for a few business days, the SnipHawk bar says so ("Quiet 5 business days") and puts snippets tagged `followup` first. TaskHawk lists these tickets under Follow up. |
| **Three-strike follow-ups** | When a ticket is On Hold or Awaiting the caller, the bar shows "Strike 2 of 3 · due today" with a **Done** button, and puts snippets tagged `strike1`, `strike2` or `strike3` first. The ServiceNow starter snippets now include `snstrike1`–`snstrike3`, which post the customer comment and tick off the strike with `[[%strikedone]]`. `[[%strike]]` says which try it is. |
| **Ticket timer** | ▶ Start timer on the bar runs TaskHawk's timer on the ticket's task. `[[%timespent]]` puts the time in ("Time worked: 45 minutes"). TaskHawk's ⋯ menu exports the week as a timesheet. |
| **Notes go to TaskHawk** | Your private note on a ticket is also saved on its TaskHawk task, so it follows you to your other PCs. |
| **Weekly report** | `[[%weekreport]]`: tickets closed by type, what's still open with its state, and time worked, from TaskHawk. The `snweek` starter snippet is just that. |
| **Confirm-delivery tasks** | A tracking number from `[[%track(…)]]` in a ticket adds "Confirm delivery" to TaskHawk, due 3 business days later (change it in Settings → TaskHawk), with the tracking link. |
| **Tasks from Outlook and Teams** | On Outlook or Teams on the web, right-click → *SnipHawk: make a TaskHawk task from this*. Pick a due date; the task links back to the email or chat. Select text first to use it as the task. |
| **Checklist templates** | `[[%checklist(Name)]]` and the bar's checklist button use a TaskHawk template of that name if you have one (TaskHawk › ⋯ › Save as a template), with dates counted from the request's Start date. |
| **Save resolution notes** | Resolve or close a ticket with resolution notes you typed yourself and SnipHawk offers to save them as a snippet, tagged with the ticket type and `resolution`. |

### New in 1.8

**ServiceNow**

| Feature | What it does |
|---|---|
| **Fill from clipboard** | SnipHawk bar → Ticket tools → *Fill this ticket from what I copied*. It reads "Name: value" lines (from Copy fields…, an email or a Teams message) and fills the empty fields. It understands names like Name → Caller/Requested for, Issue → Short description, Phone, Location. Fields that already have something are kept. |
| **Clone into a new incident** | Opens a new incident with this ticket's caller, description, category and so on, plus a work note "Cloned from INC…". |
| **Assign to me** | Fills Assigned to with your name from My info. |
| **Knowledge article draft** | Copies a problem / cause / fix draft from the ticket, ready to paste into a new article. |
| **Private notes** | A note on a ticket that only you see, on this computer. It shows at the top of the bar whenever you open the ticket. |
| **Same caller** | The bar lists other tickets you've opened from the same caller or requested-for person. |
| **Recent tickets** | The toolbar button's *Tickets* tab: tickets you opened, with ✎ on the ones you worked on today. *Copy today's tickets* makes a handoff list. |
| **SLA countdown** | The bar's dot turns orange an hour before the SLA is due and red 15 minutes before or once breached. Open the bar to see the time left. |
| **Wrong-box guard** | Warns when something in **Additional comments (Customer visible)** looks internal ("work note", "internal", a password). |
| **Spelling and tone check** | On customer comments and emails: typos (with *Fix typos*), ALL CAPS, !!!, harsh words, a missing greeting or sign-off. |
| **Resolve checklist** | Setting State to Resolved or Closed lists what's still missing: resolution code, notes, required fields, a customer comment. |
| **Copy rows from lists** | Tick rows in a ServiceNow list, then click *SnipHawk: copy N rows as a table* to paste into an email, Teams or Excel. On a ticket it's under Ticket tools → *Copy ticked rows as a table* (for related lists), and checkbox fields on the form don't count as rows. |
| **Time worked** | `[[%timerstop]]` also fills the ticket's Time worked. |
| **Button commands** | In the picker (`>`): Save, Update, Resolve, Post, go to Work notes or Additional comments. Each can get its own keyboard shortcut. |

**Everywhere**

| Feature | What it does |
|---|---|
| **Side panel** | Open it from the toolbar button's panel icon or by right-clicking. It stays open, follows your tab, and lets you click or drag snippets into the page. |
| **Pinned clips** | Pin text you paste a lot (right-click → *pin this*, or *Pin what I copied*). Pinned clips are in the picker under `#` and in the toolbar button until you unpin them. |
| **Scratchpad** | A notes box in the toolbar button that keeps what you type, with *Insert into the page*. |
| **Draft rescue** | Anything long you type in a box is kept on this computer for 24 hours. If a page times out or closes, get it back with the picker (`!`) or right-click → *get back text I typed*. |
| **Suggested snippet** | Click into an empty reply box and SnipHawk suggests snippets that fit the email or page you're answering (worked out on your PC). |
| **Remembered answers** | Fill-in forms start with what you typed last time. |
| **Recent expansions** | Your last 20 expansions, in Tools and the toolbar button. Click one to put it in again. |
| **Paste as plain text** | Right-click, the picker, or a shortcut: pastes what you copied without its formatting. |
| **Screen-share mode** | The eye button in the toolbar button hides snippet text, clipboard items and My info while you present. |
| **QR codes** | `[[%qr(link)]]`, `[[%qr(wifi:Network:password)]]` or `[[%qr(me)]]` puts a QR code picture in formatted boxes. |
| **Clock-time sections** | `[[%if(time=after 5pm)]]…[[%endif]]`, plus `before 9am` and `9am-5pm`. |
| **Tools page** | Find and replace across every snippet (with a preview, and undo from Earlier versions), *Fill from a list* (one filled-in copy per row of an Excel or CSV file), go links (`sh go pto` in the address bar), and recent expansions. |
| **Snippet tune-up** | Under the editor: word count, reading time, how easy it is to read, old years ("Mentions 2025: still right?"), ALL CAPS, and a link check. |

### New in 1.7: copy the fields you pick

On an incident, RITM or SCTASK (or in its ⋯ → Email window), click the **SnipHawk** button, then **Copy fields…**. You get a list of every field on the ticket: Number, Requested item, Requested for, Short description, Description, Caller, Priority, Assignment group, catalog variables, and anything else on the form. You also get **Link to the ticket** and **Latest activity**.

- Tick the fields you want this time, or use **All** / **None**. Use the box at the top to find a field.
- Choose how they're copied:
  - **Label: value**: each field on its own line, like `Requested for: Jane Doe`
  - **Values only**
  - **One line**: the values joined with ` · `
- Click **Copy** (or press Enter). SnipHawk remembers what you ticked separately for incidents, RITMs and SCTASKs.

You can also open it by right-clicking and choosing *SnipHawk: copy ticket fields…*, or from the picker. To give it a keyboard shortcut, set one in your browser's extension shortcuts (`chrome://extensions/shortcuts`).

### New in 1.6: TaskHawk

Link SnipHawk with [TaskHawk](https://github.com/adamglassner/taskflare) (1.5 or newer) in **Settings → TaskHawk**. TaskHawk asks you to allow it, and to let SnipHawk see your tasks. Everything stays on your PC.

| Feature | What it does |
|---|---|
| **Ticket to task** | Alt+Shift+N, right-click, or the SnipHawk bar adds the ticket on screen to TaskHawk (it checks first that it isn't there already). |
| **Tasks from snippets** | `[[%task(Call Dan back|tomorrow 9am)]]` adds a task while the snippet goes in, tied to the ticket. Codes work inside: `[[%task(Follow up with [[%field(Caller|first)]]|2 business days)]]`. |
| **Reminders become tasks** | `[[%remind(…)]]` also adds a TaskHawk task, due then, with a reminder. |
| **Onboarding checklists** | On a new-hire RITM or SCTASK, one click (or `[[%checklist(Onboarding)]]`) makes your checklist as tasks, due dates counted back from the Start date. Edit the steps in Settings → TaskHawk. |
| **Calls logged** | `[[%timerstop]]` adds a done task like "Called Dan Smith (6 minutes) · INC0012345". |
| **Ticket progress** | `[[%tasks]]` puts in the ticket's tasks (✓ done, ☐ open), `[[%tasks(done)]]` just the finished ones. |
| **End-of-day summary** | `[[%donetoday]]` lists what you ticked off in TaskHawk today. |
| **Due today in the picker** | The snippet picker lists TaskHawk tasks due today; pick one to open its ticket. |
| **Close the loop** | A snippet that sets State to Resolved or Closed ticks off the ticket's TaskHawk tasks (also `[[%taskdone]]`). |
| **Ticket status and SLA due dates** | With TaskHawk for ServiceNow 1.5, tasks show the ticket's state ("INC0012345 · In Progress") and take their due date from the SLA. |
| **Snippets in TaskHawk** | SnipHawk Desktop expands your snippets in TaskHawk's own task names and notes. |

### SnipHawk Desktop

[SnipHawk Desktop](https://github.com/adamglassner/SnipHawkDesktop) puts these same snippets into every Windows app (Outlook, Teams, Word, Notepad…). In SnipHawk's **Settings**, turn on **Keep SnipHawk Desktop up to date**: SnipHawk then saves a copy to `Downloads/SnipHawk backups/SnipHawk-desktop.json` whenever you change a snippet, and SnipHawk Desktop picks it up within a few seconds.

SnipHawk works in normal text boxes, text areas and rich editors (Gmail, Outlook on the web, most chat and comment boxes). Password, email and number boxes don't allow it, and editors that draw their own text (like Google Docs pages) ignore it.

## Install

### With the Bytehawk Studio Launcher (Chrome and Edge)

Open **Browser Extensions** in the launcher, click **Download** on SnipHawk, then **Add to browser** and follow the steps. The launcher keeps it up to date.

### By hand

Download the latest files from [Releases](https://github.com/adamglassner/SnipHawk/releases):

* **Chrome / Edge:** unzip `SnipHawk-<version>.zip` into a folder that you keep. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**, click **Load unpacked** and choose the folder.
* **Firefox:** open `SnipHawk-<version>.xpi` in Firefox and click **Add**. (The `.xpi` is the Mozilla-signed build. Releases made before signing was set up only have `SnipHawk-<version>-firefox.zip`, which can be tried through `about:debugging` → *This Firefox* → **Load Temporary Add-on**, until Firefox restarts.) In Firefox, allow SnipHawk to run on all sites if it asks.

## Building

```
node scripts/build.js      # makes dist/SnipHawk-<version>.zip and dist/SnipHawk-<version>-firefox.zip
node tests/core.test.js    # tests for the expansion engine, math and dates
```

The source is in `extension/` (the Chrome/Edge manifest). The build writes the Firefox manifest from it: background scripts instead of a service worker, `options_ui`, and the add-on id `sniphawk@bytehawk.studio`.

## Releasing

1. Change `"version"` in `extension/manifest.json` (for example to `1.0.1`).
2. Push to `main`. (Pushing the tag `v1.0.1` works too.)

When `main` has a version that hasn't been released yet, GitHub Actions builds both packages and publishes release `v1.0.1` with `SnipHawk-1.0.1.zip` (Chrome/Edge, which the Bytehawk Studio Launcher installs) and `SnipHawk-1.0.1-firefox.zip`.

**Signed Firefox builds:** Firefox only installs add-ons that Mozilla has signed. Create API keys at [addons.mozilla.org → Developer Hub → Manage API Keys](https://addons.mozilla.org/developers/addon/api/key/) and add them to this repo as the secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`. From then on each release also gets `SnipHawk-<version>.xpi`, signed for self-distribution (it isn't listed on the add-ons site).

## Privacy

SnipHawk has no servers, no analytics and no tracking. It reads the text box you're typing in only to find abbreviations, and it reads the clipboard only when a snippet uses `[[%p]]`.

---

© Bytehawk Studio
