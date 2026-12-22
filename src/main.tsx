import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./App.css";
import { DatabaseError, FirstRun } from "./components/FirstRun";
import { autoBackupIfDue, cleanUpHistory, getSaveStatus, loadFromDatabase, setInfoHandler, setSaveErrorHandler, startFresh } from "./data/persist";
import { notify } from "./utils/notify";
import { SignIn } from "./components/SignIn";
import { passwordUsers } from "./data/auth";
import { getState } from "./data/store";
import { applyApiSettings } from "./data/restApi";

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
const showApp = () =>
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );

/** Automatic backups: one at start-up when due, then checked every hour while the app is open. */
function startAutoBackups() {
  const run = () =>
    autoBackupIfDue()
      .then((b) => b && console.info(`Automatic backup ${b.name}`))
      .catch((e) => notify.error(`The automatic backup failed: ${e}`))
      // History older than the retention period (when one is set), once a day.
      .then(() => cleanUpHistory(true))
      .catch((e) => notify.error(`The history clean-up didn't run: ${e}`));
  window.setTimeout(run, 15_000);
  window.setInterval(run, 3600_000);
}

async function boot() {
  setSaveErrorHandler((m) => notify.error(m));
  setInfoHandler((m) => notify.info(m));
  try {
    const r = await loadFromDatabase();
    if (r === "fresh") {
      root.render(
        <FirstRun
          dbPath={getSaveStatus().dbPath}
          onChoose={async (examples) => {
            await startFresh(examples);
            showApp();
            startAutoBackups();
          }}
        />
      );
      return;
    }
    if (r === "loaded") {
      startAutoBackups();
      // The local API, if it's turned on.
      if (getState().settings.apiEnabled) applyApiSettings().catch((e) => notify.error(`The local API didn't start: ${e}`));
    }
    // Once anyone has a password, the app opens at the sign-in screen.
    const db = getState();
    if (db.users.some((u) => u.active && passwordUsers().has(u.id))) root.render(<SignIn onDone={showApp} />);
    else showApp();
  } catch (e) {
    root.render(<DatabaseError message={String(e)} />);
  }
}

void boot();
