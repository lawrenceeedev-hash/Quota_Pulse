import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class AppDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS todos (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo',
        priority TEXT NOT NULL DEFAULT 'p2',
        cost_tier TEXT NOT NULL DEFAULT 'medium',
        category TEXT NOT NULL DEFAULT 'fullstack',
        assigned_provider_id TEXT,
        preferred_model TEXT,
        workspace_path TEXT,
        due_date TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        pomodoro_count INTEGER NOT NULL DEFAULT 0,
        pomodoro_minutes INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_todos_status_sort
        ON todos (status, sort_order, created_at);

      CREATE TABLE IF NOT EXISTS custom_providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        subtitle TEXT,
        kind TEXT NOT NULL,
        base_url TEXT NOT NULL,
        endpoint_path TEXT,
        api_key TEXT,
        auth_header TEXT NOT NULL DEFAULT 'Authorization',
        auth_prefix TEXT NOT NULL DEFAULT 'Bearer ',
        website_url TEXT,
        accent_color TEXT NOT NULL DEFAULT '#38bdf8',
        enabled INTEGER NOT NULL DEFAULT 1,
        poll_interval_sec INTEGER NOT NULL DEFAULT 180,
        field_mapping_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quota_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id TEXT NOT NULL,
        status TEXT NOT NULL,
        primary_remaining_percent REAL,
        primary_remaining_amount REAL,
        snapshot_json TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_quota_history_provider_time
        ON quota_history (provider_id, recorded_at);

      CREATE TABLE IF NOT EXISTS todo_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        todo_id TEXT,
        todo_title TEXT NOT NULL,
        event_type TEXT NOT NULL,
        detail_json TEXT,
        event_date TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_todo_events_date
        ON todo_events (event_date, created_at);

      CREATE TABLE IF NOT EXISTS work_logs (
        id TEXT PRIMARY KEY,
        todo_id TEXT,
        content TEXT NOT NULL,
        log_date TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_work_logs_date
        ON work_logs (log_date, created_at);

      CREATE TABLE IF NOT EXISTS work_summaries (
        id TEXT PRIMARY KEY,
        period_type TEXT NOT NULL,
        period_key TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        title TEXT NOT NULL,
        markdown TEXT NOT NULL,
        model_used TEXT NOT NULL,
        file_path TEXT,
        evidence_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(period_type, period_key)
      );

      CREATE INDEX IF NOT EXISTS idx_work_summaries_type_key
        ON work_summaries (period_type, period_key DESC);

      CREATE TABLE IF NOT EXISTS music_links (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT '网页',
        tag TEXT NOT NULL DEFAULT '专注编码',
        pinned INTEGER NOT NULL DEFAULT 0,
        play_count INTEGER NOT NULL DEFAULT 0,
        last_played_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_music_links_pinned_created
        ON music_links (pinned DESC, last_played_at DESC, created_at DESC);

      CREATE TABLE IF NOT EXISTS skipped_summaries (
        period_type TEXT NOT NULL,
        period_key TEXT NOT NULL,
        skipped_at TEXT NOT NULL,
        PRIMARY KEY (period_type, period_key)
      );

      CREATE TABLE IF NOT EXISTS pomodoro_sessions (
        id TEXT PRIMARY KEY,
        todo_id TEXT,
        todo_title TEXT,
        mode TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        session_date TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_date
        ON pomodoro_sessions (session_date, completed_at DESC);

      CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_todo
        ON pomodoro_sessions (todo_id, completed_at DESC);
    `);

    // Idempotent schema migration for existing app.db files
    const cols = this.db
      .prepare('PRAGMA table_info(todos)')
      .all() as unknown as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'workspace_path')) {
      this.db.exec('ALTER TABLE todos ADD COLUMN workspace_path TEXT;');
    }
    if (!cols.some((c) => c.name === 'pomodoro_count')) {
      this.db.exec('ALTER TABLE todos ADD COLUMN pomodoro_count INTEGER NOT NULL DEFAULT 0;');
    }
    if (!cols.some((c) => c.name === 'pomodoro_minutes')) {
      this.db.exec('ALTER TABLE todos ADD COLUMN pomodoro_minutes INTEGER NOT NULL DEFAULT 0;');
    }
  }

  public recordQuotaSnapshot(
    providerId: string,
    status: string,
    primaryRemainingPercent: number | null,
    primaryRemainingAmount: number | null,
    snapshotJson: string,
    recordedAt: string,
  ): void {
    const stmt = this.db.prepare(`
      INSERT INTO quota_history (
        provider_id, status, primary_remaining_percent,
        primary_remaining_amount, snapshot_json, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      providerId,
      status,
      primaryRemainingPercent,
      primaryRemainingAmount,
      snapshotJson,
      recordedAt,
    );
  }

  public close(): void {
    this.db.close();
  }
}
