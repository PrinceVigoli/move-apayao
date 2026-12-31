# An SOS that nobody misses: what changed, how it was checked, known limits

Plan: `docs/superpowers/plans/2026-12-28-sos-nobody-misses.md`

When a driver presses SOS, every admin who must know gets an email at once, every office computer rings, and the SOS page says in plain words where the driver is, who is on board and whom to call. The small repairs of the admin page come with it.

## What is new

**Email.** Every active provincial admin, superadmin and municipal admin of the driver's town gets one email. It says that an SOS came in and when, not who or where, because it goes through another company. The driver's phone never waits for it. An address that fails gets one more try after 30 seconds. After a restart the server tells the office of an SOS of the last 12 hours that nobody was told about; when the database comes up later, it waits for it. Each day the last 100 emails of the mail account are kept for an SOS (half of them when the account sends fewer than 200); a few of these can go to links for a new password of office accounts. "SOS alerts" has a button that sends a test to your own address.

**Alarm.** The first click or key on a page starts the sound: before it, no browser allows one. Until 31 December 2026 a line on top of every page said whether this computer can ring; the owner did not want it, so nothing on the pages says it any more. The card "The alarm for an SOS" on the SOS page and the page Help say what to do, and the red bar of an SOS asks for a click while the sound is not on. The card has the button "Test the alarm"; its answer goes away after 15 seconds. "Mute sound" is only for the SOS that wait at that moment, on all tabs of this computer: the next one rings, and so does the same one when it is open again. Before, it lasted for good, and only that line said so. The strip "The SOS list is from ..." comes and goes between two clicks, so that nothing moves under one. The tone is longer and louder and comes every 20 seconds until somebody takes the SOS, also in a hidden tab, after a wrong clock was set right, and when another page breaks or its file can't be loaded. An SOS that the driver ended leaves a line that says so for a while. After the computer wakes up it rings for a waiting SOS within about 13 seconds; when the Wi-Fi comes back later, about 20 seconds after that.

**SOS page.** The place in words, from our own list of places ("About 1.8 km southwest of Tumog, Luna"), the vehicle, the ride, and four steps: take it, call the driver, call for help, close it. After "I take it" on another page a window keeps the driver's number until somebody closes it, and says when another SOS is waiting. Closing asks how it ended, and what was typed stays while somebody looks at another SOS.

**Phone numbers.** The page "Office phone" is now "Phone numbers" and holds the police, the rescue team and the hospital of each town.

**Town admins.** They no longer see where a passenger got off in "Earnings" and in two files (since the owner's answer of 30 December 2026 also not where a passenger got in, in "Earnings"; the files show the pickup only as a terminal or as a point rounded to about 1 km, and the comments of passengers stay readable for the town), and their file "Incidents, feedback and tracker alerts" holds only SOS of their own drivers.

**Accounts.** A superadmin can switch an office account off and on; an SOS that this person had taken is open again and rings. The sign-in page has "Forgot your password?". A new password of an office account needs 12 characters, ends all sessions of the account, and gives at most three links an hour. A phone number with fewer than 7 digits no longer signs in, so nobody can block an account with a number like "1". Signing in is limited to 10 tries a minute for one name from one address, and to 60 for one address.

**Repairs.**
- The fleet map had no height on a phone. It has one now, stands above the list on screens up to 1024 px, and says when the positions are not updating.
- "Resolved" asks first, and a closed report can be opened again. "All clear" stands on the first page only when no SOS is open or being handled.
- When the server does not answer, a page says so instead of showing a 0 or an empty list, and fares can't be saved from old numbers. What was there before stays, with its names and phone numbers and a line that says from when it is; stops that somebody is changing stay too. A question without an answer ends after 30 seconds, a change after 60, and a change that an open window waits for after 20, because the window covers the red SOS bar. A change that may be saved all the same says so right where the button is, what was typed stays, and the list is read again.
- The audit logs load older lines down to the first one and say in words what was changed.
- Plain words and one kind of date on all pages. "Shift checks" has left the menu, and "Driver wellness" too while it is off.
- Signing in, new passwords and "Sign out" work without internet troubles turning into wrong sentences; the page for a new password no longer says "that did not work" when it may be saved. When somebody signs in in one tab, the other tabs of that browser follow.
- On "Account deletion" a problem with one request stands only at that request, or above the list with its reference when it is not on the screen, never near the button that deletes the data of another person.
- Soft colours are readable in browsers before Chrome 111 (Windows 7 and 8.1 stop at Chrome 109).

**Staying signed in.** Only a 401 or 403 of the server ends a session; an office whose line breaks stays signed in and the page keeps ringing. The tabs of a browser renew the sign-in one after the other. An office account may ask again with its last token for 10 minutes instead of one: a line that breaks takes minutes. The new token must still be unused then, and a copied token still ends the whole session at the next renewal of the real page. A device whose session was ended by a new password has to sign in again; it no longer throws the other devices out.

**The server.** It starts and keeps running when Redis is away: the limits are then counted in its memory. When Redis is back the live maps and chats listen to it again, also when it goes away once more in the same moment. A call that fails and that nobody waited for, such as a push message, no longer ends it. A change in the database needs one connection instead of two, so ten at the same time no longer wait for each other.

**Privacy Notice.** The part about the SOS says how admins are told (admin page and email), what the email holds, who sees what of the ride, that the office may tell the police, a rescue team or a hospital, and that the closing note is kept. Its date is 29 December 2026; the Terms keep theirs. So `set-staff-role` now also deletes the phones of an account that becomes staff.

## Who sees what

| | Provincial admins | Municipal admins | The driver |
|---|---|---|---|
| Number of people on board | yes | yes | no |
| Name of the passenger who ordered | yes | no | no |
| Closing note of the office | yes | on the SOS of their own drivers | no |
| Emergency numbers | all, may change all | all, may change their own town | no |

## Database

`0036_sos_upgrade` adds the table `emergency_phones` and two empty columns with their checks to `incident_reports`. An older version of the server runs with it.

## Putting it online

The API, the admin page and the website are built again. One new setting that may be left out: `SMTP_DAILY_LIMIT`, how many emails the mail account may send in a day (300). The link in the email uses `DASHBOARD_DOMAIN`, which the compose file has already. The web server of the three sites now answers 404 for a file that is missing below `/assets/` and lets no browser keep an old start page. HOSTING_GUIDE.md says what each office does after the update, and how to go back.

## New packages

None.

## Checked

- Server: 1,792 tests. 1,276 need no database and pass, also with a clock in January. The other 516 pass with a real Postgres and Redis, on a database that was brought to the state of the live version first (36 steps) and then got the new step.
- Admin page: 872 pass; also with a clock in January and without `navigator.locks` (Node 22, old browsers). Website 82, legal texts 37, passenger app 1,265, driver apps 1,586 pass. Types and builds of all packages.
- The three server trials of the GitHub check (e-jeep, passenger profile, account deletion) with a real database: they pass, and the server wrote no error.
- The whole system on one computer (built server, database, Redis, built admin page, a stand-in for the mail server): 51 checks, all good. One SOS from the driver's phone to the emails (there after half a second), the office page, a restart of the server and the closing; an address that is refused gets one more try after 30 seconds; an admin who has taken an SOS is switched off; a new password through the email.
- The server starts while the database and Redis are away. One second after the database is there, the office has its email about the SOS that waits, and none about a closed one or one of the day before.
- Going back: the SOS tests of the older server, whose SOS code is the one of the version before this update, pass on the database with the new step.
- The web server settings with the real Caddy 2.10: valid. The pages are asked for anew each time, their parts are kept, and a part that is not there answers 404.
- In a browser with invented data: the line about the sound, the red bar, taking and closing an SOS, two SOS at once, the SOS page on a computer, at the width of a phone and with the keyboard alone, phone numbers, accounts, fares, reports, audit logs, the fleet map (with a stand-in for Google's map), and what a page says when the line goes away or an answer gets lost.
- The server alone, without a database and without Redis, starts and keeps running. A played line to Redis that breaks and comes back: maps and chats hear again.
- Not checked: a real email, a real phone, the real Google map, the sound of the office computers.

## Known limits

- Nobody is called. An email can be late or land in Spam, and a computer rings only while the page is open and the computer is awake. Chrome can put a background tab to rest; HOSTING_GUIDE.md says how to prevent it.
- When the same driver sends more than three SOS in ten minutes, the fourth brings no new email and no push. The office computers ring all the same.
- An open window of a page, such as "Change class", covers the red SOS bar until it is closed. The alarm sounds all the same.
- An SOS that is taken stops the alarm for every office, also when a town office took it.
- An SOS that was made silent on a computer stays silent there when it is taken and open again while that computer sleeps or the page is closed. The red bar stands there all the same, with "Turn the sound on".
- The number of emails sent today is counted in memory, so a restart begins at 0 again. When the ordinary emails of a day are used up, a password link is made but not sent.
- Without signal a phone sends the SOS later, and the page shows only when it arrived. The page says so.
- While an SOS is taken but not closed, the driver's phone opens the old one instead of sending a new one.
- When the answer to "Save changes" was lost and the server is still away, "Discard changes" shows the last stops that this page knows and calls them the saved ones. The page reads them again when the server is back.
- After a server that hung is back, a page opened meanwhile can need up to 55 seconds to load by itself.
- On four pages where something can be typed and not saved yet (Places, Phone numbers, the e-jeep stops, the e-trike stops) the browser itself asks before somebody leaves. While its question is open the browser stops the whole page, and the alarm too.
- On the fleet map the small window of a driver closes and opens again whenever a new position comes, every 15 seconds.
- The driver apps show the new part of the Privacy Notice only with their next version.
