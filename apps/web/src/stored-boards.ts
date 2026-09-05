import type { StoredBoard } from "@kuldvillak/shared";

/**
 * There are no accounts, so the only record of which boards you authored is
 * this browser's localStorage. The edit token is kept alongside the id: losing
 * it means losing write access, which is why the editor also exposes a share
 * link carrying the token.
 */
const KEY = "kuldvillak:boards";

export function listStoredBoards(): StoredBoard[] {
    try {
        const raw = localStorage.getItem(KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function write(boards: StoredBoard[]): void {
    try {
        localStorage.setItem(KEY, JSON.stringify(boards));
    } catch {
        // Private browsing or blocked storage: editing still works for this
        // session, the board just will not be listed on the home screen.
    }
}

export function rememberBoard(board: StoredBoard): void {
    const boards = listStoredBoards().filter((b) => b.id !== board.id);
    boards.unshift(board);
    write(boards);
}

export function forgetBoard(boardId: string): void {
    write(listStoredBoards().filter((b) => b.id !== boardId));
}

export function storedToken(boardId: string): string | null {
    return listStoredBoards().find((b) => b.id === boardId)?.editToken ?? null;
}

export function updateStoredTitle(boardId: string, title: string): void {
    const boards = listStoredBoards();
    const match = boards.find((b) => b.id === boardId);
    if (!match || match.title === title) return;
    match.title = title;
    write(boards);
}
