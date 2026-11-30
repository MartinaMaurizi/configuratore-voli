import type { Config } from "../../config.js";
import type { FlightProvider } from "../types.js";
import { createDuffelProvider } from "./duffel.js";
import { createMockProvider } from "./mock.js";
import { createSerpApiProvider } from "./serpapi.js";

/** Unico punto in cui si sceglie il fornitore (variabile FLIGHT_PROVIDER). */
export function providerFromConfig(c: Pick<Config, "flightProvider" | "duffelToken" | "serpApiKey" | "serpApiReturnOptions">): FlightProvider {
  switch (c.flightProvider) {
    case "serpapi":
      return createSerpApiProvider({ apiKey: c.serpApiKey!, returnOptions: c.serpApiReturnOptions });
    case "duffel":
      return createDuffelProvider({ token: c.duffelToken! });
    case "mock":
      return createMockProvider();
  }
}
