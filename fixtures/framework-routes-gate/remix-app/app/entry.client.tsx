// Remix client entry (batch 59): the framework calls the default
// export at boot; nothing in the repo imports this file.
import { RemixBrowser } from "@remix-run/react";
import { hydrateRoot } from "react-dom/client";
export default function hydrate() {
  hydrateRoot(document, <RemixBrowser />);
}
