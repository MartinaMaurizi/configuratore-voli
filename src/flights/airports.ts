/**
 * Aeroporti per il completamento automatico e per i dati di prova (distanze). Elenco breve e statico:
 * con un fornitore reale si può sostituire con la sua API dei luoghi (es. Duffel /places/suggestions).
 */
export interface Airport {
  code: string;
  city: string;
  name: string;
  country: string;
  lat: number;
  lon: number;
}

const A = (code: string, city: string, name: string, country: string, lat: number, lon: number): Airport => ({ code, city, name, country, lat, lon });

export const AIRPORTS: readonly Airport[] = [
  A("FCO", "Roma", "Fiumicino", "Italia", 41.8003, 12.2389),
  A("CIA", "Roma", "Ciampino", "Italia", 41.7994, 12.5949),
  A("MXP", "Milano", "Malpensa", "Italia", 45.6306, 8.7281),
  A("LIN", "Milano", "Linate", "Italia", 45.4451, 9.2767),
  A("BGY", "Bergamo", "Orio al Serio", "Italia", 45.6739, 9.7042),
  A("VCE", "Venezia", "Marco Polo", "Italia", 45.5053, 12.3519),
  A("BLQ", "Bologna", "Guglielmo Marconi", "Italia", 44.5354, 11.2887),
  A("FLR", "Firenze", "Peretola", "Italia", 43.81, 11.2051),
  A("PSA", "Pisa", "Galileo Galilei", "Italia", 43.6839, 10.3927),
  A("TRN", "Torino", "Caselle", "Italia", 45.2008, 7.6496),
  A("NAP", "Napoli", "Capodichino", "Italia", 40.886, 14.2908),
  A("BRI", "Bari", "Karol Wojtyła", "Italia", 41.1389, 16.7606),
  A("CTA", "Catania", "Fontanarossa", "Italia", 37.4668, 15.0664),
  A("PMO", "Palermo", "Falcone e Borsellino", "Italia", 38.1759, 13.091),
  A("CAG", "Cagliari", "Elmas", "Italia", 39.2515, 9.0543),
  A("LHR", "Londra", "Heathrow", "Regno Unito", 51.47, -0.4543),
  A("LGW", "Londra", "Gatwick", "Regno Unito", 51.1537, -0.1821),
  A("CDG", "Parigi", "Charles de Gaulle", "Francia", 49.0097, 2.5479),
  A("ORY", "Parigi", "Orly", "Francia", 48.7262, 2.3652),
  A("NCE", "Nizza", "Costa Azzurra", "Francia", 43.6584, 7.2159),
  A("FRA", "Francoforte", "Francoforte", "Germania", 50.0379, 8.5622),
  A("MUC", "Monaco di Baviera", "Franz Josef Strauss", "Germania", 48.3538, 11.7861),
  A("BER", "Berlino", "Brandeburgo", "Germania", 52.3667, 13.5033),
  A("AMS", "Amsterdam", "Schiphol", "Paesi Bassi", 52.3105, 4.7683),
  A("BRU", "Bruxelles", "Zaventem", "Belgio", 50.901, 4.4844),
  A("ZRH", "Zurigo", "Kloten", "Svizzera", 47.4582, 8.5555),
  A("GVA", "Ginevra", "Cointrin", "Svizzera", 46.2381, 6.109),
  A("VIE", "Vienna", "Schwechat", "Austria", 48.1103, 16.5697),
  A("MAD", "Madrid", "Barajas", "Spagna", 40.4983, -3.5676),
  A("BCN", "Barcellona", "El Prat", "Spagna", 41.2974, 2.0833),
  A("LIS", "Lisbona", "Humberto Delgado", "Portogallo", 38.7742, -9.1342),
  A("ATH", "Atene", "Eleftherios Venizelos", "Grecia", 37.9364, 23.9445),
  A("IST", "Istanbul", "Istanbul", "Turchia", 41.2753, 28.7519),
  A("CPH", "Copenaghen", "Kastrup", "Danimarca", 55.618, 12.6508),
  A("ARN", "Stoccolma", "Arlanda", "Svezia", 59.6519, 17.9186),
  A("DUB", "Dublino", "Dublino", "Irlanda", 53.4264, -6.2499),
  A("WAW", "Varsavia", "Chopin", "Polonia", 52.1657, 20.9671),
  A("PRG", "Praga", "Václav Havel", "Cechia", 50.1008, 14.26),
  A("DXB", "Dubai", "Dubai International", "Emirati Arabi Uniti", 25.2532, 55.3657),
  A("DOH", "Doha", "Hamad", "Qatar", 25.2731, 51.6081),
  A("CAI", "Il Cairo", "Il Cairo", "Egitto", 30.1219, 31.4056),
  A("TLV", "Tel Aviv", "Ben Gurion", "Israele", 32.0055, 34.8854),
  A("JFK", "New York", "John F. Kennedy", "Stati Uniti", 40.6413, -73.7781),
  A("EWR", "New York", "Newark Liberty", "Stati Uniti", 40.6895, -74.1745),
  A("BOS", "Boston", "Logan", "Stati Uniti", 42.3656, -71.0096),
  A("ORD", "Chicago", "O'Hare", "Stati Uniti", 41.9742, -87.9073),
  A("MIA", "Miami", "Miami International", "Stati Uniti", 25.7959, -80.287),
  A("LAX", "Los Angeles", "Los Angeles International", "Stati Uniti", 33.9416, -118.4085),
  A("SFO", "San Francisco", "San Francisco International", "Stati Uniti", 37.6213, -122.379),
  A("YYZ", "Toronto", "Pearson", "Canada", 43.6777, -79.6248),
  A("GRU", "San Paolo", "Guarulhos", "Brasile", -23.4356, -46.4731),
  A("EZE", "Buenos Aires", "Ezeiza", "Argentina", -34.8222, -58.5358),
  A("JNB", "Johannesburg", "O. R. Tambo", "Sudafrica", -26.1392, 28.246),
  A("DEL", "Nuova Delhi", "Indira Gandhi", "India", 28.5562, 77.1),
  A("BKK", "Bangkok", "Suvarnabhumi", "Thailandia", 13.69, 100.7501),
  A("SIN", "Singapore", "Changi", "Singapore", 1.3644, 103.9915),
  A("HKG", "Hong Kong", "Hong Kong International", "Cina", 22.308, 113.9185),
  A("PEK", "Pechino", "Capital", "Cina", 40.0799, 116.6031),
  A("NRT", "Tokyo", "Narita", "Giappone", 35.772, 140.3929),
  A("HND", "Tokyo", "Haneda", "Giappone", 35.5494, 139.7798),
  A("ICN", "Seul", "Incheon", "Corea del Sud", 37.4602, 126.4407),
  A("SYD", "Sydney", "Kingsford Smith", "Australia", -33.9399, 151.1753),
];

const BY_CODE = new Map(AIRPORTS.map((a) => [a.code, a]));

export function airport(code: string): Airport | undefined {
  return BY_CODE.get(code.toUpperCase());
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Suggerimenti per il campo aeroporto: codice esatto prima, poi città e nome che iniziano o contengono il testo. */
export function suggestAirports(q: string, limit = 8): Airport[] {
  const t = fold(q.trim());
  if (!t) return [];
  const score = (a: Airport): number => {
    if (a.code.toLowerCase() === t) return 0;
    if (fold(a.city).startsWith(t)) return 1;
    if (a.code.toLowerCase().startsWith(t)) return 2;
    if (fold(a.name).startsWith(t)) return 3;
    if (fold(`${a.city} ${a.name} ${a.country}`).includes(t)) return 4;
    return 9;
  };
  return AIRPORTS.map((a) => ({ a, s: score(a) }))
    .filter((x) => x.s < 9)
    .sort((x, y) => x.s - y.s || x.a.city.localeCompare(y.a.city, "it"))
    .slice(0, limit)
    .map((x) => x.a);
}

/** Distanza ortodromica in km. */
export function distanceKm(a: Airport, b: Airport): number {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
