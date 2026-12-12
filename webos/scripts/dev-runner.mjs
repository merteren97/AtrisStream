import { spawn, execSync } from "child_process";
import path from "path";

const rootDir = path.resolve(import.meta.dirname, "..");

execSync("npm run build:service", { cwd: rootDir, stdio: "inherit" });

const serviceEntry = path.join(
  rootDir,
  "services",
  "com.atrishub.atrisstream.webos.service",
  "index.js"
);

const serviceProc = spawn(
  process.execPath,
  [serviceEntry, "--dev-port", "8789"],
  { cwd: rootDir, stdio: "inherit" }
);

const viteBin = path.join(
  rootDir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "vite.cmd" : "vite"
);

const uiProc = spawn(viteBin, ["--port", "5174"], {
  cwd: rootDir,
  stdio: "inherit",
  shell: process.platform === "win32",
});

function cleanup() {
  try {
    serviceProc.kill();
  } catch {}
  try {
    uiProc.kill();
  } catch {}
  process.exit(0);
}

process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
serviceProc.on("exit", (code) => {
  if (code && code !== 0) cleanup();
});
uiProc.on("exit", () => cleanup());
