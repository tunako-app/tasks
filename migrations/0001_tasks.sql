-- Tasks: projects, sections, labels, tasks and what hangs on a task. Plain tables, no ORM.
-- Ids are uuids (text in URNs). Dates are `date` columns: a calendar day, never an instant.

CREATE TABLE settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE TABLE projects (
  id                    uuid PRIMARY KEY,
  name                  text NOT NULL,
  description           text,
  color                 text,
  kind                  text NOT NULL CHECK (kind IN ('project', 'team', 'personal')),
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'done', 'archived')),
  owner_id              text,
  start_date            date,
  end_date              date,
  visible_to_all        boolean NOT NULL DEFAULT false,
  -- display names of the four logical statuses, only the renamed ones
  status_names          jsonb NOT NULL DEFAULT '{}',
  wip_limits            jsonb NOT NULL DEFAULT '{}',
  drive_folder_urn      text,
  chat_channel_urn      text,
  chat_channel_archived boolean NOT NULL DEFAULT false,
  template_id           uuid,
  source_urn            text,
  purpose               text CHECK (purpose IN ('arrival', 'departure')),
  archived_at           timestamptz,
  created_by            text NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
-- One arrival (or departure) project per People record: a retried event finds it instead of making another.
CREATE UNIQUE INDEX projects_purpose_source ON projects (source_urn, purpose) WHERE purpose IS NOT NULL;
CREATE INDEX projects_chat_channel ON projects (chat_channel_urn) WHERE chat_channel_urn IS NOT NULL;

-- The roles of a project, as the settings screen has them. OpenFGA holds the same grants for the checks;
-- this table is the source the tuples are rewritten from.
CREATE TABLE project_members (
  project_id   uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('user', 'team')),
  subject_id   text NOT NULL,
  role         text NOT NULL CHECK (role IN ('owner', 'editor', 'reader')),
  PRIMARY KEY (project_id, subject_type, subject_id)
);

CREATE TABLE sections (
  id         uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name       text NOT NULL,
  position   integer NOT NULL DEFAULT 0
);
CREATE INDEX sections_project ON sections (project_id, position);

CREATE TABLE labels (
  id         uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name       text NOT NULL,
  color      text NOT NULL
);
CREATE UNIQUE INDEX labels_name ON labels (project_id, lower(name));

CREATE TABLE tasks (
  id                uuid PRIMARY KEY,
  project_id        uuid REFERENCES projects (id) ON DELETE CASCADE,
  section_id        uuid REFERENCES sections (id) ON DELETE SET NULL,
  parent_id         uuid REFERENCES tasks (id) ON DELETE CASCADE,
  title             text NOT NULL,
  description       text,
  status            text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'blocked', 'done')),
  priority          text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  position          integer NOT NULL DEFAULT 0,
  created_by        text NOT NULL,
  assignee_id       text,
  assignee_disabled boolean NOT NULL DEFAULT false,
  due_on            date,
  due_time          text,
  reminder          jsonb,
  recurrence        jsonb,
  -- what the task was made from: the object is kept by reference, never copied
  source_app        text,
  source_urn        text,
  source_label      text,
  external_key      text,
  -- the Chat thread about this task (a pointer: the messages stay in Chat)
  chat_thread_urn   text,
  recurrence_of     uuid,
  next_occurrence   uuid,
  -- the due date a reminder was already sent for (one reminder per task and due date)
  reminded_for      text,
  completed_at      timestamptz,
  completed_by      text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tasks_external ON tasks (source_urn, external_key) WHERE external_key IS NOT NULL;
CREATE INDEX tasks_project ON tasks (project_id, section_id, position);
CREATE INDEX tasks_assignee ON tasks (assignee_id) WHERE assignee_id IS NOT NULL;
CREATE INDEX tasks_parent ON tasks (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX tasks_source ON tasks (source_urn) WHERE source_urn IS NOT NULL;
CREATE INDEX tasks_due ON tasks (due_on) WHERE due_on IS NOT NULL;

CREATE TABLE task_labels (
  task_id  uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  label_id uuid NOT NULL REFERENCES labels (id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, label_id)
);

CREATE TABLE task_watchers (
  task_id uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  user_id text NOT NULL,
  PRIMARY KEY (task_id, user_id)
);
CREATE INDEX task_watchers_user ON task_watchers (user_id);

CREATE TABLE checklist_items (
  id       uuid PRIMARY KEY,
  task_id  uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  text     text NOT NULL,
  done     boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0
);
CREATE INDEX checklist_task ON checklist_items (task_id, position);

CREATE TABLE attachments (
  id            uuid PRIMARY KEY,
  task_id       uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  file_urn      text NOT NULL,
  added_by      text NOT NULL,
  added_at      timestamptz NOT NULL DEFAULT now(),
  share_warning text,
  UNIQUE (task_id, file_urn)
);

CREATE TABLE task_links (
  id      uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  urn     text NOT NULL,
  rel     text NOT NULL DEFAULT 'related' CHECK (rel IN ('related', 'source', 'document')),
  UNIQUE (task_id, urn)
);
CREATE INDEX task_links_urn ON task_links (urn);

-- The flat thread used when Chat is off. With Chat on, a comment is a Chat message and none of this is read.
CREATE TABLE comments (
  id         uuid PRIMARY KEY,
  task_id    uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  author_id  text NOT NULL,
  text       text NOT NULL,
  former     boolean NOT NULL DEFAULT false,
  edited_at  timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comments_task ON comments (task_id, created_at);

CREATE TABLE activity (
  id       uuid PRIMARY KEY,
  task_id  uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  at       timestamptz NOT NULL DEFAULT now(),
  actor_id text NOT NULL,
  action   text NOT NULL,
  detail   jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX activity_task ON activity (task_id, at DESC);

CREATE TABLE views (
  id         uuid PRIMARY KEY,
  owner_id   text NOT NULL,
  name       text NOT NULL,
  scope      text NOT NULL CHECK (scope IN ('personal', 'project')),
  project_id uuid REFERENCES projects (id) ON DELETE CASCADE,
  layout     text,
  group_by   text,
  sort_by    text,
  filter     jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE templates (
  id         uuid PRIMARY KEY,
  name       text NOT NULL,
  description text,
  scope      text NOT NULL CHECK (scope IN ('organization', 'personal')),
  owner_id   text,
  purpose    text NOT NULL DEFAULT 'project' CHECK (purpose IN ('arrival', 'departure', 'project', 'other')),
  anchor     text NOT NULL DEFAULT 'start' CHECK (anchor IN ('start', 'arrival', 'departure', 'stage')),
  applied_by text,
  body       jsonb NOT NULL,
  used_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE handovers (
  id           uuid PRIMARY KEY,
  from_user_id text NOT NULL,
  to_user_id   text NOT NULL,
  reason       text NOT NULL CHECK (reason IN ('departure', 'disabled', 'admin')),
  count        integer NOT NULL,
  tasks        jsonb NOT NULL DEFAULT '[]',
  at           timestamptz NOT NULL DEFAULT now()
);

-- Accounts ID disabled whose open tasks wait for a project owner.
CREATE TABLE disabled_accounts (
  user_id     text PRIMARY KEY,
  disabled_at timestamptz NOT NULL DEFAULT now()
);

-- A scheduled departure hands over at its date, not when it is recorded.
CREATE TABLE pending_departures (
  employee_urn text PRIMARY KEY,
  from_user_id text NOT NULL,
  to_user_id   text,
  run_at       timestamptz NOT NULL
);

CREATE TABLE audit (
  id         uuid PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  type       text NOT NULL,
  actor_id   text NOT NULL,
  subject    text,
  detail     jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_at ON audit (at DESC);

-- What the events taught us about names, for the cards and the member lists. ID stays the source of truth.
CREATE TABLE directory_users (
  user_id  text PRIMARY KEY,
  name     text NOT NULL,
  email    text,
  kind     text,
  disabled boolean NOT NULL DEFAULT false
);
CREATE TABLE directory_teams (
  team_id text PRIMARY KEY,
  name    text NOT NULL
);
