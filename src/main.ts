import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
  Module,
  Param,
  Query,
  Req,
  Injectable,
  ExecutionContext,
  BadRequestException,
  UnauthorizedException,
  ServiceUnavailableException,
  ValidationPipe,
  Header,
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { static as files, Request, Response, NextFunction } from "express";
import { compare, hashSync } from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { collectDefaultMetrics, register, Histogram } from "prom-client";
import { init, db, Ledger } from "./store";
import { Command, Login, CheckDto } from "./folio";
import {
  collection,
  collectionHash,
  model,
  recommend,
  analyse,
  inspect,
  explain,
  explainPlacement,
  buildCertificate,
  validateCollection,
  Reading,
} from "./evidence";

const secret = process.env.JWT_SECRET || randomBytes(48).toString("hex");
if (
  process.env.DATABASE_URL &&
  (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
) {
  throw new Error("Set a shared signing key");
}
const credentials = new Map(
  ["curator", "examiner", "historian"].map((role) => {
    const pass = process.env[role.toUpperCase() + "_PASSWORD"];
    if (process.env.DATABASE_URL && !pass) {
      throw new Error("Configure role passwords");
    }
    return [role, hashSync(pass || role + "-local", 10)];
  }),
);
const auth = { issuer: "palimpsest", audience: "console" };
const latency = new Histogram({
  name: "palimpsest_http_seconds",
  help: "HTTP latency",
  labelNames: ["method", "status"],
  buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
});
collectDefaultMetrics();

function parseAt(at?: string): number | undefined {
  if (at === undefined) return undefined;
  if (!/^\d+$/.test(at)) {
    throw new BadRequestException(
      "Query parameter 'at' must be a non-negative integer",
    );
  }
  const n = Number(at);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new BadRequestException(
      "Query parameter 'at' must be a valid integer",
    );
  }
  return n;
}

function parseOptionalInt(
  val: string | undefined,
  name: string,
): number | undefined {
  if (val === undefined) return undefined;
  if (!/^\d+$/.test(val)) {
    throw new BadRequestException(
      `Query parameter '${name}' must be a non-negative integer`,
    );
  }
  return Number(val);
}

@Catch()
class ArchiveExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { requestId?: string }>();
    const requestId =
      req.requestId || String(res.getHeader("X-Request-Id") || randomUUID());
    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let error = "Internal Server Error";
    let message: string | string[] = "Unexpected error";

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const resp = exception.getResponse();
      if (typeof resp === "string") {
        message = resp;
        error = exception.name;
      } else if (resp && typeof resp === "object") {
        const obj = resp as { error?: string; message?: string | string[] };
        error = obj.error || exception.name;
        message = obj.message || exception.message;
      }
    } else if (exception instanceof Error) {
      console.error(JSON.stringify({ requestId, error: exception.message }));
    }

    res.status(statusCode).json({
      statusCode,
      error,
      message,
      requestId,
    });
  }
}

@Injectable()
class Session {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    try {
      const payload = jwt.verify(
        (req.headers.authorization || "").replace(/^Bearer /, ""),
        secret,
        { ...auth, algorithms: ["HS256"] },
      );
      req.actor = payload.sub;
    } catch {
      throw new UnauthorizedException("Invalid or expired session");
    }
    if (req.params.id && !/^[a-z0-9-]{1,40}$/.test(req.params.id)) {
      throw new BadRequestException("Invalid folio identifier");
    }
    return true;
  }
}

@Controller()
class Public {
  @Get("health")
  async health() {
    try {
      await db.query("SELECT 1");
      return {
        ok: true,
        node: hostname(),
        modelVersion: model.version,
        collectionHash,
      };
    } catch {
      throw new ServiceUnavailableException("Database unavailable");
    }
  }

  @Get("metrics")
  @Header("Content-Type", "text/plain; version=0.0.4")
  metrics() {
    return register.metrics();
  }

  @Post("login")
  async login(@Body() input: Login) {
    const hash = credentials.get(input.name);
    if (!hash || !(await compare(input.password, hash))) {
      throw new UnauthorizedException("Invalid credentials");
    }
    return {
      role: input.name,
      token: jwt.sign({}, secret, {
        ...auth,
        subject: input.name,
        expiresIn: "45m",
      }),
    };
  }
}

@Controller("api")
@UseGuards(Session)
class ConsoleApi {
  constructor(private readonly ledger: Ledger) {}

  @Get("collection")
  getCollection() {
    return {
      ...collection,
      collectionHash,
      validation: validateCollection(collection),
      model,
    };
  }

  @Get("folio/:id/plan")
  async plan(
    @Param("id") id: string,
    @Query("at") at?: string,
    @Query("depth") depth?: string,
  ) {
    const s = await this.ledger.read(id, parseAt(at));
    const maxDepth = Math.min(6, parseOptionalInt(depth, "depth") ?? 2);
    return {
      folioId: id,
      version: s.version,
      ...recommend(s, collection, model, maxDepth),
    };
  }

  @Get("folio/:id/analysis")
  async analysis(
    @Param("id") id: string,
    @Query("at") at?: string,
    @Query("omit") omit?: string,
    @Query("allowance") allowance?: string,
  ) {
    const s = await this.ledger.read(id, parseAt(at));
    const omitted = omit
      ? omit
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean)
      : [];
    const allow = parseOptionalInt(allowance, "allowance");
    const filtered = s.readings.filter(
      (r: Reading) => !omitted.includes(r.test),
    );
    return {
      folioId: id,
      version: s.version,
      omitted,
      readOnlyPreview: omitted.length > 0 || allow !== undefined,
      ...analyse(filtered, collection, model, allow),
    };
  }

  @Get("folio/:id/explanation")
  async explanation(
    @Param("id") id: string,
    @Query("at") at?: string,
    @Query("allowance") allowance?: string,
  ) {
    const s = await this.ledger.read(id, parseAt(at));
    const allow = parseOptionalInt(allowance, "allowance");
    return {
      folioId: id,
      version: s.version,
      collectionHash,
      modelVersion: model.version,
      ...explain(s.readings, collection, model, allow),
    };
  }

  @Get("folio/:id/certificate")
  async certificate(@Param("id") id: string, @Query("at") at?: string) {
    const s = await this.ledger.read(id, parseAt(at));
    return buildCertificate(id, s.version, s, collection, model);
  }

  @Post("folio/:id/check")
  async check(
    @Param("id") id: string,
    @Body() input: CheckDto,
    @Query("at") at?: string,
    @Query("allowance") allowance?: string,
  ) {
    const s = await this.ledger.read(id, parseAt(at));
    const allow = parseOptionalInt(allowance, "allowance");
    const detail = explainPlacement(
      input.key,
      s.readings,
      collection,
      model,
      allow,
    );
    const world = detail.admitted
      ? (inspect(detail.key, s.readings, collection, model, allow) ??
        detail.world)
      : detail.world;
    return {
      ...(world ?? {}),
      admitted: detail.admitted,
      reasons: detail.reasons,
      violations: detail.violations,
      key: detail.key,
      version: s.version,
    };
  }

  @Get("folio/:id")
  state(@Param("id") id: string, @Query("at") at?: string) {
    return this.ledger.read(id, parseAt(at));
  }

  @Get("folio/:id/events")
  events(@Param("id") id: string) {
    return this.ledger.events(id);
  }

  @Post("folio/:id")
  command(
    @Param("id") id: string,
    @Body() c: Command,
    @Req() req: Request & { actor: string },
  ) {
    return this.ledger.apply(id, c, req.actor);
  }
}

@Module({ controllers: [Public, ConsoleApi], providers: [Session, Ledger] })
class App {}

async function main() {
  await init();
  const app = await NestFactory.create(App);
  app.useGlobalFilters(new ArchiveExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.use(
    (
      req: Request & { requestId?: string; actor?: string },
      res: Response,
      next: NextFunction,
    ) => {
      const request = randomUUID();
      req.requestId = request;
      const stop = latency.startTimer();
      res.setHeader("X-Request-Id", request);
      res.setHeader("X-Node", hostname());
      res.on("finish", () => {
        const seconds = stop({
          method: req.method,
          status: String(res.statusCode),
        });
        console.log(
          JSON.stringify({
            request,
            node: hostname(),
            method: req.method,
            path: req.path,
            status: res.statusCode,
            actor: req.actor ?? undefined,
            seconds,
          }),
        );
      });
      next();
    },
  );
  app.use(files("public"));
  await app.listen(
    Number(process.env.PORT || 3000),
    process.env.HOST || "127.0.0.1",
  );
}
void main();
