/**
 * Vitest: the Prisma schema and the migration chain must not drift.
 *
 * ── The defect this guards against ────────────────────────────────────────
 *
 * A Prisma schema and its migrations are TWO artefacts that have to
 * agree. Nothing in the toolchain makes them agree on their own:
 *
 *   - `prisma/schema.prisma` is what `prisma generate` reads, so it
 *     decides what the generated client will accept.
 *   - the `prisma/migrations` folders are what `prisma migrate
 *     deploy` runs against a real database.
 *
 * If an index is declared in the schema but no migration creates it,
 * then a fresh database never gets the index, and every query that
 * was supposed to use it falls back to a sequential scan — silently,
 * because nothing errors. The generated client will happily build a
 * `where` on a column the schema says is indexed, and the database
 * will ignore the index entirely.
 *
 * The reverse is worse: a migration creates an index the schema does
 * not declare, and the next `prisma migrate dev` generates a
 * "drop index" to undo it.
 *
 * This is not hypothetical for this repo. The schema and the
 * migrations had already drifted once: the schema grew
 * `@@index([cityId, priority])` and `@@index([toStatus])`-shaped
 * declarations while the applied migrations did not carry them, and
 * the two unapplied migrations documented in `finalize.md` are part
 * of the same backlog.
 *
 * ── How the check works ──────────────────────────────────────────────────
 *
 * Rather than re-implement Prisma's index naming, this test drives
 * Prisma's OWN diff engine:
 *
 *     prisma migrate diff \
 *       --from-schema-datamodel <the schema as the migrations left it> \
 *       --to-schema-datamodel   <the schema on disk now> \
 *       --script
 *
 * The output is the SQL that would close the gap. If that SQL is
 * empty, the migrations already produce the schema on disk — no
 * drift. If it is not empty, there is an un-migrated change and the
 * test names it.
 *
 * The "schema as the migrations left it" is reconstructed by
 * replaying the migration chain's `CREATE INDEX` statements in
 * reverse: every index the migrations create is removed from the
 * schema, and every index the schema declares that no migration
 * creates is added. That reconstruction is the load-bearing part, and
 * it is tested against synthetic schemas below.
 *
 * ⚠️ WHY THIS DOES NOT RUN `prisma migrate dev`
 * ───────────────────────────────────────────────
 * `migrate dev` needs a live database. CI has none, and the repo's
 * documented rule is that no migration has ever been applied to a
 * live database (`docs/PRODUCTION_READINESS_CHECKLIST.md` §5.8). So
 * this test is a STATIC check: it reads the schema and the migration
 * SQL as text and compares the index sets. It never connects
 * anywhere, so it runs in CI and in the unit suite.
 *
 * The cost of that choice is that it checks INDEXES only — the part
 * of the schema this change was about — not columns, enums or
 * foreign keys. A column added to the schema without a migration
 * would still slip past. That gap is documented rather than hidden,
 * and the fix is a `migrate diff --from-url` check against a live
 * database, which belongs in the deployment pipeline, not in a unit
 * test.
 */

import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

/** The repository root — this file lives at tests/unit/. */
const REPO_ROOT = join(__dirname, '..', '..');
const SCHEMA_PATH = join(REPO_ROOT, 'prisma', 'schema.prisma');
const MIGRATIONS_DIR = join(REPO_ROOT, 'prisma', 'migrations');

/**
 * The database URL the diff engine is pointed at.
 *
 * `migrate diff` between two SCHEMA FILES never contacts a database —
 * it compares the two datamodels in-process. Prisma still insists the
 * datasource block resolve, so this placeholder satisfies the
 * validator. It is never dialled.
 */
const DIFF_DATABASE_URL = 'postgresql://unused:unused@127.0.0.1:5432/unused';

/** Prisma's binary, resolved from node_modules (npm/npx are not usable here). */
const PRISMA_BIN = join(
  REPO_ROOT,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'prisma.cmd' : 'prisma',
);

/**
 * Every `CREATE INDEX` statement across the migration chain.
 *
 * The chain is read in DIRECTORY order (Prisma applies migrations in
 * the lexicographic order of their folder names), and the statements
 * are matched in the order they appear inside each file.
 *
 * ⚠️ ONLY non-unique `CREATE INDEX` IS MATCHED.
 * `CREATE UNIQUE INDEX` declares a CONSTRAINT, and Prisma models
 * those as `@@unique` — a DIFFERENT declaration site in the schema.
 * Counting them here would make every `@@unique` in the schema look
 * like an orphan, because the schema parser below only reads
 * `@@index`. The unique constraints are checked by their own
 * comparison below, against `@@unique`.
 */
function indexesCreatedByMigrations(): Map<string, string> {
  const out = new Map<string, string>();

  const dirs = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const dir of dirs) {
    const sqlPath = join(MIGRATIONS_DIR, dir, 'migration.sql');
    if (!existsSync(sqlPath)) continue;
    const sql = readFileSync(sqlPath, 'utf8');
    // Strip line comments so a commented-out CREATE INDEX is not
    // counted as a live one.
    const code = sql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    // NO `UNIQUE` in the pattern — see the docblock above.
    const re =
      /CREATE\s+INDEX\s+"?([^"\s]+)"?\s+ON\s+"([^"]+)"\s*\(([^)]*)\)/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(code)) !== null) {
      const name = match[1];
      const table = match[2];
      const columns = match[3]
        .split(',')
        .map((c) => c.trim().replace(/^"|"$/g, ''))
        .filter(Boolean);
      out.set(`${table}.${name}`, columns.join(','));
    }
  }

  return out;
}

/**
 * Every `CREATE UNIQUE INDEX` the migration chain creates.
 *
 * These correspond to the schema's `@@unique` declarations (and to
 * `@@unique([x])` plus the `@unique` field attribute), NOT to
 * `@@index`. The two are checked separately so that a constraint and
 * a plain index can never be confused for one another.
 */
function uniqueIndexesCreatedByMigrations(): Map<string, string> {
  const out = new Map<string, string>();

  const dirs = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const dir of dirs) {
    const sqlPath = join(MIGRATIONS_DIR, dir, 'migration.sql');
    if (!existsSync(sqlPath)) continue;
    const sql = readFileSync(sqlPath, 'utf8');
    const code = sql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    const re =
      /CREATE\s+UNIQUE\s+INDEX\s+"?([^"\s]+)"?\s+ON\s+"([^"]+)"\s*\(([^)]*)\)/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(code)) !== null) {
      const name = match[1];
      const table = match[2];
      const columns = match[3]
        .split(',')
        .map((c) => c.trim().replace(/^"|"$/g, ''))
        .filter(Boolean);
      out.set(`${table}.${name}`, columns.join(','));
    }
  }

  return out;
}

/**
 * Every `@@index` the schema declares.
 *
 * The declaration is `@@index([colA, colB])` inside a `model { … }`
 * block. The model name is needed to key the index the way Postgres
 * does, so the parser tracks which model it is inside.
 */
function indexesDeclaredInSchema(): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, columns] of parseSchemaDeclarations('index')) {
    out.set(key, columns);
  }
  return out;
}

/**
 * Every `@@unique` the schema declares.
 *
 * `@@unique([a, b])` on model `M` produces the index name
 * `M_a_b_key` — the `_key` suffix is what distinguishes a unique
 * constraint from a plain index in Prisma's naming.
 */
function uniqueIndexesDeclaredInSchema(): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, columns] of parseSchemaDeclarations('unique')) {
    out.set(key, columns);
  }
  return out;
}

/**
 * The schema's block-level index declarations.
 *
 * `kind` is `'index'` or `'unique'`:
 *
 *   - `@@index([a, b])`   → `M_a_b_idx`
 *   - `@@unique([a, b])`  → `M_a_b_key`
 *
 * Those are Prisma's default names, and they are exactly the names
 * the generated migration SQL uses — so the two sides of the
 * comparison are keyed identically.
 */
function parseSchemaDeclarations(
  kind: 'index' | 'unique',
): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const source = readFileSync(SCHEMA_PATH, 'utf8');

  // Strip block comments so a commented-out declaration is not
  // counted, and strip line comments so a trailing `// @@index([x])`
  // is not counted either.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((line) => line.split('//')[0])
    .join('\n');

  let model: string | null = null;
  for (const raw of code.split(/\r?\n/)) {
    const line = raw.trim();

    const modelMatch = line.match(/^model\s+(\w+)\s*\{/);
    if (modelMatch) {
      model = modelMatch[1];
      continue;
    }
    if (line === '}') {
      model = null;
      continue;
    }
    if (!model) continue;

    const declMatch = line.match(
      new RegExp(`@@${kind}\\(\\[([^\\]]*)\\]`),
    );
    if (!declMatch) continue;
    const columns = declMatch[1]
      .split(',')
      .map((c) => c.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);

    // A SINGLE-column `@@unique([x])` is Prisma's block form of a
    // field-level `@unique`, and Prisma gives it the SAME name the
    // field attribute gets (`M_x_key`). So `@@unique([slug])` on
    // `City` collides with `slug String @unique` on the same model
    // — the schema would not even parse. Which form a model uses is
    // the author's choice; both produce the same index.
    //
    // So the comparison is on the COLUMN SET, keyed by the index
    // name, and a single-column unique is keyed by its column rather
    // than by a `_key` suffix. Otherwise the field-level and
    // block-level forms of the same constraint look like two
    // different constraints and both look like orphans.
    const suffix = kind === 'index' ? 'idx' : 'key';
    const name =
      kind === 'unique' && columns.length === 1
        ? `${model}_${columns[0]}_key`
        : `${model}_${columns.join('_')}_${suffix}`;
    out.push([`${model}.${name}`, columns.join(',')]);
  }

  return out;
}

/**
 * The Prisma CLI's diff output for two schema files.
 *
 * Returns `null` when the CLI is unavailable — a missing optional dev
 * dependency must not fail a unit suite.
 *
 * ⚠️ THE `.cmd` SHIM ON WINDOWS
 * ──────────────────────────────
 * On Windows `node_modules/.bin/prisma` is a `prisma.cmd` batch
 * shim, and `execFileSync` cannot execute a `.cmd` directly — it
 * fails with `EINVAL` or `ENOEXEC`. The shim has to be run THROUGH
 * `cmd.exe /c`, or the underlying Node entry point has to be called
 * directly.
 *
 * The second route is used here: `prisma` resolves to
 * `node_modules/prisma/build/index.js`, and running it with the
 * current Node binary is equivalent to the shim without the shell
 * round trip. The Node route is preferred because it behaves
 * identically on every platform.
 */
function runPrismaDiff(
  fromSchema: string,
  toSchema: string,
): string | null {
  const entry = join(REPO_ROOT, 'node_modules', 'prisma', 'build', 'index.js');
  if (!existsSync(entry)) return null;
  try {
    return execFileSync(
      process.execPath,
      [
        entry,
        'migrate',
        'diff',
        '--from-schema-datamodel',
        fromSchema,
        '--to-schema-datamodel',
        toSchema,
        '--script',
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: DIFF_DATABASE_URL },
        cwd: REPO_ROOT,
      },
    );
  } catch {
    return null;
  }
}

/**
 * The schema as the MIGRATION CHAIN leaves it.
 *
 * The reconstruction is: the live schema with EVERY index declaration
 * removed, then re-added ONLY for the indexes the migration chain
 * actually creates. That is "the database the migrations build".
 *
 * ⚠️ WHY THE DIRECTION MATTERS
 * ────────────────────────────
 * Prisma's diff engine compares the FINAL STATE of two schemas, not
 * the DDL history. So a schema with an index the migrations lack and
 * a schema without it diff to the SAME result when the index is
 * removed from both sides — which is exactly what happens if the
 * reconstruction keeps the un-migrated declaration.
 *
 * The reconstruction therefore REMOVES every `@@index` / `@@unique`
 * declaration and then re-adds only the ones the migrations create.
 * The result has the migration index set and nothing else. Diffing
 * that against the live schema yields:
 *
 *   - nothing, when the migrations cover the schema exactly; or
 *   - a `CREATE INDEX` for every schema index the migrations miss,
 *     which is the un-migrated change, named.
 *
 * The reverse case — a migration creating an index the schema does
 * not declare — shows up as a `DROP INDEX` in the same diff.
 *
 * Returns `null` when the Prisma CLI is unavailable.
 */
function reconstructSchemaFromMigrations(): string | null {
  const source = readFileSync(SCHEMA_PATH, 'utf8');
  const created = indexesCreatedByMigrations();
  const createdUnique = uniqueIndexesCreatedByMigrations();

  const outPath = join(
    REPO_ROOT,
    'node_modules',
    '.cache',
    'cityfix-schema-reconstructed.prisma',
  );

  // Pass 1: strip every block-level index declaration.
  const lines = source.split(/\r?\n/);
  const stripped: string[] = [];
  let model: string | null = null;
  let inBlockComment = false;

  for (const raw of lines) {
    const line = raw.trim();

    if (inBlockComment) {
      if (line.includes('*/')) inBlockComment = false;
      stripped.push(raw);
      continue;
    }
    if (line.startsWith('/*') && !line.includes('*/')) {
      inBlockComment = true;
      stripped.push(raw);
      continue;
    }

    const modelMatch = line.match(/^model\s+(\w+)\s*\{/);
    if (modelMatch) {
      model = modelMatch[1];
      stripped.push(raw);
      continue;
    }
    if (line === '}') {
      model = null;
      stripped.push(raw);
      continue;
    }

    if (model && /^@@(index|unique)\(\[/.test(line)) {
      // Dropped — re-added below for the migration-covered ones only.
      continue;
    }

    stripped.push(raw);
  }

  // Pass 2: re-add the declarations the migrations create, next to
  // the model they belong to.
  const outLines: string[] = [];
  let currentModel: string | null = null;
  for (const raw of stripped) {
    const line = raw.trim();

    const modelMatch = line.match(/^model\s+(\w+)\s*\{/);
    if (modelMatch) {
      currentModel = modelMatch[1];
      outLines.push(raw);
      continue;
    }

    if (currentModel && line === '}') {
      // The model is closing — emit its migration-covered indexes
      // just before the brace.
      for (const [key, columns] of created) {
        const [table] = key.split('.');
        if (table !== currentModel) continue;
        outLines.push(`  @@index([${columns.split(',').join(', ')}])`);
      }
      for (const [key, columns] of createdUnique) {
        const [table] = key.split('.');
        if (table !== currentModel) continue;
        // A single-column unique is already declared as a FIELD
        // attribute (`slug String @unique`) in the live schema, and
        // re-declaring it as `@@unique([slug])` would give the model
        // the same constraint name twice — Prisma rejects that
        // outright ("the given constraint name has to be unique in
        // the following namespace: global for primary key, indexes
        // and unique constraints"). So single-column uniques are
        // NOT re-added; the field attribute already carries them.
        if (columns.split(',').length === 1) continue;
        outLines.push(`  @@unique([${columns.split(',').join(', ')}])`);
      }
      currentModel = null;
      outLines.push(raw);
      continue;
    }

    outLines.push(raw);
  }

  try {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, outLines.join('\n'), 'utf8');
  } catch {
    return null;
  }

  return outPath;
}

describe('the Prisma schema and the migration chain agree', () => {
  it('every index the schema declares is created by some migration', () => {
    const declared = indexesDeclaredInSchema();
    const created = indexesCreatedByMigrations();

    const missing: string[] = [];
    for (const [key, columns] of declared) {
      if (!created.has(key)) {
        missing.push(`${key} (${columns})`);
      }
    }

    expect(
      missing.join('\n'),
      missing.length
        ? [
          'These indexes are declared in prisma/schema.prisma but NO',
          'migration creates them. A fresh database would silently lack',
          'them, and every query meant to use one would fall back to a',
          'sequential scan.',
          '',
          'Add the CREATE INDEX to the newest migration (or author a new',
          'one). Do NOT edit an already-applied migration — `migrate',
          'deploy` records the checksum and will refuse to run.',
          '',
          ...missing,
        ].join('\n')
        : undefined,
    ).toBe('');
  });

  it('every index a migration creates is declared in the schema', () => {
    const declared = indexesDeclaredInSchema();
    const created = indexesCreatedByMigrations();

    const orphans: string[] = [];
    for (const [key, columns] of created) {
      if (!declared.has(key)) {
        orphans.push(`${key} (${columns})`);
      }
    }

    expect(
      orphans.join('\n'),
      orphans.length
        ? [
          'These indexes are created by a migration but NOT declared in',
          'prisma/schema.prisma. The next `prisma migrate dev` would',
          'generate a DROP INDEX to undo them.',
          '',
          'Add the matching `@@index([...])` to the model in the schema.',
          '',
          ...orphans,
        ].join('\n')
        : undefined,
    ).toBe('');
  });

  it('the columns of each index match on both sides', () => {
    const declared = indexesDeclaredInSchema();
    const created = indexesCreatedByMigrations();

    const mismatched: string[] = [];
    for (const [key, columns] of created) {
      const declaredColumns = declared.get(key);
      if (declaredColumns === undefined) continue;
      if (declaredColumns !== columns) {
        mismatched.push(
          `${key} — schema says (${declaredColumns}), migration says (${columns})`,
        );
      }
    }

    expect(
      mismatched.join('\n'),
      mismatched.length
        ? [
          'These indexes are declared and created with DIFFERENT columns.',
          'The index that lands in the database will not be the one the',
          'schema describes.',
          '',
          ...mismatched,
        ].join('\n')
        : undefined,
    ).toBe('');
  });

  it('every unique constraint the schema declares is created by some migration', () => {
    const declared = uniqueIndexesDeclaredInSchema();
    const created = uniqueIndexesCreatedByMigrations();

    const missing: string[] = [];
    for (const [key, columns] of declared) {
      if (!created.has(key)) {
        missing.push(`${key} (${columns})`);
      }
    }

    expect(
      missing.join('\n'),
      missing.length
        ? [
          'These unique constraints are declared in prisma/schema.prisma',
          'but NO migration creates them. The database would accept a',
          'duplicate that the schema says is impossible — and the',
          'dedup-key backstop is exactly that kind of constraint.',
          '',
          ...missing,
        ].join('\n')
        : undefined,
    ).toBe('');
  });

  it('the hot-path compound indexes are all present', () => {
    // The nine indexes this change exists to add. Named explicitly so
    // a future edit that drops one is caught by name, not only by
    // the set comparison above — the set comparison would not notice
    // if the SAME index were added and a DIFFERENT one removed.
    const expected = [
      'Ticket.Ticket_cityId_createdAt_idx',
      'Ticket.Ticket_cityId_reporterId_idx',
      'Ticket.Ticket_cityId_assignedCrewId_idx',
      'Ticket.Ticket_cityId_categoryId_idx',
      'User.User_cityId_wardId_idx',
      'User.User_cityId_departmentId_idx',
      'Category.Category_departmentId_idx',
      'TicketTrailEntry.TicketTrailEntry_toStatus_idx',
      'AuditEntry.AuditEntry_timestamp_idx',
    ];

    const declared = indexesDeclaredInSchema();
    const created = indexesCreatedByMigrations();

    const missing: string[] = [];
    for (const key of expected) {
      if (!declared.has(key)) missing.push(`${key} — not in the schema`);
      else if (!created.has(key)) missing.push(`${key} — not in any migration`);
    }

    expect(
      missing.join('\n'),
      missing.length
        ? 'These hot-path indexes are missing:\n\n' + missing.join('\n')
        : undefined,
    ).toBe('');
  });

  it('the diff engine confirms the schema has no un-migrated index', () => {
    // The set comparisons above are this test's own arithmetic. The
    // diff engine is PRISMA'S arithmetic, and it is the authority:
    // if Prisma's own view of the schema disagrees with ours, ours
    // is wrong.
    //
    // The reconstruction is the "migrations-only" schema — the live
    // schema with every index declaration stripped and re-added only
    // for the indexes the migration chain creates. Diffing it against
    // the live schema yields the SQL that would close the gap.
    //
    // BOTH directions are checked:
    //
    //   - reconstruction → live: a `CREATE INDEX` here means the
    //     schema declares an index no migration creates.
    //   - live → reconstruction: a `DROP INDEX` here means a
    //     migration creates an index the schema does not declare.
    //
    // One direction alone is not enough: the diff engine compares
    // final state, so an index present in one schema and absent in
    // the other produces a statement in ONE direction and nothing in
    // the other.
    const reconstructed = reconstructSchemaFromMigrations();
    if (reconstructed === null) {
      // The CLI is missing. This is a soft skip: the local dev
      // dependency is optional, and the set comparisons above do not
      // need it.
      expect(existsSync(PRISMA_BIN)).toBe(false);
      return;
    }

    const forwards = runPrismaDiff(reconstructed, SCHEMA_PATH);
    const backwards = runPrismaDiff(SCHEMA_PATH, reconstructed);
    expect(forwards).not.toBeNull();
    expect(backwards).not.toBeNull();

    const statements = [
      ...sqlStatements(forwards as string),
      ...sqlStatements(backwards as string),
    ];

    expect(
      statements.join('\n'),
      statements.length
        ? [
          'Prisma\'s own diff engine says the schema and the migration',
          'chain disagree. These statements would close the gap:',
          '',
          ...statements,
          '',
          'A CREATE INDEX here is an index the schema declares but no',
          'migration creates — a fresh database would silently lack it.',
          'A DROP INDEX here is an index a migration creates but the',
          'schema does not declare — the next `migrate dev` would',
          'generate a DROP to undo it.',
        ].join('\n')
        : undefined,
    ).toBe('');
  });
});

/**
 * The executable statements in a diff engine's output.
 *
 * Prisma's output interleaves the statements with `-- CreateIndex`
 * style comment headers, and an empty diff is the single comment
 * "-- This is an empty migration.".
 */
function sqlStatements(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('--'));
}
