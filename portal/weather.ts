// Open-Meteo WMO weather-code descriptions shared by forecast rendering.
export const WEATHER_LABELS: Record<number, string> = {
  0: "clear",
  1: "mostly clear",
  2: "partly cloudy",
  3: "overcast",
  45: "fog",
  48: "fog",
  51: "light drizzle",
  53: "drizzle",
  55: "drizzle",
  56: "freezing drizzle",
  57: "freezing drizzle",
  61: "light rain",
  63: "rain",
  65: "heavy rain",
  66: "freezing rain",
  67: "freezing rain",
  71: "light snow",
  73: "snow",
  75: "heavy snow",
  77: "snow grains",
  80: "showers",
  81: "showers",
  82: "heavy showers",
  85: "snow showers",
  86: "snow showers",
  95: "thunderstorm",
  96: "thunderstorm",
  99: "thunderstorm",
};

export function createWeatherFetcher(
  weather: { data: any; fetched: number },
  getLocation: () => {
    latitude: number;
    longitude: number;
    label: string;
    timezone?: string;
  },
  logEvent: (message: string) => void,
) {
  let weatherRequest = 0;
  return async function fetchWeather(): Promise<void> {
    const w = getLocation();
    if (!w) return;
    const request = ++weatherRequest;
    const params = new URLSearchParams({
      latitude: String(w.latitude),
      longitude: String(w.longitude),
      timezone: w.timezone || "UTC",
      current: "temperature_2m,weather_code",
      daily:
        "temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max",
      forecast_days: "5",
    });
    try {
      const response = await fetch(
        `https://api.open-meteo.com/v1/forecast?${params}`,
        {
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const cur = data.current || {},
        daily = data.daily || {};
      if (!Number.isFinite(cur.temperature_2m))
        throw new Error("No current temperature");
      if (request !== weatherRequest) return;
      const forecast = (Array.isArray(daily.time) ? daily.time : [])
        .slice(0, 5)
        .map((date, i) => ({
          date,
          label: WEATHER_LABELS[daily.weather_code?.[i]] || "",
          max_c: daily.temperature_2m_max?.[i] ?? null,
          min_c: daily.temperature_2m_min?.[i] ?? null,
          rain_pct: daily.precipitation_probability_max?.[i] ?? null,
        }))
        .filter(
          ({ date }) =>
            /^\d{4}-\d{2}-\d{2}$/.test(date) &&
            Number.isFinite(Date.parse(`${date}T00:00:00Z`)),
        );
      weather.data = {
        temp_c: cur.temperature_2m,
        code: cur.weather_code,
        label: WEATHER_LABELS[cur.weather_code] || "",
        max_c: daily.temperature_2m_max?.[0] ?? null,
        min_c: daily.temperature_2m_min?.[0] ?? null,
        place: w.label || "",
        forecast,
        updated_at: Date.now(),
      };
      weather.fetched = Date.now() / 1000;
    } catch (e) {
      logEvent(`weather fetch failed: ${e}`);
    }
  };
}
