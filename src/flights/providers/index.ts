import type { Config } from "../../config.js";
import type { FlightProvider } from "../types.js";
import { createDuffelProvider } from "./duffel.js";
import { createMockProvider } from "./mock.js";

/** Unico punto in cui si sceglie il fornitore (variabile FLIGHT_PROVIDER). */
export function providerFromConfig(c: Pick<Config, "flightProvider" | "duffelToken">): FlightProvider {
  switch (c.flightProvider) {
    case "duffel":
      return createDuffelProvider({ token: c.duffelToken! });
    case "mock":
      return createMockProvider();
  }
}
