import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import {
  IsString,
  Length,
  Matches,
  Min,
  IsOptional,
  IsInt,
  IsIn,
} from "class-validator";
import {
  Collection,
  Position,
  SeamModel,
  analyse,
  collection as defaultCollection,
  collectionHash as defaultCollectionHash,
  hashJson,
  model as defaultModel,
  museumLabel,
  remaining,
  usedPatchesOf,
} from "./evidence";

export class Login {
  @IsIn(["curator", "examiner", "historian"]) name!: string;
  @IsString() @Length(8, 120) password!: string;
}

export class Command {
  @Matches(/^[A-Za-z0-9_-]{1,80}$/) key!: string;
  @IsInt() @Min(0) version!: number;
  @IsIn(["open", "authorise", "record", "revise", "submit", "publish"])
  action!: string;
  @IsOptional() @IsString() test?: string;
  @IsOptional() @IsIn(["yes", "no", "blank"]) answer?: string;
  @IsOptional() @IsString() reason?: string;
}

export class CheckDto {
  @IsString() @Length(1, 200) key!: string;
}

export type State = Position & {
  phase: string;
  version: number;
  pending: string;
};

export function opening(col: Collection = defaultCollection): State {
  return {
    phase: "Sealed",
    version: 0,
    pending: "",
    budget: col.budget,
    readings: [],
  };
}

export function requiredRole(action: string): string {
  return action === "record" || action === "revise"
    ? "examiner"
    : action === "publish"
      ? "historian"
      : "curator";
}

export function validateActionFields(c: Command): void {
  const hasTest = c.test !== undefined;
  const hasAnswer = c.answer !== undefined;
  const hasReason = c.reason !== undefined;
  switch (c.action) {
    case "open":
    case "submit":
    case "publish":
      if (hasTest || hasAnswer || hasReason) {
        throw new BadRequestException(
          `Action '${c.action}' does not accept test, answer, or reason fields`,
        );
      }
      break;
    case "authorise":
      if (!hasTest || !c.test?.trim()) {
        throw new BadRequestException("Action 'authorise' requires test");
      }
      if (hasAnswer || hasReason) {
        throw new BadRequestException(
          "Action 'authorise' does not accept answer or reason fields",
        );
      }
      break;
    case "record":
      if (!hasTest || !hasAnswer) {
        throw new BadRequestException(
          "Action 'record' requires test and answer",
        );
      }
      if (hasReason) {
        throw new BadRequestException(
          "Action 'record' does not accept reason field",
        );
      }
      break;
    case "revise":
      if (!hasTest || !hasAnswer || !hasReason) {
        throw new BadRequestException(
          "Action 'revise' requires test, answer, and reason",
        );
      }
      if (c.answer === "blank") {
        throw new BadRequestException(
          "A revision cannot set an answer to blank",
        );
      }
      if (!c.reason!.trim()) {
        throw new BadRequestException(
          "Action 'revise' requires a non-empty reason",
        );
      }
      break;
    default:
      throw new BadRequestException(`Unknown action '${c.action}'`);
  }
}

export function canonicalCommand(c: Command) {
  return {
    action: c.action,
    version: c.version,
    test: c.test ?? null,
    answer: c.answer ?? null,
    reason: c.reason !== undefined ? c.reason.trim() : null,
  };
}

export function sameCommand(a: Command, b: Command): boolean {
  return (
    JSON.stringify(canonicalCommand(a)) === JSON.stringify(canonicalCommand(b))
  );
}

export function decide(
  before: State,
  c: Command,
  actor: string,
  col: Collection = defaultCollection,
  m: SeamModel = defaultModel,
  at?: string,
): State {
  if (actor !== requiredRole(c.action)) {
    throw new ForbiddenException(
      `Role '${actor}' is not permitted to perform '${c.action}'`,
    );
  }
  validateActionFields(c);
  if (c.version !== before.version) {
    throw new ConflictException(
      `Version conflict: expected ${before.version}, received ${c.version}`,
    );
  }
  if (before.phase === "Published") {
    throw new ConflictException("Published folio is immutable");
  }

  const s = structuredClone(before);
  const stamp = at ?? new Date().toISOString();

  if (s.phase === "Sealed" && c.action === "open") {
    s.phase = "Study";
  } else if (s.phase === "Study" && c.action === "authorise") {
    const cur = analyse(s.readings, col, m);
    if (cur.verdict === "Conflict") {
      throw new ConflictException(
        "New authorisations are suspended while the folio is in Conflict",
      );
    }
    const t = remaining(s, col).find((x) => x.id === c.test);
    if (!t) {
      throw new BadRequestException(
        `Inspection '${c.test}' is unavailable (already used, shared patch consumed, or insufficient budget)`,
      );
    }
    s.pending = t.id;
    s.budget -= t.cost;
    s.phase = "Pending";
  } else if (s.phase === "Pending" && c.action === "record") {
    if (!c.answer || c.test !== s.pending) {
      throw new BadRequestException(
        `Expected answer for pending inspection '${s.pending}'`,
      );
    }
    s.readings.push({
      test: s.pending,
      answer: c.answer,
      revision: 1,
      history: [{ answer: c.answer, revision: 1, by: actor, at: stamp }],
    });
    s.pending = "";
    s.phase = "Study";
  } else if (s.phase === "Study" && c.action === "revise") {
    const r = s.readings.find((x) => x.test === c.test);
    if (!r) {
      throw new BadRequestException(`No reading recorded for '${c.test}'`);
    }
    if (r.answer === "blank") {
      throw new BadRequestException(
        "A blank reading cannot be turned into evidence by transcription revision",
      );
    }
    const reason = c.reason?.trim() || "";
    if (!reason) {
      throw new BadRequestException("A non-empty reason is required");
    }
    if (c.answer === "blank") {
      throw new BadRequestException("Cannot revise a reading to blank");
    }
    if (c.answer === r.answer) {
      throw new BadRequestException(
        `Revision must change '${r.test}' from '${r.answer}' to the opposite answer`,
      );
    }
    const prevAnswer = r.answer;
    r.answer = c.answer!;
    r.revision += 1;
    r.reason = reason;
    r.history = [
      ...(r.history ?? [
        { answer: prevAnswer, revision: r.revision - 1, by: "examiner" },
      ]),
      { answer: r.answer, revision: r.revision, reason, by: actor, at: stamp },
    ];
  } else if (s.phase === "Study" && c.action === "submit") {
    s.phase = "Review";
  } else if (s.phase === "Review" && c.action === "publish") {
    s.phase = "Published";
  } else {
    throw new ConflictException(
      `Action '${c.action}' is unavailable in phase '${s.phase}'`,
    );
  }
  s.version += 1;
  return s;
}

export function view(
  s: State,
  col: Collection = defaultCollection,
  m: SeamModel = defaultModel,
  folioId?: string,
) {
  const finding = analyse(s.readings, col, m);
  if (folioId) {
    finding.museumLabel = museumLabel(
      finding.verdict,
      finding.total,
      finding.negative,
      finding.positive,
      s.readings,
      folioId,
    );
  }
  return {
    ...s,
    collectionName: col.name,
    collectionHash:
      col === defaultCollection ? defaultCollectionHash : hashJson(col),
    modelVersion: m.version,
    available: remaining(s, col).map((t) => t.id),
    consumedPatches: usedPatchesOf(s, col),
    blankUsed: s.readings.some((r) => r.answer === "blank"),
    finding,
  };
}
