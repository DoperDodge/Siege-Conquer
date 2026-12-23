import { MASTER_PALETTE } from '@fallpoint/shared/data/palette';

/** WCAG contrast of two palette colours. */
export function contrast(a: number, b: number): number {
  const lum = (i: number) => {
    const ch = [16, 8, 0].map((s) => ((MASTER_PALETTE[i] >> s) & 255) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}
