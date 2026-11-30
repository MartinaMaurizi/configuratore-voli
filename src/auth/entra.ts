/**
 * Client OpenID Connect per Microsoft Entra ID: flusso "authorization code" con PKCE, via openid-client.
 * La configurazione del tenant (discovery) si scarica alla prima richiesta di login, non all'avvio.
 */
import * as client from "openid-client";
import type { EntraConfig } from "../config.js";
import type { Claims } from "./profile.js";

/** Ciò che serve ricordare (nel cookie cifrato) tra l'andata verso Entra e il ritorno. */
export interface PendingLogin {
  state: string;
  nonce: string;
  verifier: string;
  returnTo?: string;
}

/** Il resto dell'app vede solo questa interfaccia: nei test si usa un'identità finta, senza rete. */
export interface IdentityProvider {
  start(callbackUrl: string, returnTo?: string): Promise<{ redirectTo: URL; pending: PendingLogin }>;
  finish(callbackUrl: URL, pending: PendingLogin): Promise<Claims>;
}

export function entraProvider(cfg: EntraConfig): IdentityProvider {
  let metadata: Promise<client.Configuration> | null = null;
  const issuer = new URL(`https://login.microsoftonline.com/${cfg.tenantId}/v2.0`);

  function load(): Promise<client.Configuration> {
    if (!metadata) {
      metadata = client.discovery(issuer, cfg.clientId, cfg.clientSecret);
      // se Entra non risponde, il prossimo login riprova invece di restare bloccato sull'errore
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
      if (!claims) throw new Error("risposta di Entra senza id_token");
      return claims as unknown as Claims;
    },
  };
}
