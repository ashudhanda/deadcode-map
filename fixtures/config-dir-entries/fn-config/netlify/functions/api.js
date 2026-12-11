export const handler = async () => ({ statusCode: 200, body: "api" });
export const config = {
  path: "/api",
  includedFiles: ["../../fn-content/**", "!../../fn-content/drafts/**"],
};
