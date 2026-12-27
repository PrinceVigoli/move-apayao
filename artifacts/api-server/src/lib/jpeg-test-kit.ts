/**
 * Small JPEG files built byte by byte for the chat photo tests (not a test
 * file). The structure is real; the picture data is not a real picture.
 */
export function segment(marker: number, payload: string | Buffer): Buffer {
  const body = typeof payload === "string" ? Buffer.from(payload, "latin1") : payload;
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

export const EXIF_GPS = "Exif\0\0II*\0\x08\0\0\0GPSLatitude 18.3712 GPSLongitude 121.2534";
/** One EXIF tag: orientation 6, "turn this picture a quarter". */
export const EXIF_ORIENTATION = "Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";

/** Picture data with what a real scan has: a stuffed FF and a restart marker. */
const SCAN_DATA = Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0x00, 0x78]);

export function testJpeg(
  options: {
    width?: number;
    height?: number;
    progressive?: boolean;
    /** The start-of-frame marker; null leaves the frame out. */
    frame?: number | null;
    /** Put right after the start of the file. */
    before?: Buffer[];
    /** Put between the first and the second scan of a progressive file. */
    betweenScans?: Buffer[];
    scans?: Buffer[];
  } = {},
): Buffer {
  const { width = 640, height = 480, progressive = false, before = [], betweenScans = [] } = options;
  const frame = options.frame === undefined ? (progressive ? 0xc2 : 0xc0) : options.frame;
  const scans = options.scans ?? (progressive ? [SCAN_DATA, SCAN_DATA, SCAN_DATA] : [SCAN_DATA]);
  const huffman = segment(0xc4, Buffer.concat([Buffer.from([0, 1]), Buffer.alloc(15), Buffer.from([0])]));
  const scan = (data: Buffer) => [segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), data];
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...before,
    segment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 16)])),
    ...(frame === null ? [] : [segment(frame, Buffer.from([8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]))]),
    huffman,
    ...scans.flatMap((data, index) => [
      ...(index === 1 ? [...betweenScans, huffman] : []),
      ...scan(data),
    ]),
    Buffer.from([0xff, 0xd9]),
  ]);
}
