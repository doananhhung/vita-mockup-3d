import { GlobalFonts } from "@napi-rs/canvas";
import { fileURLToPath } from "node:url";
if (
  !GlobalFonts.registerFromPath(
    fileURLToPath(
      new URL("../../assets/fonts/BeVietnamPro-ExtraBold.ttf", import.meta.url),
    ),
    "Be",
  )
)
  throw Error("Missing bundled Be Vietnam Pro font");
