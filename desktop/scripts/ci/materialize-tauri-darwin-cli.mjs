import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);

function resolveDesktopDir() {
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, "package.json")) && fs.existsSync(path.join(cwd, "src-tauri"))) {
    return cwd;
  }
  const nested = path.join(cwd, "desktop");
  if (fs.existsSync(path.join(nested, "package.json")) && fs.existsSync(path.join(nested, "src-tauri"))) {
    return nested;
  }
  throw new Error(`Could not locate desktop directory from ${cwd}`);
}

function main() {
  if (process.platform !== "darwin") {
    console.log(`Skipping Tauri darwin CLI materialization on non-macOS platform (${process.platform}).`);
    return;
  }

  const archMap = {
    arm64: { pkg: "@tauri-apps/cli-darwin-arm64", binding: "cli.darwin-arm64.node" },
    x64: { pkg: "@tauri-apps/cli-darwin-x64", binding: "cli.darwin-x64.node" },
  };
  const target = archMap[process.arch];
  if (!target) {
    throw new Error(`Unsupported macOS Node architecture: ${process.arch}`);
  }

  const desktopDir = resolveDesktopDir();
  const cliPkgPath = require.resolve("@tauri-apps/cli/package.json", { paths: [desktopDir] });
  const cliDir = path.dirname(cliPkgPath);
  const cliPkg = JSON.parse(fs.readFileSync(cliPkgPath, "utf8"));
  const cliVersion = cliPkg.version;
  if (!cliVersion) {
    throw new Error(`Missing version in ${cliPkgPath}`);
  }

  const localBindingPath = path.join(cliDir, target.binding);
  if (!fs.existsSync(localBindingPath)) {
    const prefix = path.join(process.env.RUNNER_TEMP || os.tmpdir(), "atrisstream-tauri-cli-native");
    fs.mkdirSync(prefix, { recursive: true });
    console.log(`Installing ${target.pkg}@${cliVersion} into ${prefix}...`);
    execFileSync(
      "npm",
      [
        "install",
        "--prefix",
        prefix,
        "--no-save",
        "--package-lock=false",
        "--ignore-scripts",
        "--workspaces=false",
        `${target.pkg}@${cliVersion}`,
      ],
      { stdio: "inherit" }
    );

    const installedBinding = require.resolve(target.pkg, {
      paths: [path.join(prefix, "node_modules")],
    });
    if (!fs.existsSync(installedBinding)) {
      throw new Error(`Resolved binding does not exist: ${installedBinding}`);
    }
    fs.copyFileSync(installedBinding, localBindingPath);
    console.log(`Materialized ${target.binding} -> ${localBindingPath}`);
  } else {
    console.log(`Native binding already present at ${localBindingPath}`);
  }

  // Verify the materialized binding loads cleanly without NAPI_RS_NATIVE_LIBRARY_PATH
  // (Xcode invokes `ios xcode-script` as a child Node process without env overrides).
  delete process.env.NAPI_RS_NATIVE_LIBRARY_PATH;
  require(localBindingPath);
  const cli = require(cliDir);
  if (typeof cli.run !== "function") {
    throw new Error(`@tauri-apps/cli at ${cliDir} did not expose a run() function`);
  }
  console.log(`Verified @tauri-apps/cli darwin binding (${process.platform}/${process.arch}).`);
}

main();
