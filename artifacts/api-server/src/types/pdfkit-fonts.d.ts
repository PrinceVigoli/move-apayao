/**
 * pdfkit ships its standard-font metrics as importable modules
 * (`pdfkit/standard-fonts/<Name>`) but @types/pdfkit does not describe them.
 * They are opaque data objects handed to `registerStdFonts()`.
 */
declare module "pdfkit/standard-fonts/*" {
  const fontData: { name: string };
  export default fontData;
}
