// Match worker thread (§22.1: each match runs in its own worker thread). The main thread sends ToMatch
// messages (boot first); the runner answers with FromMatch messages, frames transferred, not copied.
import { parentPort } from 'node:worker_threads';
import '@fallpoint/shared'; // registers maps, factions and content in this thread
import { MatchRunner, type ToMatch } from './runner';

if (!parentPort) throw new Error('The match worker must run in a worker thread');
const port = parentPort;
const runner = new MatchRunner((msg, transfer) => port.postMessage(msg, transfer ?? []));
port.on('message', (msg: ToMatch) => runner.handle(msg));
