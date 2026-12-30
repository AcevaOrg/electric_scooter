/**
 * A stand-in for the Supabase client, used by syncCheck.ts in place of src/lib/supabase.ts. It
 * keeps tables in memory and answers the queries the sync code sends: select with gt/eq/or
 * filters, order, limit and range; and upsert. Like Postgres, it stamps `updated_at` with one
 * time per request (transaction start), in microseconds, written the way PostgREST writes it.
 */
type Row = Record<string, unknown>;
type Result = { data: Row[] | null; error: { message: string; code?: string } | null };

/** Microseconds since 1970 from a timestamp text. */
export function micros(text: string): number {
  const m = /^(.*?:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(text.replace(' ', 'T'));
  if (!m) throw new Error(`Bad timestamp ${text}`);
  let zone = m[3];
  if (/^[+-]\d{2}$/.test(zone)) zone += ':00';
  return Date.parse(m[1] + zone) * 1000 + Number((m[2] || '').padEnd(6, '0'));
}

/** Microseconds as PostgREST writes a timestamptz: trailing zeros of the fraction dropped. */
export function stampText(us: number): string {
  const secs = Math.floor(us / 1e6);
  const frac = String(us % 1e6).padStart(6, '0').replace(/0+$/, '');
  return new Date(secs * 1000).toISOString().slice(0, 19) + (frac ? `.${frac}` : '') + '+00:00';
}

export const server = {
  tables: new Map<string, Row[]>(),
  clock: Date.parse('2026-12-15T10:00:00Z') * 1000,
  offline: false,
  /** Returns why the server refuses a row (like a unique index), or nothing. */
  refuse: (_table: string, _row: Row): string | undefined => undefined,
  /** Called after a page of a select is answered. */
  afterPage: (_table: string, _page: number) => {},
  /** Called when an upsert arrives, before it is applied (may be async). */
  beforeUpsert: async (_table: string, _rows: Row[]) => {},
  selects: 0,
  upserts: 0,
  /** showroom_push calls (one transaction each). */
  pushes: 0,
  /** What showroom_schema_version answers (3 = has showroom_push). */
  version: 2,
  /** The vendor's ON / OFF switch (APP_KILL_SWITCH.sql): installed, and its state. */
  switchInstalled: true,
  switchOn: true,
  switchMessage: 'Turned off by the vendor.',
  now(stepUs = 1137): string {
    this.clock += stepUs;
    return stampText(this.clock);
  },
  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  },
  reset() {
    this.tables.clear();
    this.offline = false;
    this.refuse = () => undefined;
    this.afterPage = () => {};
    this.beforeUpsert = async () => {};
    this.selects = 0;
    this.upserts = 0;
    this.pushes = 0;
    this.version = 2;
    this.switchInstalled = true;
    this.switchOn = true;
  },
};

function compare(col: string, a: unknown, b: unknown): number {
  if (col === 'updated_at' || col === 'created_at') return Math.sign(micros(String(a)) - micros(String(b)));
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

type Test = (r: Row) => boolean;

function test(col: string, op: string, value: string): Test {
  switch (op) {
    case 'gt':
      return (r) => compare(col, r[col], value) > 0;
    case 'eq':
      return (r) => compare(col, r[col], value) === 0;
    case 'lt':
      return (r) => compare(col, r[col], value) < 0;
    default:
      throw new Error(`Operator ${op} is not known to the stand-in`);
  }
}

/** Splits a PostgREST logic list at its top-level commas (not inside quotes or brackets). */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (quoted || depth !== 0) throw new Error(`PostgREST would refuse this filter: ${text}`);
  parts.push(text.slice(start));
  return parts;
}

/** Parses `col.op.value`, `and(...)` and `or(...)` the way PostgREST reads a logic tree. */
function parseLogic(item: string): Test {
  const group = /^(and|or)\((.*)\)$/.exec(item);
  if (group) {
    const tests = splitTop(group[2]).map(parseLogic);
    return group[1] === 'and' ? (r) => tests.every((t) => t(r)) : (r) => tests.some((t) => t(r));
  }
  const m = /^([a-z_]+)\.([a-z]+)\.(.*)$/.exec(item);
  if (!m) throw new Error(`PostgREST would refuse this filter: ${item}`);
  let value = m[3];
  if (value.startsWith('"')) {
    if (!value.endsWith('"') || value.length < 2) throw new Error(`Unclosed quote in ${item}`);
    value = value.slice(1, -1).replace(/\\(.)/g, '$1');
  } else if (/[,.:()]/.test(value)) {
    // Unquoted reserved characters change the meaning of the filter in PostgREST.
    throw new Error(`Value with reserved characters must be quoted: ${item}`);
  }
  return test(m[1], m[2], value);
}

class Query implements PromiseLike<Result> {
  private tests: Test[] = [];
  private orders: Array<[string, boolean]> = [];
  private from = 0;
  private to = Infinity;
  private one = false;
  constructor(private table: string) {}
  select() {
    return this;
  }
  gt(col: string, value: string) {
    this.tests.push(test(col, 'gt', value));
    return this;
  }
  eq(col: string, value: string) {
    this.tests.push(test(col, 'eq', value));
    return this;
  }
  or(filters: string) {
    this.tests.push(parseLogic(`or(${filters})`));
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push([col, opts?.ascending !== false]);
    return this;
  }
  limit(n: number) {
    this.to = this.from + n - 1;
    return this;
  }
  maybeSingle() {
    this.one = true;
    return this;
  }
  range(a: number, b: number) {
    this.from = a;
    this.to = b;
    return this;
  }
  private run(): Result {
    if (server.offline) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
    let rows = server.rows(this.table).filter((r) => this.tests.every((t) => t(r)));
    rows = rows.slice().sort((a, b) => {
      for (const [col, asc] of this.orders) {
        const c = compare(col, a[col], b[col]);
        if (c) return asc ? c : -c;
      }
      return 0;
    });
    const page = rows.slice(this.from, this.to + 1).map((r) => ({ ...r }));
    server.afterPage(this.table, server.selects++);
    if (this.one) return { data: (page[0] ?? null) as unknown as Row[], error: null };
    return { data: page, error: null };
  }
  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve()
      .then(() => this.run())
      .then(ok, bad);
  }
}

const INSERT_ONLY = new Set(['payments', 'audit_log']);

/** Saves rows with one stamp, like one Postgres statement in one transaction. */
function apply(table: string, rows: Row[], ignoreDuplicates: boolean, stamp: string) {
  const list = server.rows(table);
  for (const r of rows) {
    const at = list.findIndex((x) => x.id === r.id);
    if (at >= 0 && ignoreDuplicates) continue;
    const saved = { ...r, updated_at: stamp, created_at: r.created_at || stamp };
    if (at >= 0) list[at] = saved;
    else list.push(saved);
  }
}

/** While the vendor's switch is OFF the lock policy refuses every write, as Postgres words it. */
function switchedOff(table: string) {
  if (!server.switchInstalled || server.switchOn) return null;
  return { data: null, error: { message: `new row violates row-level security policy "App must be enabled" for table "${table}"`, code: '42501' } };
}

/** The app_control row, as `select('is_enabled, message').eq('id', 1).maybeSingle()` returns it. */
async function readSwitchRow() {
  if (server.offline) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
  if (!server.switchInstalled) {
    return { data: null, error: { message: "Could not find the table 'public.app_control' in the schema cache", code: 'PGRST205' } };
  }
  return { data: { is_enabled: server.switchOn, message: server.switchMessage }, error: null };
}

/** showroom_push: every row of every table in one transaction; one refused row and nothing is saved. */
async function push(changes: Array<{ table: string; rows: Row[] }>) {
  await server.beforeUpsert('showroom_push', changes.flatMap((c) => c.rows));
  server.pushes++;
  if (server.offline) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
  const locked = switchedOff(changes[0]?.table || 'settings');
  if (locked) return locked;
  for (const c of changes) {
    for (const r of c.rows) {
      const why = server.refuse(c.table, r);
      if (why) return { data: null, error: { message: why, code: '23505' } };
    }
  }
  const stamp = server.now();
  for (const c of changes) apply(c.table, c.rows, INSERT_ONLY.has(c.table), stamp);
  return { data: null, error: null };
}

async function upsert(table: string, rows: Row[], opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
  await server.beforeUpsert(table, rows);
  server.upserts++;
  if (server.offline) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
  const locked = switchedOff(table);
  if (locked) return locked;
  for (const r of rows) {
    const why = server.refuse(table, r);
    // One refused row fails the whole request, as in Postgres.
    if (why) return { data: null, error: { message: why, code: '23505' } };
  }
  apply(table, rows, !!opts.ignoreDuplicates, server.now());
  return { data: null, error: null };
}

export const supabase = {
  from(table: string) {
    if (table === 'app_control') {
      return { select: () => ({ eq: () => ({ maybeSingle: readSwitchRow }) }) };
    }
    return {
      select: () => new Query(table),
      upsert: (rows: Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => upsert(table, rows, opts),
    };
  },
  async rpc(name: string, args?: { changes?: Array<{ table: string; rows: Row[] }> }) {
    if (name === 'showroom_schema_version') return { data: server.version, error: null };
    if (name === 'showroom_push') {
      if (server.version < 3) return { data: null, error: { message: 'Could not find the function public.showroom_push', code: 'PGRST202' } };
      return push(args?.changes || []);
    }
    return { data: null, error: { message: `Unknown function ${name}` } };
  },
};

export function getCloudWriteActivity() {
  return { writesInFlight: 0, lastWriteStartedAt: 0 };
}
