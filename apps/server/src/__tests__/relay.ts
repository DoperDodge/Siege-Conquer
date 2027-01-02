// A TCP relay in front of a game server for client tests: cut() is a dead network (every connection dropped, new
// ones refused until restore()), and `target` can change while it runs (a redeploy behind the same URL).
import { connect as tcpConnect, createServer, type Server, type Socket } from 'node:net';

export class Relay {
  private readonly server: Server;
  private readonly socks = new Set<Socket>();
  port = 0;
  down = false;

  constructor(public target: number) {
    this.server = createServer((client) => {
      if (this.down) return void client.destroy();
      const upstream = tcpConnect(this.target, '127.0.0.1');
      this.socks.add(client);
      this.socks.add(upstream);
      const drop = () => {
        client.destroy();
        upstream.destroy();
        this.socks.delete(client);
        this.socks.delete(upstream);
      };
      client.on('error', drop).on('close', drop);
      upstream.on('error', drop).on('close', drop);
      client.pipe(upstream);
      upstream.pipe(client);
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((res) => this.server.listen(0, '127.0.0.1', res));
    this.port = (this.server.address() as { port: number }).port;
    return this;
  }

  cut(): void {
    this.down = true;
    for (const s of this.socks) s.destroy();
    this.socks.clear();
  }

  restore(): void {
    this.down = false;
  }

  async close(): Promise<void> {
    this.cut();
    await new Promise<void>((res) => this.server.close(() => res()));
  }
}
