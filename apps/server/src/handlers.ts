import type { DefaultEventsMap, Server, Socket } from "socket.io";
import type { Identity } from "./auth";
import {
    AwardInput,
    CreateRoomInput,
    HostRejoinInput,
    JoinRoomInput,
    OpenClueInput,
    RejoinInput,
    StartTiebreakInput,
    SubmitFinalAnswerInput,
    SubmitWagerInput,
    type Board,
    type ClientToServerEvents,
    type Err,
    type ServerToClientEvents,
} from "@kuldvillak/shared";
import {
    findClue,
    firstPlayerId,
    finalOrder,
    finalParticipants,
    hasFinal,
    hasNextRound,
    isRoundExhausted,
    lastPlaceId,
    nextClueId,
    wagerCeiling,
    winnersOf,
    serialize,
    type Room,
    type RoomRegistry,
} from "./rooms";

/** Resolved once per connection; null for players, who never sign in. */
export interface SocketData {
    identity: Identity | null;
}

type TypedServer = Server<
    ClientToServerEvents,
    ServerToClientEvents,
    DefaultEventsMap,
    SocketData
>;
type TypedSocket = Socket<
    ClientToServerEvents,
    ServerToClientEvents,
    DefaultEventsMap,
    SocketData
>;

const OK = { ok: true } as const;
const fail = (error: string): Err => ({ ok: false, error });

const roomChannel = (code: string) => `room:${code}`;
const hostChannel = (code: string) => `host:${code}`;

/**
 * Pushes a full snapshot to everyone in the room. The host gets a second,
 * richer copy carrying the clue answer; `except` keeps the two from
 * overlapping on the host's own socket.
 */
export function broadcast(io: TypedServer, room: Room): void {
    io.to(hostChannel(room.code)).emit(
        "state",
        serialize(room, { isHost: true }),
    );

    // Each player gets their own snapshot: during the final round a wager and
    // an answer belong to one person until the host reveals them.
    for (const player of room.players.values()) {
        if (player.socketId) {
            io.to(player.socketId).emit(
                "state",
                serialize(room, { viewerId: player.id }),
            );
        }
    }

    // Attached screens see the public view, with nothing private in it.
    for (const watcher of room.watchers) {
        io.to(watcher).emit("state", serialize(room));
    }
}

/** Ack callbacks are optional on the wire, so never call one blindly. */
function reply<T>(cb: unknown, payload: T): void {
    if (typeof cb === "function") (cb as (p: T) => void)(payload);
}

export function registerHandlers(
    io: TypedServer,
    registry: RoomRegistry,
    loadBoard: (boardId: string, email: string) => Board | null,
    persist: (room: Room) => void,
): void {
    /**
     * Where a room lands once a clue has been consumed. Both callers go
     * through here so they cannot disagree about when a game is over.
     */
    function afterClue(room: Room): void {
        room.activeClueId = null;
        room.answerRevealed = false;
        room.lockedBy = null;
        room.lockedOut.clear();
        if (!isRoundExhausted(room)) {
            room.phase = "board";
        } else {
            // A round that is played out pauses rather than rolling straight
            // on: the room wants a moment with the scores, and the board
            // should not change under an argument about the last answer.
            room.phase =
                hasNextRound(room) || hasFinal(room)
                    ? "roundBreak"
                    : "finished";
        }
    }

    /**
     * Clients and disk see the same change at the same moment, so a restart
     * resumes from exactly what the room last showed.
     */
    function push(room: Room): void {
        broadcast(io, room);
        persist(room);
    }

    /**
     * Releases every room this socket is attached to, in any role.
     *
     * Without this, hosting a second game left the socket registered as host
     * of both. findHostBySocket returns the first match in insertion order --
     * the *older* room -- so every host action silently applied to the
     * abandoned game while the console showed the new one, and players in the
     * new room were never started. Channel membership leaked the same way, so
     * the host received both rooms' broadcasts and whichever landed last won.
     *
     * Loops rather than handling a single room, because the whole point is
     * that more than one attachment may already exist.
     */
    function detachFromRooms(socket: TypedSocket): void {
        for (;;) {
            const hosted = registry.findHostBySocket(socket.id);
            if (!hosted) break;
            hosted.hostSocketId = null;
            push(hosted);
        }

        for (;;) {
            const seat = registry.findBySocket(socket.id);
            if (!seat) break;
            const { room, player } = seat;
            // Hold the seat as if they had simply dropped, so a misclick does
            // not cost anyone their score.
            registry.holdSeat(room, player, () => push(room));
            push(room);
        }

        for (const room of registry.watchedBy(socket.id)) {
            room.watchers.delete(socket.id);
            push(room);
        }

        // Clear channel membership directly, since leaving a channel is not
        // implied by any of the above. Copy first: leaving mutates the set.
        for (const channel of [...socket.rooms]) {
            if (channel.startsWith("room:") || channel.startsWith("host:")) {
                socket.leave(channel);
            }
        }
    }

    io.on("connection", (socket: TypedSocket) => {
        /** Resolves the room this socket hosts, or null if it isn't a host. */
        const asHost = (): Room | null => registry.findHostBySocket(socket.id);

        socket.on("createRoom", (input, cb) => {
            const parsed = CreateRoomInput.safeParse(input);
            if (!parsed.success) return reply(cb, fail("Vigane päring"));

            // Hosting needs a signed-in user; joining and buzzing never do.
            const identity = socket.data.identity;
            if (!identity) return reply(cb, fail("Logi sisse"));

            const board = loadBoard(parsed.data.boardId, identity.email);
            if (!board) return reply(cb, fail("Tabelit ei leitud"));

            detachFromRooms(socket);

            const room = registry.create(board);
            room.hostSocketId = socket.id;
            socket.join(roomChannel(room.code));
            socket.join(hostChannel(room.code));
            reply(cb, { ...OK, code: room.code, hostToken: room.hostToken });
            push(room);
        });

        socket.on("hostRejoin", (input, cb) => {
            const parsed = HostRejoinInput.safeParse(input);
            if (!parsed.success) return reply(cb, fail("Vigane päring"));

            const room = registry.get(parsed.data.code);
            if (!room) return reply(cb, fail("Mängu ei leitud"));
            if (room.hostToken !== parsed.data.hostToken) {
                return reply(cb, fail("Vale võti"));
            }

            detachFromRooms(socket);

            room.hostSocketId = socket.id;
            socket.join(roomChannel(room.code));
            socket.join(hostChannel(room.code));
            reply(cb, OK);
            push(room);
        });

        socket.on("joinRoom", (input, cb) => {
            const parsed = JoinRoomInput.safeParse(input);
            if (!parsed.success) return reply(cb, fail("Vigane nimi või kood"));

            const room = registry.get(parsed.data.code);
            if (!room) return reply(cb, fail("Mängu ei leitud"));

            detachFromRooms(socket);
            const player = registry.addPlayer(
                room,
                parsed.data.name,
                socket.id,
            );
            socket.join(roomChannel(room.code));
            reply(cb, { ...OK, playerId: player.id, token: player.token });
            push(room);
        });

        socket.on("rejoin", (input, cb) => {
            const parsed = RejoinInput.safeParse(input);
            if (!parsed.success) return reply(cb, fail("Vigane päring"));

            const room = registry.get(parsed.data.code);
            if (!room) return reply(cb, fail("Mängu ei leitud"));

            const player = room.players.get(parsed.data.playerId);
            if (!player || player.token !== parsed.data.token) {
                return reply(cb, fail("Koht on aegunud"));
            }

            detachFromRooms(socket);
            registry.reattach(room, player, socket.id);
            socket.join(roomChannel(room.code));
            reply(cb, OK);
            push(room);
        });

        socket.on("watchRoom", (input, cb) => {
            const code = String(input?.code ?? "").toUpperCase();
            const room = registry.get(code);
            if (!room) return reply(cb, fail("Mängu ei leitud"));

            detachFromRooms(socket);
            socket.join(roomChannel(room.code));
            room.watchers.add(socket.id);
            reply(cb, OK);
            push(room);
        });

        socket.on("startGame", (cb) => {
            const room = asHost();
            if (!room)
                return reply(cb, fail("Ainult juht saab mängu alustada"));

            room.phase = "board";
            // Opening pick goes to whoever joined first, so nobody has to be
            // asked and the board is never left without a picker.
            room.control ??= firstPlayerId(room);
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("openClue", (input, cb) => {
            const room = asHost();
            if (!room)
                return reply(cb, fail("Ainult juht saab küsimuse avada"));
            if (room.phase !== "board")
                return reply(cb, fail("Küsimus on juba avatud"));

            const parsed = OpenClueInput.safeParse(input);
            if (!parsed.success) return reply(cb, fail("Vigane küsimus"));
            const found = findClue(room, parsed.data.clueId);
            if (!found) {
                return reply(cb, fail("Küsimust ei leitud"));
            }
            if (room.used.has(parsed.data.clueId)) {
                return reply(cb, fail("Küsimus on juba mängitud"));
            }
            if (found.category.round !== room.round) {
                return reply(cb, fail("Küsimus on teisest voorust"));
            }
            // Categories are played from the top down, so a mis-click cannot
            // spoil a question that should still be in play.
            if (nextClueId(room, found.category) !== parsed.data.clueId) {
                return reply(
                    cb,
                    fail("Alusta kategooria ülemisest küsimusest"),
                );
            }

            room.activeClueId = parsed.data.clueId;
            room.phase = "clueOpen";
            room.answerRevealed = false;
            room.lockedBy = null;
            room.lockedOut.clear();
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("closeClue", (cb) => {
            const room = asHost();
            if (!room)
                return reply(cb, fail("Ainult juht saab küsimuse sulgeda"));
            if (room.tiebreak) {
                room.tiebreak = null;
                room.phase = "finished";
                room.lockedBy = null;
                room.lockedOut.clear();
                room.answerRevealed = false;
                room.lastActivity = Date.now();
                reply(cb, OK);
                return push(room);
            }
            if (!room.activeClueId)
                return reply(cb, fail("Ükski küsimus pole avatud"));

            room.used.add(room.activeClueId);
            afterClue(room);
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("award", (input, cb) => {
            const room = asHost();
            if (!room) return reply(cb, fail("Ainult juht saab punkte anda"));
            if (room.phase !== "locked" || !room.lockedBy) {
                return reply(cb, fail("Keegi pole vastamas"));
            }

            const parsed = AwardInput.safeParse(input);
            if (!parsed.success) return reply(cb, fail("Vigane päring"));

            if (room.tiebreak) {
                const contender = room.lockedBy;
                if (parsed.data.correct) {
                    room.tiebreakWinner = contender;
                    room.tiebreak = null;
                    room.phase = "finished";
                    room.lockedOut.clear();
                } else {
                    // Out of the tiebreaker, but no points change hands: this
                    // settles an order, it does not add to a score.
                    room.lockedOut.add(contender);
                    room.phase = "clueOpen";
                }
                room.lockedBy = null;
                room.answerRevealed = false;
                room.lastActivity = Date.now();
                reply(cb, OK);
                return push(room);
            }

            const player = room.players.get(room.lockedBy);
            const found = room.activeClueId
                ? findClue(room, room.activeClueId)
                : null;
            if (!player || !found)
                return reply(cb, fail("Mängija või küsimus puudub"));

            if (parsed.data.correct) {
                player.score += found.clue.value;
                // The correct answerer picks next. On a wrong answer control
                // is deliberately left alone, so if nobody gets it right it
                // stays with whoever chose the clue.
                room.control = player.id;
                room.used.add(found.clue.id);
                afterClue(room);
            } else {
                // Wrong answer: the clue stays open and everyone else can still buzz.
                player.score -= found.clue.value;
                room.lockedOut.add(player.id);
                room.lockedBy = null;
                room.phase = "clueOpen";
            }

            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("resetBuzzer", (cb) => {
            const room = asHost();
            if (!room)
                return reply(cb, fail("Ainult juht saab nuppe lähtestada"));
            if (room.phase !== "clueOpen" && room.phase !== "locked") {
                return reply(cb, fail("Ükski küsimus pole avatud"));
            }

            // The "something went wrong, re-arm everyone" button. During a
            // tiebreaker "everyone" means the contenders: clearing the set
            // outright would let the whole table into a decider they are not
            // part of.
            room.lockedBy = null;
            room.lockedOut = room.tiebreak
                ? new Set(
                      [...room.players.keys()].filter(
                          (id) => !room.tiebreak!.contenders.includes(id),
                      ),
                  )
                : new Set();
            room.phase = "clueOpen";
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("startTiebreak", (input, cb) => {
            const room = asHost();
            if (!room)
                return reply(
                    cb,
                    fail("Ainult juht saab lisaküsimust alustada"),
                );
            if (room.phase !== "finished") {
                return reply(cb, fail("Mäng pole veel läbi"));
            }

            const contenders = winnersOf(room);
            if (contenders.length < 2) {
                return reply(cb, fail("Viiki pole"));
            }

            const parsed = StartTiebreakInput.safeParse(input);
            if (!parsed.success) {
                return reply(cb, fail("Küsimus ja vastus on vajalikud"));
            }

            room.tiebreak = { ...parsed.data, contenders };
            room.tiebreakWinner = null;
            room.phase = "clueOpen";
            room.lockedBy = null;
            room.answerRevealed = false;
            // Everyone who is not tied sits this one out: it would be odd for
            // a third-placed player to decide who wins.
            room.lockedOut = new Set(
                [...room.players.keys()].filter(
                    (id) => !contenders.includes(id),
                ),
            );
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("advanceRound", (cb) => {
            const room = asHost();
            if (!room)
                return reply(cb, fail("Ainult juht saab vooru vahetada"));
            if (room.phase !== "roundBreak") {
                return reply(cb, fail("Voor pole veel läbi"));
            }

            room.activeClueId = null;
            room.lockedBy = null;
            room.lockedOut.clear();
            room.answerRevealed = false;

            if (hasNextRound(room)) {
                room.round += 1;
                room.phase = "board";
                // The trailing player picks first: that is what the doubled
                // values are for.
                room.control = lastPlaceId(room);
            } else {
                // Only a positive score is worth wagering, so anyone at or
                // below zero sits the final out with their score frozen.
                const participants = finalParticipants(room);
                room.final = {
                    participants,
                    order: finalOrder(room, participants),
                    wagers: {},
                    answers: {},
                    revealing: null,
                    results: [],
                };
                room.phase = "finalWager";
                room.control = null;
            }
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("submitWager", (input, cb) => {
            const found = registry.findBySocket(socket.id);
            if (!found) return reply(cb, fail("Sa pole mängus"));
            const { room, player } = found;

            if (room.phase !== "finalWager" || !room.final) {
                return reply(cb, fail("Panuseid ei oodata"));
            }
            if (!room.final.participants.includes(player.id)) {
                return reply(cb, fail("Sa ei osale finaalis"));
            }

            const parsed = SubmitWagerInput.safeParse(input);
            if (!parsed.success) return reply(cb, fail("Vigane panus"));
            if (parsed.data.amount > wagerCeiling(room, player.id)) {
                return reply(cb, fail("Panus ületab sinu punktisumma"));
            }

            room.final.wagers[player.id] = parsed.data.amount;
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("submitFinalAnswer", (input, cb) => {
            const found = registry.findBySocket(socket.id);
            if (!found) return reply(cb, fail("Sa pole mängus"));
            const { room, player } = found;

            if (room.phase !== "finalClue" || !room.final) {
                return reply(cb, fail("Vastuseid ei oodata"));
            }
            if (!room.final.participants.includes(player.id)) {
                return reply(cb, fail("Sa ei osale finaalis"));
            }

            const parsed = SubmitFinalAnswerInput.safeParse(input);
            if (!parsed.success) return reply(cb, fail("Vigane vastus"));

            room.final.answers[player.id] = parsed.data.text;
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("openFinalClue", (cb) => {
            const room = asHost();
            if (!room) return reply(cb, fail("Ainult juht saab finaali avada"));
            if (room.phase !== "finalWager") {
                return reply(cb, fail("Panused pole veel tehtud"));
            }

            // Anyone who did not wager is treated as having wagered nothing,
            // so a missing phone cannot stall the round.
            for (const id of room.final!.participants) {
                room.final!.wagers[id] ??= 0;
            }
            room.phase = "finalClue";
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("revealNextFinal", (cb) => {
            const room = asHost();
            if (!room || !room.final) {
                return reply(cb, fail("Finaal pole pooleli"));
            }
            if (room.phase !== "finalClue" && room.phase !== "finalReveal") {
                return reply(cb, fail("Vastuseid pole veel"));
            }
            if (room.final.revealing) {
                return reply(cb, fail("Praegune vastus on veel hindamata"));
            }

            const judged = new Set(room.final.results.map((r) => r.playerId));
            const next = room.final.order.find((id) => !judged.has(id));
            if (!next) return reply(cb, fail("Kõik vastused on näidatud"));

            room.final.revealing = next;
            room.phase = "finalReveal";
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("judgeFinal", (input, cb) => {
            const room = asHost();
            if (!room) return reply(cb, fail("Ainult juht saab hinnata"));
            if (room.phase !== "finalReveal" || !room.final?.revealing) {
                return reply(cb, fail("Ükski vastus pole näidatud"));
            }

            const parsed = AwardInput.safeParse(input);
            if (!parsed.success) return reply(cb, fail("Vigane päring"));

            const playerId = room.final.revealing;
            const wager = room.final.wagers[playerId] ?? 0;
            const player = room.players.get(playerId);
            if (player) {
                player.score += parsed.data.correct ? wager : -wager;
            }
            room.final.results.push({
                playerId,
                wager,
                answer: room.final.answers[playerId] ?? "",
                correct: parsed.data.correct,
            });
            room.final.revealing = null;

            // The leader is revealed last, so the game turns on the final card.
            room.phase =
                room.final.results.length >= room.final.order.length
                    ? "finished"
                    : "finalClue";
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("endGame", (cb) => {
            const room = asHost();
            if (!room)
                return reply(cb, fail("Ainult juht saab mängu lõpetada"));
            if (room.phase === "finished") {
                return reply(cb, fail("Mäng on juba läbi"));
            }

            // Stopping early abandons whatever was on screen: people are
            // leaving, not waiting for the clue to be judged.
            room.phase = "finished";
            room.activeClueId = null;
            room.lockedBy = null;
            room.lockedOut.clear();
            room.answerRevealed = false;
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("revealAnswer", (cb) => {
            const room = asHost();
            if (!room)
                return reply(cb, fail("Ainult juht saab vastust näidata"));
            if (!room.activeClueId)
                return reply(cb, fail("Ükski küsimus pole avatud"));

            room.answerRevealed = true;
            room.lastActivity = Date.now();
            reply(cb, OK);
            push(room);
        });

        socket.on("buzz", () => {
            const found = registry.findBySocket(socket.id);
            if (!found) return;
            const { room, player } = found;

            // The whole race resolves here. Node runs this handler to completion
            // before touching another socket's buzz, so the first invocation to see
            // `clueOpen` wins and every later one falls out on the phase check --
            // no locking needed, and arrival order at the server decides it.
            if (room.phase !== "clueOpen") return;
            if (room.lockedOut.has(player.id)) return;

            room.phase = "locked";
            room.lockedBy = player.id;
            room.lastActivity = Date.now();

            io.to(roomChannel(room.code)).emit("locked", {
                playerId: player.id,
                name: player.name,
            });
            push(room);
        });

        // Disconnecting is just detaching from everything, so it shares the
        // same path -- keeping them separate is how the tabloo leaked, since
        // only one of the two knew about watchers.
        socket.on("disconnect", () => detachFromRooms(socket));
    });
}
