import { eq } from "drizzle-orm";
import type { Board, Phase } from "@kuldvillak/shared";
import type { Db } from "./db";
import { rooms as roomsTable } from "./db/schema";
import type { Room } from "./rooms";

/**
 * A room as it survives a restart. Deliberately excludes everything tied to a
 * live process -- socket ids, grace timers, attached screens -- because none of
 * it is meaningful once that process is gone.
 */
export interface PersistedRoom {
    code: string;
    hostToken: string;
    board: Board;
    phase: Phase;
    activeClueId: string | null;
    lockedBy: string | null;
    lockedOut: string[];
    control: string | null;
    round: number;
    answerRevealed: boolean;
    tiebreak: Room["tiebreak"];
    tiebreakWinner: string | null;
    armed: boolean;
    final: Room["final"];
    used: string[];
    players: { id: string; name: string; score: number; token: string }[];
    lastActivity: number;
}

/**
 * The state of a room at this instant, as a plain object.
 *
 * Taken synchronously and separately from writing it, because the write is now
 * asynchronous: a snapshot read at write time would describe whatever the room
 * had become by the time its turn came round, not the change that asked to be
 * saved.
 */
export function snapshotRoom(room: Room): PersistedRoom {
    return {
        code: room.code,
        hostToken: room.hostToken,
        board: room.board,
        phase: room.phase,
        activeClueId: room.activeClueId,
        lockedBy: room.lockedBy,
        lockedOut: [...room.lockedOut],
        control: room.control,
        round: room.round,
        answerRevealed: room.answerRevealed,
        tiebreak: room.tiebreak,
        tiebreakWinner: room.tiebreakWinner,
        armed: room.armed,
        final: room.final,
        used: [...room.used],
        players: [...room.players.values()].map((p) => ({
            id: p.id,
            name: p.name,
            score: p.score,
            token: p.token,
        })),
        lastActivity: room.lastActivity,
    };
}

function deserialize(saved: PersistedRoom): Room {
    return {
        code: saved.code,
        hostToken: saved.hostToken,
        hostSocketId: null,
        board: saved.board,
        players: new Map(
            saved.players.map((p) => [
                p.id,
                { ...p, socketId: null, graceTimer: null },
            ]),
        ),
        // A buzzer lock cannot survive: players come back at different moments,
        // so whoever held it did not win a race anyone else could still enter.
        // The clue stays open so the room does not lose its place, and the
        // wrong answers already given stay spent.
        phase: saved.phase === "locked" ? "clueOpen" : saved.phase,
        activeClueId: saved.activeClueId,
        lockedBy: null,
        lockedOut: new Set(saved.lockedOut),
        control: saved.control,
        // Rows written before rounds existed were all first round.
        round: saved.round ?? 0,
        answerRevealed: saved.answerRevealed,
        // Older rows predate the tiebreaker; absent means there wasn't one.
        tiebreak: saved.tiebreak ?? null,
        tiebreakWinner: saved.tiebreakWinner ?? null,
        // Rows written before the final round existed had none.
        final: saved.final ?? null,
        // A window cannot survive either. Everyone was disconnected while the
        // process was down, so whatever was left of a five-second countdown is
        // not time anybody actually had -- a timed board goes back to waiting
        // for the host to open the buzzers, and an untimed one is unchanged.
        armed: saved.board.timers ? false : (saved.armed ?? true),
        buzzExpired: false,
        deadline: null,
        deadlineKind: null,
        deadlineTotalMs: null,
        timer: null,
        used: new Set(saved.used),
        watchers: new Set(),
        lastActivity: saved.lastActivity,
    };
}

export async function saveSnapshot(
    db: Db,
    code: string,
    snapshot: PersistedRoom,
): Promise<void> {
    // jsonb takes the object: stringifying it here would store a JSON string
    // containing JSON, which reads back as text rather than as a document.
    const state = snapshot as unknown as Record<string, unknown>;
    await db
        .insert(roomsTable)
        .values({ code, state, updatedAt: Date.now() })
        .onConflictDoUpdate({
            target: roomsTable.code,
            set: { state, updatedAt: Date.now() },
        });
}

export async function deleteRoom(db: Db, code: string): Promise<void> {
    await db.delete(roomsTable).where(eq(roomsTable.code, code));
}

/**
 * Rooms from a previous run. A row that cannot be parsed is dropped rather
 * than crashing the server: one corrupt game must not stop every other one
 * from coming back.
 */
export async function loadRooms(db: Db): Promise<Room[]> {
    const restored: Room[] = [];
    for (const row of await db.select().from(roomsTable)) {
        try {
            restored.push(deserialize(row.state as unknown as PersistedRoom));
        } catch {
            await deleteRoom(db, row.code);
        }
    }
    return restored;
}
