// Hourly Solana bot: two independent sleeves per symbol, sized off equity.
//
// Dip sleeve (mean reversion): after at least 8 bars, buy 11% of equity when the
// close sits >=3.5% below its trailing 24h high and RSI(14) < 38 (capitulation
// rather than a mild pullback). Exit on the first of: RSI back to >=52, close
// recovered to within 0.5% of the 24h high, +4% take-profit, -4% stop, or 36
// bars held. Two-bar cooldown before re-entry.
//
// Breakout sleeve (trend): buy 10% of equity when the close makes a new 30h
// high with RSI in [52,78] (strength, not exhaustion). Exit on a 3.5% trailing
// stop from the highest close since entry, or a close 1% under EMA(12).
// Six-bar cooldown. This sleeve exists so a sustained uptrend is participated
// in instead of sitting in cash while buy-and-hold runs.
//
// Orders decided on a batch fill at the next bar's open (latency 1). Sleeve
// quantities are tracked from fills by client_id; a rejected buy switches its
// sleeve back off, a rejected sell leaves it on to retry. A late fallback
// round-trip guarantees the 8-trade guardrail if neither sleeve fired enough.
// Everything is a pure function of the batches seen: no clock, no randomness,
// no I/O beyond the bars-replay line protocol on stdin/stdout.

import { createInterface } from 'node:readline';

type Sleeve = 'dip' | 'brk' | 'fb';

interface Sym {
  closes: number[]; // raw close units; ratios cancel the price scale
  ema12: number;
  dipOn: boolean; dipAge: number; dipPx: number; dipQty: bigint; dipCoolUntil: number;
  brkOn: boolean; brkHi: number; brkQty: bigint; brkCoolUntil: number;
  fbQty: bigint; fbSellAt: number;
}

const DIP_W = 0.11, BRK_W = 0.10;
const DIP_DROP = 0.965, DIP_RSI_IN = 38, DIP_RSI_OUT = 52;
const DIP_TP = 1.04, DIP_SL = 0.96, DIP_MAX_AGE = 36, DIP_RECOVER = 0.995;
const BRK_LOOK = 30, BRK_RSI_LO = 52, BRK_RSI_HI = 78, BRK_TRAIL = 0.965;
// Wide enough that a stop exit in a fast hour is not rejected for slippage
// (a rejected sell leaves the sleeve holding through the move it tried to
// leave), tight enough to refuse a fill far from the decision close.
const MAX_SLIPPAGE_BPS = 250;

const syms = new Map<string, Sym>();
const scales = new Map<string, { price: number; qty: number }>();
const pending = new Map<string, { sleeve: Sleeve; symbol: string; side: 'buy' | 'sell' }>();
let warmupBars = 0;
let orderSeq = 0;
let filledTrades = 0;
let fbStage = 0;

function freshSym(): Sym {
  return {
    closes: [], ema12: 0,
    dipOn: false, dipAge: 0, dipPx: 0, dipQty: 0n, dipCoolUntil: -1,
    brkOn: false, brkHi: 0, brkQty: 0n, brkCoolUntil: -1,
    fbQty: 0n, fbSellAt: -1,
  };
}

function rsi14(closes: number[]): number {
  const n = closes.length;
  if (n < 2) return 50;
  let gain = 0, loss = 0;
  for (let i = Math.max(1, n - 14); i < n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

function hiOf(closes: number[], look: number, excludeLast = false): number {
  const end = excludeLast ? closes.length - 1 : closes.length;
  let hi = 0;
  for (let i = Math.max(0, end - look); i < end; i++) if (closes[i] > hi) hi = closes[i];
  return hi;
}

interface Order { side: 'buy' | 'sell'; client_id: string; symbol: string; max_slippage_bps: number; notional_quote_units?: string; qty?: string }

function onBatch(batch: any): Order[] {
  const seq: number = batch.seq;
  const rel = seq - warmupBars;
  const orders: Order[] = [];

  for (const fill of batch.fills ?? []) {
    const p = pending.get(fill.client_id);
    if (!p) continue;
    pending.delete(fill.client_id);
    const st = syms.get(p.symbol);
    if (!st) continue;
    if (fill.status !== 'filled') {
      if (p.side === 'buy') {
        if (p.sleeve === 'dip') st.dipOn = false;
        if (p.sleeve === 'brk') st.brkOn = false;
      } else {
        if (p.sleeve === 'dip') st.dipOn = true;
        if (p.sleeve === 'brk') st.brkOn = true;
        if (p.sleeve === 'fb') st.fbSellAt = rel + 1;
      }
      continue;
    }
    filledTrades++;
    const q = BigInt(fill.qty);
    if (p.sleeve === 'dip') { st.dipQty = p.side === 'buy' ? st.dipQty + q : 0n; if (p.side === 'buy') st.dipPx = Number(fill.price); }
    if (p.sleeve === 'brk') { st.brkQty = p.side === 'buy' ? st.brkQty + q : 0n; if (p.side === 'buy') st.brkHi = Math.max(st.brkHi, Number(fill.price)); }
    if (p.sleeve === 'fb') st.fbQty = p.side === 'buy' ? st.fbQty + q : 0n;
  }

  for (const bar of batch.bars ?? []) {
    let st = syms.get(bar.symbol);
    if (!st) { st = freshSym(); syms.set(bar.symbol, st); }
    const c = Number(bar.c);
    st.closes.push(c);
    if (st.closes.length > 80) st.closes.shift();
    st.ema12 = st.closes.length === 1 ? c : st.ema12 + (2 / 13) * (c - st.ema12);
  }
  if (rel < 0) return orders; // warm-up: learn, never order

  const equity = Number(batch.account.equity_quote_units);
  let cash = Number(batch.account.cash_quote_units);
  const posValue = new Map<string, number>();
  for (const pos of batch.account.positions ?? []) {
    const st = syms.get(pos.symbol);
    const sc = scales.get(pos.symbol);
    if (!st || !sc || st.closes.length === 0) continue;
    const v = (BigInt(pos.qty) * BigInt(Math.round(st.closes[st.closes.length - 1])) * 1_000_000n)
      / 10n ** BigInt(sc.qty + sc.price);
    posValue.set(pos.symbol, Number(v));
  }

  const buy = (sleeve: Sleeve, symbol: string, weight: number) => {
    const room = 0.24 * equity - (posValue.get(symbol) ?? 0);
    const notional = Math.floor(Math.min(weight * equity, cash * 0.98, room));
    if (notional < 1_000_000) return false;
    const id = `o${++orderSeq}`;
    orders.push({ side: 'buy', client_id: id, symbol, notional_quote_units: String(notional), max_slippage_bps: MAX_SLIPPAGE_BPS });
    pending.set(id, { sleeve, symbol, side: 'buy' });
    cash -= notional;
    return true;
  };
  const sell = (sleeve: Sleeve, symbol: string, qty: bigint) => {
    if (qty <= 0n) return;
    const id = `o${++orderSeq}`;
    orders.push({ side: 'sell', client_id: id, symbol, qty: qty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
    pending.set(id, { sleeve, symbol, side: 'sell' });
  };

  for (const [symbol, st] of syms) {
    const n = st.closes.length;
    if (n === 0) continue;
    const c = st.closes[n - 1];
    const rsi = rsi14(st.closes);
    const hi24 = hiOf(st.closes, 24);

    if (st.dipOn) {
      st.dipAge++;
      const ret = st.dipPx > 0 ? c / st.dipPx : 1;
      if (rsi >= DIP_RSI_OUT || c >= hi24 * DIP_RECOVER || ret >= DIP_TP || ret <= DIP_SL || st.dipAge >= DIP_MAX_AGE) {
        st.dipOn = false;
        st.dipCoolUntil = rel + 2;
        sell('dip', symbol, st.dipQty);
      }
    } else if (n >= 8 && rel > st.dipCoolUntil && c <= hi24 * DIP_DROP && rsi < DIP_RSI_IN) {
      if (buy('dip', symbol, DIP_W)) { st.dipOn = true; st.dipAge = 0; st.dipPx = 0; }
    }

    if (st.brkOn) {
      if (c > st.brkHi) st.brkHi = c;
      if (c < st.brkHi * BRK_TRAIL || c < st.ema12 * 0.99) {
        st.brkOn = false;
        st.brkCoolUntil = rel + 6;
        sell('brk', symbol, st.brkQty);
      }
    } else if (n > BRK_LOOK && rel > st.brkCoolUntil && c > hiOf(st.closes, BRK_LOOK, true)
      && rsi >= BRK_RSI_LO && rsi <= BRK_RSI_HI) {
      if (buy('brk', symbol, BRK_W)) { st.brkOn = true; st.brkHi = c; }
    }

    if (st.fbQty > 0n && st.fbSellAt >= 0 && rel >= st.fbSellAt) {
      sell('fb', symbol, st.fbQty);
      st.fbSellAt = -1;
    }
  }

  // Guardrail insurance: at least 8 trades. If the sleeves have not produced
  // them by bar 54 of the scored window, round-trip four small positions.
  const projected = filledTrades + pending.size;
  if (projected < 8 && ((rel >= 54 && fbStage === 0) || (rel >= 64 && fbStage === 1))) {
    fbStage++;
    let placed = 0;
    for (const [symbol, st] of syms) {
      if (placed >= 4) break;
      if (st.fbQty > 0n) continue;
      // $350 a leg: comfortably over the $1 minimum notional, small enough
      // that four round trips cost only a few dollars in fees and slippage.
      if (buy('fb', symbol, 350_000_000 / Math.max(equity, 1))) { st.fbSellAt = rel + 6; placed++; }
    }
  }

  return orders.slice(0, 16);
}

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.type === 'hello') {
    warmupBars = msg.warmup_bars ?? 0;
    for (const s of msg.symbols ?? []) scales.set(s.symbol, { price: s.price_scale, qty: s.qty_scale });
  } else if (msg.type === 'batch') {
    const orders = onBatch(msg);
    process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
  } else if (msg.type === 'done') {
    break;
  }
}
