/**
 * Domain types shared by the server and both client surfaces.
 *
 * Nothing here imports a framework: this package is the single definition of
 * every value that crosses the socket, so a renamed field is a compile error
 * on both sides rather than a silent mismatch during a live game.
 */

/**
 * Room lifecycle.
 *
 *   lobby     players are joining, no board shown yet
 *   board     board visible, host picks a clue
 *   clueOpen  clue is showing and the buzzers are armed
 *   locked    someone buzzed first; host judges their answer
 *
 * Buzzes are only ever accepted in `clueOpen`, and the move to `locked` is the
 * guard that makes the race safe -- see resolveBuzz in the server.
 */
export type Phase =
    | "lobby"
    | "board"
    | "clueOpen"
    | "locked"
    | "roundBreak"
    /** Wagers are placed knowing only the category. */
    | "finalWager"
    /** The clue is out; answers are being written. */
    | "finalClue"
    /** Answers are being shown and judged, one at a time. */
    | "finalReveal"
    | "finished";

/** Ambiguous glyphs are omitted: no I/1, no O/0. Codes get read aloud. */
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 4;

export const MAX_NAME_LENGTH = 20;

export interface Clue {
    id: string;
    value: number;
    question: string;
    answer: string;
}

export interface Category {
    id: string;
    title: string;
    /** Which round this belongs to: 0 is the first, 1 the second. */
    round: number;
    clues: Clue[];
}

/** The single wagering clue that ends a game, if the board has one. */
export interface FinalClue {
    category: string;
    question: string;
    answer: string;
}

/**
 * How long each window lasts on a board that plays against the clock.
 *
 * A board holds these rather than the server, so one table can play timed and
 * another not -- the same way the second round and the final round are each a
 * property of the board rather than a global setting.
 */
export interface TimerSettings {
    /** To buzz, counted from the moment the host arms the buzzers. */
    buzzSeconds: number;
    /** To answer, counted from the buzz that won the lock. */
    answerSeconds: number;
    /** To write a final answer, counted from the clue appearing. */
    finalSeconds: number;
}

/** Which window is counting down. */
export type TimerKind = "buzz" | "answer" | "final";

/**
 * A running countdown, as a viewer receives it.
 *
 * Deliberately a remaining duration rather than an absolute deadline: a phone
 * with a badly set clock would render an absolute time wrongly, and there is
 * nothing to gain from making every client agree with the server's clock when
 * the server is the only thing that actually decides when a window closes.
 */
export interface TimerState {
    kind: TimerKind;
    /** Left at the instant this snapshot was built. */
    remainingMs: number;
    /** What the window started at, so a client can render a proportion. */
    totalMs: number;
}

/**
 * What a new board starts with, and the only place these numbers live.
 *
 * The database columns carry defaults too, but nothing relies on them:
 * createBoard writes these values explicitly, so changing the pacing is an edit
 * here and not a schema migration.
 */
export const DEFAULT_TIMERS: TimerSettings = {
    buzzSeconds: 10,
    answerSeconds: 10,
    finalSeconds: 60,
};

/** Long enough for a slow phone, short enough to stay a limit. */
export const MIN_TIMER_SECONDS = 1;
export const MAX_TIMER_SECONDS = 300;

export interface Board {
    id: string;
    title: string;
    categories: Category[];
    /** Null when the board has no final round; that round is optional. */
    final: FinalClue | null;
    /** Null when the board plays untimed; the clock is optional too. */
    timers: TimerSettings | null;
}

export interface Player {
    id: string;
    name: string;
    score: number;
    /** False while the socket is gone but the seat is still being held open. */
    connected: boolean;
}

/** A board cell as the clients see it -- never carries question or answer text. */
export interface PublicClue {
    id: string;
    value: number;
    used: boolean;
    /**
     * True only for the topmost unplayed clue in its category. Categories are
     * worked down in order, so the server decides this and the clients render
     * it -- keeping the rule in one place rather than reimplementing it in
     * every view.
     */
    openable: boolean;
}

export interface PublicCategory {
    id: string;
    title: string;
    clues: PublicClue[];
}

/**
 * The clue currently on screen. `answer` is populated only in the host's copy
 * of the state; the board screen and the phones never receive it.
 */
export interface ActiveClue {
    id: string;
    value: number;
    categoryTitle: string;
    question: string;
    answer?: string;
}

/** One player's final round, as far as the viewer is allowed to see it. */
export interface FinalResult {
    playerId: string;
    wager: number;
    answer: string;
    correct: boolean;
}

/**
 * The final round as a viewer sees it. Wagers and answers are private until
 * the host reveals them, so this carries who has submitted rather than what.
 */
export interface FinalState {
    category: string;
    /** Hidden until the clue is opened, so nobody wagers knowing it. */
    question: string | null;
    /** Host always; everyone else once every answer has been judged. */
    answer: string | null;
    /** Who is playing: only those with a positive score when it began. */
    participants: string[];
    submittedWager: string[];
    submittedAnswer: string[];
    /**
     * Whether the writing window has closed. On a timed board the clock ends
     * it; on an untimed one it never does, and the host moves the round along
     * whenever the room is ready.
     */
    closed: boolean;
    /** Whose answer is on screen right now, and what it was. */
    revealing: string | null;
    /** Populated only while that answer is being shown; private before then. */
    revealingWager: number | null;
    revealingAnswer: string | null;
    /** Judged so far, in reveal order. */
    results: FinalResult[];
    /** The viewer's own submissions, so a reload does not lose them. */
    myWager: number | null;
    myAnswer: string | null;
}

/**
 * Full room snapshot. The server broadcasts one of these on every change
 * rather than diffing: rooms are tiny, and it removes any possibility of a
 * client drifting out of sync mid-game.
 */
export interface GameState {
    code: string;
    phase: Phase;
    boardTitle: string;
    categories: PublicCategory[];
    players: Player[];
    activeClue: ActiveClue | null;
    /** Player who currently holds the buzzer lock, if any. */
    lockedBy: string | null;
    /**
     * Whose turn it is to pick the next clue. Advisory only -- the host can
     * open any clue regardless, because a real table does not always agree
     * with the rule. Set by the last correct answer, and deliberately left
     * alone when nobody answers correctly, which is the standard convention.
     */
    control: string | null;
    /** Players who already answered this clue wrong and cannot buzz again. */
    lockedOut: string[];
    /**
     * Whether the host has pushed the answer to the shared screen. Until then
     * it reaches the host socket only.
     */
    answerRevealed: boolean;
    /**
     * Whether a tabloo (/screen/:code) is currently attached. The host console
     * nudges towards opening one while this is false, and stops once it is
     * true -- a hint that cannot tell is a hint that nags.
     */
    screenConnected: boolean;
    /** Set once the final round begins; null when a board has none. */
    final: FinalState | null;
    /**
     * Whether the buzzers are open.
     *
     * On a timed board the host opens them deliberately, once the clue has
     * been read aloud -- otherwise a long clue would eat the players' time and
     * a slow reader would be punished for it. On an untimed board they open
     * with the clue, exactly as they always have.
     */
    armed: boolean;
    /**
     * Whether the buzzers closed because the window ran out with nobody
     * ringing in, as opposed to not having been opened yet. Both leave the
     * buzzers shut, and the host deserves to know which happened.
     */
    buzzExpired: boolean;
    /** The window currently counting down, if any. */
    timer: TimerState | null;
    /** Null on a board that plays untimed. */
    timers: TimerSettings | null;
    /** Which round is being played, and how many the board has. */
    round: number;
    roundCount: number;
    /**
     * Set while a tiebreaker is being played. The clue is not on the board, so
     * it arrives through activeClue like any other, but nothing is scored.
     */
    tiebreak: boolean;
    /**
     * Who won, once the game is finished; empty before that. More than one on
     * a tie, which the room can settle however it likes.
     */
    winnerIds: string[];
    /** True only in the copy sent to the host socket. */
    isHost: boolean;
}

export function generateRoomCode(length = ROOM_CODE_LENGTH): string {
    let code = "";
    for (let i = 0; i < length; i++) {
        const index = Math.floor(Math.random() * ROOM_CODE_ALPHABET.length);
        code += ROOM_CODE_ALPHABET[index];
    }
    return code;
}

/** Uppercases and strips anything a phone keyboard might have added. */
export function normalizeRoomCode(input: string): string {
    return input
        .toUpperCase()
        .split("")
        .filter((c) => ROOM_CODE_ALPHABET.includes(c))
        .join("");
}
