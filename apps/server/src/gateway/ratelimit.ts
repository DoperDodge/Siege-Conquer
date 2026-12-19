// Token buckets and strikes for client messages (§22.2 rate limits, §22.7).
import { NET } from '@fallpoint/shared/data/net';

export class TokenBucket {
  private tokens: number;
  private at: number;

  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number,
    now: number,
  ) {
    this.tokens = burst;
    this.at = now;
  }

  /** Take `n` tokens if there are that many. */
  take(now: number, n = 1): boolean {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) * this.ratePerSec) / 1000);
    this.at = now;
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}

/** Invalid input counter: a warning at NET.strikesWarn, a kick at NET.strikesKick; one is forgiven every 5 s. */
export class Strikes {
  private n = 0;
  private at: number;
  private warned = false;

  constructor(now: number) {
    this.at = now;
  }

  get count(): number {
    return this.n;
  }

  /** Add strikes; returns 'warn' once when the warning level is reached, 'kick' at the kick level. */
  add(now: number, k = 1): 'ok' | 'warn' | 'kick' {
    const forgiven = Math.floor((now - this.at) / NET.strikeDecayMs);
    if (forgiven > 0) {
      this.n = Math.max(0, this.n - forgiven);
      this.at += forgiven * NET.strikeDecayMs;
      if (this.n < NET.strikesWarn) this.warned = false;
    }
    if (this.n === 0) this.at = now;
    this.n += k;
    if (this.n >= NET.strikesKick) return 'kick';
    if (this.n >= NET.strikesWarn && !this.warned) {
      this.warned = true;
      return 'warn';
    }
    return 'ok';
  }
}
