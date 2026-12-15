import { open } from "./navos_ui.mjs";
import { HOME_URL } from "./paths.mjs";
const u = await open();
await u.c.send("Page.navigate", { url: HOME_URL });
await u.sleep(8000); u.c.close();
