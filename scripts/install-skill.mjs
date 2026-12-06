#!/usr/bin/env node
/**
 * Install the relanim OpenCode skill from a cloned repo.
 *
 *   node scripts/install-skill.mjs [--prefix <dir>] [--force]
 *
 * - 默认安装到 $HOME/.config/opencode/skills/relanim
 * - 启动器 $HOME/.local/bin/relanim (.cmd on Windows)
 * - RELANIM_ROOT 指向当前 clone；技能可以用 junction/软链，失败则复制
 * - 已有技能目录默认备份为 relanim.bak-<timestamp>；--force 直接替换
 */
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOME = homedir();
const isWin = platform() === "win32";
const argv = process.argv.slice(2);
const flag = (name, dflt = null) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
};
const force = argv.includes("--force");
const prefix = resolve(flag("--prefix", HOME));
const SKILLS = join(prefix, ".config", "opencode", "skills");
const SKILL = join(SKILLS, "relanim");
const BIN = join(prefix, ".local", "bin");
const SRC = join(REPO, "skill");

if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: node scripts/install-skill.mjs [--prefix <dir>] [--force]");
  process.exit(0);
}
if (!existsSync(join(SRC, "SKILL.md"))) {
  console.error(`[relanim] 找不到 ${join(SRC, "SKILL.md")}；请在仓库根运行`);
  process.exit(1);
}
const major = Number(process.versions.node.split(".")[0]);
if (major < 22) console.warn(`[relanim] Node ${process.version} < 22；relanim 要求 >= 22`);

mkdirSync(SKILLS, { recursive: true });
mkdirSync(BIN, { recursive: true });

if (existsSync(SKILL)) {
  if (force) {
    rmSync(SKILL, { recursive: true, force: true });
  } else {
    const bak = `${SKILL}.bak-${Date.now()}`;
    try {
      renameSync(SKILL, bak);
      console.log(`[relanim] existing skill -> ${bak}`);
    } catch {
      rmSync(SKILL, { recursive: true, force: true });
    }
  }
}

let mode = "copy";
if (!isWin) {
  try { symlinkSync(SRC, SKILL, "dir"); mode = "symlink"; } catch { /* copy below */ }
} else {
  const r = spawnSync("cmd", ["/c", "mklink", "/J", SKILL, SRC], { stdio: "ignore" });
  if (r.status === 0) mode = "junction";
}
if (mode === "copy") cpSync(SRC, SKILL, { recursive: true });

const script = join(SKILL, "scripts", "relanim.mjs");
const launcher = isWin ? join(BIN, "relanim.cmd") : join(BIN, "relanim");
if (isWin) {
  const lines = [
    "@echo off",
    `set "RELANIM_ROOT=${REPO}"`,
    `node "${script}" %*`,
  ];
  writeFileSync(launcher, lines.join("\r\n") + "\r\n", "ascii");
} else {
  writeFileSync(
    launcher,
    `#!/usr/bin/env sh\nexport RELANIM_ROOT="${REPO}"\nexec node "${script}" "$@"\n`,
    { mode: 0o755 },
  );
}

if (isWin && prefix === HOME) {
  const esc = BIN.replace(/'/g, "''");
  const ps = `$p=[Environment]::GetEnvironmentVariable('PATH','User'); if($p -notlike '*${esc}*'){[Environment]::SetEnvironmentVariable('PATH',$p.TrimEnd(';')+';${esc}','User')}`;
  spawnSync("powershell", ["-NoProfile", "-Command", ps], { stdio: "ignore" });
  console.log(`[relanim] user PATH += ${BIN}`);
} else if (!isWin) {
  const parts = (process.env.PATH ?? "").split(":");
  if (!parts.includes(BIN)) {
    console.log(`[relanim] note: ${BIN} is not on PATH; add it or call ${launcher} directly`);
  }
}

if (!existsSync(join(REPO, "node_modules", "kiwi.js"))) {
  console.log("[relanim] installing kiwi.js ...");
  const npm = isWin ? "npm.cmd" : "npm";
  let r = spawnSync(npm, ["ci"], { cwd: REPO, stdio: "inherit" });
  if (r.status !== 0) {
    console.log("[relanim] retry npm ci with npmmirror ...");
    r = spawnSync(npm, ["ci", "--registry=https://registry.npmmirror.com"], { cwd: REPO, stdio: "inherit" });
  }
  if (r.status !== 0) console.warn("[relanim] npm ci failed; run `npm ci` in the repo manually");
}

console.log("");
console.log("relanim installed");
console.log(`  engine : ${REPO}`);
console.log(`  skill  : ${SKILL} (${mode})`);
console.log(`  command: ${launcher}`);
console.log("");
console.log("next:");
console.log("  1) open a new terminal (to pick up PATH)");
console.log("  2) relanim doctor");
console.log("  3) open a new OpenCode session; the relanim skill should be listed");
