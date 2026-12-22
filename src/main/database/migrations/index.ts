export interface Migration {
  version: number;
  name: string;
  sql: string;
  /**
   * Recria tabelas referenciadas por chaves estrangeiras (mudar um CHECK exige recriar no SQLite).
   * O executor desliga `foreign_keys` fora da transação, confere `foreign_key_check` antes do COMMIT
   * e religa depois — procedimento documentado pelo SQLite (ALTER TABLE, "other kinds of changes").
   * Sem isso, apagar a tabela antiga dispararia ON DELETE (ex.: SET NULL em tasks.worktree_id).
   */
  rebuildsTables?: boolean;
}

/**
 * Migrações versionadas. Nunca editar uma migração já publicada: criar uma nova.
 * Tabelas conforme docs/05-WORKSPACE.md. Nenhuma coluna guarda credenciais.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE workspaces (
        id          TEXT PRIMARY KEY,
        path        TEXT NOT NULL UNIQUE,
        name        TEXT NOT NULL,
        created_at  TEXT NOT NULL
      );

      CREATE TABLE agents (
        id          TEXT PRIMARY KEY,
        provider    TEXT NOT NULL CHECK (provider IN ('claude', 'codex')),
        config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json))
      );

      CREATE TABLE sessions (
        id                  TEXT PRIMARY KEY,
        workspace_id        TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        agent_id            TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
        provider_session_id TEXT,
        state               TEXT NOT NULL,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL
      );
      CREATE INDEX idx_sessions_workspace ON sessions(workspace_id, updated_at);

      CREATE TABLE tasks (
        id            TEXT PRIMARY KEY,
        workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        parent_id     TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        title         TEXT NOT NULL,
        status        TEXT NOT NULL,
        assignee      TEXT,
        criteria_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(criteria_json)),
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX idx_tasks_workspace_status ON tasks(workspace_id, status);
      CREATE INDEX idx_tasks_parent ON tasks(parent_id);

      CREATE TABLE messages (
        id          TEXT PRIMARY KEY,
        session_id  TEXT REFERENCES sessions(id) ON DELETE CASCADE,
        task_id     TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        sender      TEXT NOT NULL,
        recipient   TEXT NOT NULL,
        content     TEXT NOT NULL,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_messages_session ON messages(session_id, created_at);
      CREATE INDEX idx_messages_task ON messages(task_id);

      CREATE TABLE executions (
        id          TEXT PRIMARY KEY,
        task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
        state       TEXT NOT NULL,
        exit_code   INTEGER,
        started_at  TEXT NOT NULL,
        ended_at    TEXT
      );
      CREATE INDEX idx_executions_task ON executions(task_id);

      CREATE TABLE approvals (
        id            TEXT PRIMARY KEY,
        task_id       TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        scope         TEXT NOT NULL,
        status        TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
        requested_at  TEXT NOT NULL,
        decided_at    TEXT
      );
      CREATE INDEX idx_approvals_task_status ON approvals(task_id, status);

      CREATE TABLE dependencies (
        id          TEXT PRIMARY KEY,
        version     TEXT,
        status      TEXT NOT NULL,
        checked_at  TEXT NOT NULL
      );

      CREATE TABLE git_snapshots (
        id            TEXT PRIMARY KEY,
        task_id       TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        branch        TEXT NOT NULL,
        commit_sha    TEXT NOT NULL,
        worktree_path TEXT
      );

      CREATE TABLE settings (
        key         TEXT PRIMARY KEY,
        value_json  TEXT NOT NULL CHECK (json_valid(value_json)),
        updated_at  TEXT NOT NULL
      );

      CREATE TABLE audit_logs (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        action        TEXT NOT NULL,
        target        TEXT,
        timestamp     TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json))
      );
      CREATE INDEX idx_audit_logs_timestamp ON audit_logs(timestamp);
    `,
  },
  {
    version: 2,
    name: 'seed_agents',
    sql: `
      INSERT OR IGNORE INTO agents (id, provider, config_json) VALUES ('claude', 'claude', '{}');
      INSERT OR IGNORE INTO agents (id, provider, config_json) VALUES ('codex', 'codex', '{}');
    `,
  },
  {
    version: 3,
    name: 'chat_and_review',
    sql: `
      ALTER TABLE messages ADD COLUMN workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE;
      ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'message';
      CREATE INDEX idx_messages_workspace ON messages(workspace_id, created_at);

      ALTER TABLE tasks ADD COLUMN description TEXT NOT NULL DEFAULT '';
      ALTER TABLE tasks ADD COLUMN reviewer TEXT;
      ALTER TABLE tasks ADD COLUMN rounds INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN max_rounds INTEGER NOT NULL DEFAULT 3;
      CREATE INDEX idx_tasks_workspace_updated ON tasks(workspace_id, updated_at);
    `,
  },
  {
    version: 4,
    name: 'worktrees',
    sql: `
      CREATE TABLE worktrees (
        id            TEXT PRIMARY KEY,
        workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name          TEXT NOT NULL,
        path          TEXT NOT NULL UNIQUE,
        branch        TEXT NOT NULL,
        base_ref      TEXT NOT NULL,
        base_sha      TEXT NOT NULL,
        agent         TEXT CHECK (agent IN ('claude', 'codex')),
        task_id       TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        status        TEXT NOT NULL CHECK (status IN ('active', 'merged', 'reverted', 'removed')),
        merged_sha    TEXT,
        pre_merge_sha TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX idx_worktrees_workspace ON worktrees(workspace_id, status);
      ALTER TABLE tasks ADD COLUMN worktree_id TEXT REFERENCES worktrees(id) ON DELETE SET NULL;
    `,
  },
  {
    version: 5,
    name: 'workspace_last_opened',
    sql: `
      ALTER TABLE workspaces ADD COLUMN last_opened_at TEXT;
      CREATE INDEX idx_workspaces_last_opened ON workspaces(last_opened_at);
    `,
  },
  {
    // Google Antigravity como terceiro agente: amplia os CHECKs sem perder nenhum registro.
    version: 6,
    name: 'antigravity_agent',
    rebuildsTables: true,
    sql: `
      CREATE TABLE agents_new (
        id          TEXT PRIMARY KEY,
        provider    TEXT NOT NULL CHECK (provider IN ('claude', 'codex', 'antigravity')),
        config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json))
      );
      INSERT INTO agents_new (id, provider, config_json) SELECT id, provider, config_json FROM agents;
      DROP TABLE agents;
      ALTER TABLE agents_new RENAME TO agents;
      INSERT OR IGNORE INTO agents (id, provider, config_json) VALUES ('antigravity', 'antigravity', '{}');

      CREATE TABLE worktrees_new (
        id            TEXT PRIMARY KEY,
        workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name          TEXT NOT NULL,
        path          TEXT NOT NULL UNIQUE,
        branch        TEXT NOT NULL,
        base_ref      TEXT NOT NULL,
        base_sha      TEXT NOT NULL,
        agent         TEXT CHECK (agent IN ('claude', 'codex', 'antigravity')),
        task_id       TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        status        TEXT NOT NULL CHECK (status IN ('active', 'merged', 'reverted', 'removed')),
        merged_sha    TEXT,
        pre_merge_sha TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      INSERT INTO worktrees_new (id, workspace_id, name, path, branch, base_ref, base_sha, agent, task_id, status, merged_sha, pre_merge_sha, created_at, updated_at)
        SELECT id, workspace_id, name, path, branch, base_ref, base_sha, agent, task_id, status, merged_sha, pre_merge_sha, created_at, updated_at FROM worktrees;
      DROP TABLE worktrees;
      ALTER TABLE worktrees_new RENAME TO worktrees;
      CREATE INDEX idx_worktrees_workspace ON worktrees(workspace_id, status);
    `,
  },
  {
    // Catálogo de modelos e estado dos provedores (docs/23-MODELOS-PROVEDORES.md). Nenhuma credencial.
    version: 7,
    name: 'provider_catalog',
    sql: `
      CREATE TABLE provider_models (
        provider       TEXT NOT NULL CHECK (provider IN ('claude', 'codex', 'antigravity')),
        model_id       TEXT NOT NULL,
        label          TEXT NOT NULL,
        efforts_json   TEXT CHECK (efforts_json IS NULL OR json_valid(efforts_json)),
        default_effort TEXT,
        source         TEXT NOT NULL CHECK (source IN ('cli', 'docs', 'observed')),
        hidden         INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
        replacement    TEXT,
        retires_at     TEXT,
        description    TEXT,
        first_seen_at  TEXT NOT NULL,
        last_seen_at   TEXT NOT NULL,
        removed_at     TEXT,
        position       INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (provider, model_id)
      );
      CREATE TABLE provider_sync (
        provider          TEXT PRIMARY KEY CHECK (provider IN ('claude', 'codex', 'antigravity')),
        baseline_at       TEXT,
        last_ok_at        TEXT,
        last_attempt_at   TEXT,
        state             TEXT NOT NULL,
        message           TEXT,
        installed_version TEXT,
        latest_version    TEXT,
        latest_source     TEXT,
        updated_at        TEXT NOT NULL
      );
    `,
  },
  {
    // Pedido do usuário (2026-12-22): as escolhas salvas do Claude Code passam de 5.5 para 5.6, mantendo o esforço.
    // Uma vez só: quem voltar para o 5.5 depois continua no 5.5. Os modelos do Antigravity vêm do `agy` e não mudam.
    version: 8,
    name: 'claude_5_6',
    sql: `
      UPDATE settings SET value_json = replace(replace(replace(replace(value_json,
        '"leadClaude":{"model":"claude-opus-5-5"', '"leadClaude":{"model":"claude-opus-5-6"'),
        '"leadClaude":{"model":"claude-sonnet-5-5"', '"leadClaude":{"model":"claude-sonnet-5-6"'),
        '"claude":{"model":"claude-opus-5-5"', '"claude":{"model":"claude-opus-5-6"'),
        '"claude":{"model":"claude-sonnet-5-5"', '"claude":{"model":"claude-sonnet-5-6"')
      WHERE key = 'orchestrator';
    `,
  },
];
