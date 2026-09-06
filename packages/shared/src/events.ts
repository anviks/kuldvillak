/**
 * The socket contract. Every inbound payload is validated against these
 * schemas at the handler boundary -- phones are untrusted input.
 */
import { z } from "zod";
import { MAX_NAME_LENGTH, ROOM_CODE_LENGTH } from "./game";
import {
    StartTiebreakInput,
    SubmitFinalAnswerInput,
    SubmitWagerInput,
} from "./boards";
import type { GameState } from "./game";

const roomCode = z.string().trim().toUpperCase().length(ROOM_CODE_LENGTH);

export const JoinRoomInput = z.object({
    code: roomCode,
    name: z.string().trim().min(1).max(MAX_NAME_LENGTH),
});
export type JoinRoomInput = z.infer<typeof JoinRoomInput>;

export const RejoinInput = z.object({
    code: roomCode,
    playerId: z.string().min(1),
    token: z.string().min(1),
});
export type RejoinInput = z.infer<typeof RejoinInput>;

export const CreateRoomInput = z.object({
    /** Which stored board the room should be played from. */
    boardId: z.string().min(1),
});
export type CreateRoomInput = z.infer<typeof CreateRoomInput>;

export const HostRejoinInput = z.object({
    code: roomCode,
    hostToken: z.string().min(1),
});
export type HostRejoinInput = z.infer<typeof HostRejoinInput>;

export const OpenClueInput = z.object({
    clueId: z.string().min(1),
});
export type OpenClueInput = z.infer<typeof OpenClueInput>;

export const AwardInput = z.object({
    /**
     * Correct awards the clue value and returns to the board. Incorrect
     * subtracts it, locks that player out of this clue, and re-arms the
     * buzzers for everyone else.
     */
    correct: z.boolean(),
});
export type AwardInput = z.infer<typeof AwardInput>;

/** Acks are a result union so the caller always gets a reason for a failure. */
export type Ok<T> = { ok: true } & T;
export type Err = { ok: false; error: string };
export type Result<T> = Ok<T> | Err;

export type CreateRoomResult = Result<{ code: string; hostToken: string }>;
export type JoinRoomResult = Result<{ playerId: string; token: string }>;
export type RejoinResult = Result<Record<string, never>>;
export type ActionResult = Result<Record<string, never>>;

export interface ClientToServerEvents {
    createRoom: (
        input: CreateRoomInput,
        cb: (res: CreateRoomResult) => void,
    ) => void;
    hostRejoin: (
        input: HostRejoinInput,
        cb: (res: RejoinResult) => void,
    ) => void;

    joinRoom: (input: JoinRoomInput, cb: (res: JoinRoomResult) => void) => void;
    rejoin: (input: RejoinInput, cb: (res: RejoinResult) => void) => void;
    /** A read-only screen (projector view) attaching to a room. */
    watchRoom: (
        input: { code: string },
        cb: (res: ActionResult) => void,
    ) => void;

    startGame: (cb: (res: ActionResult) => void) => void;
    openClue: (input: OpenClueInput, cb: (res: ActionResult) => void) => void;
    /**
     * Opens the buzzers and starts the window to press one. Timed boards only:
     * without a clock there is nothing to start, and the buzzers open with the
     * clue as they always did.
     */
    armBuzzers: (cb: (res: ActionResult) => void) => void;
    closeClue: (cb: (res: ActionResult) => void) => void;
    award: (input: AwardInput, cb: (res: ActionResult) => void) => void;
    resetBuzzer: (cb: (res: ActionResult) => void) => void;
    /** Moves into the next round once the current one is played out. */
    advanceRound: (cb: (res: ActionResult) => void) => void;
    /** Players, during the final round. */
    submitWager: (
        input: SubmitWagerInput,
        cb: (res: ActionResult) => void,
    ) => void;
    submitFinalAnswer: (
        input: SubmitFinalAnswerInput,
        cb: (res: ActionResult) => void,
    ) => void;
    /** Host, stepping the final round along. */
    openFinalClue: (cb: (res: ActionResult) => void) => void;
    revealNextFinal: (cb: (res: ActionResult) => void) => void;
    judgeFinal: (input: AwardInput, cb: (res: ActionResult) => void) => void;
    /** Stops the game early; it otherwise ends when the last clue is judged. */
    endGame: (cb: (res: ActionResult) => void) => void;
    /** Settles a shared top score with one extra clue, typed by the host. */
    startTiebreak: (
        input: StartTiebreakInput,
        cb: (res: ActionResult) => void,
    ) => void;
    /** Puts the current clue's answer on the shared screen for everyone. */
    revealAnswer: (cb: (res: ActionResult) => void) => void;

    buzz: () => void;
}

export interface ServerToClientEvents {
    /** Full snapshot; the host's copy has isHost true and carries clue answers. */
    state: (state: GameState) => void;
    /**
     * Fired the instant the lock is taken, so clients can react (sound, haptic)
     * without waiting to diff a state snapshot.
     */
    locked: (payload: { playerId: string; name: string }) => void;
    errorMessage: (payload: { message: string }) => void;
}
