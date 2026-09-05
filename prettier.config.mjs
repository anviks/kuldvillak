/**
 * Prettier is deliberately unconfigured beyond the few settings below --
 * its defaults are its recommendation, and the value is in not debating style.
 *
 * @type {import("prettier").Config}
 */
export default {
    // Non-default: 4-space indentation.
    tabWidth: 4,

    // Prettier's default, stated explicitly because it is a deliberate choice
    // here rather than an accident.
    semi: true,

    // Matches .gitattributes, which pins this repo to LF. Leaving it implicit
    // would let an editor on Windows reintroduce CRLF.
    endOfLine: "lf",
};
