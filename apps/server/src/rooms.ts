import { randomUUID } from "node:crypto";
import {
    categoriesInRound,
    generateRoomCode,
    roundCount,
    type ActiveClue,
    type Board,
    type Category,
    type Clue,
    type FinalResult,
    type FinalState,
    type GameState,
    type Phase,
    type TimerKind,
} from "@kuldvillak/shared";

/**
 * How long a disconnected player's seat (name and score) is held open.
 * A backgrounded phone drops its socket -- on iOS Safari this is the normal
 * path, not an edge case -- so seats must outlive connections.
 */
export const PLAYER_GRACE_MS = 5 * 60_000;

/** Rooms with no activity at all for this long are swept away. */
export const ROOM_IDLE_MS = 6 * 60 * 60_000;

export interface PlayerRecord {
    id: string;
    name: string;
    score: number;
    /** Secret held by the phone in localStorage; proves seat ownership on rejoin. */
    token: string;
    socketId: string | null;
    graceTimer: NodeJS.Timeout | null;
}

export interface Room {
    code: string;
    hostToken: string;
    hostSocketId: string | null;
    board: Board;
    players: Map<string, PlayerRecord>;
    phase: Phase;
    activeClueId: string | null;
    lockedBy: string | null;
    /** Players who got this clue wrong; cleared when the clue closes. */
    lockedOut: Set<string>;
    /** Whose pick it is. Advisory; see GameState.control. */
    control: string | null;
    /** Which round is in play; 0 is the first. */
    round: number;
    /** Set once the host pushes the current clue's answer to the room. */
    answerRevealed: boolean;
    /**
     * A clue typed by the host to settle a shared top score. Not on the board
     * and never scored: it decides a placing, not points.
     */
    tiebreak: {
        question: string;
        answer: string;
        /** The players who were tied; nobody else may buzz. */
        contenders: string[];
    } | null;
    /** Set when a tiebreaker has been won, overriding the score comparison. */
    tiebreakWinner: string | null;
    /** The final round in progress; null when the board has none. */
    final: {
        /** Positive scores when the round began; nobody else plays. */
        participants: string[];
        /** Reveal order, fixed when the round began: lowest score first. */
        order: string[];
        wagers: Record<string, number>;
        answers: Record<string, string>;
        /** Set when the writing window has run out; no more answers accepted. */
        closed: boolean;
        /** Whose answer is on screen right now. */
        revealing: string | null;
        results: FinalResult[];
    } | null;
    /**
     * Whether the buzzers are open. See GameState.armed: on a timed board the
     * host opens them once the clue has been read aloud, on an untimed board
     * they open with the clue.
     */
    armed: boolean;
    /**
     * When the current window closes, as absolute epoch milliseconds, and
     * which window it is. Absolute rather than a remaining duration so that a
     * snapshot built at any moment reports the truth without bookkeeping.
     */
    deadline: number | null;
    deadlineKind: TimerKind | null;
    /** Set when a buzz window ran out with nobody ringing in. */
    buzzExpired: boolean;
    /** What the current window started at, so clients can draw a proportion. */
    deadlineTotalMs: number | null;
    /**
     * Live handle for the deadline above. Never persisted: a timeout belongs
     * to the process that scheduled it.
     */
    timer: NodeJS.Timeout | null;
    /** Socket ids of attached tabloo screens. */
    watchers: Set<string>;
    /** Clue ids already played. */
    used: Set<string>;
    lastActivity: number;
}

/**
 * Insertion order, so this is whoever joined first. Used to hand out the
 * opening pick: who starts matters little, and picking implicitly beats
 * making the host answer a question nobody cares about.
 */
export function firstPlayerId(room: Room): string | null {
    return room.players.keys().next().value ?? null;
}

export function findClue(
    room: Room,
    clueId: string,
): { clue: Clue; category: Category } | null {
    for (const category of room.board.categories) {
        const clue = category.clues.find((c) => c.id === clueId);
        if (clue) return { clue, category };
    }
    return null;
}

/**
 * The topmost unplayed clue in a category -- the only one that may be opened.
 * Null once the category is exhausted.
 */
export function nextClueId(room: Room, category: Category): string | null {
    return category.clues.find((c) => !room.used.has(c.id))?.id ?? null;
}

/** Every clue in the round being played has been played. */
export function isRoundExhausted(room: Room): boolean {
    return categoriesInRound(room.board, room.round).every((category) =>
        category.clues.every((clue) => room.used.has(clue.id)),
    );
}

/** Whether another round is waiting after the current one. */
export function hasNextRound(room: Room): boolean {
    return room.round + 1 < roundCount(room.board);
}

/**
 * The trailing player, who picks first in the next round -- the comeback the
 * doubled values exist to create. Falls back to whoever is already picking
 * when scores are level.
 */
export function lastPlaceId(room: Room): string | null {
    const players = [...room.players.values()];
    if (!players.length) return null;
    const worst = Math.min(...players.map((p) => p.score));
    const trailing = players.filter((p) => p.score === worst);
    if (trailing.length > 1 && room.control) return room.control;
    return trailing[0]?.id ?? null;
}

/**
 * Players on the highest score. More than one on a tie: the room is told what
 * happened rather than the app inventing a decider.
 */
export function winnersOf(room: Room): string[] {
    // A tiebreaker, once won, is the answer -- the scores are still level.
    if (room.tiebreakWinner && room.players.has(room.tiebreakWinner)) {
        return [room.tiebreakWinner];
    }
    const players = [...room.players.values()];
    if (!players.length) return [];
    const best = Math.max(...players.map((p) => p.score));
    return players.filter((p) => p.score === best).map((p) => p.id);
}

/** Who may play the final round: a positive score is something to wager. */
export function finalParticipants(room: Room): string[] {
    return [...room.players.values()]
        .filter((p) => p.score > 0)
        .map((p) => p.id);
}

/** Reveal order, lowest score first, so the leader is last. */
export function finalOrder(room: Room, participants: string[]): string[] {
    return [...participants].sort(
        (a, b) =>
            (room.players.get(a)?.score ?? 0) -
            (room.players.get(b)?.score ?? 0),
    );
}

export function hasFinal(room: Room): boolean {
    return room.board.final !== null;
}

/** Whether this room plays against the clock at all. */
export function isTimed(room: Room): boolean {
    return room.board.timers !== null;
}

/**
 * Whether anyone is still able to buzz. Re-arming a window that nobody may
 * enter would just tick down to nothing, and on a tiebreaker everyone who is
 * not a contender is already locked out, so the same question answers both.
 */
export function anyoneCanBuzz(room: Room): boolean {
    return [...room.players.keys()].some((id) => !room.lockedOut.has(id));
}

/** The most a player may risk: everything they have, and no more. */
export function wagerCeiling(room: Room, playerId: string): number {
    return Math.max(0, room.players.get(playerId)?.score ?? 0);
}

function serializeFinal(
    room: Room,
    opts: { isHost: boolean; viewerId: string | null },
): FinalState | null {
    const final = room.final;
    const clue = room.board.final;
    if (!final || !clue) return null;

    const everyoneJudged = final.results.length >= final.order.length;
    // The question stays hidden until the clue is opened, or wagers would be
    // placed knowing it.
    const questionVisible = room.phase !== "finalWager";

    return {
        category: clue.category,
        question: questionVisible ? clue.question : null,
        answer: opts.isHost || everyoneJudged ? clue.answer : null,
        participants: final.participants,
        submittedWager: Object.keys(final.wagers),
        submittedAnswer: Object.keys(final.answers),
        closed: final.closed,
        revealing: final.revealing,
        // Revealing is the moment these stop being private -- the host cannot
        // judge an answer it cannot see.
        revealingWager: final.revealing
            ? (final.wagers[final.revealing] ?? 0)
            : null,
        revealingAnswer: final.revealing
            ? (final.answers[final.revealing] ?? "")
            : null,
        results: final.results,
        myWager: opts.viewerId ? (final.wagers[opts.viewerId] ?? null) : null,
        myAnswer: opts.viewerId ? (final.answers[opts.viewerId] ?? null) : null,
    };
}

/**
 * A room as one viewer may see it.
 *
 * Until the final round every viewer of a given kind saw the same thing, but
 * wagers and answers are private, so a snapshot now belongs to a viewer rather
 * than to a category of viewer.
 */
export function serialize(
    room: Room,
    opts: { isHost?: boolean; viewerId?: string | null } = {},
): GameState {
    const isHost = opts.isHost ?? false;
    const viewerId = opts.viewerId ?? null;
    let activeClue: ActiveClue | null = null;
    if (room.tiebreak) {
        activeClue = {
            id: "tiebreak",
            value: 0,
            categoryTitle: "Lisaküsimus",
            question: room.tiebreak.question,
            ...(isHost || room.answerRevealed
                ? { answer: room.tiebreak.answer }
                : {}),
        };
    } else if (room.activeClueId) {
        const found = findClue(room, room.activeClueId);
        if (found) {
            activeClue = {
                id: found.clue.id,
                value: found.clue.value,
                categoryTitle: found.category.title,
                question: found.clue.question,
                // Reaches the host always, and everyone else only once the
                // host has deliberately revealed it.
                ...(isHost || room.answerRevealed
                    ? { answer: found.clue.answer }
                    : {}),
            };
        }
    }

    return {
        code: room.code,
        phase: room.phase,
        boardTitle: room.board.title,
        categories: categoriesInRound(room.board, room.round).map(
            (category) => {
                const nextId = nextClueId(room, category);
                return {
                    id: category.id,
                    title: category.title,
                    clues: category.clues.map((clue) => ({
                        id: clue.id,
                        value: clue.value,
                        used: room.used.has(clue.id),
                        openable: clue.id === nextId,
                    })),
                };
            },
        ),
        players: [...room.players.values()].map((p) => ({
            id: p.id,
            name: p.name,
            score: p.score,
            connected: p.socketId !== null,
        })),
        activeClue,
        lockedBy: room.lockedBy,
        lockedOut: [...room.lockedOut],
        control: room.control,
        round: room.round,
        roundCount: roundCount(room.board),
        tiebreak: room.tiebreak !== null,
        armed: room.armed,
        buzzExpired: room.buzzExpired,
        timer:
            room.deadline !== null && room.deadlineKind !== null
                ? {
                      kind: room.deadlineKind,
                      remainingMs: Math.max(0, room.deadline - Date.now()),
                      totalMs: room.deadlineTotalMs ?? 0,
                  }
                : null,
        timers: room.board.timers,
        final: serializeFinal(room, { isHost, viewerId }),
        winnerIds: room.phase === "finished" ? winnersOf(room) : [],
        answerRevealed: room.answerRevealed,
        screenConnected: room.watchers.size > 0,
        isHost,
    };
}

export class RoomRegistry {
    private rooms = new Map<string, Room>();
    private sweeper: NodeJS.Timeout | null = null;
    /** Called when a room is dropped, so any stored copy goes with it. */
    onEvict: ((code: string) => void) | null = null;

    /** Takes in a room restored from a previous run. */
    adopt(room: Room): void {
        this.rooms.set(room.code, room);
    }

    create(board: Board): Room {
        let code = generateRoomCode();
        while (this.rooms.has(code)) code = generateRoomCode();

        const room: Room = {
            code,
            hostToken: randomUUID(),
            hostSocketId: null,
            board,
            players: new Map(),
            phase: "lobby",
            activeClueId: null,
            lockedBy: null,
            lockedOut: new Set(),
            control: null,
            round: 0,
            answerRevealed: false,
            armed: false,
            buzzExpired: false,
            deadline: null,
            deadlineKind: null,
            deadlineTotalMs: null,
            timer: null,
            tiebreak: null,
            tiebreakWinner: null,
            final: null,
            watchers: new Set(),
            used: new Set(),
            lastActivity: Date.now(),
        };
        this.rooms.set(code, room);
        return room;
    }

    get(code: string): Room | undefined {
        return this.rooms.get(code);
    }

    addPlayer(room: Room, name: string, socketId: string): PlayerRecord {
        const player: PlayerRecord = {
            id: randomUUID(),
            name,
            score: 0,
            token: randomUUID(),
            socketId,
            graceTimer: null,
        };
        room.players.set(player.id, player);
        room.lastActivity = Date.now();
        return player;
    }

    /** Reattaches a returning phone to its existing seat. */
    reattach(room: Room, player: PlayerRecord, socketId: string): void {
        if (player.graceTimer) {
            clearTimeout(player.graceTimer);
            player.graceTimer = null;
        }
        player.socketId = socketId;
        room.lastActivity = Date.now();
    }

    /**
     * Marks a player disconnected but keeps the seat until the grace period
     * expires, so a dropped connection never costs anyone their score.
     */
    holdSeat(room: Room, player: PlayerRecord, onExpire: () => void): void {
        player.socketId = null;
        if (player.graceTimer) clearTimeout(player.graceTimer);
        player.graceTimer = setTimeout(() => {
            room.players.delete(player.id);
            room.lockedOut.delete(player.id);
            // Pass the pick on rather than leaving the game without one.
            if (room.control === player.id) {
                room.control = firstPlayerId(room);
            }
            if (room.lockedBy === player.id) {
                room.lockedBy = null;
                if (room.phase === "locked") room.phase = "clueOpen";
            }
            onExpire();
        }, PLAYER_GRACE_MS);
        player.graceTimer.unref();
    }

    findBySocket(
        socketId: string,
    ): { room: Room; player: PlayerRecord } | null {
        for (const room of this.rooms.values()) {
            for (const player of room.players.values()) {
                if (player.socketId === socketId) return { room, player };
            }
        }
        return null;
    }

    /** Rooms whose tabloo this socket is currently displaying. */
    watchedBy(socketId: string): Room[] {
        return [...this.rooms.values()].filter((room) =>
            room.watchers.has(socketId),
        );
    }

    findHostBySocket(socketId: string): Room | null {
        for (const room of this.rooms.values()) {
            if (room.hostSocketId === socketId) return room;
        }
        return null;
    }

    startSweeper(): void {
        if (this.sweeper) return;
        this.sweeper = setInterval(() => {
            const cutoff = Date.now() - ROOM_IDLE_MS;
            for (const [code, room] of this.rooms) {
                const live =
                    room.hostSocketId !== null ||
                    [...room.players.values()].some((p) => p.socketId !== null);
                if (!live && room.lastActivity < cutoff) {
                    for (const player of room.players.values()) {
                        if (player.graceTimer) clearTimeout(player.graceTimer);
                    }
                    if (room.timer) clearTimeout(room.timer);
                    this.rooms.delete(code);
                    this.onEvict?.(code);
                }
            }
        }, 60_000);
        this.sweeper.unref();
    }

    stopSweeper(): void {
        if (this.sweeper) clearInterval(this.sweeper);
        this.sweeper = null;
    }

    /** Test/shutdown helper: drops every room and its pending timers. */
    clear(): void {
        for (const room of this.rooms.values()) {
            for (const player of room.players.values()) {
                if (player.graceTimer) clearTimeout(player.graceTimer);
            }
            if (room.timer) clearTimeout(room.timer);
        }
        this.rooms.clear();
    }

    get size(): number {
        return this.rooms.size;
    }
}
