// QR code for the handoff link (§22.4 "6-character handoff code + QR"). Modules are drawn as art pixels, so the
// code keeps the pixel look and stays crisp at the integer menu scale (§19.1). Dark modules use the darkest
// palette colour on the lightest, with the 4-module quiet zone scanners expect.
import qrcode from 'qrcode-generator';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { useScale } from './pixel';

const QUIET = 4;

export function QrCode({ text, module = 2, label }: { text: string; module?: number; label: string }) {
  const scale = useScale();
  const ref = useRef<HTMLCanvasElement>(null);
  const qr = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q;
  }, [text]);
  const n = qr.getModuleCount() + QUIET * 2;
  useLayoutEffect(() => {
    const cv = ref.current;
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx) return;
    cv.width = n;
    cv.height = n;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, n, n);
    ctx.fillStyle = '#2e222f';
    const m = qr.getModuleCount();
    for (let r = 0; r < m; r++) for (let c = 0; c < m; c++) if (qr.isDark(r, c)) ctx.fillRect(c + QUIET, r + QUIET, 1, 1);
  }, [qr, n]);
  return <canvas ref={ref} className="fp-qr" role="img" aria-label={label} style={{ width: n * module * scale, height: n * module * scale }} />;
}
