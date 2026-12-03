#!/usr/bin/env bun
import { updateCommand } from "./update";

if (import.meta.main) {
  process.exit(updateCommand(process.argv.slice(2), "valet-update"));
}
