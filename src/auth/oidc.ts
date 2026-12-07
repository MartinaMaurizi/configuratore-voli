/**
 * Client OpenID Connect (flusso "authorization code" con PKCE, via openid-client) per due fornitori di identità:
 *  - Microsoft Entra ID (cloud);
 *  - Keycloak (in docker compose, realm `voli`: deploy/keycloak/).
 * La configurazione del fornitore (discovery) si scarica alla prima richiesta di login, non all'avvio.
 */
import * as client from "openid-client";
import type { EntraConfig, KeycloakConfig } from "../config.js";
import type { Claims } from "./profile.js";

export type IdpName = "entra" | "keycloak";

/** Ciò che serve ricordare (nel cookie cifrato) tra l'andata verso il fornitore e il ritorno. */
export interface PendingLogin {
  state: string;
  nonce: string;
  verifier: string;
  returnTo?: string;
  /** fornitore che ha avviato il login: il ritorno su un altro callback non vale */
  idp?: IdpName;
}

export interface LoginResult {
  claims: Claims;
  /** id_token grezzo: serve solo per chiedere al fornitore la chiusura della sua sessione all'uscita */
  idToken?: string;
}

/** Il resto dell'app vede solo questa interfaccia: nei test si usa un'identità finta, senza rete. */
export interface IdentityProvider {
  start(callbackUrl: string, returnTo?: string): Promise<{ redirectTo: URL; pending: PendingLogin }>;
  finish(callbackUrl: URL, pending: PendingLogin): Promise<Claims | LoginResult>;
  /** Indirizzo di uscita dal fornitore (RP-initiated logout); null se non lo supporta. */
  logoutUrl?(postLogoutRedirect: string, idToken?: string): Promise<URL | null>;
}

export const claimsOf = (r: Claims | LoginResult): LoginResult =>
  "claims" in r && typeof r.claims === "object" && r.claims !== null ? (r as LoginResult) : { claims: r as Claims };

interface OidcSettings {
  /** issuer atteso nei token (quello che vede il browser) */
  issuer: string;
  /** da dove l'app scarica la discovery, se diverso dall'issuer (in Docker: il nome del container) */
  internalUrl?: string | undefined;
  clientId: string;
  clientSecret: string;
  /** HTTP senza TLS: solo per un fornitore sulla stessa macchina (config.ts lo controlla) */
  allowHttp: boolean;
  label: string;
}

async function loadConfiguration(s: OidcSettings): Promise<client.Configuration> {
  const options = s.allowHttp ? { execute: [client.allowInsecureRequests] } : undefined;
  if (!s.internalUrl || s.internalUrl === s.issuer) return client.discovery(new URL(s.issuer), s.clientId, s.clientSecret, undefined, options);

  // discovery dall'indirizzo interno: deve dichiarare lo stesso issuer che vede il browser, altrimenti si rifiuta
  const res = await fetch(`${s.internalUrl.replace(/\/+$/, "")}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${s.label}: discovery non riuscita (${res.status})`);
  const metadata = (await res.json()) as client.ServerMetadata;
  if (metadata.issuer !== s.issuer) throw new Error(`${s.label}: issuer ${metadata.issuer} diverso da quello configurato ${s.issuer}`);
  const config = new client.Configuration(metadata, s.clientId, s.clientSecret);
  if (s.allowHttp) client.allowInsecureRequests(config);
  return config;
}

function oidcProvider(s: OidcSettings): Required<IdentityProvider> {
  let metadata: Promise<client.Configuration> | null = null;
  function load(): Promise<client.Configuration> {
    if (!metadata) {
      metadata = loadConfiguration(s);
      // se il fornitore non risponde, il prossimo login riprova invece di restare bloccato sull'errore
      metadata.catch(() => (metadata = null));
    }
    return metadata;
  }

  return {
    async start(callbackUrl, returnTo) {
      const config = await load();
      const pending: PendingLogin = {
        state: client.randomState(),
        nonce: client.randomNonce(),
        verifier: client.randomPKCECodeVerifier(),
        ...(returnTo ? { returnTo } : {}),
      };
      const redirectTo = client.buildAuthorizationUrl(config, {
        redirect_uri: callbackUrl,
        scope: "openid profile email",
        state: pending.state,
        nonce: pending.nonce,
        code_challenge: await client.calculatePKCECodeChallenge(pending.verifier),
        code_challenge_method: "S256",
      });
      return { redirectTo, pending };
    },

    async finish(callbackUrl, pending) {
      const config = await load();
      const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
        pkceCodeVerifier: pending.verifier,
        expectedState: pending.state,
        expectedNonce: pending.nonce,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims) throw new Error(`risposta di ${s.label} senza id_token`);
      return { claims: claims as unknown as Claims, ...(tokens.id_token ? { idToken: tokens.id_token } : {}) };
    },

    async logoutUrl(postLogoutRedirect, idToken) {
      const config = await load();
      if (!config.serverMetadata().end_session_endpoint) return null;
      return client.buildEndSessionUrl(config, {
        post_logout_redirect_uri: postLogoutRedirect,
        client_id: s.clientId,
        ...(idToken ? { id_token_hint: idToken } : {}),
      });
    },
  };
}

export function entraProvider(cfg: EntraConfig): IdentityProvider {
  const p = oidcProvider({
    issuer: `https://login.microsoftonline.com/${cfg.tenantId}/v2.0`,
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
    allowHttp: false,
    label: "Entra ID",
  });
  // con Entra l'uscita chiude solo la sessione dell'app: il resto di Microsoft 365 resta aperto, come prima
  return { start: p.start, finish: p.finish };
}

export function keycloakProvider(cfg: KeycloakConfig): IdentityProvider {
  return oidcProvider({ ...cfg, label: "Keycloak" });
}
