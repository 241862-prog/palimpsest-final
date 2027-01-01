import {
  DataSource,
  Entity,
  Column,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Index,
  MigrationInterface,
  QueryRunner,
} from "typeorm";
import {
  Injectable,
  ConflictException,
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createClient } from "redis";
import { Command, State, decide, opening, sameCommand, view } from "./folio";
import { collection, collectionHash, model } from "./evidence";
import { Counter } from "prom-client";

@Entity()
export class Folio {
  @PrimaryColumn() id!: string;
  @Column("simple-json") state!: State;
}

@Entity()
@Index(["folio", "version"], { unique: true })
@Index(["folio", "key"], { unique: true })
export class Decision {
  @PrimaryGeneratedColumn() seq!: number;
  @Column() folio!: string;
  @Column() version!: number;
  @Column() actor!: string;
  @Column() key!: string;
  @Column("simple-json") command!: Command;
  @Column("simple-json") snapshot!: State;
  @Column("simple-json", { nullable: true }) response?: Record<
    string,
    unknown
  > | null;
  @Column({ nullable: true }) modelVersion?: string;
  @Column({ nullable: true }) collectionName?: string;
  @Column({ nullable: true }) collectionHash?: string;
  @Column() at!: string;
}

export class UpgradeDecisionAudit1700000000001 implements MigrationInterface {
  name = "UpgradeDecisionAudit1700000000001";
  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE IF NOT EXISTS "folio" ("id" varchar PRIMARY KEY, "state" text NOT NULL)`,
    );
    await q.query(`
      CREATE TABLE IF NOT EXISTS "decision" (
        "seq" serial PRIMARY KEY,
        "folio" varchar NOT NULL REFERENCES "folio"("id"),
        "version" integer NOT NULL CHECK ("version" >= 1),
        "actor" varchar NOT NULL,
        "key" varchar NOT NULL,
        "command" text NOT NULL,
        "snapshot" text NOT NULL,
        "response" text,
        "modelVersion" varchar,
        "collectionName" varchar,
        "collectionHash" varchar,
        "at" varchar NOT NULL,
        UNIQUE("folio", "version"),
        UNIQUE("folio", "key")
      )
    `);
    await q.query(
      `ALTER TABLE "decision" ADD COLUMN IF NOT EXISTS "response" text`,
    );
    await q.query(
      `ALTER TABLE "decision" ADD COLUMN IF NOT EXISTS "modelVersion" varchar`,
    );
    await q.query(
      `ALTER TABLE "decision" ADD COLUMN IF NOT EXISTS "collectionName" varchar`,
    );
    await q.query(
      `ALTER TABLE "decision" ADD COLUMN IF NOT EXISTS "collectionHash" varchar`,
    );
    await q.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_decision_version_positive') THEN
          ALTER TABLE "decision" ADD CONSTRAINT chk_decision_version_positive CHECK ("version" >= 1);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_decision_actor_role') THEN
          ALTER TABLE "decision" ADD CONSTRAINT chk_decision_actor_role CHECK ("actor" IN ('curator', 'examiner', 'historian'));
        END IF;
      END $$;
    `);
    await q.query(`
      CREATE OR REPLACE FUNCTION prevent_decision_mutation()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'Journal table decision is append-only; % is forbidden', TG_OP;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await q.query(
      `DROP TRIGGER IF EXISTS trg_decision_immutable ON "decision"`,
    );
    await q.query(`
      CREATE TRIGGER trg_decision_immutable
      BEFORE UPDATE OR DELETE ON "decision"
      FOR EACH ROW EXECUTE FUNCTION prevent_decision_mutation();
    `);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP TRIGGER IF EXISTS trg_decision_immutable ON "decision"`,
    );
    await q.query(`DROP FUNCTION IF EXISTS prevent_decision_mutation()`);
  }
}

const url = process.env.DATABASE_URL;
export const db = new DataSource(
  url
    ? {
        type: "postgres",
        url,
        entities: [Folio, Decision],
        migrations: [UpgradeDecisionAudit1700000000001],
        synchronize: false,
        migrationsRun: false,
      }
    : {
        type: "sqljs",
        location: process.env.DB_FILE || "palimpsest.sqlite",
        autoSave: true,
        entities: [Folio, Decision],
        synchronize: true,
      },
);

export const cacheReads = new Counter({
  name: "palimpsest_cache_reads_total",
  help: "Read paths",
  labelNames: ["result"],
});

export const decisionsCommitted = new Counter({
  name: "palimpsest_decisions_total",
  help: "New accepted archival decisions",
  labelNames: ["action"],
});

const cache = process.env.REDIS_URL
  ? createClient({ url: process.env.REDIS_URL, disableOfflineQueue: true })
  : null;
cache?.on("error", () => {
  console.warn(JSON.stringify({ event: "cache_offline" }));
});

export function isDbUnavailable(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const msg = String((err as { message?: string }).message || "");
  const code = String((err as { code?: string }).code || "");
  return (
    [
      "ECONNREFUSED",
      "ETIMEDOUT",
      "57P01",
      "57P02",
      "57P03",
      "08006",
      "08001",
    ].includes(code) ||
    /connection|terminated|ECONNREFUSED|not initialized|timeout/i.test(msg)
  );
}

export function liveCacheKey(id: string): string {
  return `folio:${id}:live`;
}

export function histCacheKey(id: string, cut: number): string {
  return `folio:${id}:v:${cut}`;
}

export async function init() {
  await db.initialize();
  if (url) {
    // Serialize concurrent replica startup migrations with a session advisory lock
    const runner = db.createQueryRunner();
    await runner.connect();
    try {
      await runner.query("SELECT pg_advisory_lock(73012026)");
      await db.runMigrations();
    } finally {
      await runner
        .query("SELECT pg_advisory_unlock(73012026)")
        .catch(() => null);
      await runner.release();
    }
  }
  if (cache) {
    void cache.connect().catch(() => {
      console.warn(JSON.stringify({ event: "cache_unavailable" }));
    });
  }
}

export async function closeAll() {
  if (cache?.isOpen) await cache.quit().catch(() => null);
  if (db.isInitialized) await db.destroy();
}

@Injectable()
export class Ledger {
  private tail = Promise.resolve();

  private async safeCacheGet(key: string): Promise<string | null> {
    if (!cache?.isReady) return null;
    try {
      return await cache.get(key);
    } catch {
      return null;
    }
  }

  private async safeCacheSetLive(key: string, version: number, data: unknown) {
    if (!cache?.isReady) return;
    try {
      // Never replace a newer cached version with an older version
      const existing = await cache.get(key);
      if (existing) {
        const parsed = JSON.parse(existing) as { version?: number };
        if (typeof parsed.version === "number" && parsed.version > version) {
          return;
        }
      }
      await cache.set(key, JSON.stringify({ version, data }), { EX: 20 });
    } catch {
      // Fall back silently when cache is unavailable
    }
  }

  private async safeCacheSetHist(key: string, data: unknown) {
    if (!cache?.isReady) return;
    try {
      await cache.set(key, JSON.stringify(data), { EX: 120 });
    } catch {
      // Fall back silently
    }
  }

  private async safeCacheDel(key: string) {
    if (!cache?.isReady) return;
    try {
      await cache.del(key);
    } catch {
      // Fall back silently
    }
  }

  async events(id: string) {
    try {
      return await db
        .getRepository(Decision)
        .find({ where: { folio: id }, order: { version: "ASC" } });
    } catch (err) {
      if (isDbUnavailable(err)) {
        throw new ServiceUnavailableException(
          "Authoritative database unavailable",
        );
      }
      throw err;
    }
  }

  async read(id: string, cut?: number) {
    try {
      if (cut !== undefined) {
        if (!Number.isInteger(cut) || cut < 0) {
          throw new BadRequestException(
            "Version must be a non-negative integer",
          );
        }
        // Validate against authoritative latest version BEFORE checking cache
        const liveRow = await db.getRepository(Folio).findOneBy({ id });
        const latestVersion = liveRow?.state.version ?? 0;
        if (cut > latestVersion) {
          throw new BadRequestException(
            `Unknown version ${cut}; latest version for '${id}' is ${latestVersion}`,
          );
        }
        const hk = histCacheKey(id, cut);
        const cachedHist = await this.safeCacheGet(hk);
        if (cachedHist) {
          cacheReads.inc({ result: "hit" });
          return JSON.parse(cachedHist);
        }
        cacheReads.inc({ result: "miss" });
        const state =
          cut === 0
            ? opening()
            : ((
                await db.getRepository(Decision).findOne({
                  where: { folio: id, version: cut },
                })
              )?.snapshot ?? opening());
        const data = view(state, collection, model, id);
        await this.safeCacheSetHist(hk, data);
        return data;
      }

      const lk = liveCacheKey(id);
      const cachedLive = await this.safeCacheGet(lk);
      if (cachedLive) {
        const parsed = JSON.parse(cachedLive) as {
          version: number;
          data: unknown;
        };
        cacheReads.inc({ result: "hit" });
        return parsed.data;
      }
      cacheReads.inc({ result: "miss" });
      const state =
        (await db.getRepository(Folio).findOneBy({ id }))?.state ?? opening();
      const data = view(state, collection, model, id);
      await this.safeCacheSetLive(lk, state.version, data);
      return data;
    } catch (err) {
      if (isDbUnavailable(err)) {
        throw new ServiceUnavailableException(
          "Authoritative database unavailable",
        );
      }
      throw err;
    }
  }

  async apply(id: string, c: Command, actor: string) {
    let isReplay = false;
    const run = () =>
      db.transaction(async (manager) => {
        if (url) {
          await manager.query("SET LOCAL lock_timeout = '3000ms'");
          await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
            id,
          ]);
        }
        const repo = manager.getRepository(Folio);
        let folio = await repo.findOne({
          where: { id },
          ...(url ? { lock: { mode: "pessimistic_write" as const } } : {}),
        });
        if (!folio) folio = repo.create({ id, state: opening() });

        const journal = manager.getRepository(Decision);
        const prev = await journal.findOneBy({ folio: id, key: c.key });
        if (prev) {
          if (prev.actor !== actor || !sameCommand(prev.command, c)) {
            throw new ConflictException(
              "Command key already used with different actor or payload",
            );
          }
          isReplay = true;
          return prev.response ?? view(prev.snapshot, collection, model, id);
        }

        const now = new Date().toISOString();
        const nextState = decide(folio.state, c, actor, collection, model, now);
        folio.state = nextState;
        await repo.save(folio);
        const response = view(nextState, collection, model, id);
        await journal.insert({
          folio: id,
          version: nextState.version,
          key: c.key,
          actor,
          command: c,
          snapshot: nextState,
          response,
          modelVersion: model.version,
          collectionName: collection.name,
          collectionHash,
          at: now,
        });
        return response;
      });

    try {
      const op = url ? run() : this.tail.then(run);
      if (!url) {
        this.tail = op.then(
          () => {},
          () => {},
        );
      }
      const data = await op;
      if (!isReplay) {
        decisionsCommitted.inc({ action: c.action });
        await this.safeCacheDel(liveCacheKey(id));
      }
      return data;
    } catch (err) {
      if (isDbUnavailable(err)) {
        throw new ServiceUnavailableException(
          "Authoritative database unavailable",
        );
      }
      throw err;
    }
  }
}
