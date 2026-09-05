/**
 * Seat identity lives in localStorage so a phone that locks, backgrounds or
 * reloads comes back to the same player instead of a fresh one. Keyed by room
 * code so several games can be remembered at once.
 */
export interface PlayerIdentity {
    playerId: string;
    token: string;
    name: string;
}

const playerKey = (code: string) => `kuldvillak:player:${code}`;
const hostKey = (code: string) => `kuldvillak:host:${code}`;

function read<T>(key: string): T | null {
    try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : null;
    } catch {
        return null;
    }
}

function write(key: string, value: unknown): void {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Private browsing or blocked storage: the game still works, the seat just
        // will not survive a reload.
    }
}

export const loadIdentity = (code: string): PlayerIdentity | null =>
    read<PlayerIdentity>(playerKey(code));

export const saveIdentity = (code: string, identity: PlayerIdentity): void =>
    write(playerKey(code), identity);

export const clearIdentity = (code: string): void => {
    try {
        localStorage.removeItem(playerKey(code));
    } catch {
        /* ignore */
    }
};

export const loadHostToken = (code: string): string | null =>
    read<string>(hostKey(code));

export const saveHostToken = (code: string, token: string): void =>
    write(hostKey(code), token);
