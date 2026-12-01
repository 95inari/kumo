import { z } from "zod";
import type { DbProperty, User } from "../../shared/types";
import type { Env } from "../env";
import { loadProperties } from "../routes/databases";

const text = z.string().min(1).max(4000);
const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
export const fieldsSchema = z.array(z.object({
  property: z.string().min(1).max(200).describe("Column ID or exact column name from fetch(database ID)."),
  value: z.union([text, z.number(), z.boolean(), z.array(text).max(50),
    z.object({ start: date, end: date.nullable().optional() }), z.null()]),
})).max(30).describe("Only fields to set. Use null to clear. Person accepts 'me', a user ID, exact name or email. Options accept IDs or exact names.");
type Field = z.infer<typeof fieldsSchema>[number];

const writableTypes = new Set(["text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "person"]);

export function describeColumns(columns: DbProperty[]) {
  return columns.map(({ id, name, type, config }) => ({
    id, name, type, writable: writableTypes.has(type),
    ...(config.options ? { options: config.options.map(({ id, name }) => ({ id, name })) } : {}),
  }));
}

function named<T extends { id: string; name: string }>(items: T[], key: string, kind: string): T {
  const byId = items.find((item) => item.id === key);
  if (byId) return byId;
  const matches = items.filter((item) => item.name === key);
  if (matches.length !== 1) throw new Error(`Unknown or ambiguous ${kind}: ${key}. Use its ID.`);
  return matches[0];
}

async function fieldValue(env: Env, user: User, column: DbProperty, value: Field["value"]): Promise<unknown> {
  if (!writableTypes.has(column.type)) throw new Error(`The ${column.type} column "${column.name}" cannot be set with this tool.`);
  if (value === null) return null;
  const strings = Array.isArray(value) ? value : typeof value === "string" ? [value] : null;
  switch (column.type) {
    case "select": case "status":
      if (typeof value === "string") return named(column.config.options ?? [], value, "option").id;
      break;
    case "multi_select":
      if (strings) return [...new Set(strings.map((v) => named(column.config.options ?? [], v, "option").id))];
      break;
    case "person": {
      if (!strings) break;
      // One directory lookup per field, including when several people share a name.
      const { results } = await env.DB.prepare(
        "SELECT id, name, email FROM users WHERE disabled = 0 AND (id IN (SELECT value FROM json_each(?1)) OR name IN (SELECT value FROM json_each(?1)) OR email IN (SELECT lower(value) FROM json_each(?1)))",
      ).bind(JSON.stringify(strings)).all<{ id: string; name: string; email: string }>();
      return [...new Set(strings.map((v) => v === "me" ? user.id : (results.find((u) => u.email === v.toLowerCase()) ?? named(results, v, "member")).id))];
    }
    case "date": {
      if (typeof value === "string" && date.safeParse(value).success) return { start: value, end: null };
      if (typeof value === "object" && !Array.isArray(value) && "start" in value) {
        if (value.end && Date.parse(value.end) < Date.parse(value.start)) break;
        return { start: value.start, end: value.end ?? null };
      }
      break;
    }
    case "checkbox": if (typeof value === "boolean") return value; break;
    case "number": if (typeof value === "number") return value; break;
    case "url":
      if (typeof value === "string" && URL.canParse(value) && ["https:", "http:"].includes(new URL(value).protocol)) return value;
      break;
    default:
      if (typeof value === "string") return value;
  }
  throw new Error(`Invalid ${column.type} value for "${column.name}".`);
}

export async function recordValues(env: Env, user: User, databaseId: string, fields: Field[]) {
  const values: Record<string, unknown> = Object.create(null);
  if (!fields.length) return values;
  const columns = await loadProperties(env, databaseId);
  for (const field of fields) {
    const column = named(columns, field.property, "column");
    if (column.id in values) throw new Error(`Column "${column.name}" was provided twice.`);
    values[column.id] = await fieldValue(env, user, column, field.value);
  }
  return values;
}

/** Only expose the row fields described by the MCP interface. Linked private pages and files stay out of results. */
export async function readFields(env: Env, columns: DbProperty[], values: Record<string, unknown>) {
  const fields = columns.filter((col) => writableTypes.has(col.type) && values[col.id] != null);
  const people = fields.filter((col) => col.type === "person").flatMap((col) => [values[col.id]].flat());
  const users = people.length ? (await env.DB.prepare("SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(people)).all<{ id: string; name: string }>()).results : [];
  return fields.map((col) => {
    const value = values[col.id];
    const label = (v: unknown) => col.config.options?.find((option) => option.id === v)?.name ?? v;
    let display = value;
    if (col.type === "person") display = [value].flat().map((v) => users.find((u) => u.id === v)?.name ?? v);
    if (col.type === "status" || col.type === "select") display = label(value);
    if (col.type === "multi_select" && Array.isArray(value)) display = value.map(label);
    return { property: col.id, name: col.name, type: col.type, value, display };
  });
}
