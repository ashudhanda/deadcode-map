module.exports = { entry: { shared: './src/helper.js', admin: { import: './src/admin.js', dependOn: 'shared', filename: 'pages/admin.js' } } };
