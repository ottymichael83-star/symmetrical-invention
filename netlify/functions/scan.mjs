
const SYMBOLS = [
  "XAU/USD", "EUR/USD", "GBP/USD", "USD/JPY",
  "BTC/USD", "ETH/USD", "SOL/USD",
  "AAPL", "TSLA", "MSFT", "NVDA", "SPY", "QQQ"
];

const TIMEFRAMES = [
  { name: "15m", interval: "15min" },
  { name: "1h", interval: "1h" },
  { name: "4h", interval: "4h" }
];

function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let result = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    result = values[i] * k + result * (1 - k);
  }
  return result;
}

function rsi(values, period = 14) {
  if (values.length <= period) return 50;
  let gains = 0, losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  if (losses === 0) return 100;
  return 100 - (100 / (1 + gains / losses));
}

function averageTrueRange(candles, period = 14) {
  if (candles.length <= period) return null;
  const ranges = [];
  for (let i = 1; i < candles.length; i++) {
    const current = candles[i];
    const previous = candles[i - 1];
    ranges.push(Math.max(
      current.high - current.low,
      Math.abs(current.high - previous.close),
      Math.abs(current.low - previous.close)
    ));
  }
  return ranges.slice(-period).reduce((a, b) => a + b, 0) / period;
}

function analyze(candles) {
  const closes = candles.map(c => c.close);
  const last = candles[candles.length - 1];
  const previous = candles[candles.length - 2];

  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const ema12 = ema(closes, 12);
  const ema26 = ema(closes, 26);
  const macd = ema12 !== null && ema26 !== null ? ema12 - ema26 : null;
  const strength = rsi(closes);
  const atr = averageTrueRange(candles);

  const recent = candles.slice(-30);
  const support = Math.min(...recent.map(c => c.low));
  const resistance = Math.max(...recent.map(c => c.high));

  let score = 0;
  const reasons = [];

  if (ema20 !== null && ema50 !== null) {
    if (last.close > ema20 && ema20 > ema50) {
      score++;
      reasons.push("Price above rising trend averages");
    } else if (last.close < ema20 && ema20 < ema50) {
      score--;
      reasons.push("Price below trend averages");
    }
  }

  if (strength >= 55 && strength <= 75) {
    score++;
    reasons.push("RSI supports upward momentum");
  } else if (strength >= 25 && strength <= 45) {
    score--;
    reasons.push("RSI supports downward momentum");
  }

  if (macd !== null) {
    if (macd > 0) {
      score++;
      reasons.push("MACD is positive");
    } else {
      score--;
      reasons.push("MACD is negative");
    }
  }

  if (last.close > last.open) score += 0.25;
  else if (last.close < last.open) score -= 0.25;

  return {
    score,
    price: last.close,
    rsi: Number(strength.toFixed(2)),
    ema20: ema20 === null ? null : Number(ema20.toFixed(5)),
    ema50: ema50 === null ? null : Number(ema50.toFixed(5)),
    macd: macd === null ? null : Number(macd.toFixed(5)),
    atr: atr === null ? null : Number(atr.toFixed(5)),
    support,
    resistance,
    candleTime: last.time,
    reasons
  };
}

async function getCandles(symbol, interval, apiKey) {
  const url = new URL("https://api.twelvedata.com/time_series");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", interval);
  url.searchParams.set("outputsize", "120");
  url.searchParams.set("apikey", apiKey);

  const response = await fetch(url);
  if (!response.ok) throw new Error("Market data provider request failed.");

  const data = await response.json();
  if (data.status === "error" || !data.values) {
    throw new Error(data.message || "No market candles returned.");
  }

  return data.values.reverse().map(c => ({
    time: Math.floor(new Date(c.datetime).getTime() / 1000),
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close)
  }));
}

export default async (request) => {
  try {
    const apiKey = process.env.TWELVE_DATA_API_KEY;
    if (!apiKey) {
      return Response.json(
        { error: "Missing TWELVE_DATA_API_KEY environment variable." },
        { status: 500 }
      );
    }

    const url = new URL(request.url);
    const symbol = url.searchParams.get("symbol") || "XAU/USD";

    if (!SYMBOLS.includes(symbol)) {
      return Response.json({ error: "Unsupported market symbol." }, { status: 400 });
    }

    const results = {};

    for (const timeframe of TIMEFRAMES) {
      const candles = await getCandles(symbol, timeframe.interval, apiKey);

      if (candles.length < 60) {
        throw new Error(`Not enough candles for ${timeframe.name} analysis.`);
      }

      results[timeframe.name] = analyze(candles);

      if (timeframe.name === "15m") {
        results.candles = candles;
      }
    }

    const totalScore = TIMEFRAMES.reduce(
      (sum, timeframe) => sum + results[timeframe.name].score, 0
    );

    let signal = "WAIT";
    if (totalScore >= 4) signal = "BUY";
    if (totalScore <= -4) signal = "SELL";

    const latestCandle = results["15m"].candleTime;
    const candleAge = Date.now() / 1000 - latestCandle;

    if (candleAge > 36 * 60 * 60) {
      throw new Error("Market data is too old. No signal generated.");
    }

    return Response.json({
      symbol,
      signal,
      totalScore,
      timeframes: results,
      explanation: TIMEFRAMES.map(t =>
        `${t.name}: score ${results[t.name].score}`
      ),
      updatedAt: new Date().toISOString()
    });

  } catch (error) {
    return Response.json(
      { error: error.message || "Market analysis failed." },
      { status: 502 }
    );
  }
};
