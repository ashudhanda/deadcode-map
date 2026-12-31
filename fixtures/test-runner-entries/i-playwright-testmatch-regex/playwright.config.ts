export default { testDir: './e2e', projects: [{ name: 'setup', testMatch: /.*\.setup\.js/ }, { name: 'chromium', dependencies: ['setup'] }] };
