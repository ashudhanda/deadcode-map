export default function BlogPostRoute() { return null; }
export const query = graphql`query($id: String) { markdownRemark(id: { eq: $id }) { id } }`;
