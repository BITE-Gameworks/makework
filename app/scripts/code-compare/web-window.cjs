// The web app (CODE_COMPARE_URL, served by Vite) in a plain Electron window: without MakeWork's desktop bridge the
// page runs as it does in a browser, so its code view works from the channel's own files.
const { app, BrowserWindow } = require("electron");

app.whenReady().then(() => new BrowserWindow({ width: 1400, height: 900 }).loadURL(process.env.CODE_COMPARE_URL));
app.on("window-all-closed", () => app.quit());
