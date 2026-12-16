// The commit, system and power source a benchmark ran on, for its results
import { execFileSync } from "node:child_process";
import os from "node:os";

export interface Machine {
  commit?: string;
  changes: boolean;
  cpu?: string;
  os: string;
  arch: string;
  node: string;
  load: number;
  power?: string;
  powerMode?: string;
  chrome?: string;
  gpu?: Record<string, string>;
  // The power source and load when the benchmark ended
  end?: { power?: string; load: number };
}

const output = (command: string, args: string[]) => {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
};

const POWER_MODES = ["automatic", "low power", "high power"];

export function machine(): Machine {
  const mac = process.platform === "darwin";
  const settings = mac ? output("pmset", ["-g"]) : undefined;
  const mode = settings?.match(/\bpowermode\s+(\d)/)?.[1];
  const lowPower = settings?.match(/\blowpowermode\s+(\d)/)?.[1];
  return {
    commit: output("git", ["rev-parse", "HEAD"]),
    changes: Boolean(output("git", ["status", "--porcelain", "-uno"])),
    cpu: os.cpus()[0]?.model,
    os: mac
      ? `macOS ${output("sw_vers", ["-productVersion"])}`
      : `${os.type()} ${os.release()}`,
    arch: process.arch,
    node: process.version,
    load: Number(os.loadavg()[0].toFixed(1)),
    power: mac
      ? output("pmset", ["-g", "batt"])?.match(/'(.*)'/)?.[1]
      : undefined,
    powerMode:
      mode !== undefined
        ? POWER_MODES[Number(mode)]
        : lowPower === "1"
          ? "low power"
          : undefined,
  };
}

export function machineLine(m: Machine) {
  return [
    `${m.cpu}, ${m.os} ${m.arch}`,
    ...(m.chrome ? [`Chrome ${m.chrome}`] : []),
    ...Object.entries(m.gpu ?? {}).map(
      ([backend, name]) => `${backend}: ${name}`,
    ),
    `Node ${m.node}`,
    [
      m.end && m.end.power !== m.power
        ? `${m.power}, then ${m.end.power}`
        : m.power,
      m.powerMode && `power mode ${m.powerMode}`,
      `load ${m.load}${m.end ? ` to ${m.end.load}` : ""}`,
    ]
      .filter(Boolean)
      .join(", "),
    `commit ${m.commit?.slice(0, 7)}${m.changes ? " with uncommitted changes" : ""}`,
  ].join(" · ");
}
