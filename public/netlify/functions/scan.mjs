
const headers = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};

function response(statusCode, data) {
  return {
    statusCode,
    headers,
    body: JSON.stringify(data)
  };
}

function ema(values, period) {
  if (values.length < period) return null;

  const k = 2 / (period + 1);
  let result = values.slice(0, period)
    .reduce((a, b) => a + b, 0) / period;

  for (let i = period; i < values.length; i++) {
    result = values[i] * k + result * (1 - k);
  }

  return result;
}

function rsi(values, period = 14) {
  if (values.length <= period) return null;

  let gains = 0;
  let losses = 0;

  for (let i = values.length - period; i < values.length; i++) {
    const change = values[i] - values[i - 1];

    if (change > 0) gains += change;
    else losses -= change;
  }

  if (losses === 0) return 100;

  return 100 - (100 / (1 + gains / losses));
}

function analyse(candles) {
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);

  const last = closes.at(-1);
  const previous = closes.at(-2);

  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);

  const macd = e12 !== null && e26 !== null
    ? e12 - e26 : null;

  const r = rsi(closes);

  let atr = 0;
  const start = Math.max(1, candles.length - 14);

  for (let i = start; i < candles.length; i++) {
    atr += Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
  }

  atr /= Math.max(1, candles.length - start);

  let score = 0;

  if (e20 !== null && e50 !== null) {
    if (last > e20 && e20 > e50) score += 1;
    if (last < e20 && e20 < e50) score -= 1;
  }

  if (r !== null) {
    if (r > 55 && r < 75) score += 1;
    if (r < 45 && r > 25) score -= 1;
  }

  if (macd !== null && macd > 0) score += 1;
  if (macd !== null && macd < 0) score -= 1;

  if (last > previous) score += 0.25;
  if (last < previous) score -= 0.25;

  return {
    price: last,
    ema20: e20,
    ema50: e50,
    rsi: r,
    macd,
    atr,
    support: Math.min(...lows.slice(-30)),
    resistance: Math.max(...highs.slice(-30)),
    score,
    bias: score >= 1.5
      ? "BULLISH"
      : score <= -1.5
      ? "BEARISH"
      : "NEUTRAL"
  };
}

export default async (req) => {
  try {
    const key = process.env.TWELVE_DATA_API_KEY;

    if (!key) {
      return response(503, {
        error: "Twelve Data API key is missing."
      });
    }

    const url = new URL(req.url);

    const symbol = (
      url.searchParams.get("symbol") || "XAU/USD"
    ).toUpperCase();

    const allowed = [
      "XAU/USD", "EUR/USD", "GBP/USD", "USD/JPY",
      "BTC/USD", "ETH/USD", "SOL/USD",
      "AAPL", "TSLA", "MSFT", "NVDA",
      "SPY", "QQQ"
    ];

    if (!allowed.includes(symbol)) {
      return response(400, {
        error: "Unsupported market."
      });
    }

    const intervals = ["15min", "1h", "4h"];

    const results = await Promise.all(
      intervals.map(async interval => {
        const endpoint = new URL(
          "https://api.twelvedata.com/time_series"
        );

        endpoint.searchParams.set("symbol", symbol);
        endpoint.searchParams.set("interval", interval);
        endpoint.searchParams.set("outputsize", "120");
        endpoint.searchParams.set("apikey", key);

        const res = await fetch(endpoint);
        const data = await res.json();

        if (!res.ok || data.status === "error" || !data.values) {
          throw new Error(
            data.message || "Market data unavailable."
          );
        }

        const candles = data.values.reverse().map(c => ({
          time: Math.floor(
            new Date(c.datetime).getTime() / 1000
          ),
          datetime: c.datetime,
          open: Number(c.open),
          high: Number(c.high),
          low: Number(c.low),
          close: Number(c.close),
          volume: Number(c.volume || 0)
        })).filter(c =>
          Number.isFinite(c.time) &&
          Number.isFinite(c.close) &&
          Number.isFinite(c.open) &&
          Number.isFinite(c.high) &&
          Number.isFinite(c.low)
        );

        if (candles.length < 60) {
          throw new Error(
            "Not enough candles for " + interval
          );
        }

        return {
          interval,
          candles,
          analysis: analyse(candles)
        };
      })
    );

    const total = results.reduce(
      (sum, r) => sum + r.analysis.score,
      0
    );

    const latest = results[0].candles.at(-1);

    const stale =
      Date.now() - latest.time * 1000 >
      36 * 60 * 60 * 1000;

    const signal = stale
      ? "WAIT"
      : total >= 4
      ? "BUY"
      : total <= -4
      ? "SELL"
      : "WAIT";

    return response(200, {
      symbol,
      signal,
      label: stale
        ? "DATA MAY BE STALE"
        : "LIVE DATA ANALYSIS",

      evidenceScore: Math.round(Math.abs(total) * 10) / 10,
      updatedAt: latest.datetime,
      stale,

      timeframes: results.map(r => ({
        interval: r.interval,
        bias: r.analysis.bias,
        score: r.analysis.score,
        price: r.analysis.price,
        rsi: r.analysis.rsi,
        ema20: r.analysis.ema20,
        ema50: r.analysis.ema50,
        macd: r.analysis.macd,
        atr: r.analysis.atr,
        support: r.analysis.support,
        resistance: r.analysis.resistance
      })),

      candles: results[0].candles,

      explanation:
        "Rules-based analysis of live market candles. " +
        "The evidence score is not a probability of profit."
    });

  } catch (error) {
    return response(502, {
      error: error.message ||
        "Unable to retrieve live market data."
    });
  }
};
            
