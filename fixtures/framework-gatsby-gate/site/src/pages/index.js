import { Header } from '../components/header';
import { Seo } from '../components/seo';
export default function IndexPage() { return Header(); }
export const Head = () => Seo();
export const query = graphql`query { site { siteMetadata { title } } }`;
export const deadPageExport = () => 1;
