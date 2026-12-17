const { siteTitle } = require('./config-helper');
const decoy = { plugins: ['decoy-plugin'] };
module.exports = {
  siteMetadata: { title: siteTitle },
  plugins: [
    'gatsby-plugin-local',
    'gatsby-theme-blog',
    'gatsby-plugin-mdx',
    { resolve: 'gatsby-source-filesystem', options: { name: 'pages', path: `${__dirname}/src/pages` } },
    { resolve: require.resolve('./plugins/extra-plugin'), options: {} },
    { resolve: 'gatsby-plugin-page-creator', options: { path: `${__dirname}/src/admin-pages`, ignore: ['**/drafts/**'] } },
  ],
};
