// Sprite lint library (§19.5: "every pixel on-palette, canvas sizes match the guide, direction/frame counts
// complete, team ramp present"; §19.1 rule 8: alpha is 0 or 255 only; §19.3: team ramp ≥ 15% of unit pixels).
//
// Works on decoded RGBA pages + the JSON atlas written by tools/placeholder-art (AtlasJSON), or on loose PNGs
// (palette/alpha checks only). Pure functions; the CLI (index.ts) handles files.

import { MASTER_PALETTE, TEAM_RAMP_SOURCE } from '@fallpoint/shared/data/palette';
import { expectedFrameCount, frameName, storedDirs, UNIT_BODY_KINDS, type SpriteKind } from '@fallpoint/shared/art/types';
import type { AtlasJSON } from '@fallpoint/shared/art/pack';

export interface RGBAImage {
  w: number;
  h: number;
  rgba: Uint8Array;
}

export type Severity = 'error' | 'warning';

export interface LintIssue {
  severity: Severity;
  rule: 'palette' | 'alpha' | 'size' | 'frames' | 'team' | 'bounds';
  where: string;
  message: string;
}

export interface LintReport {
  issues: LintIssue[];
  sheets: number;
  frames: number;
  pixels: number;
  /** Team-ramp share of opaque pixels per unit body sheet (0..1). */
  teamCoverage: Record<string, number>;
}

export const MIN_TEAM_COVERAGE = 0.15;

const MASTER_SET = new Set<number>(MASTER_PALETTE);
const TEAM_SET = new Set<number>(TEAM_RAMP_SOURCE);

function rgbAt(img: RGBAImage, i: number): number {
  return (img.rgba[i * 4] << 16) | (img.rgba[i * 4 + 1] << 8) | img.rgba[i * 4 + 2];
}

/** Palette + alpha check of a whole image. Reports at most `maxReports` offending pixels per rule. */
export function lintPixels(img: RGBAImage, where: string, maxReports = 5): LintIssue[] {
  const issues: LintIssue[] = [];
  let badAlpha = 0;
  let badColor = 0;
  const n = img.w * img.h;
  for (let i = 0; i < n; i++) {
    const a = img.rgba[i * 4 + 3];
    if (a === 0) continue;
    if (a !== 255) {
      if (badAlpha++ < maxReports) issues.push({ severity: 'error', rule: 'alpha', where, message: `pixel (${i % img.w}, ${Math.floor(i / img.w)}) has alpha ${a} (only 0 or 255 allowed; dither instead)` });
      continue;
    }
    const c = rgbAt(img, i);
    if (!MASTER_SET.has(c) && !TEAM_SET.has(c)) {
      if (badColor++ < maxReports) issues.push({ severity: 'error', rule: 'palette', where, message: `pixel (${i % img.w}, ${Math.floor(i / img.w)}) #${c.toString(16).padStart(6, '0')} is not on the master palette` });
    }
  }
  if (badAlpha > maxReports) issues.push({ severity: 'error', rule: 'alpha', where, message: `…and ${badAlpha - maxReports} more semi-transparent pixels` });
  if (badColor > maxReports) issues.push({ severity: 'error', rule: 'palette', where, message: `…and ${badColor - maxReports} more off-palette pixels` });
  return issues;
}

/** Allowed canvas sizes per kind (§19.2). Returns an error message or null. */
export function checkCanvas(kind: string, w: number, h: number, meta?: Record<string, number | string | boolean>): string | null {
  const sq = (sizes: number[]) => (w === h && sizes.includes(w) ? null : `${kind} canvas ${w}×${h} not in ${sizes.map((s) => `${s}×${s}`).join(' / ')}`);
  switch (kind as SpriteKind) {
    case 'terrain':
    case 'edge':
    case 'ore':
      return sq([16]);
    case 'infantry':
    case 'beast':
      return sq([12, 16, 20]);
    case 'vehicle':
    case 'turret':
      return sq([16, 20, 32]);
    case 'aircraft':
    case 'shadow':
      return sq([16, 20, 24, 32]);
    case 'commander':
      return sq([16, 20, 24]);
    case 't3':
      return sq([32]);
    case 'cameo':
      return w === 56 && h === 40 ? null : `cameo canvas ${w}×${h} must be 56×40`;
    case 'icon':
      return sq([8, 12, 16]);
    case 'structure':
    case 'barrel': {
      const oh = Number(meta?.overhang ?? NaN);
      if (w % 16 !== 0) return `${kind} width ${w} is not a multiple of 16 (footprint × 16)`;
      if (Number.isFinite(oh)) {
        if (oh < 0 || oh > 8) return `${kind} overhang ${oh} outside 0..8 px`;
        if ((h - oh) % 16 !== 0) return `${kind} height ${h} − overhang ${oh} is not a multiple of 16`;
        return null;
      }
      const base = Math.floor(h / 16) * 16;
      return h - base <= 8 && base > 0 ? null : `${kind} height ${h} is not footprint × 16 + ≤ 8 px overhang`;
    }
    case 'projectile':
      return w <= 16 && h <= 16 ? null : `projectile canvas ${w}×${h} larger than 16×16`;
    case 'effect':
      // The guide sets no size for effects; the largest is the dust that rolls out from under a landing Core (64×64).
      return w <= 128 && h <= 128 ? null : `effect canvas ${w}×${h} larger than 128×128`;
    default:
      return w <= 64 && h <= 64 ? null : `${kind} canvas ${w}×${h} larger than 64×64`;
  }
}

/** Required directions / animations per kind (§19.2). Returns error messages. */
export function checkFrames(kind: string, dirs: number, anims: Record<string, number>): string[] {
  const errs: string[] = [];
  const need = (name: string, min: number, max = Infinity) => {
    const n = anims[name] ?? 0;
    if (n < min || n > max) errs.push(`anim '${name}' has ${n} frames (expected ${max === Infinity ? `≥ ${min}` : min === max ? min : `${min}–${max}`})`);
  };
  switch (kind as SpriteKind) {
    case 'infantry':
    case 'beast':
      if (dirs !== 8) errs.push(`${kind} must have 8 directions (has ${dirs})`);
      need('idle', 2, 2);
      need('walk', 4, 4);
      need('shoot', 2, 2);
      need('die', 4, 4);
      break;
    case 'vehicle':
    case 'aircraft':
      if (dirs !== 16) errs.push(`${kind} must have 16 directions (has ${dirs})`);
      need('move', 2);
      break;
    case 't3':
      if (dirs !== 8 && dirs !== 16) errs.push(`T3 must have 8–16 directions (has ${dirs})`);
      need('move', 2);
      break;
    case 'commander':
      if (dirs !== 16) errs.push(`commander must have 16 directions (has ${dirs})`);
      if (!Object.keys(anims).some((a) => a === 'thrust')) errs.push(`commander needs thruster frames ('thrust')`);
      break;
    case 'deployed':
      if (dirs !== 16) errs.push(`${kind} must have 16 directions (has ${dirs})`);
      need('setup', 2);
      need('idle', 1);
      break;
    case 'turret':
    case 'barrel':
      if (dirs !== 16) errs.push(`${kind} layer must have 16 directions (has ${dirs})`);
      need('idle', 1);
      break;
    case 'shadow':
      if (dirs !== 16) errs.push(`shadow must have 16 directions (has ${dirs})`);
      break;
    case 'structure':
      need('idle', 2, 4);
      need('damaged', 1);
      need('build', 3, 3);
      break;
    case 'terrain':
      need('var', 1);
      break;
    case 'edge':
      need('mask', 16, 16);
      break;
    default:
      if (Object.values(anims).reduce((a, b) => a + b, 0) < 1) errs.push('sheet has no frames');
  }
  return errs;
}

function isTeamRGB(c: number): boolean {
  return TEAM_SET.has(c);
}

/** Lint a JSON atlas + its decoded pages. */
export function lintAtlas(atlas: AtlasJSON, pages: RGBAImage[], name = 'atlas'): LintReport {
  const issues: LintIssue[] = [];
  const teamCoverage: Record<string, number> = {};
  let frames = 0;
  let pixels = 0;
  pages.forEach((p, i) => {
    issues.push(...lintPixels(p, `${name} page ${i} (${atlas.meta.images[i] ?? '?'})`));
    pixels += p.w * p.h;
  });
  for (const [key, s] of Object.entries(atlas.sheets)) {
    const where = `${name}:${key}`;
    const sizeErr = checkCanvas(s.kind, s.w, s.h, s.meta);
    if (sizeErr) issues.push({ severity: 'error', rule: 'size', where, message: sizeErr });
    for (const m of checkFrames(s.kind, s.dirs, s.anims)) issues.push({ severity: 'error', rule: 'frames', where, message: m });
    const expected = expectedFrameCount({ dirs: s.dirs as 1 | 8 | 16, mirror: s.mirror, anims: s.anims });
    let present = 0;
    let opaque = 0;
    let team = 0;
    let minFrame = 1;
    for (const anim of Object.keys(s.anims)) {
      for (const dir of storedDirs(s.dirs, s.mirror)) {
        for (let f = 0; f < s.anims[anim]; f++) {
          const fr = atlas.frames[frameName(key, anim, dir, f)];
          if (!fr) continue;
          present++;
          frames++;
          const page = pages[fr.page];
          if (!page || fr.x < 0 || fr.y < 0 || fr.x + fr.w > page.w || fr.y + fr.h > page.h) {
            issues.push({ severity: 'error', rule: 'bounds', where, message: `frame ${anim}/${dir}/${f} lies outside page ${fr.page}` });
            continue;
          }
          let fo = 0;
          let ft = 0;
          for (let y = fr.y; y < fr.y + fr.h; y++) {
            for (let x = fr.x; x < fr.x + fr.w; x++) {
              const i = y * page.w + x;
              if (page.rgba[i * 4 + 3] === 0) continue;
              fo++;
              if (isTeamRGB(rgbAt(page, i))) ft++;
            }
          }
          opaque += fo;
          team += ft;
          if (fo > 0 && anim !== 'die') minFrame = Math.min(minFrame, ft / fo);
        }
      }
    }
    if (present !== expected) issues.push({ severity: 'error', rule: 'frames', where, message: `has ${present} of ${expected} frames (directions × animation frames incomplete)` });
    if (UNIT_BODY_KINDS.includes(s.kind as SpriteKind)) {
      const cov = opaque ? team / opaque : 0;
      teamCoverage[key] = cov;
      if (cov < MIN_TEAM_COVERAGE) issues.push({ severity: 'error', rule: 'team', where, message: `team ramp covers ${(cov * 100).toFixed(1)}% of unit pixels (≥ ${MIN_TEAM_COVERAGE * 100}% required, §19.3)` });
      else if (minFrame < MIN_TEAM_COVERAGE) issues.push({ severity: 'warning', rule: 'team', where, message: `a frame has only ${(minFrame * 100).toFixed(1)}% team pixels` });
    } else if (s.kind === 'structure' && opaque > 0 && team === 0 && !s.meta?.neutralSite) {
      issues.push({ severity: 'warning', rule: 'team', where, message: 'structure has no team-ramp pixels (no owner color)' });
    }
  }
  return { issues, sheets: Object.keys(atlas.sheets).length, frames, pixels, teamCoverage };
}

export function errorCount(r: LintReport): number {
  return r.issues.filter((i) => i.severity === 'error').length;
}

export function mergeReports(reports: LintReport[]): LintReport {
  const out: LintReport = { issues: [], sheets: 0, frames: 0, pixels: 0, teamCoverage: {} };
  for (const r of reports) {
    out.issues.push(...r.issues);
    out.sheets += r.sheets;
    out.frames += r.frames;
    out.pixels += r.pixels;
    Object.assign(out.teamCoverage, r.teamCoverage);
  }
  return out;
}
