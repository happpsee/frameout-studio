import { initializeLocale, msg } from './i18n';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { loadDesktopStorage } from './core/project/desktop-storage';
import { connectServerStorage } from './core/project/server-storage';
import { prepareProject } from './core/project/projects';
import { loadRememberedKeys } from './shell/settings/secrets';
import { loadAccount } from './shell/settings/account';
import { loadCatalog } from './shell/settings/custom-videos';
import { desktopBridge } from './platform';
import { connectAgentBridge } from './core/agent/agent-bridge';
// The serif for Chinese headlines, used when the system has no Songti. It is split by character
// range, so the browser fetches only the pieces a page shows, once, then keeps them cached.
import '@fontsource/noto-serif-sc/400.css';
import '@fontsource/noto-serif-sc/500.css';
import './styles/app.css';
import './styles/studio.css';
import './styles/select-control.css';
import './styles/ai-settings.css';
import './styles/motion.css';
import './styles/transition.css';
import './styles/react.css';
import './styles/workflow.css';
import './styles/desktop.css';

const desktop = desktopBridge();
if (desktop?.platform === 'darwin') document.documentElement.dataset.desktopPlatform = 'darwin';

const root = ReactDOM.createRoot(document.getElementById('root')!);
const render = () => {
  initializeLocale();
  // After the keychain: a remembered 帧外账号 sign-in is read with the other keys.
  loadAccount();
  // The operator's gateways and video services, before the first generation.
  void loadCatalog();
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
};

if (desktop) {
  // An agent (the frameout plugin for Claude Code) drives the open project through this.
  connectAgentBridge();
  void Promise.all([loadDesktopStorage(), loadRememberedKeys()]).then(render, () => {
    initializeLocale();
    root.render(
      <main style={{ padding: 32 }}>
        <h1>{msg('项目读取失败', 'Could not load projects')}</h1>
        <p>
          {msg(
            '请检查应用数据目录是否可读，再重试。',
            'Check that the app can read its data folder, then try again.',
          )}
        </p>
        <button type="button" onClick={() => location.reload()}>
          {msg('重试', 'Retry')}
        </button>
      </main>,
    );
  });
} else
  // A self-hosted server may keep this person's projects; then they are read from it first.
  void connectServerStorage()
    .then(loadDesktopStorage)
    // Reloaded inside a project: its files are read before the studio shows it.
    .then(() => {
      const id = /^#\/studio\/([a-z0-9]{1,40})/.exec(location.hash)?.[1];
      return id
        ? prepareProject(id).catch(() => history.replaceState(null, '', '#/projects'))
        : undefined;
    })
    .then(render, () => {
      initializeLocale();
      root.render(
        <main style={{ padding: 32 }}>
          <h1>{msg('项目读取失败', 'Could not load projects')}</h1>
          <p>{msg('连不上服务器，请稍后重试。', 'Could not reach the server. Try again later.')}</p>
          <button type="button" onClick={() => location.reload()}>
            {msg('重试', 'Retry')}
          </button>
        </main>,
      );
    });
