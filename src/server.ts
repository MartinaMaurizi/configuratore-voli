import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { openDb } from "./db/client.js";
import { providerFromConfig } from "./flights/providers/index.js";

const config = loadConfig();
const handle = await openDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir, migrate: config.migrateOnStart });
const provider = providerFromConfig(config);
const app = await buildApp({ config, db: handle.db, provider, logger: true });

app.log.info(
  `database: ${handle.kind}${handle.kind === "pglite" ? ` (${config.pgliteDir}, solo sviluppo)` : ""} · fornitore: ${provider.info.label} · accesso: ${
    config.devAuthBypass
      ? `DEV_AUTH_BYPASS (${config.devUser!.email}, ${config.devUser!.role})`
      : [config.entra && "Entra ID", config.keycloak && `Keycloak (${config.keycloak.issuer})`, config.localAuth && `email e password${config.localSignup ? " (registrazione aperta)" : ""}`].filter(Boolean).join(" + ")
  }`,
);

const stop = async () => {
  await app.close();
  await handle.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

await app.listen({ port: config.port, host: config.host });
