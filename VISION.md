# planner

A small self-hosted web app for a household or a one-person company. It aims to manage all personal information in one place: a **todo board**, **Google Calendar views with two-way sync**, and **time bookkeeping by project hashtag**.

- **Todo board.** Cards have a title, a Markdown description, comments and labels. There are four priority columns (P1–P4) and Done. Cards in Done for 48 hours are archived automatically, and archived cards stay searchable and can be restored. Each user has a board, and can open the other users' boards read-only.
- **Calendar.** Month, week and day views of your Google calendars, with full two-way sync: create, move, resize, edit and delete, including one occurrence or the whole series of a recurring event.
- **Time bookkeeping.** Projects have a full title and a hashtag, for example *Acme Works* and `#acme`. The hashtag decides where an event lives: an event of yours that gets a project hashtag, in planner or in Google Calendar on your phone, moves into your **Bookkeeping** Google calendar, and moves back out when the hashtag goes. There is only ever the one event. Someone else's meeting can be *sent to Bookkeeping* as a copy on request. Reports per project and per month, with rounding chosen per report, export to CSV and print to PDF. Months can be locked once invoiced.

Signing in with Google is the login and grants the calendar access in the same step. Only allowed addresses can log in.

## Guiding rules

- **Google is the source of truth for events.** planner's events table is a mirror. Every edit goes to Google first, and the mirror is updated from the reply plus an incremental sync. A 412 on an edit means Google wins.
- **A booking is the hashtag in a Bookkeeping event's title and nothing else**: there is no separate bookings table to keep in step. Exactly one known project hashtag between title and description books the event; two different ones book nothing and are flagged.
- Time is stored exactly; reports round (15, 30 or 60 minutes; up, down or nearest; per entry or on the total) and say which rounding they used. Month boundaries are Europe/Helsinki, and an event crossing one is split.
- The repository is public: personal data stays out of fixtures, tests, docs and commits.

## Around the app

- **Today** is the entry page: notifications from ai-meccg when configured, one card to work on drawn from the most urgent column, the day's events with a quick-add line, the week's training from an exercise feed, and a news digest picked and summarised by a local model.
- **Exercises**: a read-only calendar of workouts from Rautaloki (or any app speaking the exercise feed protocol), fetched live and never stored.
- Blocked cards, ageing urgent cards, booked hours per week, light/dark following the system, and keyboard shortcuts throughout.
