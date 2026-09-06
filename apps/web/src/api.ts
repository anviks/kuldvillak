import type {
    Board,
    BoardSummary,
    FinalClue,
    Me,
    TimerSettings,
} from "@kuldvillak/shared";

export class ApiError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }

    /** Signed out, or the session expired mid-visit. */
    get isUnauthenticated(): boolean {
        return this.status === 401;
    }
}

async function request<T>(
    method: string,
    url: string,
    opts: { body?: unknown } = {},
): Promise<T> {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers["content-type"] = "application/json";

    const response = await fetch(url, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });

    if (!response.ok) {
        // The server sends { error } for every failure it authors; anything
        // else is a proxy or a crash, so fall back to the status text.
        const message = await response
            .json()
            .then((b) => b?.error)
            .catch(() => null);
        throw new ApiError(response.status, message ?? response.statusText);
    }

    // 204 and friends carry no body; parsing one would throw.
    if (
        response.status === 204 ||
        response.headers.get("content-length") === "0"
    ) {
        return undefined as T;
    }
    return response.json() as Promise<T>;
}

export const fetchMe = () => request<Me>("GET", "/api/me");

export const logout = () => request<void>("POST", "/api/auth/logout");

/**
 * Sign-in is a full page navigation, not a fetch: it ends at the identity
 * provider and comes back as a redirect, neither of which XHR can follow on
 * the app's behalf.
 */
export function signInUrl(returnTo: string = location.pathname): string {
    return `/api/auth/login?redirect=${encodeURIComponent(returnTo)}`;
}

export const listBoards = () => request<BoardSummary[]>("GET", "/api/boards");

/** The ready-made board, which belongs to nobody and so is in no list. */
export const fetchSample = () => request<BoardSummary>("GET", "/api/sample");

export const createBoard = (title?: string) =>
    request<Board>("POST", "/api/boards", { body: { title } });

export const fetchBoard = (boardId: string) =>
    request<Board>("GET", `/api/boards/${boardId}`);

export const deleteBoard = (boardId: string) =>
    request<void>("DELETE", `/api/boards/${boardId}`);

export const renameBoard = (boardId: string, title: string) =>
    request<Board>("PATCH", `/api/boards/${boardId}`, { body: { title } });

export const renameCategory = (
    boardId: string,
    categoryId: string,
    title: string,
) =>
    request<Board>("PATCH", `/api/boards/${boardId}/categories/${categoryId}`, {
        body: { title },
    });

export const updateClue = (
    boardId: string,
    clueId: string,
    patch: { question?: string; answer?: string; value?: number },
) =>
    request<Board>("PATCH", `/api/boards/${boardId}/clues/${clueId}`, {
        body: patch,
    });

export const addCategory = (boardId: string, round: number) =>
    request<Board>("POST", `/api/boards/${boardId}/rounds/${round}/categories`);

export const deleteCategory = (boardId: string, categoryId: string) =>
    request<Board>("DELETE", `/api/boards/${boardId}/categories/${categoryId}`);

export const addRow = (boardId: string, round: number) =>
    request<Board>("POST", `/api/boards/${boardId}/rounds/${round}/rows`);

export const deleteRow = (boardId: string, round: number, position: number) =>
    request<Board>(
        "DELETE",
        `/api/boards/${boardId}/rounds/${round}/rows/${position}`,
    );

export const addRound = (boardId: string) =>
    request<Board>("POST", `/api/boards/${boardId}/rounds`);

export const removeLastRound = (boardId: string) =>
    request<Board>("DELETE", `/api/boards/${boardId}/rounds`);

export const setFinal = (boardId: string, final: FinalClue) =>
    request<Board>("PUT", `/api/boards/${boardId}/final`, { body: final });

export const clearFinal = (boardId: string) =>
    request<Board>("DELETE", `/api/boards/${boardId}/final`);

/** Null switches the board to untimed. */
export const setTimers = (boardId: string, timers: TimerSettings | null) =>
    request<Board>("PUT", `/api/boards/${boardId}/timers`, {
        body: { timers },
    });
