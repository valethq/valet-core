#!/usr/bin/env bun
import { updateCommand } from "./update";

if (import.meta.main) {
  process.exit(await updateCommand(process.argv.slice(2), "valet-update"));
}
