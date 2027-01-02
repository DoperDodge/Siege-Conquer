// Structured logs (§22.5 observability): one JSON object per line with an event name and the match or
// lobby id when there is one, so Railway's log search can follow a match.
export type LogFn = (event: string, data?: Record<string, unknown>) => void;

export function jsonLogger(base: Record<string, unknown> = {}, write: (line: string) => void = (l) => console.log(l)): LogFn {
  return (event, data) => write(JSON.stringify({ at: new Date().toISOString(), event, ...base, ...data }));
}

export const silentLog: LogFn = () => {};
