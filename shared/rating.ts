// Pure TypeScript Glicko-2 rating system (http://www.glicko.net/glicko/glicko2.pdf)
// Used for both user spelling competence and crowdsourced word difficulty calibration.

export interface GlickoState {
  rating: number;
  rd: number;
  volatility: number;
}

const SCALE = 173.7178;
const TAU = 0.5;
const EPSILON = 1e-6;

export const DEFAULT_USER_GLICKO: GlickoState = {
  rating: 1500,
  rd: 320,
  volatility: 0.06,
};

// Shared RD for uncalibrated words (< 15 distinct users) used by both selector and scorer.
export const COLD_WORD_RD = 220;
export const MIN_USERS_FOR_LIVE_WORD_RATING = 15;

// Glicko-2 Step 6 inactivity drift: widens RD smoothly after days away (capped at 350).
export function applyInactivityRdDecay(
  state: GlickoState,
  lastSeenAtMs: number | null | undefined,
  nowMs = Date.now(),
): GlickoState {
  if (!lastSeenAtMs || nowMs <= lastSeenAtMs) return state;
  const elapsedDays = (nowMs - lastSeenAtMs) / 86_400_000;
  if (elapsedDays < 2) return state;
  // Treat ~14 days as one rating period (moderate drift so a 2-week break gently reopens uncertainty)
  const periods = Math.min(20, elapsedDays / 14);
  const phi = state.rd / SCALE;
  const phiStar = Math.sqrt(phi * phi + periods * state.volatility * state.volatility);
  return {
    rating: state.rating,
    rd: Math.max(35, Math.min(350, phiStar * SCALE)),
    volatility: state.volatility,
  };
}

// Exact inverse-logit target word rating for a desired pass probability (e.g. 0.80–0.85, Wilson's 85% rule),
// properly accounting for BOTH user RD and word RD attenuation.
export function targetOpponentRatingForPassProb(
  user: GlickoState,
  oppRd: number,
  targetProb: number,
): number {
  const p = Math.max(0.05, Math.min(0.95, targetProb));
  const uPhi = user.rd / SCALE;
  const oPhi = oppRd / SCALE;
  const gComb = g(Math.sqrt(uPhi * uPhi + oPhi * oPhi));
  const logit = Math.log(p / (1 - p));
  const uMu = (user.rating - 1500) / SCALE;
  const wMu = uMu - logit / gComb;
  return Math.max(700, Math.min(2300, wMu * SCALE + 1500));
}

function toGlicko2(s: GlickoState) {
  return {
    mu: (s.rating - 1500) / SCALE,
    phi: s.rd / SCALE,
    sigma: s.volatility,
  };
}

function fromGlicko2(mu: number, phi: number, sigma: number): GlickoState {
  return {
    rating: Math.max(600, Math.min(2600, mu * SCALE + 1500)),
    rd: Math.max(35, Math.min(350, phi * SCALE)),
    volatility: sigma,
  };
}

function g(phi: number): number {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

function E(mu: number, muJ: number, phiJ: number): number {
  return 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));
}

export function expectedPassProbability(user: GlickoState, word: GlickoState): number {
  const u = toGlicko2(user);
  const w = toGlicko2(word);
  return 1 / (1 + Math.exp(-g(Math.sqrt(u.phi * u.phi + w.phi * w.phi)) * (u.mu - w.mu)));
}

export function updateGlicko2(
  player: GlickoState,
  opponent: GlickoState,
  score: number, // 1 = win/correct, 0 = loss/incorrect, 0.5 = fragile/hint
): GlickoState {
  const p = toGlicko2(player);
  const o = toGlicko2(opponent);
  const gPhi = g(o.phi);
  const exp = E(p.mu, o.mu, o.phi);

  const v = 1 / (gPhi * gPhi * exp * (1 - exp));
  const delta = v * gPhi * (score - exp);

  const a = Math.log(p.sigma * p.sigma);
  const f = (x: number) => {
    const ex = Math.exp(x);
    const num1 = ex * (delta * delta - p.phi * p.phi - v - ex);
    const den1 = 2 * Math.pow(p.phi * p.phi + v + ex, 2);
    return num1 / den1 - (x - a) / (TAU * TAU);
  };

  let A = a;
  let B: number;
  if (delta * delta > p.phi * p.phi + v) {
    B = Math.log(delta * delta - p.phi * p.phi - v);
  } else {
    let k = 1;
    while (f(a - k * TAU) < 0 && k < 50) k++;
    B = a - k * TAU;
  }

  let fA = f(A);
  let fB = f(B);
  let iter = 0;
  while (Math.abs(B - A) > EPSILON && iter < 60) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA /= 2;
    }
    B = C;
    fB = fC;
    iter++;
  }

  const newSigma = Math.exp(A / 2);
  const phiStar = Math.sqrt(p.phi * p.phi + newSigma * newSigma);
  const newPhi = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const newMu = p.mu + newPhi * newPhi * gPhi * (score - exp);

  return fromGlicko2(newMu, newPhi, newSigma);
}
