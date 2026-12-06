/// <reference types="vite/client" />
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { runScheduled } from "../cron";
import { pruneSecurity } from "../security";
import { workspaceEnv } from "../lib/workspaces";

const migrations = Object.entries(import.meta.glob<string>("../../../migrations/*.sql", { eager: true, query: "?raw", import: "default" })).sort();

interface Query {
  sql: string;
  params: SqlStorageValue[];
}

interface QueryResult {
  rows: Record<string, SqlStorageValue>[];
  columns: string[];
  meta: D1Meta;
}

/** チームごとに独立した SQLite。D1 と同じマイグレーションを適用する。 */
export class WorkspaceData extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.transactionSync(() => {
      const sql = ctx.storage.sql;
      sql.exec("CREATE TABLE IF NOT EXISTS workspace_schema (name TEXT PRIMARY KEY)");
      const applied = new Set(sql.exec<{ name: string }>("SELECT name FROM workspace_schema").toArray().map(({ name }) => name));
      for (const [file, source] of migrations) {
        const name = file.split("/").at(-1)!;
        if (applied.has(name)) continue;
        sql.exec(source);
        sql.exec("INSERT INTO workspace_schema (name) VALUES (?)", name);
      }
    });
  }

  private execute(query: Query): QueryResult {
    const start = Date.now();
    const sql = this.ctx.storage.sql;
    const cursor = sql.exec(query.sql, ...query.params);
    const columns = cursor.columnNames;
    const rows = cursor.toArray();
    const { changes, last_row_id } = sql.exec<{ changes: number; last_row_id: number }>(
      "SELECT changes() AS changes, last_insert_rowid() AS last_row_id",
    ).one();
    return {
      rows, columns,
      meta: {
        duration: Date.now() - start, changes, last_row_id, changed_db: cursor.rowsWritten > 0,
        rows_read: cursor.rowsRead, rows_written: cursor.rowsWritten, size_after: sql.databaseSize,
      },
    };
  }

  query(query: Query): QueryResult {
    return this.execute(query);
  }

  batch(queries: Query[]): QueryResult[] {
    return this.ctx.storage.transactionSync(() => queries.map((query) => this.execute(query)));
  }

  async startMaintenance() {
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(nextHour());
  }

  async alarm() {
    const id = this.ctx.id.name;
    if (!id) throw new Error("Workspace ID is missing");
    const env = workspaceEnv(this.env, id, sqlAdapter(this));
    await this.ctx.storage.setAlarm(nextHour());
    await Promise.all([runScheduled(env, { scheduledTime: Date.now() }), pruneSecurity(env)]);
  }
}

const HOUR_MS = 3600_000;
const nextHour = () => (Math.floor(Date.now() / HOUR_MS) + 1) * HOUR_MS;

interface WorkspaceQueries {
  query(query: Query): QueryResult | Promise<QueryResult>;
  batch(queries: Query[]): QueryResult[] | Promise<QueryResult[]>;
}

class WorkspaceStatement implements D1PreparedStatement {
  constructor(readonly driver: WorkspaceQueries, readonly request: Query) {}

  bind(...values: unknown[]): WorkspaceStatement {
    const params = values.map((value) => typeof value === "boolean" ? Number(value) : value) as SqlStorageValue[];
    return new WorkspaceStatement(this.driver, { ...this.request, params });
  }

  async first<T = unknown>(column?: string): Promise<T | null> {
    const { rows } = await this.driver.query(this.request);
    const row = rows[0];
    return (row ? (column === undefined ? row : row[column]) : null) as T | null;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return asD1Result<T>(await this.driver.query(this.request));
  }

  run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.all<T>();
  }

  raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>;
  raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
    const { rows, columns } = await this.driver.query(this.request);
    const values = rows.map((row) => columns.map((column) => row[column]) as T);
    return options?.columnNames ? [columns, ...values] : values;
  }
}

function asD1Result<T>(result: QueryResult): D1Result<T> {
  return { success: true, results: result.rows as T[], meta: { ...result.meta } };
}

export function workspaceDb(binding: DurableObjectNamespace<WorkspaceData>, id: string): Pick<D1Database, "prepare" | "batch"> {
  return sqlAdapter(binding.getByName(id));
}

function sqlAdapter(driver: WorkspaceQueries): Env["DB"] {
  return {
    prepare: (sql) => new WorkspaceStatement(driver, { sql, params: [] }),
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const queries = statements.map((statement) => {
        if (!(statement instanceof WorkspaceStatement) || statement.driver !== driver) throw new Error("Workspace database mismatch");
        return statement.request;
      });
      return (await driver.batch(queries)).map(asD1Result<T>);
    },
  };
}
