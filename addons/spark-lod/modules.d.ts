// The build gives this import the bundled worker code as a string
declare module "*/lodWorker?module&inline" {
  const code: string;
  export default code;
}
