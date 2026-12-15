const commands = {
  build: 'node member-build.js',
  dev: 'node member-dev.js',
};
const fnDefaults = { installCommand: 'node member-fn.js' };
export const config = {
  buildCommand: commands.build,
  devCommand: commands['dev'],
  functions: { 'api/task.js': { ...fnDefaults } },
};
