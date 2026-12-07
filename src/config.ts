import { z } from "zod";

export const ROLES = ["user", "manager", "admin"] as const;
export type Role = (typeof ROLES)[number];

const flag = z
  .string()
  .optional()
  .transform((v) => v === "1" || v?.toLowerCase() === "true");
const optionalStr = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));
const csv = z
  .string()
  .optional()
  .transform((v) => (v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));

const Env = z.object({
  PORT: z.coerce.number().int().default(8090),
  /**
   * fidarsi di X-Forwarded-For/-Proto: solo dietro un proxy che li riscrive (Caddy in docker compose) e quando l'app non
   * è raggiungibile direttamente; altrimenti un client potrebbe inventarsi l'IP e aggirare il limite ai tentativi
   */
  TRUST_PROXY: z.string().optional().transform((v) => v === "1" || v?.toLowerCase() === "true"),
  HOST: z.string().default("127.0.0.1"),
  NODE_ENV: z.string().default("development"),
  /** PostgreSQL (docker compose). Senza: PGlite in PGLITE_DIR, solo per sviluppo. */
  DATABASE_URL: optionalStr,
  PGLITE_DIR: z.string().default("./.data/pglite"),
  /** applica le migrazioni all'avvio (default sì); con più copie: 0, e `npm run db:migrate` come passo separato */
  MIGRATE_ON_START: z.string().optional().transform((v) => v !== "0" && v?.toLowerCase() !== "false"),
  /** "mock" (dati di prova) | "serpapi" (Google Flights via SerpApi) | "duffel" */
  FLIGHT_PROVIDER: z.enum(["mock", "serpapi", "duffel"]).default("mock"),
  DUFFEL_TOKEN: optionalStr,
  SERPAPI_KEY: optionalStr,
  /** andata e ritorno: quante andate completare col ritorno (ognuna = una ricerca SerpApi in più) */
  SERPAPI_RETURN_OPTIONS: z.coerce.number().int().min(1).max(5).default(3),
  // ── accesso con Entra ID ──
  /** chiave del cookie di sessione: obbligatoria se DEV_AUTH_BYPASS non è attivo */
  APP_SECRET: optionalStr,
  /** URL pubblico (redirect URI di Entra = PUBLIC_URL/auth/callback); senza, dagli header X-Forwarded-* */
  PUBLIC_URL: optionalStr,
  ENTRA_TENANT_ID: optionalStr,
  ENTRA_CLIENT_ID: optionalStr,
  ENTRA_CLIENT_SECRET: optionalStr,
  ENTRA_REQUIRED_GROUP: optionalStr,
  ENTRA_ADMIN_GROUP: optionalStr,
  ENTRA_MANAGER_GROUP: optionalStr,
  ADMIN_USERS: csv,
  // ── accesso con Keycloak (realm `voli`, deploy/keycloak) ──
  /** issuer del realm come lo vede il browser, es. http://localhost:8180/realms/voli */
  KEYCLOAK_ISSUER: optionalStr,
  /** indirizzo del realm raggiungibile dall'app, se diverso (in docker compose: http://keycloak:8080/realms/voli) */
  KEYCLOAK_INTERNAL_URL: optionalStr,
  KEYCLOAK_CLIENT_ID: optionalStr,
  KEYCLOAK_CLIENT_SECRET: optionalStr,
  // ── accesso con email e password ──
  /** attiva il login con email e password (account nella tabella users) */
  LOCAL_AUTH: flag,
  /** chiunque può crearsi un account (profilo user); senza, gli account si creano con `npm run user:add` */
  LOCAL_SIGNUP: flag,
  DEV_AUTH_BYPASS: flag,
  DEV_USER_NAME: z.string().default("Dev"),
  DEV_USER_EMAIL: z.string().default("dev@local"),
  DEV_USER_ROLE: z.enum(ROLES).optional(),
});

export interface EntraConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}

export interface KeycloakConfig {
  issuer: string;
  internalUrl: string | undefined;
  clientId: string;
  clientSecret: string;
  /** HTTP senza TLS: solo con Keycloak sulla stessa macchina */
  allowHttp: boolean;
}

/** Utente fittizio di sviluppo: stessa forma del profilo che arriva da Entra. */
export interface DevUser {
  subject: string;
  email: string;
  name: string;
  role: Role;
}

export interface Config {
  port: number;
  trustProxy: boolean;
  host: string;
  nodeEnv: string;
  databaseUrl: string | undefined;
  pgliteDir: string;
  migrateOnStart: boolean;
  flightProvider: "mock" | "serpapi" | "duffel";
  duffelToken: string | undefined;
  serpApiKey: string | undefined;
  serpApiReturnOptions: number;
  appSecret: string;
  publicUrl: string | undefined;
  entra: EntraConfig | undefined;
  keycloak: KeycloakConfig | undefined;
  requiredGroup: string | undefined;
  adminGroup: string | undefined;
  managerGroup: string | undefined;
  adminUsers: string[];
  /** login con email e password attivo */
  localAuth: boolean;
  /** registrazione libera (solo con localAuth) */
  localSignup: boolean;
  /** cookie solo su HTTPS: sempre, tranne in sviluppo su http://localhost */
  secureCookies: boolean;
  devAuthBypass: boolean;
  /** utente fittizio quando DEV_AUTH_BYPASS=1 (uno diverso per email: si simulano più utenti cambiando DEV_USER_EMAIL) */
  devUser: DevUser | undefined;
}

/** Host raggiungibile solo dalla macchina locale; un PUBLIC_URL assente conta come locale, uno illeggibile no. */
function isLocalUrl(url: string | undefined): boolean {
  if (!url) return true;
  if (!URL.canParse(url)) return false;
  const host = new URL(url).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost") || host.endsWith(".local");
}

/** Keycloak: tutte e tre le variabili o nessuna; HTTP solo se Keycloak gira sulla stessa macchina. */
function keycloakFrom(e: z.output<typeof Env>): KeycloakConfig | undefined {
  const set = [e.KEYCLOAK_ISSUER, e.KEYCLOAK_CLIENT_ID, e.KEYCLOAK_CLIENT_SECRET];
  // KEYCLOAK_INTERNAL_URL da solo (lo imposta docker compose) non attiva nulla
  if (set.every((v) => !v)) return undefined;
  if (!set.every(Boolean)) throw new Error("Keycloak: servono KEYCLOAK_ISSUER, KEYCLOAK_CLIENT_ID e KEYCLOAK_CLIENT_SECRET");
  const issuer = e.KEYCLOAK_ISSUER!.replace(/\/+$/, "");
  if (!URL.canParse(issuer) || !/^https?:$/.test(new URL(issuer).protocol)) throw new Error("KEYCLOAK_ISSUER non è un indirizzo http(s)");
  if (!/\/realms\/[^/]+$/.test(new URL(issuer).pathname)) throw new Error("KEYCLOAK_ISSUER deve finire con /realms/<nome del realm>");
  const allowHttp = issuer.startsWith("http://");
  // senza TLS il codice di autorizzazione e i token viaggiano in chiaro: si accetta solo sulla stessa macchina
  // (non `.local`: è un altro computer della rete); l'indirizzo interno è la rete privata di docker compose
  const host = new URL(issuer).hostname;
  const sameMachine = host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
  if (allowHttp && !sameMachine) throw new Error("KEYCLOAK_ISSUER in http:// solo su localhost: altrove serve https://");
  const internalUrl = e.KEYCLOAK_INTERNAL_URL?.replace(/\/+$/, "");
  if (internalUrl && (!URL.canParse(internalUrl) || (internalUrl.startsWith("http://") && !allowHttp)))
    throw new Error("KEYCLOAK_INTERNAL_URL non valido (in http:// solo se anche KEYCLOAK_ISSUER è locale)");
  return { issuer, internalUrl, clientId: e.KEYCLOAK_CLIENT_ID!, clientSecret: e.KEYCLOAK_CLIENT_SECRET!, allowHttp };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = Env.parse(env);
  if (e.FLIGHT_PROVIDER === "duffel" && !e.DUFFEL_TOKEN) throw new Error("FLIGHT_PROVIDER=duffel richiede DUFFEL_TOKEN");
  if (e.FLIGHT_PROVIDER === "serpapi" && !e.SERPAPI_KEY) throw new Error("FLIGHT_PROVIDER=serpapi richiede SERPAPI_KEY (https://serpapi.com/manage-api-key)");
  if (e.NODE_ENV === "production" && !e.DATABASE_URL) throw new Error("in produzione serve DATABASE_URL (PostgreSQL)");
  if (!e.APP_SECRET && !e.DEV_AUTH_BYPASS) throw new Error("APP_SECRET mancante (obbligatorio quando DEV_AUTH_BYPASS non è attivo)");
  if (e.APP_SECRET && e.APP_SECRET.length < 32) throw new Error("APP_SECRET troppo corto: almeno 32 caratteri (openssl rand -base64 48)");
  const entra =
    e.ENTRA_TENANT_ID && e.ENTRA_CLIENT_ID && e.ENTRA_CLIENT_SECRET
      ? { tenantId: e.ENTRA_TENANT_ID, clientId: e.ENTRA_CLIENT_ID, clientSecret: e.ENTRA_CLIENT_SECRET }
      : undefined;
  const keycloak = keycloakFrom(e);
  if (e.LOCAL_SIGNUP && !e.LOCAL_AUTH) throw new Error("LOCAL_SIGNUP=1 richiede LOCAL_AUTH=1");
  if (!entra && !keycloak && !e.LOCAL_AUTH && !e.DEV_AUTH_BYPASS)
    throw new Error(
      "nessun accesso configurato: ENTRA_TENANT_ID, ENTRA_CLIENT_ID ed ENTRA_CLIENT_SECRET, oppure KEYCLOAK_ISSUER, KEYCLOAK_CLIENT_ID e KEYCLOAK_CLIENT_SECRET, oppure LOCAL_AUTH=1, oppure DEV_AUTH_BYPASS=1 in locale",
    );
  if (e.DEV_AUTH_BYPASS && (entra || keycloak || e.LOCAL_AUTH || e.NODE_ENV === "production" || !isLocalUrl(e.PUBLIC_URL)))
    throw new Error("DEV_AUTH_BYPASS vale solo in locale: non con Entra ID, Keycloak o LOCAL_AUTH, né in produzione, né con PUBLIC_URL su un host pubblico");
  const publicUrl = e.PUBLIC_URL?.replace(/\/+$/, "");
  // su http://localhost Safari non conserva i cookie Secure: se l'app è raggiungibile solo in locale senza HTTPS
  // (anche docker compose sul proprio Mac) si rinuncia al flag; con un indirizzo vero il cookie è sempre Secure
  const plainLocal = !!publicUrl && publicUrl.startsWith("http://") && isLocalUrl(publicUrl);
  const email = e.DEV_USER_EMAIL;
  const devRole: Role = e.DEV_USER_ROLE ?? (e.ADMIN_USERS.includes(email.toLowerCase()) ? "admin" : "user");
  return {
    port: e.PORT,
    trustProxy: e.TRUST_PROXY,
    host: e.HOST,
    nodeEnv: e.NODE_ENV,
    databaseUrl: e.DATABASE_URL,
    pgliteDir: e.PGLITE_DIR,
    migrateOnStart: e.MIGRATE_ON_START,
    flightProvider: e.FLIGHT_PROVIDER,
    duffelToken: e.DUFFEL_TOKEN,
    serpApiKey: e.SERPAPI_KEY,
    serpApiReturnOptions: e.SERPAPI_RETURN_OPTIONS,
    appSecret: e.APP_SECRET ?? "dev-secret-solo-locale-dev-secret-solo-locale",
    publicUrl,
    entra,
    keycloak,
    requiredGroup: e.ENTRA_REQUIRED_GROUP,
    adminGroup: e.ENTRA_ADMIN_GROUP,
    managerGroup: e.ENTRA_MANAGER_GROUP,
    adminUsers: e.ADMIN_USERS,
    localAuth: e.LOCAL_AUTH,
    localSignup: e.LOCAL_SIGNUP,
    secureCookies: !e.DEV_AUTH_BYPASS && !plainLocal,
    devAuthBypass: e.DEV_AUTH_BYPASS,
    devUser: e.DEV_AUTH_BYPASS ? { subject: `dev:${email}`, email, name: e.DEV_USER_NAME, role: devRole } : undefined,
  };
}
