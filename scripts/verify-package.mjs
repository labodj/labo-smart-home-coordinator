#!/usr/bin/env node
import { access, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { install, pack, repoRoot as root, run } from "./package-tools.mjs";

const ensureBuildExists = async () => {
  await access(join(root, "dist", "index.js"));
  await access(join(root, "dist", "cli.js"));
  await access(join(root, "dist", "mqtt.js"));
};

const main = async () => {
  await ensureBuildExists();
  const tempRoot = await mkdtemp(join(tmpdir(), "labo-smart-home-coordinator-package-"));
  try {
    const packagesDir = join(tempRoot, "packages");
    const consumerDir = join(tempRoot, "consumer");
    await mkdir(packagesDir);
    await mkdir(consumerDir);

    const tarball = await pack(root, packagesDir);
    const manifest = await run(
      process.execPath,
      ["scripts/verify-package-contents.mjs", "--with-doc-links"],
      {
        env: { ...process.env, LSH_PACKAGE_ARCHIVE: tarball },
      },
    );
    process.stdout.write(manifest.stdout);

    await writeFile(join(consumerDir, "package.json"), JSON.stringify({ private: true }, null, 2));
    await install(consumerDir, tarball);

    await access(
      join(consumerDir, "node_modules", "labo-smart-home-coordinator", "dist", "cli.js"),
    );
    await run(
      process.execPath,
      [
        "--eval",
        `
          const coordinator = require("labo-smart-home-coordinator");
          const mqtt = require("labo-smart-home-coordinator/mqtt");
          if (typeof coordinator.LaboSmartHomeCoordinator !== "function") throw new Error("missing coordinator export");
          if (typeof coordinator.LshLogicService !== "function") throw new Error("missing service export");
          if (typeof coordinator.LshCodec !== "function") throw new Error("missing codec export");
          if (typeof mqtt.LaboSmartHomeCoordinatorMqtt !== "function") throw new Error("missing MQTT adapter export");
        `,
      ],
      { cwd: consumerDir },
    );
    await run(
      process.execPath,
      [
        join(consumerDir, "node_modules", "labo-smart-home-coordinator", "dist", "cli.js"),
        "--help",
      ],
      { cwd: consumerDir },
    );

    const demo = await run(
      process.execPath,
      [
        join(consumerDir, "node_modules", "labo-smart-home-coordinator", "dist", "cli.js"),
        "--demo",
      ],
      {
        cwd: consumerDir,
        timeout: 10000,
        env: { ...process.env, LSH_COORDINATOR_MQTT_URL: "offline" },
      },
    );
    if (!demo.stdout.includes("LSH/kitchen/IN")) throw new Error("Missing offline command");

    if (process.env.LSH_PACKAGE_OUTPUT) {
      await mkdir(process.env.LSH_PACKAGE_OUTPUT, { recursive: true });
      await copyFile(tarball, join(process.env.LSH_PACKAGE_OUTPUT, basename(tarball)));
    }
    console.log(`Verified local standalone package install from ${tarball}`);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
