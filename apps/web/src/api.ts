import {
    EDIT_TOKEN_HEADER,
    type Board,
    type CreatedBoard,
} from "@kuldvillak/shared";

export class ApiError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

async function request<T>(
    method: string,
    url: string,
    opts: { token?: string; body?: unknown } = {},
): Promise<T> {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    if (opts.token) headers[EDIT_TOKEN_HEADER] = opts.token;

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
    return response.json() as Promise<T>;
}

export const createBoard = (title?: string) =>
    request<CreatedBoard>("POST", "/api/boards", { body: { title } });

export const fetchBoard = (boardId: string) =>
    request<Board>("GET", `/api/boards/${boardId}`);

export const renameBoard = (boardId: string, token: string, title: string) =>
    request<Board>("PATCH", `/api/boards/${boardId}`, {
        token,
        body: { title },
    });

export const renameCategory = (
    boardId: string,
    token: string,
    categoryId: string,
    title: string,
) =>
    request<Board>("PATCH", `/api/boards/${boardId}/categories/${categoryId}`, {
        token,
        body: { title },
    });

export const updateClue = (
    boardId: string,
    token: string,
    clueId: string,
    patch: { question?: string; answer?: string; value?: number },
) =>
    request<Board>("PATCH", `/api/boards/${boardId}/clues/${clueId}`, {
        token,
        body: patch,
    });

export const addCategory = (boardId: string, token: string) =>
    request<Board>("POST", `/api/boards/${boardId}/categories`, { token });

export const deleteCategory = (
    boardId: string,
    token: string,
    categoryId: string,
) =>
    request<Board>(
        "DELETE",
        `/api/boards/${boardId}/categories/${categoryId}`,
        { token },
    );

export const addRow = (boardId: string, token: string) =>
    request<Board>("POST", `/api/boards/${boardId}/rows`, { token });

export const deleteRow = (boardId: string, token: string, position: number) =>
    request<Board>("DELETE", `/api/boards/${boardId}/rows/${position}`, {
        token,
    });
