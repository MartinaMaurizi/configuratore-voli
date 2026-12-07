import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { sql } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { entraProvider, keycloakProvider, type IdentityProvider } from "./auth/oidc.js";
import { HttpError, pageActor, requireActor as actorOf, setupAuth } from "./auth/session.js";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { suggestAirports } from "./flights/airports.js";
import { filterOptions } from "./flights/filters.js";
import { addFavorite, FavoritesFull, listFavorites, removeFavorite } from "./flights/favorites.js";
import { getSearch, listSearches, priceHistory, runSearch } from "./flights/service.js";
import { CABINS, ProviderError, SearchRequest, type FlightProvider, type ProviderInfo } from "./flights/types.js";

/** Nome della copia: in Docker è l'id del container, diverso per ogni replica. */
const INSTANCE = process.env.INSTANCE_NAME || `${hostname()}:${process.pid}`;

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

/** Errore di validazione nel formato che UI.errorModal sa mostrare ({detail, errors:[{path, message}]}). */
function badRequest(err: z.ZodError) {
  return { detail: "Dati della ricerca non validi", errors: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) };
}

const Uuid = z.string().uuid();
const Iata = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);

export interface AppDeps {
  config: Config;
  db: Db;
  provider: FlightProvider;
  /** Accesso Entra; nei test un'identità finta. Default: Entra se configurato. */
  identity?: IdentityProvider;
  /** Accesso Keycloak; nei test un'identità finta. Default: Keycloak se configurato. */
  keycloak?: IdentityProvider;
  logger?: boolean;
}

export async function buildApp({ config, db, provider, identity, keycloak, logger = false }: AppDeps): Promise<FastifyInstance> {
  // X-Forwarded-* (IP del client, protocollo) solo se c'è davvero un proxy davanti: TRUST_PROXY=1
  const app = Fastify({ logger, bodyLimit: 64 * 1024, trustProxy: config.trustProxy });

  // Intestazioni di sicurezza: tutto dal nostro dominio, niente script in linea, niente incorniciamento.
  app.addHook("onSend", async (_req, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Instance", INSTANCE);
    reply.header("Referrer-Policy", "same-origin");
    reply.header("X-Frame-Options", "DENY");
    reply.header(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    // niente fotocamera, microfono, posizione, pagamenti… e isolamento dagli altri siti (protezioni tipo Spectre):
    // l'app usa solo risorse proprie, quindi non serve altro (avvisi ZAP 10063 e 90004)
    reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()");
    reply.header("Cross-Origin-Opener-Policy", "same-origin");
    reply.header("Cross-Origin-Embedder-Policy", "require-corp");
    reply.header("Cross-Origin-Resource-Policy", "same-origin");
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      if (typeof err.extra.retryAfter === "number") reply.header("Retry-After", String(err.extra.retryAfter));
      return reply.code(err.status).send({ detail: err.message, ...err.extra });
    }
    if (err instanceof z.ZodError) return reply.code(400).send(badRequest(err));
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.code(status).send({ detail: status >= 500 || !(err instanceof Error) ? "Errore interno" : err.message });
  });

  await setupAuth(app, {
    config,
    db,
    identities: {
      entra: identity ?? (config.entra ? entraProvider(config.entra) : undefined),
      keycloak: keycloak ?? (config.keycloak ? keycloakProvider(config.keycloak) : undefined),
    },
  });
  await app.register(fastifyStatic, { root: PUBLIC_DIR, prefix: "/static/", index: false });

  const pages: Record<string, string> = { "/": "index.html", "/storico": "storico.html", "/preferiti": "preferiti.html" };
  for (const [url, file] of Object.entries(pages)) {
    const html = readFileSync(path.join(PUBLIC_DIR, file), "utf8");
    app.get(url, async (req, reply) => {
      if (!pageActor(req, reply)) return reply;
      return reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(html);
    });
  }

  // Le ricerche salvate con un altro fornitore mostrano comunque un nome leggibile.
  const known: Record<string, ProviderInfo> = {
    mock: { id: "mock", label: "Dati di prova", testData: true },
    duffel: { id: "duffel", label: "Duffel", testData: false },
    serpapi: { id: "serpapi", label: "Google Flights (SerpApi)", testData: false },
    [provider.info.id]: provider.info,
  };
  const providerLabel = (id: string): ProviderInfo => known[id] ?? { id, label: id, testData: false };

  // senza login solo il controllo di salute (per Docker)
  // controllo di salute per Docker e per il bilanciatore: risponde 503 se il database non risponde;
  // `instance` dice quale copia dell'app ha risposto (si vede il bilanciamento)
  app.get("/api/health", async (_req, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { ok: true, instance: INSTANCE };
    } catch {
      return reply.code(503).send({ ok: false, instance: INSTANCE, detail: "database non raggiungibile" });
    }
  });

  app.get("/api/provider", async (req) => {
    actorOf(req);
    return { ...provider.info, cabins: CABINS };
  });

  app.get("/api/airports", async (req) => {
    actorOf(req);
    const q = z.object({ q: z.string().max(60).default("") }).parse(req.query);
    return { airports: suggestAirports(q.q) };
  });

  app.post("/api/searches", async (req, reply) => {
    const actor = actorOf(req);
    const parsed = SearchRequest.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(badRequest(parsed.error));
    // se chi ha chiesto chiude la pagina, la chiamata al fornitore si interrompe
    const ctl = new AbortController();
    // "close" della risposta: scatta a risposta inviata o se il browser si scollega prima. (Quello della richiesta
    // no: in Node scatta appena il corpo è stato letto, e annullerebbe subito ogni ricerca.)
    reply.raw.on("close", () => { if (!reply.raw.writableFinished) ctl.abort(); });
    try {
      const result = await runSearch(db, actor, provider, parsed.data, ctl.signal);
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof ProviderError) {
        const searchId = (e as ProviderError & { searchId?: string }).searchId ?? null;
        return reply.code(e.status).send({ detail: e.message, kind: "provider", searchId });
      }
      throw e;
    }
  });

  app.get("/api/searches", async (req, reply) => {
    const actor = actorOf(req);
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        origin: Iata.optional(),
        destination: Iata.optional(),
        mine: z.enum(["0", "1"]).optional().transform((v) => v === "1"),
      })
      .safeParse(req.query);
    if (!q.success) return reply.code(400).send(badRequest(q.error));
    // nome leggibile del fornitore (es. "Google Flights (SerpApi)") accanto al suo identificativo tecnico
    const rows = await listSearches(db, actor, q.data);
    return { searches: rows.map((s) => ({ ...s, providerLabel: providerLabel(s.provider).label })) };
  });

  app.get("/api/searches/:id", async (req, reply) => {
    const actor = actorOf(req);
    const id = Uuid.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ detail: "Ricerca non trovata" });
    const s = await getSearch(db, actor, id.data, providerLabel);
    if (!s) return reply.code(404).send({ detail: "Ricerca non trovata" });
    return s;
  });

  // Filtri dei risultati: quali opzioni portano ancora ad almeno un volo (SAT con DPLL, flights/filters.ts).
  // POST perché le scelte sono un oggetto JSON; non cambia nulla nel database.
  app.post("/api/searches/:id/filters", async (req, reply) => {
    const actor = actorOf(req);
    const id = Uuid.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ detail: "Ricerca non trovata" });
    const body = z
      .object({ carriers: z.array(z.string().max(200)).max(200).nullable().default(null), bag: z.boolean().default(false), refund: z.boolean().default(false) })
      .safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send(badRequest(body.error));
    const s = await getSearch(db, actor, id.data, providerLabel);
    if (!s) return reply.code(404).send({ detail: "Ricerca non trovata" });
    return filterOptions(s.offers, body.data);
  });

  app.get("/api/history", async (req, reply) => {
    actorOf(req);
    const q = z.object({ origin: Iata, destination: Iata, cabin: z.enum(CABINS).default("economy") }).safeParse(req.query);
    if (!q.success) return reply.code(400).send(badRequest(q.error));
    return { points: await priceHistory(db, q.data.origin, q.data.destination, q.data.cabin) };
  });

  // Preferiti: sempre e solo quelli di chi chiama (anche per manager e admin); l'utente viene dalla sessione, mai dal corpo.
  app.get("/api/favorites", async (req, reply) => {
    const actor = actorOf(req);
    const q = z.object({ searchId: Uuid.optional() }).safeParse(req.query);
    if (!q.success) return reply.code(400).send(badRequest(q.error));
    return { favorites: await listFavorites(db, actor, providerLabel, q.data) };
  });

  app.post("/api/favorites", async (req, reply) => {
    const actor = actorOf(req);
    const body = z.object({ searchId: Uuid, offerId: z.string().min(1).max(300) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send(badRequest(body.error));
    try {
      const fav = await addFavorite(db, actor, body.data.searchId, body.data.offerId);
      if (!fav) return reply.code(404).send({ detail: "Volo non trovato" });
      return reply.code(fav.created ? 201 : 200).send({ id: fav.id });
    } catch (e) {
      if (e instanceof FavoritesFull) return reply.code(409).send({ detail: e.message });
      throw e;
    }
  });

  app.delete("/api/favorites/:id", async (req, reply) => {
    const actor = actorOf(req);
    const id = Uuid.safeParse((req.params as { id: string }).id);
    if (!id.success || !(await removeFavorite(db, actor, id.data))) return reply.code(404).send({ detail: "Preferito non trovato" });
    return reply.code(204).send();
  });

  return app;
}
