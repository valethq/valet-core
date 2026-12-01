import { definePlugin, type PluginContext } from "@valethq/sdk";
export default definePlugin({
  activate(ctx) {
    const g = globalThis as unknown as Record<string, string[]>;
    g.__valet_order = g.__valet_order ?? [];
    g.__valet_order.push("valet-base");
    ctx.events.after("core.ready", () => {
      const info = globalThis as unknown as { __valet_inventory?: PluginContext["inventory"] };
      info.__valet_inventory = ctx.inventory;
    });
  },
});
