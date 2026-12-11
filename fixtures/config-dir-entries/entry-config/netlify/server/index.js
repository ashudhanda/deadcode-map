export default {
  config: {
    includedFiles: ["data/**", "!data/excluded-entry.js", "../shared/**"],
  },
  fetch: async (req) => new Response("entry-ok"),
};
