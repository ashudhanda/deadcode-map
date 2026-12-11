export default {
  config: { includedFiles: ["../../fetch-data/**"] },
  fetch: async (req) => new Response("fetchy"),
};
