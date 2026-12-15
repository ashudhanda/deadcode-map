/// <reference path="./.sst/platform/config.d.ts" />
export default $config({
  app(input) { return { name: "probe", home: "aws" }; },
  async run() {
    const api = new sst.aws.Function("Api", {
      handler: "src/api.handler",
      environment: { HANDLER: "src/envctrl.handler" },
    });
    const py = new sst.aws.Function("Py", {
      handler: "functions/pyapi.handler",
      runtime: "python3.12",
    });
    const queue = new sst.aws.Queue("Jobs");
    queue.subscribe("src/worker.handler");
    queue.subscribe({ handler: "src/worker2.handler" });
    queue.subscribe("subscriber.handler");
    queue.subscribe("arn:aws:lambda:us-east-1:123456789012:function:external");
    new sst.aws.CronV2("Nightly", {
      schedule: "rate(1 day)",
      function: "src/nightly.handler",
    });
    new sst.aws.Cron("Legacy", {
      schedule: "rate(1 day)",
      job: { handler: "src/legacy.handler" },
    });
    const gw = new sst.aws.ApiGatewayV2("Gw");
    gw.route("GET /", "src/get.handler");
    gw.route("POST /users", { handler: "src/post.handler" });
    const plain = { handler: "src/plainctrl.handler" };
    // new sst.aws.Function("Commented", { handler: "src/commentctrl.handler" });
    const extra = await import("./infra/extra");
    return { api: api.url, plain, extra: extra.extra };
  },
});
