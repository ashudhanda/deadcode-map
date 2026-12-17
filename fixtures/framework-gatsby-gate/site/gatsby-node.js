const path = require('path');
const { makeSlug } = require('./lib/node-helper');
exports.createPages = async ({ actions }) => {
  actions.createPage({ path: makeSlug('post'), component: require.resolve('./src/templates/blog-post.js'), context: {} });
  actions.createPage({ path: '/tags', component: path.resolve('src/templates/tag-page.js'), context: {} });
  actions.createPage({ path: '/join', component: path.join(__dirname, 'src', 'templates', 'join-page.js'), context: {} });
  const SliceHeader = path.resolve('src/components/slice-header.js');
  actions.createSlice({ id: 'header', component: SliceHeader });
  // actions.createPage({ path: '/commented', component: require.resolve('./src/templates/comment-template.js'), context: {} });
};
exports.sourceNodes = () => {};
exports.onCreateNode = () => {};
exports.deadNodeExport = () => 1;
