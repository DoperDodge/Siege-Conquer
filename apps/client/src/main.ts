// FALLPOINT client entry: registers game content, reads URL test hooks and mounts the React shell
// (menus → skirmish → in-match canvas). See menus/App.tsx and game/match.ts.
//   ?skirmish=1&map=sandbox&bots=1&seed=123   start an offline match directly
//   ?bench=1000                               renderer benchmark scene (ClientState.bench)
//   &worker=0  run the sim on the main thread · &speed=2|4  sandbox speed · &grace=0  no grace period
import '@fallpoint/shared';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { parseUrlLaunch } from './game/skirmish';
import { App } from './menus/App';
import './styles.css';

const root = document.getElementById('app');
if (!root) throw new Error('#app missing');
createRoot(root).render(createElement(App, { launch: parseUrlLaunch(location.search) }));
