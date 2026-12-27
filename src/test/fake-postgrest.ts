// In-memory stand-in for the slice of PostgREST this app talks to. Working at
// the HTTP level (rather than mocking supabase-js) means tests exercise the
// real client, real query strings and real cache/queue code. The constraints
// below mirror the live schema, because several bugs only show up when the
// server rejects a write.

export type Row = Record<string, unknown>
export type Tables = Record<string, Row[]>

export type FakeRequest = { method: string; url: string; headers: Record<string, string>; body?: string }
export type FakeResponse = { status: number; headers: Record<string, string>; body: string | null }

type SelectNode = { name: string; inner: boolean; children: SelectNode[] | null }

const RELATIONS: Record<string, Record<string, { table: string; many: boolean; local: string; foreign: string }>> = {
  routines: {
    routine_exercises: { table: "routine_exercises", many: true, local: "id", foreign: "routine_id" },
  },
  workouts: {
    workout_exercises: { table: "workout_exercises", many: true, local: "id", foreign: "workout_id" },
  },
  workout_exercises: {
    exercises: { table: "exercises", many: false, local: "exercise_id", foreign: "id" },
    workouts: { table: "workouts", many: false, local: "workout_id", foreign: "id" },
    sets: { table: "sets", many: true, local: "id", foreign: "workout_exercise_id" },
  },
  personal_records: {
    exercises: { table: "exercises", many: false, local: "exercise_id", foreign: "id" },
  },
  pr_history: {
    exercises: { table: "exercises", many: false, local: "exercise_id", foreign: "id" },
  },
}

const VIEWS = ["personal_records", "pr_history"]

const CASCADES: Record<string, { table: string; column: string }[]> = {
  workouts: [{ table: "workout_exercises", column: "workout_id" }],
  workout_exercises: [{ table: "sets", column: "workout_exercise_id" }],
  routines: [{ table: "routine_exercises", column: "routine_id" }],
}

const UNIQUE: Record<string, { columns: string[]; where?: (r: Row) => boolean }[]> = {
  workouts: [{ columns: ["id"] }, { columns: ["user_id"], where: (r) => r.ended_at == null }],
  workout_exercises: [{ columns: ["id"] }, { columns: ["workout_id", "position"] }],
  sets: [{ columns: ["id"] }, { columns: ["workout_exercise_id", "set_number"] }],
  exercises: [{ columns: ["id"] }],
  routines: [{ columns: ["id"] }, { columns: ["user_id", "position"] }],
  routine_exercises: [{ columns: ["routine_id", "position"] }],
}

function splitTop(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ""
  for (const ch of s) {
    if (ch === "(") depth++
    if (ch === ")") depth--
    if (ch === "," && depth === 0) { out.push(cur); cur = "" } else cur += ch
  }
  if (cur) out.push(cur)
  return out
}

function parseSelect(s: string): SelectNode[] {
  return splitTop(s.replace(/\s/g, "")).map((part) => {
    const open = part.indexOf("(")
    if (open === -1) return { name: part, inner: false, children: null }
    const [name, hint] = part.slice(0, open).split("!")
    return { name, inner: hint === "inner", children: parseSelect(part.slice(open + 1, -1)) }
  })
}

function comparable(v: unknown): string | number {
  if (typeof v === "number") return v
  const s = String(v)
  return /^\d{4}-\d\d-\d\dT/.test(s) ? new Date(s).getTime() : s
}

function matches(value: unknown, expr: string): boolean {
  if (expr.startsWith("not.")) return !matches(value, expr.slice(4))
  const dot = expr.indexOf(".")
  const op = expr.slice(0, dot)
  const arg = expr.slice(dot + 1)
  switch (op) {
    case "is": return arg === "null" ? value == null : String(value) === arg
    case "eq": return String(value) === arg
    case "neq": return String(value) !== arg
    case "gte": return comparable(value) >= comparable(arg)
    case "lt": return comparable(value) < comparable(arg)
    case "in": return arg.slice(1, -1).split(",").map((a) => a.replace(/^"|"$/g, "")).includes(String(value))
    default: throw new Error(`fake-postgrest: unsupported operator "${op}"`)
  }
}

export class FakePostgrest {
  tables: Tables
  log: { method: string; table: string; url: string }[] = []
  latencyMs = 0
  // Real projects cap every response, silently. 1,000 is Supabase's default.
  maxRows = 1000
  private holds: { match: (r: FakeRequest) => boolean; gate: Promise<void> }[] = []

  constructor(tables: Tables) {
    this.tables = {
      exercises: [], exercise_overrides: [], routines: [], routine_exercises: [],
      workouts: [], workout_exercises: [], sets: [], profiles: [], ...tables,
    }
  }

  // Park matching responses until the returned function is called. The rows are
  // read before parking, so this reproduces a stale response landing late.
  hold(match: (r: FakeRequest) => boolean): () => void {
    let release!: () => void
    const entry = { match, gate: new Promise<void>((r) => { release = r }) }
    this.holds.push(entry)
    return () => { this.holds = this.holds.filter((h) => h !== entry); release() }
  }

  count(method: string, table: string) {
    return this.log.filter((r) => r.method === method && r.table === table).length
  }

  async handle(req: FakeRequest): Promise<FakeResponse> {
    const url = new URL(req.url)
    const table = url.pathname.replace(/^.*\/rest\/v1\//, "")
    this.log.push({ method: req.method, table, url: decodeURIComponent(url.search) })
    const gates = this.holds.filter((h) => h.match(req)).map((h) => h.gate)
    const res = this.respond(req, url, table)
    if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs))
    await Promise.all(gates)
    return res
  }

  private rows(table: string): Row[] {
    if (!VIEWS.includes(table)) return this.tables[table]
    const lifts = this.tables.sets.flatMap((s) => {
      const we = this.tables.workout_exercises.find((x) => x.id === s.workout_exercise_id)
      const w = we && this.tables.workouts.find((x) => x.id === we.workout_id)
      const kg = Number(s.weight_kg)
      const reps = Number(s.reps)
      if (!we || !w || !s.done || reps <= 0 || kg <= 0) return []
      const est = reps <= 1 ? kg : reps <= 10 ? (kg * 36) / (37 - reps) : kg * (1 + reps / 30)
      return [{
        user_id: w.user_id, exercise_id: we.exercise_id, weight_kg: kg, reps,
        estimated_1rm: est, achieved_at: w.started_at,
      }]
    })
    // Oldest first, and each workout's best lift first, so a lift is a record
    // exactly when it beats everything before it.
    lifts.sort((x, y) => String(x.achieved_at).localeCompare(String(y.achieved_at)) || y.estimated_1rm - x.estimated_1rm)
    const best = new Map<unknown, Row>()
    const history = lifts.filter((lift) => {
      if (lift.estimated_1rm <= Number(best.get(lift.exercise_id)?.estimated_1rm ?? 0)) return false
      best.set(lift.exercise_id, lift)
      return true
    })
    return table === "pr_history" ? history : [...best.values()]
  }

  // `params` holds filters addressed to embedded tables ("sets.done",
  // "sets.limit"): they narrow the embedded rows, and an !inner embed left with
  // none drops its parent.
  private embed(table: string, row: Row, select: SelectNode[], params: [string, string][]): Row | null {
    const out: Row = {}
    for (const node of select) {
      if (node.name === "*") { Object.assign(out, row); continue }
      if (!node.children) { out[node.name] = row[node.name] ?? null; continue }
      const rel = RELATIONS[table]?.[node.name]
      if (!rel) throw new Error(`fake-postgrest: no relation ${table} -> ${node.name}`)
      const own = params
        .filter(([k]) => k.startsWith(`${node.name}.`))
        .map(([k, v]): [string, string] => [k.slice(node.name.length + 1), v])
      const limit = own.find(([k]) => k === "limit")?.[1]
      const kids = this.rows(rel.table)
        .filter((k) => k[rel.foreign] === row[rel.local])
        .filter((k) => own.every(([c, v]) => c === "limit" || c.includes(".") || matches(k[c], v)))
        .map((k) => this.embed(rel.table, k, node.children!, own))
        .filter((k): k is Row => k !== null)
        .slice(0, limit ? Number(limit) : undefined)
      if (node.inner && kids.length === 0) return null
      out[node.name] = rel.many ? kids : (kids[0] ?? null)
    }
    return out
  }

  private lookup(table: string, row: Row, path: string): unknown {
    const [head, ...rest] = path.split(".")
    if (rest.length === 0) return row[head]
    const rel = RELATIONS[table][head]
    const parent = this.rows(rel.table).find((k) => k[rel.foreign] === row[rel.local])
    return parent ? this.lookup(rel.table, parent, rest.join(".")) : null
  }

  private violated(table: string, candidate: Row, self?: Row): string | null {
    for (const u of UNIQUE[table] ?? []) {
      if (u.where && !u.where(candidate)) continue
      const clash = this.tables[table].some((r) =>
        r !== self && (!u.where || u.where(r)) && u.columns.every((c) => r[c] === candidate[c]))
      if (clash) return `duplicate key value violates unique constraint "${table}_${u.columns[0] === "id" ? "pkey" : `${u.columns.join("_")}_key`}"`
    }
    return null
  }

  private remove(table: string, row: Row) {
    this.tables[table] = this.tables[table].filter((r) => r !== row)
    for (const c of CASCADES[table] ?? []) {
      for (const kid of this.tables[c.table].filter((k) => k[c.column] === row.id)) this.remove(c.table, kid)
    }
  }

  private respond(req: FakeRequest, url: URL, table: string): FakeResponse {
    const json = (status: number, body: unknown, headers: Record<string, string> = {}): FakeResponse => ({
      status,
      headers: { "content-type": "application/json", ...headers },
      body: req.method === "HEAD" || body === null ? null : JSON.stringify(body),
    })
    if (table === "rpc/update_routine_with_exercises") {
      const p = JSON.parse(req.body ?? "{}")
      const routine = this.tables.routines.find((r) => r.id === p.p_routine_id)
      if (!routine) return json(400, { message: "Routine not found or not owned by current user" })
      Object.assign(routine, { name: p.p_name, description: p.p_description, schedule: p.p_schedule, color: p.p_color })
      this.tables.routine_exercises = this.tables.routine_exercises
        .filter((re) => re.routine_id !== routine.id)
        .concat(p.p_exercises.map((e: Row) => ({ id: crypto.randomUUID(), routine_id: routine.id, ...e })))
      return json(204, null)
    }
    if (!VIEWS.includes(table) && !this.tables[table]) return json(404, { message: `unknown table ${table}` })

    const params = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "offset", "columns", "on_conflict"].includes(k))
    const filtered = this.rows(table).filter((r) => params.every(([k, v]) => k.includes(".") || matches(r[k], v)))
    const prefer = req.headers.prefer ?? ""

    if (req.method === "GET" || req.method === "HEAD") {
      const select = parseSelect(url.searchParams.get("select") ?? "*")
      const rows = filtered.slice()
      const order = url.searchParams.get("order")
      if (order) {
        const [col, dir] = splitTop(order)[0].split(/\.(?=asc|desc)/)
        const path = col.replace(/^(\w+)\((\w+)\)$/, "$1.$2")
        rows.sort((a, b) => {
          const x = comparable(this.lookup(table, a, path))
          const y = comparable(this.lookup(table, b, path))
          return (x < y ? -1 : x > y ? 1 : 0) * (dir?.startsWith("desc") ? -1 : 1)
        })
      }
      const all = rows.map((r) => this.embed(table, r, select, params)).filter((r) => r !== null)
      const offset = Number(url.searchParams.get("offset") ?? 0)
      const limit = Math.min(Number(url.searchParams.get("limit") ?? Infinity), this.maxRows)
      const out = all.slice(offset, offset + limit)
      const range = { "content-range": `${out.length ? `${offset}-${offset + out.length - 1}` : "*"}/${all.length}` }
      if ((req.headers.accept ?? "").includes("vnd.pgrst.object")) {
        return out.length === 1 ? json(200, out[0], range) : json(406, { code: "PGRST116", message: "not a single row" })
      }
      return json(200, out, range)
    }

    if (req.method === "POST") {
      const parsed = JSON.parse(req.body ?? "[]") as Row | Row[]
      const incoming = Array.isArray(parsed) ? parsed : [parsed]
      const conflict = url.searchParams.get("on_conflict")?.split(",")
      for (const row of incoming) {
        const existing = conflict && prefer.includes("merge-duplicates")
          ? this.tables[table].find((r) => conflict.every((c) => r[c] === row[c]))
          : undefined
        const message = this.violated(table, { ...existing, ...row }, existing)
        if (message) return json(409, { code: "23505", message })
        if (existing) Object.assign(existing, row)
        else this.tables[table].push(row)
      }
      return json(201, null)
    }

    if (req.method === "PATCH") {
      const patch = JSON.parse(req.body ?? "{}") as Row
      for (const row of filtered) {
        const message = this.violated(table, { ...row, ...patch }, row)
        if (message) return json(409, { code: "23505", message })
        Object.assign(row, patch)
      }
      return prefer.includes("return=representation") ? json(200, filtered) : json(204, null)
    }

    if (req.method === "DELETE") {
      for (const row of filtered) this.remove(table, row)
      return json(204, null)
    }
    return json(405, { message: "method not allowed" })
  }
}
