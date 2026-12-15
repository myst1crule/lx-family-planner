# LX Family fork: integrations

This fork of [laxxx-lab/lx-family-planner](https://github.com/laxxx-lab/lx-family-planner)
adds integrations, shopping-list sync and a tablet mode that stays on. Set them up in
**Parent Hub → Integrations & automation**.

| Integration | Direction | What it does |
| --- | --- | --- |
| API tokens & webhooks | both | Scripts, Home Assistant, n8n or Node-RED read and change LX data with a token, and get a signed message when something changes. |
| Home Assistant sensors | LX → HA | Appointments, chores, shopping list, waste pickup, meals and stars appear as `sensor.lx_family_*` entities. Every change fires the `lx_family_event` event. |
| Shopping lists: Home Assistant to-do | both | The LX shopping list syncs with any Home Assistant to-do list, including Google Keep through the Google Keep Sync add-on, so "Hey Google, add milk to my shopping list" reaches LX. |
| Shopping lists: Grocy | both | The LX shopping list syncs with a Grocy shopping list. Items that match a Grocy product are added as that product. |
| Todoist | both | Chores and the shopping list sync with Todoist projects. Ticking a task off in Todoist ticks it off in LX, including stars and approval. |
| Google Calendar | both | Google calendars show in LX (read-only). LX appointments are copied to one Google calendar, and edits made there come back. |
| Claude (and Claude Duet) | both | LX is a custom connector: Claude can look up and add appointments, chores, shopping items and meals, and notify the family. |
| Tablet mode | – | A device stays in tablet mode in every section until someone leaves it on purpose. Each tablet chooses what may be changed on it. |

Everything else works as it does upstream. Secrets (tokens, OAuth refresh tokens,
service-account keys) are stored encrypted with `APP_SECRET`, like upstream's own
integrations.

---

## Running it with Docker Compose

### Option A: build from this repository (works right away)

```bash
git clone https://github.com/myst1crule/lx-family-planner.git
cd lx-family-planner
cp .env.example .env        # set APP_SECRET to a long random value
docker compose up -d --build
```

Update later with `git pull && docker compose up -d --build`.

### Option B: use the prebuilt image

`.github/workflows/fork-image.yml` tests the fork and publishes
`ghcr.io/myst1crule/lx-family-planner:fork-latest` (amd64 and arm64) on every
push to `main`. You can also start it by hand from the **Actions** tab ("Run workflow").

One-time setup on GitHub:

1. In the fork's **Actions** tab, enable workflows (GitHub turns them off for new forks).
2. After the first successful run, open the package under your profile → **Packages**
   → `lx-family-planner` → **Package settings**. If it is private, either change the
   visibility to public or run `docker login ghcr.io` on the server with a token
   that has `read:packages`.

Then on the server:

```bash
cp .env.example .env        # set APP_SECRET
docker compose -f compose.fork.yaml up -d
```

Update with `docker compose -f compose.fork.yaml pull && docker compose -f compose.fork.yaml up -d`.
A specific build can be pinned with `LX_FAMILY_VERSION=fork-<commit sha>` in `.env`.

### Moving from the upstream image

The fork uses the same database and data folder. Stop the old container, point
the new one at the same `./data` and `./backups` folders, and start it. The fork
adds its own tables (`fork_api_tokens`, `fork_webhook_deliveries`); upstream
ignores them if you ever go back.

### Settings

All optional, in `.env`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PUBLIC_APP_URL` | – | Public address of LX. Used for the Google sign-in return address. |
| `TODOIST_SYNC_INTERVAL_MINUTES` | `5` | Regular Todoist sync. Changes in LX are also sent after about 5 seconds. |
| `GOOGLE_CALENDAR_SYNC_INTERVAL_MINUTES` | `10` | Regular Google sync. Changes in LX are also sent after a few seconds. |
| `WEBHOOK_ALLOW_PRIVATE_HOSTS` | `true` | Allows webhooks to home-network addresses. Set `false` to allow only public targets. Loopback and link-local addresses are always blocked. |
| `HA_TODO_SYNC_INTERVAL_SECONDS` | `30` | How often LX checks the Home Assistant to-do list. Changes in LX are sent after about 3 seconds. |
| `GROCY_SYNC_INTERVAL_SECONDS` | `60` | How often LX checks Grocy. Changes in LX are sent after about 3 seconds. |
| `APP_LANGUAGE` | `de` | Language of server-side text: push and Gotify/ntfy notifications, background sync messages, the error details at the end of some log lines, names of the projects created in Todoist. Set `en` for English. The app itself follows each device's language. |

---

## API tokens

Create a token in **API & webhooks**. Each token:

- acts as one profile and sees exactly what that profile sees,
- is **read only** or **read & write**,
- may expire after 30, 90 or 365 days,
- is shown once. Only a hash is stored.

Send it as `Authorization: Bearer lxf_…` (or `X-LX-Api-Token: lxf_…`).

What a token can reach:

| | Paths |
| --- | --- |
| Read | `GET /api/bootstrap`, `/api/family/version`, `/api/live`, `/api/resources/*`, `/api/notifications`, `/api/calendar/subscriptions`, `/api/fork/v1/*` |
| Write (write tokens only) | `POST/PATCH/DELETE /api/resources/*`, `/api/tasks/*`, `/api/notifications/*`, `/api/fork/v1/*` |

Settings, profiles, passwords, backups and the token list itself are off-limits
to tokens.

### Useful endpoints

```bash
TOKEN=lxf_...
LX=http://192.168.178.50:3001

# Today at a glance: appointments, chores, shopping list, waste, meals, stars
curl -H "Authorization: Bearer $TOKEN" $LX/api/fork/v1/summary

# Notify the family through LX (inbox, push, Gotify, ntfy).
# Needs a write token of an adult profile.
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Washing machine","message":"The laundry is done.","priority":"high"}' \
  $LX/api/fork/v1/notify

# Add to the shopping list
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Milk","quantity":"2"}' \
  $LX/api/resources/shoppingItems
```

`/api/fork/v1/notify` accepts `title` (required), `message`, `url` (a path in
LX such as `/`), `priority` (`low`, `normal`, `high`), `category` and
`memberIds` (only these profiles; default: everyone).

### Home Assistant example

`secrets.yaml`:

```yaml
lx_family_token: "Bearer lxf_..."
```

`configuration.yaml`:

```yaml
rest_command:
  lx_notify:
    url: http://192.168.178.50:3001/api/fork/v1/notify
    method: POST
    headers:
      Authorization: !secret lx_family_token
    content_type: application/json
    payload: '{"title": "{{ title }}", "message": "{{ message }}", "priority": "{{ priority | default(''normal'') }}"}'

  lx_add_to_shopping_list:
    url: http://192.168.178.50:3001/api/resources/shoppingItems
    method: POST
    headers:
      Authorization: !secret lx_family_token
    content_type: application/json
    payload: '{"name": "{{ name }}"}'
```

Call them from an automation, for example
`action: rest_command.lx_notify` with `data: {title: "Door", message: "The front door is open"}`.

---

## Claude and Claude Duet

LX speaks MCP, the protocol behind Claude's custom connectors, at
`/api/fork/mcp`. The same address works for other MCP clients.

| Tools | Token |
| --- | --- |
| `get_overview`, `list_events`, `list_shifts`, `list_tasks`, `list_meals` | read or write |
| `add_event`, `plan_shifts`, `add_task`, `complete_task`, `add_shopping_items`, `plan_meal`, `notify_family` | write |

Each tool uses LX's normal routes as the token's profile. A child's chore that
Claude checks off still waits for a parent. Nothing can be deleted. LX cannot
wake Claude up: Claude asks LX when it wants to know something. Whatever Claude
reads (names, appointments, notes in appointments) is sent to Anthropic.

**1. Give Claude a way in.** Claude connects from Anthropic's servers, so a
home-network address is not enough: it needs `https://` on port 443. Open only
this one path, not the whole app.

*Tailscale Funnel* (no domain needed), on the server that runs LX:

```bash
sudo tailscale funnel --bg --set-path=/api/fork/mcp http://127.0.0.1:3001/api/fork/mcp
```

*Cloudflare Tunnel* (with your own domain), in the tunnel's `config.yml`:

```yaml
ingress:
  - hostname: lx.example.com
    path: ^/api/fork/mcp$
    service: http://127.0.0.1:3001
  - service: http_status:404
```

Check both from outside your network. The first command must print `401` (LX
answers and asks for a token), the second `404`:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<address>/api/fork/mcp
curl -s -o /dev/null -w '%{http_code}\n' https://<address>/api/health
```

**2. Create a token** in **API & webhooks**. Start with *read only* if you want
to try it first. Delete the token to cut Claude off.

**3. Add the connector** in Claude's connector settings: custom connector,
address `https://<address>/api/fork/mcp`, and under request headers
`Authorization` with the value `Bearer lxf_…`. Authentication cannot be changed
afterwards; remove and add the connector again to use another token.

Claude Code can use it inside the home network:

```bash
claude mcp add --transport http lx-family http://192.168.178.50:3001/api/fork/mcp \
  --header "Authorization: Bearer lxf_..."
```

---

## Webhooks

Add up to 10 addresses in **API & webhooks → Webhooks** and choose which events
each one receives. LX sends a `POST` with a JSON body:

```json
{
  "id": "evt_6f1c…",
  "type": "task.completed",
  "occurredAt": "2026-12-15T17:04:12.000Z",
  "origin": "app",
  "family": { "id": "fam-…", "name": "Sample Family" },
  "data": { "id": "task-…", "title": "Empty the dishwasher", "memberName": "Mia", "…": "…" },
  "previous": { "…": "the record before the change (updates only)" }
}
```

Event types: `event.*`, `task.*` (also `task.completed`, `task.reopened`,
`task.approval_requested`), `shopping_item.*` (also `shopping_item.checked`,
`shopping_item.unchecked`), `note.*`, `meal.*`, `waste_pickup.*`,
`school_item.*`, `poll.*`, `routine.*` (also `routine.completed`) and `notification.created`. Each of them also comes
as `created`, `updated` and `deleted`. `webhook.test` is sent by the **Test** button.

Not sent: private notes, appointments imported from subscribed or Google
calendars, photos, and the text of chat and mood notifications.

Headers:

| Header | Value |
| --- | --- |
| `X-LX-Event` | the event type |
| `X-LX-Delivery` | the event id, the same on retries |
| `X-LX-Signature` | `t=<unix time>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the webhook secret>` |

A delivery counts as successful on any 2xx answer. Otherwise LX retries after
10 seconds, 1 minute and 5 minutes. HTTP 410 stops the retries. The panel lists
the most recent deliveries with their result.

Checking the signature (Python):

```python
import hmac, hashlib, time

def verify(raw_body: bytes, header: str, secret: str) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    signed = f"{parts['t']}.".encode() + raw_body
    expected = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    fresh = abs(time.time() - int(parts["t"])) < 300
    return fresh and hmac.compare_digest(expected, parts.get("v1", ""))
```

A Home Assistant **webhook trigger** works as a target without checking the
signature. Keep its webhook ID long and random, because it acts as the password.

---

## Home Assistant sensors

Needs the regular Home Assistant connection (Parent Hub → Home Assistant).
The fork reuses its address and long-lived token. Create that token as an
administrator: Home Assistant only lets administrators set states and fire events
through its API.

Entities (prefix `lx_family` by default, configurable):

| Entity | State | Attributes |
| --- | --- | --- |
| `sensor.lx_family_events_today` | number of appointments today | `events` |
| `sensor.lx_family_next_event` | title | `date`, `time`, `all_day`, `location`, `members` |
| `sensor.lx_family_next_event_start` | start time (`timestamp`) | `title` |
| `sensor.lx_family_open_tasks` | chores due today or overdue | `overdue`, `tasks` |
| `sensor.lx_family_pending_approvals` | chores waiting for a parent | `tasks` |
| `sensor.lx_family_shopping_list` | items still to buy | `items` |
| `sensor.lx_family_next_waste_pickup` | date (`date`) | `days_until`, `types`, `titles` |
| `sensor.lx_family_meals_today` | today's meals | `meals` |
| `sensor.lx_family_open_routines` | today's unfinished routines | `routines` (title, member, steps) |
| `sensor.lx_family_<name>_stars` | stars per profile | `role`, `open_tasks` |

Sensors are updated about 3 seconds after a change and every 5 minutes. Home
Assistant forgets states set this way when it restarts; LX sends them again
within 5 minutes. **Remove sensors** in the panel deletes them from Home Assistant.

`lx_family_event` carries `type`, `family`, `origin`, `occurred_at` and `data`
(the same as a webhook body). Example:

```yaml
automation:
  - alias: "LX: chore needs approval"
    trigger:
      - platform: event
        event_type: lx_family_event
        event_data:
          type: task.approval_requested
    action:
      - service: notify.mobile_app_parent_phone
        data:
          message: "{{ trigger.event.data.data.title }} is waiting for approval"

  - alias: "LX: bins out tonight"
    trigger:
      - platform: time
        at: "19:00:00"
    condition:
      - condition: template
        value_template: "{{ state_attr('sensor.lx_family_next_waste_pickup', 'days_until') == 1 }}"
    action:
      - service: notify.mobile_app_parent_phone
        data:
          message: "Tomorrow: {{ state_attr('sensor.lx_family_next_waste_pickup', 'titles') | join(', ') }}"
```

---

## Shopping lists: Home Assistant to-do and Grocy

**Parent Hub → Integrations & automation → Shopping lists.** Both can run at
the same time, together with Todoist. LX is the hub, so an item added in any
of them reaches all the others.

How it syncs, for both:

- Open items on the LX list are sent over; open items from the other list come
  to LX. Items with the same name are linked instead of duplicated.
- Ticking off, amounts, renames and removals go both ways. When an item changed
  in both places since the last sync, LX's version wins.
- Items ticked off in LX stay in LX as recent items and are ticked off over
  there too, or removed there if you choose "Remove items there when they are
  ticked off in LX".
- Items that were already ticked off over there are left alone.
- Only the main household's list ("Our home") syncs. Not available while
  Bring! is connected.

### Home Assistant to-do list (and Google Keep)

Uses the Home Assistant connection from **Parent Hub → Home Assistant** and the
standard `todo.*` actions; needs Home Assistant 2024.8 or newer. Any to-do
entity works: HA's Shopping list and Local to-do, Google Keep Sync, Mealie,
Microsoft To Do, CalDAV, AnyList and OurGroceries (HACS), and more. Lists that
store only one line per item get the amount in brackets: `Milk (2 l)`.

**Voice through Google.** Google Assistant and Gemini can only add to Google
Keep (Google ended voice access for other list apps in 2023). The route is:

`Hey Google, add milk to my shopping list` → Google Keep → Home Assistant
([Google Keep Sync](https://github.com/watkins-matt/home-assistant-google-keep-sync)
from HACS) → LX → Grocy / Todoist, if connected.

1. Install HACS, then Google Keep Sync, and restart Home Assistant.
2. Add the integration and pick the Keep list Google writes to (say one item
   to Google first and look where it lands; usually "Shopping list").
3. In its options, lower the polling interval from 15 minutes to 1–5 minutes.
   Keep → HA runs on that interval; HA → Keep is immediate.
4. In LX, choose the new `todo.…` list and press **Start syncing**.

Google Keep Sync is unofficial. It signs in with a token that gives access to
the whole Google account (the add-on's README suggests a separate Google
account), and Google changes can break it until the add-on is updated. LX never
sees that token.

### Grocy

Needs the Grocy address and an API key (Grocy → user menu → Manage API keys).
For the Grocy add-on in Home Assistant, turn on its network port and use
`http://<Home Assistant address>:<port>`; LX's API calls do not pass through
Home Assistant's sidebar (ingress).

- Choose which Grocy shopping list to sync.
- Free-text items are stored as Grocy notes (`Milk (2 l)`, or the amount alone
  when it is a number). Items whose name matches a Grocy product are added as
  that product with its amount, so "purchased → add to stock" keeps working.
  Product items keep Grocy's product name.

---

## Todoist

1. In Todoist: **Settings → Integrations → Developer**, copy the API token.
2. In LX: **Todoist**, paste the token, **Connect Todoist**.
3. Turn on **Sync tasks** and/or **Sync the shopping list**, pick a project or let
   LX create one, and **Save and sync**.

How it behaves:

- On the first sync, tasks with the same name on both sides are linked, not duplicated.
- LX task → Todoist task with the title, due date and time, and a description line
  `👤 member · ⭐ stars`. Tasks waiting for a parent's approval also show ⏳.
- Ticked off in Todoist → completed in LX as the parent who connected Todoist
  (stars and approval work as in LX). Deleted in Todoist → moved to the LX recycle bin.
- New Todoist task → new LX task for the profile chosen under **New Todoist tasks go
  to**, with 0 stars.
- Repeating LX chores: completing one creates the next one in LX, and the next sync
  sends it to Todoist as a new task.
- If the same item changed on both sides since the last sync, LX wins.
- Shopping list sync is unavailable while Bring! is connected, since Bring! already
  syncs the list.
- **Sync tasks of** limits which profiles' chores are sent (empty = everyone).

---

## Google Calendar

Two parts, each optional:

- **Show in LX (read-only):** appointments from the chosen calendars appear in LX
  and are refreshed regularly. Edit them in Google. Each calendar can be shown to
  certain profiles only. Range: 45 days back, 2 years ahead.
- **Two-way calendar:** LX appointments (optionally only those of certain
  profiles) are copied to one Google calendar. Edits and deletions you make to
  these copies in Google come back to LX. Appointments created in Google come
  into LX only if you also tick that calendar under **Show in LX**; they are then
  read-only in LX.

### Connect with your Google account (recommended)

1. In the [Google Cloud console](https://console.cloud.google.com/), create a
   project and enable the **Google Calendar API**.
2. Under **Google Auth Platform**, create the consent screen. Add yourself as a
   user. Then set the publishing status to **In production**. While the app is in
   *Testing*, Google ends the connection after 7 days. For your own use you do not
   need Google's verification: click through the "unverified app" warning when
   signing in.
3. Create an **OAuth client**:
   - **Web application**, if you open LX at an `https://` address (or at
     `http://localhost`). Add the redirect URI shown in the LX panel,
     `https://<your LX>/api/fork/google/oauth/callback`. Set `PUBLIC_APP_URL` so
     the address is always the same.
   - **Desktop app**, if LX only runs at a plain-`http` home-network address such
     as `http://192.168.178.50:3001` (Google does not accept those as redirect
     URIs). In the LX panel, set the redirect URI to `http://localhost`.
4. In LX: **Google Calendar**, enter client ID and secret, **Sign in with Google**,
   and allow access.
   - Web client: the pop-up says "Google Calendar is connected". Click **Check connection**.
   - Desktop client: the pop-up ends on an error page at `localhost`. Copy the whole
     address from the address bar, paste it into LX, and click **Finish connection**.
     The address works once and for 20 minutes.
5. Choose the calendars and **Save and sync**.

LX asks for the `https://www.googleapis.com/auth/calendar` scope. **Disconnect**
revokes the token at Google and removes the imported appointments from LX.

### Or: a service account

Good for a shared family calendar that should not depend on one person's account.

1. In the Cloud console, enable the Calendar API, create a service account, and
   download a JSON key.
2. In Google Calendar, share each calendar with the service account's e-mail
   address: "See all event details" for calendars to show, "Make changes to events"
   for the two-way calendar.
3. In LX: **Google Calendar → Service account**, paste the JSON key, **Connect**.
4. Add each calendar with **Add a calendar by ID** (Google Calendar → calendar
   settings → *Integrate calendar* → *Calendar ID*). Calendars shared with a
   service account do not appear in its list by themselves.

### Limits

- If an appointment changed on both sides since the last sync, LX wins.
- Recurring LX appointments are copied as Google series. Changing or deleting a
  single occurrence in Google is not copied back to LX.
- Appointments from read-only calendars cannot be edited in LX.

---

## Work shifts

For schedules without a pattern. **Family Life → Routines**, with an adult or
teen selected, has **Work shifts**:

- Save the shifts that come back (name, start, end), pick one and tap the days.
  **Other times** enters a one-off shift. Tapping a day again removes it.
- Shifts are ordinary appointments of that person, so they show in the calendar,
  on the tablet, in Home Assistant and in Google's two-way calendar. Editing or
  deleting them there works too. Planning shifts sends no notifications.
- An end before the start means the next morning. Empty days count as *not
  planned*, not as free.
- Changing a shift type also changes its planned days from today on, except days
  adjusted by hand. Deleting a type leaves planned days alone.

A routine can **follow work shifts instead of weekdays**: on any work day, on
chosen types, on days off, or only when the shift starts between two times. It
can remind a set time before the shift starts (at midnight at the earliest).
Single dates can still be switched on or off by hand, and that choice wins.

API: `GET /api/fork/v1/shifts?memberId=…`, `POST /api/fork/v1/shifts` with
`{"memberId":"…","days":[{"date":"2026-12-18","start":"06:00","end":"14:00"}]}`
(or `"type"`, `"off": true`, `"clear": true`). Needs an adult's token.

---

## Tablet mode

Start it with the **Tablet Mode** button in the top bar. From then on the
device is a family display:

- Every section opens in the tablet layout, with large buttons along the
  bottom: **Home**, the sections, **Add to list** and **Tablet**.
- "Home" is the tablet home screen. The app no longer drops back to the normal
  view when someone goes home, reloads the page, switches profile or signs in
  again. The setting belongs to the device (stored in the browser), not to a
  profile.
- Leaving tablet mode, and its settings, sit behind a lock. Choose per device:
  hold a button for 3 seconds (default), a parent's PIN or the family password,
  or no lock. While locked, the sign-out button and the phone menu are hidden.

The **Tablet** button at the bottom right opens the device's settings:

| Setting | What it does |
| --- | --- |
| What may be changed | Check off tasks, tick off shopping items, add to the shopping list, add events. Switched-off actions are refused in every section on this tablet, not only on the home screen. |
| Sections | Which sections appear. Family Cloud, Family Mail and the Parent Hub are left out until ticked. |
| Who is shown | Whose events, tasks and routines appear, chosen separately for each. Applies in every section, with a note at the top. Family-wide events always stay; children signed in on the tablet always see their own items. |
| Text and button size | 100 to 150 %. |
| Back to the home screen | After 1 to 10 minutes without a touch, or never. |
| Keep the screen on | Uses the browser's Wake Lock. Needs an `https://` address. |

The device lock stops children and guests from wandering off; it is not
security. A tablet that is signed in as a parent can do what that parent can.
For a shared tablet, use a **wall-display profile** (add a family member with
the position "Wall display"). It is always in tablet mode, and the server
enforces what it may change. Parents set that in **Parent Hub → Integrations &
automation → Tablet**:

| Wall display may | Default |
| --- | --- |
| Check off tasks (with "who did it?"; children's tasks still wait for approval) | on |
| Tick off shopping items | on |
| Add to the shopping list (new items, or put earlier ones back; never remove or edit) | off |
| Show the family's routines, adults' included (ticking needs "Check off tasks") | off |

The PIN lock checks the PIN of every adult profile and the family password.
After 5 wrong tries it pauses for a minute. API tokens cannot use it.

---

## Keeping up with upstream

```bash
git remote add upstream https://github.com/laxxx-lab/lx-family-planner.git   # once
git fetch upstream
git checkout main
git merge upstream/main
npm ci
npm run check        # i18n, all tests (including server/forkIntegrations.test.js), build
git push             # builds a new fork image
```

All fork code lives in `server/fork/`, `src/fork/`, `src/i18n/locales/*/fork.json`,
`compose.fork.yaml`, `.github/workflows/fork-image.yml` and this file. Upstream
files contain only small hooks, so merge conflicts, if any, are in these spots:

| File | Fork change |
| --- | --- |
| `server/app.js` | import of `./fork/index.js`; `createForkIntegrations(...)`; `app.use(fork.apiTokenMiddleware)` after the session middleware; `fork.registerRoutes(app)`; `startBackgroundJobs()` in `startServer`; the wall-display check in `protectWallDisplay` and on `/api/tasks/:taskId/complete-as`; the shopping catalog language (lines marked `// fork`) |
| `src/App.jsx` | `<ForkTabletShell />`, `<TabletPeopleNote />` and the tablet class on the app container |
| `src/components/Header.jsx` | the tablet button uses `useForkTabletHeader()` |
| `src/components/Dashboard/KitchenTabletView.jsx` | quick actions and task ticking follow the tablet's options |
| `src/components/FamilyLife/FamilyLifeHub.jsx`, routines in `server/app.js` | `<ShiftPlanner />`, `<RoutineSchedule />`; `routineShiftFields()` and `routineReminderTime()` |
| Meal planner, dashboards, `NotificationCenter.jsx` | breakfast, planned meals only, this week only (`shared/mealPlan.js`) |
| `src/context/FamilyContext.jsx` | `useForkTabletGuards(value)` around the context value |
| Task and shopping views | category labels in the device's language (`src/fork/categoryLabels.js`) |
| Log lines in `server/` and `server.js`, `scripts/docker-entrypoint.sh` | in English instead of German |
| `server/database.js` | change events from record writes (`emitRecordChange`, `emitNotificationCreated`, transaction hooks) |
| `src/components/Admin/ParentAdmin.jsx` | import and `<ForkIntegrations />` |
| `src/i18n/resources.js` | the `fork` namespace |
| `server/api-smoke.test.js` | stops background timers after the test |
| `.env.example` | the fork section at the end |

The new translations exist in German and English. The other languages show the
English text until they are translated in `src/i18n/locales/<language>/fork.json`.
