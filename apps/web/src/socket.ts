import { io, type Socket } from "socket.io-client";
import type {
    ActionResult,
    ClientToServerEvents,
    CreateRoomResult,
    JoinRoomResult,
    RejoinResult,
    ServerToClientEvents,
} from "@kuldvillak/shared";

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/**
 * Same origin in both dev and prod: Vite proxies /socket.io to the API in dev,
 * and Fastify serves the built app in prod.
 *
 * `websocket` only -- skipping the long-polling handshake saves a round trip,
 * and with a single server process there is no sticky-session problem that
 * polling would solve.
 */
export const socket: AppSocket = io({
    transports: ["websocket"],
    autoConnect: true,
});

// Each wrapper keeps the ack callback typed end to end via the shared contract.
export const createRoom = (boardId: string): Promise<CreateRoomResult> =>
    new Promise((resolve) => socket.emit("createRoom", { boardId }, resolve));

export const hostRejoin = (
    code: string,
    hostToken: string,
): Promise<RejoinResult> =>
    new Promise((resolve) =>
        socket.emit("hostRejoin", { code, hostToken }, resolve),
    );

export const joinRoom = (code: string, name: string): Promise<JoinRoomResult> =>
    new Promise((resolve) => socket.emit("joinRoom", { code, name }, resolve));

export const rejoin = (
    code: string,
    playerId: string,
    token: string,
): Promise<RejoinResult> =>
    new Promise((resolve) =>
        socket.emit("rejoin", { code, playerId, token }, resolve),
    );

export const watchRoom = (code: string): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("watchRoom", { code }, resolve));

export const startGame = (): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("startGame", resolve));

export const openClue = (clueId: string): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("openClue", { clueId }, resolve));

/** Opens the buzzers once the host has read the clue aloud. */
export const armBuzzers = (): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("armBuzzers", resolve));

export const closeClue = (): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("closeClue", resolve));

export const award = (correct: boolean): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("award", { correct }, resolve));

export const resetBuzzer = (): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("resetBuzzer", resolve));

export const startTiebreak = (
    question: string,
    answer: string,
): Promise<ActionResult> =>
    new Promise((resolve) =>
        socket.emit("startTiebreak", { question, answer }, resolve),
    );

export const submitWager = (amount: number): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("submitWager", { amount }, resolve));

export const submitFinalAnswer = (text: string): Promise<ActionResult> =>
    new Promise((resolve) =>
        socket.emit("submitFinalAnswer", { text }, resolve),
    );

export const openFinalClue = (): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("openFinalClue", resolve));

export const revealNextFinal = (): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("revealNextFinal", resolve));

export const judgeFinal = (correct: boolean): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("judgeFinal", { correct }, resolve));

export const advanceRound = (): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("advanceRound", resolve));

export const endGame = (): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("endGame", resolve));

export const revealAnswer = (): Promise<ActionResult> =>
    new Promise((resolve) => socket.emit("revealAnswer", resolve));

export const buzz = (): void => {
    socket.emit("buzz");
};
