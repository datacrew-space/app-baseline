// The compiled JS does not import the stylesheet: ship it next to the JS as `components.css`.
import { copyFileSync } from "node:fs";

copyFileSync(new URL("../src/components/components.css", import.meta.url), new URL("../dist/components.css", import.meta.url));
