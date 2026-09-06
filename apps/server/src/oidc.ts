import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";

export interface OidcConfig {
    /** e.g. https://accounts.google.com -- anything speaking OIDC works. */
    issuer: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
}

/** Only the three endpoints this flow needs, out of everything discovery returns. */
interface Discovery {
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    jwks_uri: string;
}

/** PKCE: the challenge is a hash, so the verifier never crosses the browser. */
function challengeFor(verifier: string): string {
    return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * An OpenID Connect relying party, small enough to read in one sitting.
 *
 * Endpoints come from the provider's discovery document rather than being
 * written down here, which is what makes the identity provider a setting. It
 * is Google today; pointing OIDC_ISSUER at a self-hosted Keycloak, Authentik
 * or Zitadel needs no code change.
 */
export class OidcClient {
    private discovery: Promise<Discovery> | null = null;
    private keys: ReturnType<typeof createRemoteJWKSet> | null = null;

    constructor(private readonly config: OidcConfig) {}

    /** Fetched once and reused; the document is effectively static. */
    private async discover(): Promise<Discovery> {
        this.discovery ??= (async () => {
            const url = new URL(
                ".well-known/openid-configuration",
                this.config.issuer.endsWith("/")
                    ? this.config.issuer
                    : `${this.config.issuer}/`,
            );
            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(
                    `OIDC discovery failed: ${response.status} ${url}`,
                );
            }
            return (await response.json()) as Discovery;
        })();

        try {
            return await this.discovery;
        } catch (error) {
            // Do not cache a failure for the life of the process; a provider
            // that was briefly unreachable must be retried.
            this.discovery = null;
            throw error;
        }
    }

    /** Where to send the browser to sign in. */
    async authorizationUrl(flow: {
        state: string;
        nonce: string;
        codeVerifier: string;
    }): Promise<string> {
        const { authorization_endpoint } = await this.discover();
        const url = new URL(authorization_endpoint);
        url.searchParams.set("client_id", this.config.clientId);
        url.searchParams.set("redirect_uri", this.config.redirectUri);
        url.searchParams.set("response_type", "code");
        url.searchParams.set("scope", "openid email");
        url.searchParams.set("state", flow.state);
        url.searchParams.set("nonce", flow.nonce);
        url.searchParams.set("code_challenge", challengeFor(flow.codeVerifier));
        url.searchParams.set("code_challenge_method", "S256");
        return url.toString();
    }

    /**
     * Turns the code the provider sent back into a verified email address.
     *
     * Throws rather than returning null on every failure path, so a caller
     * cannot mistake "could not verify" for "not signed in" -- the two want
     * very different responses.
     */
    async verify(opts: {
        code: string;
        codeVerifier: string;
        nonce: string;
    }): Promise<string> {
        const discovery = await this.discover();

        const response = await fetch(discovery.token_endpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                code: opts.code,
                redirect_uri: this.config.redirectUri,
                client_id: this.config.clientId,
                client_secret: this.config.clientSecret,
                code_verifier: opts.codeVerifier,
            }),
        });
        if (!response.ok) {
            throw new Error(`token exchange failed: ${response.status}`);
        }

        const body = (await response.json()) as { id_token?: string };
        if (!body.id_token)
            throw new Error("token response carried no id_token");

        this.keys ??= createRemoteJWKSet(new URL(discovery.jwks_uri));
        // Signature, issuer and audience, all checked against the provider's
        // published keys. An id_token that fails any of them is a forgery.
        const { payload } = await jwtVerify(body.id_token, this.keys, {
            issuer: discovery.issuer,
            audience: this.config.clientId,
        });

        // Ties this token to the sign-in that was actually started here, so a
        // token obtained elsewhere cannot be replayed into our callback.
        if (payload.nonce !== opts.nonce) throw new Error("nonce mismatch");

        // Without this, a provider that lets anyone claim any address would
        // let them claim one on the allowlist.
        if (payload.email_verified !== true) {
            throw new Error("email is not verified by the provider");
        }
        const email = payload.email;
        if (typeof email !== "string" || !email) {
            throw new Error("id_token carried no email");
        }
        return email;
    }
}

export interface AllowList {
    allows(email: string): boolean;
    /** Zero means nobody can sign in, which is worth refusing to start over. */
    readonly size: number;
}

/**
 * Who is allowed in, from the environment.
 *
 * An allowlist rather than accounts: the set of people who host a quiz is
 * small and known, and there is nothing to register, reset or lock out.
 * Comparison is case-insensitive, because an address typed into a systemd
 * unit and one returned by a provider will not always agree on case.
 */
export function emailAllowList(raw: string | undefined): AllowList {
    const allowed = new Set(
        (raw ?? "")
            .split(",")
            .map((entry) => entry.trim().toLowerCase())
            .filter(Boolean),
    );
    return {
        size: allowed.size,
        allows: (email) => allowed.has(email.trim().toLowerCase()),
    };
}
