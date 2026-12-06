// Remix server entry (batch 59): the framework calls the default
// export per request; nothing in the repo imports this file.
import { createReadableStreamFromReadable } from "@remix-run/node";
export default function handleRequest(request) {
  const stream = createReadableStreamFromReadable(null);
  return stream;
}
