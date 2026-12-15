# Feature list

Everything LX Family can do, including what this fork adds (marked **fork**).
Setup of the fork integrations: [FORK.md](FORK.md).

## Profiles and access

- Family accounts with profiles for parents, children, teens, grandparents, other relatives and pets
- Profile picker with optional PIN per profile
- Managed profiles without their own sign-in (calendar and tasks only)
- Wall-display profile for a shared tablet
- Modules can be hidden for the family or for single profiles
- Guided setup; public registration closes after the first family

## Calendar

- Several participants per appointment, recurring appointments, several reminders each
- Agenda, week and month views, full-text search
- Birthdays from the profiles, with reminders
- Waste-collection calendar
- ICS import with preview, ICS export, subscribed calendars
- CalDAV (read-only or two-way) and Nextcloud calendars, shared or personal
- Two-way Google Calendar sync (**fork**)

## Tasks and rewards

- Personal and shared tasks, optional emoji, stars (zero is allowed)
- Daily, weekday, weekly, monthly, quarterly, yearly and custom repeats; automatic rotation between people
- Children report a task as done, an adult approves it, then stars are credited
- Reward shop
- Two-way Todoist sync (**fork**)

## Shopping

- Shopping list with a product catalogue and item icons
- Bring! connection
- Two-way Todoist sync (**fork**)
- Two-way Grocy sync, and a "Use soon" tile with matching recipes (**fork**)
- Two-way sync with any Home Assistant to-do list, including Google Keep through the Google Keep Sync add-on (**fork**)

## Meals and recipes

- Weekly meal plan for breakfast, lunch and dinner, with ingredients handed to the shopping list
- Recipe book with editor and cooking mode
- Import from recipe sites, Pinterest, Facebook Reels, Tandoor and My Recipe Box
- Share a recipe to LX from Android

## Family life

- Routines for children and adults (**adults: fork**), morning, afternoon or evening, on chosen weekdays or single dates, with reminders (**fork**) and streaks
- Weekly review, badges, encouragement notes, team missions
- Pocket money, savings goals, stars-to-money conversion
- School timetable, homework, exams, school-bag checklist
- Family polls
- Phone book for adults
- Emergency card, quiet hours and media times
- Mood check-ins

## Communication

- Group chat, direct messages, invited chat guests, attachments up to 100 MB
- Pinboard, with notes only adults can see
- Connections to other families: shared appointments, tasks, stars, rewards and pocket money, each approved separately
- Family mail between connected families
- Family network and family tree

## Dashboards and display

- Dashboard tiles per profile and device: order, visibility, compact view
- Separate interface for children, with six worlds; pet dashboard
- Adult themes, plain themes and a custom theme (colours and corner radii)
- Tablet mode that stays on, with a lock, per-tablet permissions, a choice of whose events, tasks and routines to show, text size and return to home (**fork**)
- YouTube and Spotify widgets approved by parents
- German, English, French, Spanish, Italian, Dutch, Polish and Simplified Chinese

## Notifications

- Inbox per profile with a daily overview
- Android push, browser push, Gotify and ntfy

## Home Assistant and automation

- Home Assistant tiles with live state and controls, shared per profile
- LX data as `sensor.lx_family_*` entities, plus `lx_family_event` (**fork**)
- API tokens, signed webhooks and a notify endpoint (**fork**)
- Work shifts without a pattern: tap days, and let routines and reminders follow them (**fork**)
- Custom connector for Claude and Claude Duet: look up and add appointments, chores, shopping and meals (**fork**)

## Files

- Family Cloud with Nextcloud: shared and personal folders, upload, preview
- WebDAV family archive, for example on a NAS

## Server and data

- Self-hosted with SQLite: Docker, Proxmox, Unraid, Windows or plain Node.js
- Verified backups, restore from the Parent Hub, updates that roll back on failure
- Encrypted move file to take a family to another server
- 30-day recycle bin
- Integration secrets stored encrypted
- Installable on iPhone and iPad as a web app, Android app
- "Report a problem" button, managed in the Parent Hub

## Not available

- Google Tasks
- Sync of pinboard notes with Google Keep or Grocy
