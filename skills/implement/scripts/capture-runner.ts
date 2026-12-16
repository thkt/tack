import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

const [script, output] = process.argv.slice(2);
if (!script || !output || !isAbsolute(script) || !isAbsolute(output)) {
  throw Error("Usage: bun capture-runner.ts ABSOLUTE_SCRIPT ABSOLUTE_OUTPUT");
}

const browser = await import("playwright")
  .then(({ chromium }) => chromium.launch())
  .catch((error) => {
    console.error(error);
    process.exit(78);
  });

try {
  const capture = await import(pathToFileURL(script).href);
  const measureDesign = async (scene: import("./capture-design.ts").DesignScene) =>
    (await import("./capture-design.ts")).measureScene(browser, output, scene);
  await capture.default({ browser, output, measureDesign });
} finally {
  await browser.close();
}
