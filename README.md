<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img alt="Tunako Tasks" src=".github/assets/logo.svg" height="48">
  </picture>
</p>

**Tasks and projects.** Tunako Tasks is one of the sixteen apps of [Tunako](https://tunako-app.github.io/landing/), a suite of business apps with one account, one look, and links between the apps instead of copies, made by the team behind [Invoicerr](https://invoicerr.app).

## What works now

Every MVP row of the spec, against `openapi/tasks.yaml` and `openapi/todo.yaml` of the platform:

- Projects (a board with sections), team lists and personal lists; roles owner, editor and reader for people and ID groups, checked through OpenFGA; "visible to all" or by invitation; archive (read only, purged after the admin's retention, 24 months by default), duplicate, delete.
- Tasks: one assignee and any number of watchers, four logical statuses a project may rename, priority, due date and time, reminder, recurrence (the next occurrence is made when the task is completed), labels per project, two levels of sub-tasks, checklist, Drive attachments, links to objects of other apps, comments, activity.
- `source` for the tasks other apps create (Chat, Mail, Notes, CRM, Invoicerr, People): `POST /api/tasks` or `/batch`, `externalKey` against double creation, the source checked through the owning app's card. "Mes tâches" has the Source filter and its counts.
- The quick-add line ("Relancer Verdier demain @Karim #Chantier Verdier 2027"), one parser for the web, the phone and Chat's `/task`.
- List, board (drag and drop, optional limit per column) and calendar views, saved views for oneself or a project, full-text search limited to what the caller may see.
- Templates with relative due dates and roles resolved when applied (the manager, HR, IT). The "Arrivée" and "Départ" templates are applied when People announces an arrival or a departure; a departure hands the open tasks to the successor People names.
- Comments in a Chat thread about the task when Chat is enabled, in an internal thread otherwise. A Drive folder and a Chat channel can be made with a project.
- Accounts disabled in ID: their tasks leave their queue and are listed to the project owners, who reassign them. Admin settings, handovers by hand and a journal.
- Events through the outbox as the contract lists, consumers idempotent, cards for `tasks:task` and `tasks:project`, `GET /api/todo` for Home.
- The web app, in French, after the mockups: Mes tâches, projects, list, board and calendar views, the task panel, project settings, templates, administration.

Not done (V2 or later in the spec): timeline, dependencies, daily mail summary, overdue reminders in the channel, external guests, Planner import, export, rules, project budget, invoicing a stage, AI. The erasure of a person's comments after a Home privacy request is not wired yet. The mobile screens are the same web app at a narrow width.

## Run it locally

You need the platform checkout next to this repository (`../platform`) with its services running:

```sh
cd ../platform && npm ci && npm run build && npm run stack:services && npm run seed
cd ../tasks
npm install --install-links
npm run build
npm start                      # http://localhost:5102 (needs Tunako ID on :5100 to sign in)
npm test                       # integration tests against the running services
```

`npm run dev` is not provided: `npm run build` once, then restart. For the web alone, `npx vite --config web/vite.config.mts` proxies `/api` to :5102.

## Environment variables

Read by `@tunako/nest`: `TUNAKO_ORG`, `TUNAKO_APPS`, `HOST`, `PORT` (5102), `DATABASE_URL` (default `postgres://postgres@127.0.0.1:5132/tasks`), `NATS_URL`, `OPENFGA_URL`, `OPENFGA_STORE_NAME`, `OIDC_ISSUER`, `OIDC_JWKS_URL`, `WEB_DIR`, `APP_URL_<APP>`. Own to Tasks: `TASKS_TIMEZONE` (`Europe/Paris` by default: the organization's time zone, in which a due time and "today" are read), `TASKS_JOBS=off` to stop the one-minute job (reminders, retention purge, departures whose date came). Tests also read `PLATFORM_DIR` (where `stack/openfga/model.json` is).

## Image

Pushing a tag `v*` (for example `git tag v2026.12.1 && git push origin v2026.12.1`) runs `.github/workflows/release.yml`,
which publishes `ghcr.io/tunako-app/tasks:<version>` and `:latest` for `linux/amd64` and `linux/arm64`, with a provenance
attestation. The image listens on port 5102.

## How it fits in the suite

- One account for every app, through [Tunako ID](https://github.com/tunako-app/id).
- One look, from the [Tunako brand](https://github.com/tunako-app/brand): the same type, colours and components in every app.
- Links instead of copies: what Tasks shares with another app is a link to the original, not a duplicate.

## The mark

<img src=".github/assets/mark.svg" width="64" height="64" alt="">

The first box, ticked, steps out. Every Tunako app cuts the same rounded plane along the same two faults, and the piece that says what the app does takes its family colour, here the Organise family. The logos come from the [brand repository](https://github.com/tunako-app/brand).

## The sixteen apps

| | App | What it is |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/tunako-app/chat/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Chat](https://github.com/tunako-app/chat) | Team chat and video calls. |
| <img src="https://raw.githubusercontent.com/tunako-app/mail/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Mail](https://github.com/tunako-app/mail) | Mail, calendars, contacts and booking pages. |
| <img src="https://raw.githubusercontent.com/tunako-app/crm/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako CRM](https://github.com/tunako-app/crm) | Client accounts, contacts and the sales pipeline. |
| <img src="https://raw.githubusercontent.com/tunako-app/ai/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako AI](https://github.com/tunako-app/ai) | One AI chat for the whole company. |
| <img src="https://raw.githubusercontent.com/tunako-app/docs/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Docs](https://github.com/tunako-app/docs) | Documents, spreadsheets and presentations. |
| <img src="https://raw.githubusercontent.com/tunako-app/notes/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Notes](https://github.com/tunako-app/notes) | Collaborative pages, wiki and notes. |
| <img src="https://raw.githubusercontent.com/tunako-app/drive/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Drive](https://github.com/tunako-app/drive) | File storage, sharing and archiving. |
| <img src="https://raw.githubusercontent.com/tunako-app/tasks/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Tasks](https://github.com/tunako-app/tasks) | Tasks and projects. |
| <img src="https://raw.githubusercontent.com/tunako-app/forms/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Forms](https://github.com/tunako-app/forms) | Internal and public forms and surveys. |
| <img src="https://raw.githubusercontent.com/tunako-app/home/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Home](https://github.com/tunako-app/home) | The start page that links every app. |
| <img src="https://raw.githubusercontent.com/tunako-app/expenses/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Expenses](https://github.com/tunako-app/expenses) | Expense reports. |
| <img src="https://raw.githubusercontent.com/tunako-app/people/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako People](https://github.com/tunako-app/people) | Simple HR. |
| <img src="https://raw.githubusercontent.com/tunako-app/vault/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Vault](https://github.com/tunako-app/vault) | A password manager for teams. |
| <img src="https://raw.githubusercontent.com/tunako-app/id/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako ID](https://github.com/tunako-app/id) | One account for every app. |
| <img src="https://raw.githubusercontent.com/tunako-app/devices/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Devices](https://github.com/tunako-app/devices) | Company computers, set up and signed in with Tunako ID. |
| <img src="https://raw.githubusercontent.com/tunako-app/sign/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Sign](https://github.com/tunako-app/sign) | Electronic signature of documents. |

## Licence

AGPL-3.0-only, see `LICENSE`. The Tunako name and logos are not licensed for reuse.
