import { CORE_API_VERSION } from "@valethq/sdk";
import { createControlServer } from "../control/index";
import { boot } from "../kernel";
import { ownDaemon } from "./instance";

export async function runDaemon(valetHome: string): Promise<void> {
  const instance = ownDaemon(valetHome);
  const stopped = Promise.withResolvers<void>();
  const stop = () => stopped.resolve();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const timer = setInterval(() => {
    if (instance.stopRequested()) stop();
  }, 100);

  try {
    const kernel = await boot({ valetHome });
    const control = createControlServer(kernel);
    const reload = () => {
      void kernel.reload().then((result) => {
        if (result.ok)
          kernel.log.info("config reloaded (SIGHUP)", {
            changed: result.changed,
            restartRequired: result.restartRequired,
          });
        else kernel.log.error("config reload rejected (SIGHUP)", { errors: result.errors });
      });
    };
    if (process.platform !== "win32") process.on("SIGHUP", reload);

    try {
      // spec-gap: the built-in listener serves only when no transport@1 plugin is active.
      const builtIn = kernel.scopes.providers("transport").length === 0;
      if (builtIn) control.start();
      const plugins = kernel.plugins();
      const active = plugins.filter((plugin) => plugin.state === "active").length;
      const failed = plugins.filter((plugin) => plugin.state === "failed").length;
      kernel.log.info(`valet ${CORE_API_VERSION} ready: ${active} plugins active, ${failed} failed`, {
        valetHome,
        controlPlane: builtIn ? control.baseUrl() : "transport@1",
        plugins,
      });
      instance.setPhase("running");
      await stopped.promise;
    } finally {
      process.off("SIGHUP", reload);
      try {
        instance.setPhase("stopping");
      } finally {
        try {
          control.stop();
        } finally {
          await kernel.shutdown();
        }
      }
    }
  } finally {
    clearInterval(timer);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    instance.release();
  }
}
