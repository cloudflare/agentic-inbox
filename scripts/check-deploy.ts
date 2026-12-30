import { readFileSync } from "node:fs";
import { checkDeployment } from "./deployment";

checkDeployment(JSON.parse(readFileSync("build/server/wrangler.json", "utf8")));
