#!/usr/bin/env node
import { main } from "./index.js";

process.exitCode = await main(process.argv.slice(2)); // not process.exit(): stdout is flushed first
