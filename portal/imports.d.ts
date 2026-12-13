// Bun bundler file/text imports used by server.ts (runtime resolves these natively).
declare module "*.html" {
  const src: string;
  export default src;
}
declare module "*.css" {
  const src: string;
  export default src;
}
declare module "*.ts" {
  const src: string;
  export default src;
}
